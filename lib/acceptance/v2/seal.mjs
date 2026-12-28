import fs from 'node:fs';
import path from 'node:path';
import { AcceptanceV2Error, V2SecurityError, V2ValidationError } from './errors.mjs';
import {
  canonicalJson,
  deepFreeze,
  globToRegExp,
  hasWildcard,
  isInside,
  isPlainObject,
  matchesAny,
  normalizeRelativePath,
  SHA256_RE,
  sha256,
  toPosix,
} from './util.mjs';
import { validateV2Spec } from './validate.mjs';

export const FILE_MANIFEST_SCHEMA = 'dsh-file-manifest/v2';
export const SEALED_CONTEXT_SCHEMA = 'dsh-sealed-context/v2';
/** 检查实际运行的候选副本只跳过可再生目录；观察范围（integrity.exclude）不裁剪执行副本。 */
export const EXECUTION_COPY_EXCLUDE = Object.freeze(['**/待删除/**', '**/临时文件/**', '**/__pycache__/**']);

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function manifestOf(files) {
  const sorted = [...files].sort((a, b) => compareNames(a.path, b.path));
  return { schema: FILE_MANIFEST_SCHEMA, algorithm: 'sha256', files: sorted };
}

export function manifestSha256(manifest) {
  return sha256(canonicalJson(manifest));
}

/**
 * 只读遍历目录并生成规范化清单；只跟随指向根内的普通文件符号链接，
 * 任何越界符号链接/目录联接一律拒绝。
 */
export function snapshotTree(root, options = {}) {
  const rootAbs = path.resolve(root);
  let stat;
  try {
    stat = fs.statSync(rootAbs);
  } catch (error) {
    throw new V2SecurityError(`目录不存在或无法读取：${rootAbs}（${error.code || error.message}）`, 'ROOT_UNREADABLE', { root: rootAbs });
  }
  if (!stat.isDirectory()) throw new V2SecurityError(`不是目录：${rootAbs}`, 'ROOT_NOT_DIRECTORY', { root: rootAbs });
  const realRoot = fs.realpathSync(rootAbs);
  const excludePatterns = (options.excludePatterns || []).map((item, index) =>
    normalizeRelativePath(item, `exclude[${index}]`, { pattern: true }));
  const excludeRegexes = excludePatterns.map(globToRegExp);
  const skipDirectoryLinks = options.skipDirectoryLinks === true;
  const files = [];
  const directories = [];
  const visitedDirs = new Set();

  function addFile(rel, diskPath) {
    if (matchesAny(rel, excludeRegexes)) return;
    const bytes = fs.readFileSync(diskPath);
    files.push({ path: rel, sha256: sha256(bytes), size: bytes.length });
  }

  function walk(absDir, relPrefix) {
    const realDir = fs.realpathSync(absDir);
    if (!isInside(realRoot, realDir)) {
      throw new V2SecurityError(`目录解析后逃逸根：${relPrefix || '.'}`, 'PATH_ESCAPE', { path: relPrefix || '.' });
    }
    if (visitedDirs.has(realDir)) {
      throw new V2SecurityError(`目录链接形成环路：${relPrefix || '.'}`, 'SYMLINK_CYCLE', { path: relPrefix || '.' });
    }
    visitedDirs.add(realDir);
    const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => compareNames(a.name, b.name));
    if (relPrefix !== '') directories.push({ path: relPrefix, empty: entries.length === 0 });
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      // 排除模式按相对路径在遍历入口剪枝：被排除的目录/联接/文件不解析、不递归、不读取。
      if (matchesAny(rel, excludeRegexes)) continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isSymbolicLink()) {
        let real;
        try {
          real = fs.realpathSync(abs);
        } catch (error) {
          if (skipDirectoryLinks) continue;
          throw new V2SecurityError(`符号链接无法解析：${rel}（${error.code || error.message}）`, 'SYMLINK_BROKEN', { path: rel });
        }
        if (!isInside(realRoot, real)) {
          if (skipDirectoryLinks) continue;
          throw new V2SecurityError(`符号链接/目录联接越界：${rel} -> ${real}（根 ${realRoot}）`, 'SYMLINK_ESCAPE', { path: rel });
        }
        let targetStat;
        try {
          targetStat = fs.statSync(real);
        } catch (error) {
          if (skipDirectoryLinks) continue;
          throw new V2SecurityError(`符号链接目标无法读取：${rel}（${error.code || error.message}）`, 'SYMLINK_BROKEN', { path: rel });
        }
        if (targetStat.isDirectory()) {
          if (skipDirectoryLinks) continue;
          throw new V2SecurityError(`不支持指向目录的符号链接/联接：${rel}`, 'SYMLINK_DIR_UNSUPPORTED', { path: rel });
        }
        if (!targetStat.isFile()) {
          if (skipDirectoryLinks) continue;
          throw new V2SecurityError(`符号链接目标不是普通文件：${rel}`, 'SYMLINK_UNSUPPORTED', { path: rel });
        }
        addFile(rel, real);
      } else if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        addFile(rel, abs);
      } else {
        throw new V2SecurityError(`不支持的目录项类型（设备/特殊文件）：${rel}`, 'SPECIAL_FILE_UNSUPPORTED', { path: rel });
      }
    }
    visitedDirs.delete(realDir);
  }

  walk(rootAbs, '');
  const manifest = manifestOf(files);
  const keepDirs = new Set();
  const addAncestors = (rel) => {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) keepDirs.add(parts.slice(0, i).join('/'));
  };
  for (const entry of manifest.files) addAncestors(entry.path);
  for (const dir of directories) {
    if (!dir.empty) continue;
    addAncestors(dir.path);
    keepDirs.add(dir.path);
  }
  const existingDirs = new Set(directories.map(dir => dir.path));
  const keptDirectories = [...keepDirs].filter(item => existingDirs.has(item)).sort(compareNames);
  return { root: realRoot, manifest, manifestSha256: manifestSha256(manifest), directories: keptDirectories };
}

