/**
 * 六类历史高风险变异的可复跑临时夹具（不读/不改真实产品）。
 * 每个夹具保留旧脚本的根因锚点形状，只把被测代码缩成最小可执行模块；
 * 对应旧脚本组与旧证据在 catalogId 关联的 HISTORICAL_MUTATIONS_V2 条目里。
 */

export const RISK_FIXTURE_FILES = Object.freeze({
  '产品/阈值.mjs': 'export function readLimit() { return 40; }\n',
  '产品/路由.mjs': [
    'export function resolveTargets(employeeReceipt, rawTargets, ledgerTarget) {',
    '  const targets = employeeReceipt && rawTargets.length === 1 ? [ledgerTarget] : rawTargets;',
    '  return targets[0];',
    '}',
    '',
  ].join('\n'),
  '产品/权限.mjs': [
    'export function ownership(dispatched, finish) {',
    '  if (dispatched !== null) return finish(dispatched, true);',
    "  return finish('cross-project', false);",
    '}',
    '',
  ].join('\n'),
  '产品/门控.mjs': [
    'export function gate(gaps) {',
    '  return {',
    "    mode: gaps.length === 0 ? 'new' : 'legacy',",
    '  };',
    '}',
    '',
  ].join('\n'),
  '产品/透传.mjs': [
    'export function buildArgs(op) {',
    "  return ['save', ...collect(",
    "    ...(op['短规则'] !== undefined ? ['--短规则', String(op['短规则']).trim()] : []),",
    '  )];',
    '}',
    'function collect(...items) { return items; }',
    '',
  ].join('\n'),
  '产品/界面.mjs': [
    'export function focusRow(target) {',
    "  target.scrollIntoView({block:'center',inline:'nearest'});",
    '  target.focus({preventScroll:true});',
    '  return target.calls;',
    '}',
    '',
  ].join('\n'),
  '检查器.mjs': [
    "import { readLimit } from './产品/阈值.mjs';",
    "import { resolveTargets } from './产品/路由.mjs';",
    "import { ownership } from './产品/权限.mjs';",
    "import { gate } from './产品/门控.mjs';",
    "import { buildArgs } from './产品/透传.mjs';",
    "import { focusRow } from './产品/界面.mjs';",
    'const name = process.argv[2];',
    "let passed = false; let detail = '';",
    "if (name === 'threshold') { detail = String(readLimit()); passed = readLimit() === 40; }",
    "else if (name === 'route') { detail = String(resolveTargets(true, ['旧字面窗'], '实时解析窗')); passed = resolveTargets(true, ['旧字面窗'], '实时解析窗') === '实时解析窗'; }",
    "else if (name === 'permission') { const result = ownership('已登记员工窗', (who, projectOk) => [who, projectOk]); detail = JSON.stringify(result); passed = result[0] === '已登记员工窗' && result[1] === true; }",
    "else if (name === 'gate') { detail = gate(['缺口']).mode; passed = gate(['缺口']).mode === 'legacy'; }",
    "else if (name === 'passthrough') { const built = buildArgs({ '短规则': '规则内容' }); detail = JSON.stringify(built); passed = built.includes('--短规则') && built.includes('规则内容'); }",
    "else if (name === 'ui') { const calls = []; const target = { calls, scrollIntoView: options => calls.push(['scroll', options.block, options.inline]), focus: options => calls.push(['focus', options.preventScroll]) }; focusRow(target); detail = JSON.stringify(calls); passed = calls[0] && calls[0][0] === 'scroll' && calls[0][1] === 'center' && calls[0][2] === 'nearest' && calls[1] && calls[1][0] === 'focus' && calls[1][1] === true; }",
    'if (passed) { console.log(\'FIXTURE_PASS \' + name); process.exit(0); }',
    'console.log(\'ASSERT_FAIL \' + name + \' actual=\' + detail);',
    'process.exit(1);',
    '',
  ].join('\n'),
});

