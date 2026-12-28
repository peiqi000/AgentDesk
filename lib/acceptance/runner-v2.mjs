#!/usr/bin/env node
/**
 * P220 验收运行器 v2 纯内核入口。
 *
 * 与 v1 runner.mjs 完全分离：v1 的导出、CLI、落盘和结果形状不变；v2 只处理 version:2。
 * 不接事件、不写账本、不改候选原目录；证据写到调用方指定的工程外 store。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './v2/util.mjs';
import { renderReceiptV2 } from './v2/receipt.mjs';
import { verifyV2Result } from './v2/verify.mjs';

export { AcceptanceV2Error, V2SecurityError, V2ValidationError, ResultVerificationError, isV2Error } from './v2/errors.mjs';
export * from './v2/validate.mjs';
export { FILE_MANIFEST_SCHEMA, SEALED_CONTEXT_SCHEMA, manifestOf, manifestSha256, snapshotTree, sealV2, verifySealedStore, expandIntegrityTargets } from './v2/seal.mjs';
export { RESULT_SCHEMA, EVIDENCE_MANIFEST_SCHEMA, KERNEL_VERSION, computeRunId, runV2 } from './v2/runner.mjs';
export { verifyV2Result } from './v2/verify.mjs';
export { RECEIPT_SCHEMA, renderReceiptV2 } from './v2/receipt.mjs';

const USAGE = [
  '用法：',
  '  node runner-v2.mjs verify <attemptDir> [--manifest-sha256 <hex>]',
  '  node runner-v2.mjs render <attemptDir> [--out <输出目录>]',
  '  node runner-v2.mjs --help',
  '',
  'verify  重算证据清单与逐文件 SHA256，校验 result/spec/runId/verdict。',
  'render  先 verify，再输出六段自动回执 Markdown；给 --out 时写 自动回执.md 与 自动回执.json（不覆盖旧文件）。',
].join('\n');

function parseCli(argv) {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) return { command: 'help' };
  const [command, ...rest] = argv;
  if (command !== 'verify' && command !== 'render') throw new Error(`不认识的子命令：${command}`);
  let runDir = null;
  let manifest = null;
  let out = null;
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--manifest-sha256') {
      manifest = rest[i + 1];
      i += 1;
      if (!manifest) throw new Error('--manifest-sha256 缺少取值');
    } else if (token === '--out') {
      out = rest[i + 1];
      i += 1;
      if (!out) throw new Error('--out 缺少取值');
    } else if (token.startsWith('--')) {
      throw new Error(`不认识的选项：${token}`);
    } else if (runDir === null) {
      runDir = token;
    } else {
      throw new Error(`多余参数：${token}`);
    }
  }
  if (!runDir) throw new Error('缺少 <attemptDir>');
  if (command === 'render' && manifest !== null) throw new Error('render 不接受 --manifest-sha256（会自动按清单文件计算）');
  return { command, runDir, manifest, out };
}

export function mainV2(argv, io = {}) {
  const stdout = io.stdout || (text => process.stdout.write(text));
  const stderr = io.stderr || (text => process.stderr.write(text));
  try {
    const args = parseCli(argv);
    if (args.command === 'help') {
      stdout(`${USAGE}\n`);
      return 0;
    }
    if (args.command === 'verify') {
      const verified = verifyV2Result(path.resolve(args.runDir), args.manifest ? { expectedManifestSha256: args.manifest } : {});
      stdout(`VERIFY OK runId=${verified.runId} attempt=${verified.attempt} files=${verified.checkedFiles} manifestSha256=${verified.manifestSha256}\n`);
      return 0;
    }
    const runDir = path.resolve(args.runDir);
    const verified = verifyV2Result(runDir);
    const resultBytes = fs.readFileSync(path.join(runDir, 'result.json'));
    const rendered = renderReceiptV2(verified.result, {
      manifestSha256: verified.manifestSha256,
      resultSha256: sha256(resultBytes),
      runDir,
    });
    if (args.out) {
      const outDir = path.resolve(args.out);
      fs.mkdirSync(outDir, { recursive: true });
      const mdPath = path.join(outDir, '自动回执.md');
      const jsonPath = path.join(outDir, '自动回执.json');
      for (const target of [mdPath, jsonPath]) {
        if (fs.existsSync(target)) throw new Error(`输出文件已存在，拒绝覆盖：${target}`);
      }
      fs.writeFileSync(mdPath, rendered.markdown, 'utf8');
      fs.writeFileSync(jsonPath, `${JSON.stringify(rendered.receipt, null, 2)}\n`, 'utf8');
      stdout(`RENDER OK runId=${verified.runId} attempt=${verified.attempt} markdown=${mdPath} json=${jsonPath}\n`);
    } else {
      stdout(rendered.markdown);
    }
    return 0;
  } catch (error) {
    stderr(`[acceptance-v2 错误] ${error.message}\n`);
    return error.code === 'RESULT_VERIFICATION_FAILED' || error.code === 'V2_VALIDATION_FAILED' ? 1 : 1;
  }
}

const invokedDirectly = (() => {
  try {
    if (!process.argv[1]) return false;
    const a = path.resolve(process.argv[1]);
    const b = path.resolve(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  process.exitCode = mainV2(process.argv.slice(2));
}