function resolveRealish(target) {
  let current = path.resolve(target);
  const suffix = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    suffix.unshift(path.basename(current));
    current = parent;
  }
  let base = current;
  try {
    base = fs.realpathSync(current);
  } catch {
    base = current;
  }
  return path.join(base, ...suffix);
}

export function assertStoreOutside(storeDir, root, label = 'root') {
  const storeAbs = path.resolve(storeDir);
  const rootReal = fs.realpathSync(root);
  const storeRealish = resolveRealish(storeAbs);
  if (isInside(rootReal, storeRealish) || isInside(rootReal, storeAbs)) {
    throw new V2SecurityError(`证据/封存 store 不能位于原始${label}内：${storeAbs}`, 'STORE_INSIDE_ROOT', { storeDir: storeAbs, root: rootReal });
  }
  if (fs.existsSync(storeAbs) && fs.statSync(storeAbs).isFile()) {
    throw new V2SecurityError(`store 路径是文件而不是目录：${storeAbs}`, 'STORE_NOT_DIRECTORY', { storeDir: storeAbs });
  }
}

/**
 * 按 snapshotTree 的清单逐文件复制：被 exclude 剪枝的路径不遍历、不读取、不复制，
 * 也不跟随目录联接；保留受信/权限与普通目录结构。不再用整棵 cpSync 事后忽略。
 */