export const HISTORICAL_RISK_FIXTURES = Object.freeze([
  {
    caseName: 'threshold', riskClass: '阈值边界', catalogId: 'P218-01',
    name: '写入口上限 40 → 20（阈值边界）',
    target: '产品/阈值.mjs', find: 'return 40;', replace: 'return 20;',
    oldScript: '员工资料/P218_短规则40字与要求页修复/过程稿/破坏性自证.mjs',
    oldGroup: 'P218-01_写入口上限40→20',
    oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
    newEvidence: '员工资料/P220_自动验收运行器v2内核/成品/证据/05_历史变异覆盖.txt',
  },
  {
    caseName: 'route', riskClass: '路由/收件人', catalogId: 'P212-01',
    name: '员工回执路径重新信任字面收件人（路由/收件人）',
    target: '产品/路由.mjs',
    find: 'const targets = employeeReceipt && rawTargets.length === 1',
    replace: 'const targets = false && employeeReceipt && rawTargets.length === 1',
    oldScript: '员工资料/P212_回执收件人按账本实时解析/成品/验证/P212_破坏性自证.mjs',
    oldGroup: 'P212 第一组：员工路径重新信任字面 sessionId',
    oldEvidence: '员工资料/P212_回执收件人按账本实时解析/成品/证据/05_破坏性自证.txt',
    newEvidence: '员工资料/P220_自动验收运行器v2内核/成品/证据/05_历史变异覆盖.txt',
  },
  {
    caseName: 'permission', riskClass: '权限短路', catalogId: 'P212-02',
    name: '跨项目归属守卫短路（权限短路）',
    target: '产品/权限.mjs',
    find: 'if (dispatched !== null) return finish(dispatched, true);',
    replace: 'if (dispatched !== null && false) return finish(dispatched, true);',
    oldScript: '员工资料/P212_回执收件人按账本实时解析/成品/验证/P212_破坏性自证.mjs',
    oldGroup: 'P212 第二组：绕开跨项目派活归属守卫',
    oldEvidence: '员工资料/P212_回执收件人按账本实时解析/成品/证据/05_破坏性自证.txt',
    newEvidence: '员工资料/P220_自动验收运行器v2内核/成品/证据/05_历史变异覆盖.txt',
  },
  {
    caseName: 'gate', riskClass: '门控', catalogId: 'P211-02',
    name: '缺口存在时门控仍报 new（门控）',
    target: '产品/门控.mjs',
    find: "    mode: gaps.length === 0 ? 'new' : 'legacy',",
    replace: "    mode: 'new',",
    oldScript: '员工资料/P211_要求注入按受众与短规则/成品/破坏性自证.mjs',
    oldGroup: 'P211 M2：门控判断改坏（缺口时也报 new）',
    oldEvidence: '员工资料/P211_要求注入按受众与短规则/成品/证据/04_破坏性自证明细.txt',
    newEvidence: '员工资料/P220_自动验收运行器v2内核/成品/证据/05_历史变异覆盖.txt',
  },
  {
    caseName: 'passthrough', riskClass: '校验丢弃', catalogId: 'P212-03',
    name: '流程事件丢弃必填 --短规则 透传（校验丢弃）',
    target: '产品/透传.mjs',
    find: "...(op['短规则'] !== undefined ? ['--短规则', String(op['短规则']).trim()] : []),",
    replace: "...(op['短规则'] !== undefined ? [] : []),",
    oldScript: '员工资料/P212_回执收件人按账本实时解析/成品/验证/P212_破坏性自证.mjs',
    oldGroup: 'P212 第三组：流程事件不再向 save-requirement 传必填 --短规则',
    oldEvidence: '员工资料/P212_回执收件人按账本实时解析/成品/证据/05_破坏性自证.txt',
    newEvidence: '员工资料/P220_自动验收运行器v2内核/成品/证据/05_历史变异覆盖.txt',
  },
  {
    caseName: 'ui', riskClass: 'UI参数', catalogId: 'P218-08',
    name: 'R 引用定位滚动 center → start（UI 参数）',
    target: '产品/界面.mjs',
    find: "target.scrollIntoView({block:'center',inline:'nearest'});",
    replace: "target.scrollIntoView({block:'start',inline:'nearest'});",
    oldScript: '员工资料/P218_短规则40字与要求页修复/过程稿/破坏性自证.mjs',
    oldGroup: 'P218-08_R引用定位滚动选项center→start',
    oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
    newEvidence: '员工资料/P220_自动验收运行器v2内核/成品/证据/05_历史变异覆盖.txt',
  },
]);

export function materializeRiskFixtureCheck(fixture) {
  return {
    id: `fixture-${fixture.caseName}`,
    name: `${fixture.catalogId}｜${fixture.name}`,
    kind: 'mutation',
    target: fixture.target,
    edits: [{ find: fixture.find, replace: fixture.replace, occurrences: 1 }],
    red: {
      exec: { file: process.execPath, args: ['检查器.mjs', fixture.caseName] },
      timeoutMs: 30000,
      expectExit: 'nonzero',
      assertions: [{ stream: 'stdout', op: 'contains', value: `ASSERT_FAIL ${fixture.caseName}` }],
    },
    green: {
      exec: { file: process.execPath, args: ['检查器.mjs', fixture.caseName] },
      timeoutMs: 30000,
      expectExit: 0,
      assertions: [{ stream: 'stdout', op: 'contains', value: `FIXTURE_PASS ${fixture.caseName}` }],
    },
  };
}

export function buildRiskFixtureSpec(onlyCatalogIds = null) {
  const chosen = onlyCatalogIds
    ? HISTORICAL_RISK_FIXTURES.filter(item => onlyCatalogIds.includes(item.catalogId))
    : HISTORICAL_RISK_FIXTURES;
  return {
    version: 2,
    integrity: { deliverables: ['产品/**'] },
    checks: chosen.map(materializeRiskFixtureCheck),
  };
}
