/**
 * P209–P218 旧「破坏性自证」28 组产品变异的可执行 v2 表达（目录与取证元数据）。
 *
 * 这是历史清单的声明式转写，不是对当前真实产品的又一次原地改动：
 * - 每个 v2Check 都是可直接放进 version:2 checks 的 mutation 声明；
 * - 旧锚点只对当时冻结的源字节成立，尤其 P217（20 字）与 P218（40 字）是不同历史时点；
 * - 真实重放应在影子单中按旧回执哈希复制冻结副本后交给 runV2，本单只校验声明合法性并用
 *   临时夹具实测六类高风险代表，不执行旧脚本、不写真实产品/账本/员工证据。
 */

const PRODUCT_CWD = '成品/dsh-command-deck';
const SCRIPT = {
  P209: '员工资料/P209_验收检查清单与后台运行器影子/成品/破坏性自证.mjs',
  P210: '员工资料/P210_要求短规则与受众数据层/成品/破坏性自证.py',
  P211: '员工资料/P211_要求注入按受众与短规则/成品/破坏性自证.mjs',
  P212: '员工资料/P212_回执收件人按账本实时解析/成品/验证/P212_破坏性自证.mjs',
  P213: '员工资料/P213_要求全景前端与迁移缺口/过程稿/破坏性自证.mjs',
  P215: '员工资料/P215_决策记录页优化/过程稿/破坏性自证.mjs',
  P217: '员工资料/P217_短规则20字上限落地/过程稿/破坏性自证.mjs',
  P218: '员工资料/P218_短规则40字与要求页修复/过程稿/破坏性自证.mjs',
};

const RED_ASSERTION = {
  stream: 'stdout', op: 'regex', pattern: 'fail\\s+([1-9]\\d*)', flags: 'm', capture: 1,
  compare: { op: 'gte', value: 1 },
};
const GREEN_ASSERTION = { stream: 'stdout', op: 'regex', pattern: 'fail\\s+0', flags: 'm' };
const GREEN_PASS_ASSERTION = { stream: 'stdout', op: 'regex', pattern: 'pass\\s+([1-9]\\d*)', flags: 'm', capture: 1, compare: { op: 'gte', value: 1 } };

function mutation(entry) {
  const {
    id, stage, oldGroup, riskClass, name, target, find, replace, tests, pattern = null,
    oldEvidence = null, occurrenceCount = 1,
  } = entry;
  const args = ['--test', '--test-reporter=spec'];
  if (pattern) args.push(`--test-name-pattern=${pattern}`);
  args.push(...tests);
  return {
    id,
    stage,
    oldGroup,
    riskClass,
    name,
    oldScript: SCRIPT[stage],
    oldEvidence,
    v2Check: {
      id: `hist-${id.toLowerCase()}`,
      name: `历史 ${id}｜${name}`,
      kind: 'mutation',
      target,
      edits: [{ find, replace, occurrences: occurrenceCount }],
      red: {
        exec: { file: 'node', args: [...args] },
        cwd: PRODUCT_CWD,
        timeoutMs: 120000,
        expectExit: 'nonzero',
        assertions: [RED_ASSERTION],
      },
      green: {
        exec: { file: 'node', args: [...args] },
        cwd: PRODUCT_CWD,
        timeoutMs: 120000,
        expectExit: 0,
        assertions: [GREEN_ASSERTION, GREEN_PASS_ASSERTION],
      },
    },
  };
}

const PY_LEDGER = '成品/发布/源/dsh-command-deck/安装/账本/记账.py';
const JS_PANORAMA = '成品/dsh-command-deck/lib/board/panorama/assets/script.js';
const JS_BOARD = '成品/dsh-command-deck/lib/board/index.js';
const JS_SWITCH = '成品/dsh-command-deck/lib/switch/requirements-section.js';
const HTML_TEMPLATE = '成品/dsh-command-deck/lib/board/panorama/assets/template.html';
const DOC_DETAIL = '成品/dsh-command-deck/lib/board/docs/DETAIL.md';
const TEST_P210 = 'lib/board/tests/P210_要求短规则与受众.test.mjs';
const TEST_P211 = 'lib/switch/tests/P211_要求注入按受众与短规则.test.mjs';
const TEST_P213 = 'lib/board/tests/P213_要求全景前端与迁移缺口.test.mjs';
const TEST_P215 = 'lib/board/tests/P215_决策记录页优化.test.mjs';
const TEST_P218 = 'lib/board/tests/P218_短规则40字上限.test.mjs';