export function copyTree(source, dest, options = {}) {
  if (!isPlainObject(options)) throw new V2ValidationError('copyTree：options 必须是对象');
  const sourceAbs = path.resolve(source);
  const destAbs = path.resolve(dest);
  const excludePatterns = (options.excludePatterns || []).map((item, index) =>
    normalizeRelativePath(item, `exclude[${index}]`, { pattern: true }));
  const excludeRegexes = excludePatterns.map(globToRegExp);
  const skipDirectoryLinks = options.skipDirectoryLinks === true;
  const snapshot = options.snapshot || snapshotTree(sourceAbs, { excludePatterns, skipDirectoryLinks });
  if (!isPlainObject(snapshot) || !isPlainObject(snapshot.manifest) || !Array.isArray(snapshot.manifest.files)) {
    throw new V2ValidationError('copyTree：snapshot 必须包含 manifest.files 数组');
  }
  fs.mkdirSync(destAbs, { recursive: true });

  const resolveRelative = (rootAbs, rel, label) => {
    const normalized = normalizeRelativePath(rel, label);
    const abs = path.resolve(rootAbs, ...normalized.split('/'));
    if (abs === rootAbs || !isInside(rootAbs, abs)) {
      throw new V2SecurityError(`复制路径逃逸根：${rel}`, 'PATH_ESCAPE', { path: rel });
    }
    return abs;
  };

  const directoryList = Array.isArray(snapshot.directories) ? snapshot.directories : [];
  for (const rel of directoryList) {
    if (matchesAny(rel, excludeRegexes)) continue;
    const abs = resolveRelative(destAbs, rel, 'snapshot.directories');
    fs.mkdirSync(abs, { recursive: true });
  }

  for (const entry of snapshot.manifest.files) {
    if (matchesAny(entry.path, excludeRegexes)) continue;
    const src = resolveRelative(sourceAbs, entry.path, 'manifest.files.path');
    const dst = resolveRelative(destAbs, entry.path, 'manifest.files.path');
    let stat;
    try {
      stat = fs.statSync(src);
    } catch (error) {
      throw new V2SecurityError(`复制源文件不可读：${entry.path}（${error.code || error.message}）`, 'COPY_SOURCE_UNAVAILABLE', { path: entry.path });
    }
    if (!stat.isFile()) {
      throw new V2SecurityError(`复制源不是普通文件：${entry.path}`, 'COPY_SOURCE_NOT_FILE', { path: entry.path });
    }
    let bytes;
    try {
      bytes = fs.readFileSync(src);
    } catch (error) {
      throw new V2SecurityError(`复制源文件读取失败：${entry.path}（${error.code || error.message}）`, 'COPY_SOURCE_UNAVAILABLE', { path: entry.path });
    }
    if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256) {
      throw new V2SecurityError(`复制期间源文件与封存快照不一致：${entry.path}`, 'COPY_SOURCE_CHANGED', { path: entry.path });
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    try {
      if (fs.existsSync(dst)) fs.chmodSync(dst, 0o666);
    } catch { /* 目标不存在或由后续写入处理 */ }
    fs.writeFileSync(dst, bytes);
    try {
      fs.chmodSync(dst, stat.mode & 0o777);
    } catch { /* 权限位尽量保留，失败不影响内容一致性 */ }
  }
}

/**
 * 稳健清理临时树：先解除只读属性再逐项删除；符号链接/目录联接只删链接本身，绝不跟随目标。
 */
export function removeTreeSync(target) {
  if (typeof target !== 'string' || target.trim() === '') {
    throw new V2ValidationError('removeTreeSync：目标路径必须是非空字符串');
  }
  const targetAbs = path.resolve(target);
  const removeAt = (current) => {
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      try {
        fs.unlinkSync(current);
      } catch (error) {
        if (error.code === 'ENOENT') return;
        try {
          fs.rmdirSync(current);
        } catch (inner) {
          if (inner.code !== 'ENOENT') throw inner;
        }
      }
      return;
    }
    if (stat.isDirectory()) {
      try { fs.chmodSync(current, 0o777); } catch { /* 继续按当前属性删除 */ }
      for (const name of fs.readdirSync(current)) removeAt(path.join(current, name));
      try {
        fs.rmdirSync(current);
      } catch (error) {
        if (error.code === 'ENOENT') return;
        if (error.code === 'EPERM' || error.code === 'EACCES') {
          try { fs.chmodSync(current, 0o777); } catch { /* 下面重试会暴露真实错误 */ }
          fs.rmdirSync(current);
          return;
        }
        throw error;
      }
      return;
    }
    try { fs.chmodSync(current, 0o666); } catch { /* 继续尝试删除 */ }
    try {
      fs.unlinkSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        fs.chmodSync(current, 0o666);
        fs.unlinkSync(current);
        return;
      }
      throw error;
    }
  };
  removeAt(targetAbs);
}

function patternRegexes(patterns) {
  return patterns.map(pattern => ({ pattern, regex: globToRegExp(pattern) }));
}

export function expandIntegrityTargets(spec, manifest) {
  const files = manifest.files;
  const byPath = new Map(files.map(entry => [entry.path, entry]));
  const expand = (patterns, field, { requireEach = false, literalMustExist = false } = {}) => {
    const matched = new Set();
    patterns.forEach((pattern, index) => {
      const regex = globToRegExp(pattern);
      const hits = files.filter(entry => regex.test(entry.path));
      if (requireEach && hits.length === 0) {
        throw new V2ValidationError(`${field}[${index}]：模式 ${JSON.stringify(pattern)} 没有命中任何非排除文件`, `${field}[${index}]`);
      }
      if (literalMustExist && !hasWildcard(pattern) && !byPath.has(pattern)) {
        throw new V2ValidationError(`${field}[${index}]：文件 ${JSON.stringify(pattern)} 在封存基线中不存在`, `${field}[${index}]`);
      }
      for (const hit of hits) matched.add(hit.path);
    });
    return [...matched].sort(compareNames).map(item => ({ ...byPath.get(item) }));
  };
  return {
    trusted: expand(spec.integrity.trustedPaths, '$.integrity.trustedPaths', { requireEach: true }),
    protect: expand(spec.integrity.protect, '$.integrity.protect', { literalMustExist: true }),
  };
}

function validateManifestShape(manifest, expectedSha) {
  if (!isPlainObject(manifest) || manifest.schema !== FILE_MANIFEST_SCHEMA || manifest.algorithm !== 'sha256') {
    throw new AcceptanceV2Error('基线清单 schema/algorithm 不匹配', { code: 'BASELINE_MANIFEST_INVALID' });
  }
  if (!Array.isArray(manifest.files)) throw new AcceptanceV2Error('基线清单缺少 files 数组', { code: 'BASELINE_MANIFEST_INVALID' });
  if (manifestSha256(manifest) !== expectedSha) throw new AcceptanceV2Error('基线清单规范化哈希不符', { code: 'BASELINE_MANIFEST_HASH_MISMATCH' });
  let previous = null;
  for (const [index, entry] of manifest.files.entries()) {
    if (!isPlainObject(entry) || typeof entry.path !== 'string' || !SHA256_RE.test(entry.sha256)
      || !Number.isInteger(entry.size) || entry.size < 0) {
      throw new AcceptanceV2Error(`基线清单第 ${index} 项结构不合法`, { code: 'BASELINE_MANIFEST_INVALID' });
    }
    if (previous !== null && compareNames(previous, entry.path) >= 0) {
      throw new AcceptanceV2Error('基线清单路径未严格排序或有重复', { code: 'BASELINE_MANIFEST_INVALID' });
    }
    previous = entry.path;
  }
}

/** 读取并重算 store 中封存的基线；任何缺失/改写都返回 ok:false，交上层转 needs_human。 */
export function verifySealedStore(storeDir, expectedSha, excludePatterns = []) {
  try {
    if (!SHA256_RE.test(expectedSha)) throw new AcceptanceV2Error('baselineManifestSha256 格式不合法', { code: 'BASELINE_SHA_INVALID' });
    const sealedDir = path.join(path.resolve(storeDir), 'sealed', expectedSha);
    const treeDir = path.join(sealedDir, 'tree');
    const manifestPath = path.join(sealedDir, 'manifest.json');
    const bytes = fs.readFileSync(manifestPath);
    if (sha256(bytes) !== expectedSha) throw new AcceptanceV2Error('基线 manifest.json 被改动', { code: 'BASELINE_MANIFEST_TAMPERED' });
    let manifest;
    try {
      manifest = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      throw new AcceptanceV2Error(`基线 manifest.json 不是合法 JSON：${error.message}`, { code: 'BASELINE_MANIFEST_INVALID' });
    }
    validateManifestShape(manifest, expectedSha);
    const snapshot = snapshotTree(treeDir, { excludePatterns });
    if (snapshot.manifestSha256 !== expectedSha) {
      throw new AcceptanceV2Error('封存基线树内容被改动或缺失文件', { code: 'BASELINE_TREE_TAMPERED' });
    }
    return { ok: true, manifest, treeRoot: treeDir, manifestPath, error: null };
  } catch (error) {
    return {
      ok: false,
      manifest: null,
      treeRoot: null,
      manifestPath: null,
      error: {
        code: error.code || 'BASELINE_UNAVAILABLE',
        message: error.message || String(error),
      },
    };
  }
}