export const HISTORICAL_MUTATIONS_V2 = Object.freeze([
  // P209：2 组（原脚本自证 v1 的断言与字段拒绝）。
  mutation({
    id: 'P209-01', stage: 'P209', oldGroup: 'M1 反转 expectExit 判定', riskClass: '断言逻辑反转',
    name: '反转 expectExit 判定（=== 改成 !==）',
    target: '成品/dsh-command-deck/lib/acceptance/runner.mjs',
    find: "    else verdict = exitCode === check.expectExit ? 'pass' : 'fail';",
    replace: "    else verdict = exitCode !== check.expectExit ? 'pass' : 'fail';",
    tests: ['lib/acceptance/tests/*.test.mjs'],
    oldEvidence: '员工资料/P209_验收检查清单与后台运行器影子/成品/证据/04_回归与自证.txt',
  }),
  mutation({
    id: 'P209-02', stage: 'P209', oldGroup: 'M2 关闭每条检查未知字段拒绝', riskClass: '校验丢弃',
    name: '关闭每条检查未知字段拒绝（放过拼写错误）',
    target: '成品/dsh-command-deck/lib/acceptance/runner.mjs',
    find: '      if (!CHECK_FIELDS.has(key)) {',
    replace: '      if (false && !CHECK_FIELDS.has(key)) {',
    tests: ['lib/acceptance/tests/*.test.mjs'],
    oldEvidence: '员工资料/P209_验收检查清单与后台运行器影子/成品/证据/04_回归与自证.txt',
  }),

  // P210：4 组（上限、受众枚举、save 落盘、全景总数）。
  mutation({
    id: 'P210-01', stage: 'P210', oldGroup: 'MUTATIONS[1] 短规则上限 60 → 61', riskClass: '阈值边界',
    name: '短规则上限 60 → 61', target: PY_LEDGER,
    find: 'REQ_SHORT_RULE_MAX = 60', replace: 'REQ_SHORT_RULE_MAX = 61',
    tests: [TEST_P210], oldEvidence: '员工资料/P210_要求短规则与受众数据层/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P210-02', stage: 'P210', oldGroup: 'MUTATIONS[2] 受众枚举删掉商讨窗', riskClass: '枚举/受众拦截',
    name: '受众枚举删掉「商讨窗」', target: PY_LEDGER,
    find: 'REQ_AUDIENCES = ("总控", "员工", "商讨窗")', replace: 'REQ_AUDIENCES = ("总控", "员工")',
    tests: [TEST_P210], oldEvidence: '员工资料/P210_要求短规则与受众数据层/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P210-03', stage: 'P210', oldGroup: 'MUTATIONS[3] save-requirement 新增不落短规则', riskClass: '校验丢弃',
    name: 'save-requirement 新增不落短规则', target: PY_LEDGER,
    find: [
      '            "适用类型": scope_type,',
      '            "批次": ledger.get("批次") or "B1",',
      '            "日期": date,',
      '            "短规则": short_rule,',
    ].join('\n'),
    replace: [
      '            "适用类型": scope_type,',
      '            "批次": ledger.get("批次") or "B1",',
      '            "日期": date,',
      '            "短规则": "",',
    ].join('\n'),
    tests: ['lib/board/tests/P183_要求写入.test.mjs'],
    oldEvidence: '员工资料/P210_要求短规则与受众数据层/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P210-04', stage: 'P210', oldGroup: 'MUTATIONS[4] requirementShortTotal 恒为 0', riskClass: '读数/聚合错误',
    name: 'buildModel 的 requirementShortTotal 恒为 0', target: JS_BOARD,
    find: 'requirementShortTotal: requirementShort.total,', replace: 'requirementShortTotal: 0,',
    tests: [TEST_P210], oldEvidence: '员工资料/P210_要求短规则与受众数据层/成品/证据/06_破坏性自证.txt',
  }),

  // P211：2 组（受众过滤反转、缺口门控）。
  mutation({
    id: 'P211-01', stage: 'P211', oldGroup: 'M1 受众过滤改反', riskClass: '权限/受众过滤',
    name: '受众过滤改反', target: JS_SWITCH,
    find: 'entry => entry.audiences.includes(audience)', replace: 'entry => !entry.audiences.includes(audience)',
    tests: [TEST_P211], oldEvidence: '员工资料/P211_要求注入按受众与短规则/成品/证据/04_破坏性自证明细.txt',
  }),
  mutation({
    id: 'P211-02', stage: 'P211', oldGroup: 'M2 门控判断改坏（缺口时也报 new）', riskClass: '门控',
    name: '门控判断改坏（缺口时也报 new）', target: JS_SWITCH,
    find: "    mode: gaps.length === 0 ? 'new' : 'legacy',", replace: "    mode: 'new',",
    tests: [TEST_P211], oldEvidence: '员工资料/P211_要求注入按受众与短规则/成品/证据/04_破坏性自证明细.txt',
  }),

  // P212：3 组（收件人实时解析、跨项目归属守卫、短规则透传）。
  mutation({
    id: 'P212-01', stage: 'P212', oldGroup: '第一组 员工路径重新信任字面 sessionId', riskClass: '路由/收件人',
    name: '员工路径重新信任字面 sessionId（跳过实时解析收件人）',
    target: '成品/dsh-command-deck/lib/dispatch/index.js',
    find: 'const targets = employeeReceipt && rawTargets.length === 1',
    replace: 'const targets = false && employeeReceipt && rawTargets.length === 1',
    tests: ['lib/dispatch/tests/P212_回执收件人实时解析.test.mjs', 'lib/dispatch/tests/即时送达.test.mjs'],
    oldEvidence: '员工资料/P212_回执收件人按账本实时解析/成品/证据/05_破坏性自证.txt',
  }),
  mutation({
    id: 'P212-02', stage: 'P212', oldGroup: '第二组 绕开跨项目派活归属守卫', riskClass: '权限短路',
    name: '绕开跨项目派活归属守卫', target: '成品/dsh-command-deck/lib/dispatch/guard.js',
    find: 'if (dispatched !== null) return finish(dispatched, true);',
    replace: 'if (dispatched !== null && false) return finish(dispatched, true);',
    tests: ['lib/dispatch/tests/统一派活入口.test.mjs', 'lib/dispatch/tests/P212_回执收件人实时解析.test.mjs'],
    oldEvidence: '员工资料/P212_回执收件人按账本实时解析/成品/证据/05_破坏性自证.txt',
  }),
  mutation({
    id: 'P212-03', stage: 'P212', oldGroup: '第三组 流程事件不再传必填 --短规则', riskClass: '校验丢弃',
    name: 'P210 兼容透传检查（流程事件不再向 save-requirement 传必填 --短规则）',
    target: '成品/dsh-command-deck/lib/dispatch/flow.js',
    find: "...(op['短规则'] !== undefined ? ['--短规则', String(op['短规则']).trim()] : []),",
    replace: "...(op['短规则'] !== undefined ? [] : []),",
    tests: ['lib/dispatch/tests/流程事件.test.mjs'],
    oldEvidence: '员工资料/P212_回执收件人按账本实时解析/成品/证据/05_破坏性自证.txt',
  }),

  // P213：2 组（前端受众筛选短路、短规则必填校验短路）。
  mutation({
    id: 'P213-01', stage: 'P213', oldGroup: 'P213-002 破坏受众筛选', riskClass: '权限短路',
    name: '破坏受众筛选（条件加 false 短路）', target: JS_PANORAMA,
    find: "if(f.audience&&f.audience!=='all'&&!reqAudiencesOf(r).includes(f.audience))return false;",
    replace: "if(false&&f.audience&&f.audience!=='all'&&!reqAudiencesOf(r).includes(f.audience))return false;",
    tests: [TEST_P213], pattern: 'P213-002',
    oldEvidence: '员工资料/P213_要求全景前端与迁移缺口/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P213-02', stage: 'P213', oldGroup: 'P213-004 破坏短规则必填拦截', riskClass: '门控',
    name: '破坏短规则必填拦截（空值校验短路）', target: JS_PANORAMA,
    find: "if(!shortRuleText){fieldError('reqShortRuleErr','短规则不能为空：请用 1–60 字写清每轮注入的精简规则');document.getElementById('reqShortRule').focus();return;}",
    replace: "if(false&&!shortRuleText){fieldError('reqShortRuleErr','短规则不能为空：请用 1–60 字写清每轮注入的精简规则');document.getElementById('reqShortRule').focus();return;}",
    tests: [TEST_P213], pattern: 'P213-004',
    oldEvidence: '员工资料/P213_要求全景前端与迁移缺口/成品/证据/06_破坏性自证.txt',
  }),

  // P215：2 组（同日决策排序反转、关键词 AND → OR）。
  mutation({
    id: 'P215-01', stage: 'P215', oldGroup: 'P215-002 反转同日 D 编号数值排序', riskClass: 'UI参数',
    name: '反转同日 D 编号数值排序', target: JS_PANORAMA,
    find: 'const diff=decNum(b.id)-decNum(a.id);', replace: 'const diff=decNum(a.id)-decNum(b.id);',
    tests: [TEST_P215], pattern: 'P215-002', oldEvidence: '员工资料/P215_决策记录页优化/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P215-02', stage: 'P215', oldGroup: 'P215-004 把关键词 AND 改成 OR', riskClass: 'UI逻辑',
    name: '把关键词 AND 改成 OR', target: JS_PANORAMA,
    find: 'return tokens.every(kw=>hay.includes(kw.toLowerCase()));',
    replace: 'return tokens.some(kw=>hay.includes(kw.toLowerCase()));',
    tests: [TEST_P215], pattern: 'P215-004', oldEvidence: '员工资料/P215_决策记录页优化/成品/证据/06_破坏性自证.txt',
  }),

  // P217：4 组（四处 20 上限回退到 60；冻结时点锚点）。
  mutation({
    id: 'P217-01', stage: 'P217', oldGroup: '写入口上限改回 60', riskClass: '阈值边界',
    name: '写入口上限改回 60', target: PY_LEDGER,
    find: 'REQ_SHORT_RULE_MAX = 20', replace: 'REQ_SHORT_RULE_MAX = 60',
    tests: [TEST_P210], pattern: 'P210-001', oldEvidence: '员工资料/P217_短规则20字上限落地/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P217-02', stage: 'P217', oldGroup: '注入门控上限改回 60', riskClass: '阈值边界',
    name: '注入门控上限改回 60', target: JS_SWITCH,
    find: 'export const REQUIREMENT_SHORT_RULE_LIMIT = 20;', replace: 'export const REQUIREMENT_SHORT_RULE_LIMIT = 60;',
    tests: [TEST_P211], pattern: '判据3b', oldEvidence: '员工资料/P217_短规则20字上限落地/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P217-03', stage: 'P217', oldGroup: '前端上限改回 60', riskClass: '阈值边界',
    name: '前端上限改回 60', target: JS_PANORAMA,
    find: 'const REQ_SHORT_LIMIT=20;', replace: 'const REQ_SHORT_LIMIT=60;',
    tests: [TEST_P213], pattern: 'P213-004', oldEvidence: '员工资料/P217_短规则20字上限落地/成品/证据/06_破坏性自证.txt',
  }),
  mutation({
    id: 'P217-04', stage: 'P217', oldGroup: 'Board 数据上限改回 60', riskClass: '阈值边界',
    name: 'Board 数据上限改回 60', target: JS_BOARD,
    find: 'const REQUIREMENT_SHORT_RULE_MAX = 20;', replace: 'const REQUIREMENT_SHORT_RULE_MAX = 60;',
    tests: ['lib/board/tests/P217_短规则20字上限.test.mjs'], pattern: 'P217-001',
    oldEvidence: '员工资料/P217_短规则20字上限落地/成品/证据/06_破坏性自证.txt',
  }),

  // P218：9 组（四层上限、模板、文档、已删标识、滚动/聚焦选项；冻结时点 40）。
  mutation({
    id: 'P218-01', stage: 'P218', oldGroup: '01_写入口上限40→20', riskClass: '阈值边界',
    name: '写入口上限 40 → 20', target: PY_LEDGER,
    find: 'REQ_SHORT_RULE_MAX = 40', replace: 'REQ_SHORT_RULE_MAX = 20',
    tests: [TEST_P210], pattern: 'P210-001', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-02', stage: 'P218', oldGroup: '02_注入门控上限40→20', riskClass: '阈值边界',
    name: '注入门控上限 40 → 20', target: JS_SWITCH,
    find: 'export const REQUIREMENT_SHORT_RULE_LIMIT = 40;', replace: 'export const REQUIREMENT_SHORT_RULE_LIMIT = 20;',
    tests: [TEST_P211], pattern: 'P211-判据3b', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-03', stage: 'P218', oldGroup: '03_Board数据上限40→20', riskClass: '阈值边界',
    name: 'Board 数据上限 40 → 20', target: JS_BOARD,
    find: 'const REQUIREMENT_SHORT_RULE_MAX = 40;', replace: 'const REQUIREMENT_SHORT_RULE_MAX = 20;',
    tests: [TEST_P218], pattern: 'P218-001', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-04', stage: 'P218', oldGroup: '04_前端上限40→20', riskClass: '阈值边界',
    name: '前端上限 40 → 20', target: JS_PANORAMA,
    find: 'const REQ_SHORT_LIMIT=40;', replace: 'const REQ_SHORT_LIMIT=20;',
    tests: [TEST_P213], pattern: 'P213-004', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-05', stage: 'P218', oldGroup: '05_模板初始计数40→20', riskClass: 'UI参数',
    name: '模板初始计数 40 → 20', target: HTML_TEMPLATE,
    find: '0/40 字', replace: '0/20 字',
    tests: [TEST_P218], pattern: 'P218-001', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-06', stage: 'P218', oldGroup: '06_文档现行口径40→20', riskClass: '文档口径漂移',
    name: '文档现行口径 40 → 20', target: DOC_DETAIL,
    find: '短规则去首尾空白后按 Unicode 码点计 1–40 字合法',
    replace: '短规则去首尾空白后按 Unicode 码点计 1–20 字合法',
    tests: [TEST_P218], pattern: 'P218-001', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-07', stage: 'P218', oldGroup: '07_恢复已删读数栏标识', riskClass: 'UI参数',
    name: '恢复已删读数栏标识 reqMigration', target: HTML_TEMPLATE,
    find: '<div class="rd-validate-hint" id="reqFormHint"',
    replace: '<div class="req-migration" id="reqMigration"></div><div class="rd-validate-hint" id="reqFormHint"',
    tests: [TEST_P218], pattern: 'P218-003', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-08', stage: 'P218', oldGroup: '08_R引用定位滚动选项center→start', riskClass: 'UI参数',
    name: 'R 引用定位滚动选项 center → start', target: JS_PANORAMA,
    find: "target.scrollIntoView({block:'center',inline:'nearest'});",
    replace: "target.scrollIntoView({block:'start',inline:'nearest'});",
    tests: [TEST_P215], pattern: 'P215-012', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
  mutation({
    id: 'P218-09', stage: 'P218', oldGroup: '09_R引用聚焦preventScroll→false', riskClass: 'UI参数',
    name: 'R 引用聚焦 preventScroll true → false', target: JS_PANORAMA,
    find: 'target.focus({preventScroll:true});', replace: 'target.focus({preventScroll:false});',
    tests: [TEST_P215], pattern: 'P215-012', oldEvidence: '员工资料/P218_短规则40字与要求页修复/成品/证据/08_回归自证与范围.txt',
  }),
]);

export const HISTORICAL_STAGE_COUNTS = Object.freeze(
  HISTORICAL_MUTATIONS_V2.reduce((counts, item) => {
    counts[item.stage] = (counts[item.stage] || 0) + 1;
    return counts;
  }, {}),
);

export function materializeHistoricalCheck(id) {
  const found = HISTORICAL_MUTATIONS_V2.find(item => item.id === id);
  if (!found) throw new Error(`未知历史变异组：${id}`);
  return JSON.parse(JSON.stringify(found.v2Check));
}

export function buildHistoricalSpec(ids = HISTORICAL_MUTATIONS_V2.map(item => item.id)) {
  return {
    version: 2,
    checks: ids.map(id => materializeHistoricalCheck(id)),
  };
}

export default HISTORICAL_MUTATIONS_V2;