/**
 * 在员工开工前冻结基线；只读源目录，封存树与清单写入 store 下内容寻址目录。
 * 返回的 sealed 供 runV2(spec, sealed) 重复使用。
 */
export function sealV2(options) {
  if (!isPlainObject(options)) throw new V2ValidationError('options：sealV2 需要 { root, spec, storeDir }');
  const { root, spec: rawSpec, storeDir } = options;
  if (typeof root !== 'string' || root.trim() === '') throw new V2ValidationError('options.root：必须是非空目录路径');
  if (typeof storeDir !== 'string' || storeDir.trim() === '') throw new V2ValidationError('options.storeDir：必须是非空目录路径');
  const spec = validateV2Spec(rawSpec);
  const rootAbs = path.resolve(root);
  assertStoreOutside(storeDir, rootAbs, '工程根');
  const snapshot = snapshotTree(rootAbs, { excludePatterns: spec.integrity.exclude });
  const baselineSha = snapshot.manifestSha256;
  const targets = expandIntegrityTargets(spec, snapshot.manifest);
  const storeAbs = path.resolve(storeDir);
  const sealedRoot = path.join(storeAbs, 'sealed');
  const sealedDir = path.join(sealedRoot, baselineSha);
  const treeDir = path.join(sealedDir, 'tree');
  const manifestPath = path.join(sealedDir, 'manifest.json');
  const manifestBytes = Buffer.from(canonicalJson(snapshot.manifest), 'utf8');
  if (sha256(manifestBytes) !== baselineSha) throw new AcceptanceV2Error('基线清单自哈希不一致', { code: 'BASELINE_INTERNAL_MISMATCH' });

  let staging = null;
  try {
    if (fs.existsSync(sealedDir)) {
      const existing = verifySealedStore(storeAbs, baselineSha, spec.integrity.exclude);
      if (!existing.ok) {
        throw new AcceptanceV2Error(`store 已有同址基线但校验失败：${existing.error.code}: ${existing.error.message}`, { code: 'SEALED_STORE_CORRUPT' });
      }
    } else {
      fs.mkdirSync(sealedRoot, { recursive: true });
      staging = fs.mkdtempSync(path.join(sealedRoot, '.seal-'));
      copyTree(rootAbs, path.join(staging, 'tree'), { excludePatterns: spec.integrity.exclude, snapshot });
      fs.writeFileSync(path.join(staging, 'manifest.json'), manifestBytes);
      const check = snapshotTree(path.join(staging, 'tree'), { excludePatterns: spec.integrity.exclude });
      if (check.manifestSha256 !== baselineSha) {
        throw new V2SecurityError('封存副本与源目录清单不一致（复制期间源发生变化？）', 'SEAL_COPY_MISMATCH');
      }
      try {
        fs.renameSync(staging, sealedDir);
        staging = null;
      } catch (error) {
        const existing = verifySealedStore(storeAbs, baselineSha, spec.integrity.exclude);
        if (!existing.ok) throw error;
      }
    }
  } finally {
    if (staging && fs.existsSync(staging)) {
      try {
        removeTreeSync(staging);
      } catch (error) {
        console.warn(`[acceptance-v2] 封存暂存目录清理失败（不改变封存结果）：${staging}（${error.code || error.message}）`);
      }
    }
  }

  return deepFreeze({
    schema: SEALED_CONTEXT_SCHEMA,
    version: 2,
    spec,
    specSha256: sha256(canonicalJson(spec)),
    baselineManifestSha256: baselineSha,
    baselineManifest: snapshot.manifest,
    trusted: targets.trusted,
    protected: targets.protect,
    baselineFileCount: snapshot.manifest.files.length,
    baselineBytes: snapshot.manifest.files.reduce((sum, entry) => sum + entry.size, 0),
    storeDir: storeAbs,
    sourceRoot: snapshot.root,
  });
}
