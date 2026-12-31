# lib/common 公共只读工具

## 发单原料（`发单原料.mjs`，P22）

按目标 id 从统一现状现算发单原料，只读、不调模型、不写账本、不占号。

```powershell
# 工程根（有 01_开发工作区 的工程）
node 01_开发工作区\成品\dsh-command-deck\lib\common\发单原料.mjs --目标 goal-xxxxxxxxxxxx

# 开发工作区根
node 成品\dsh-command-deck\lib\common\发单原料.mjs --目标 goal-xxxxxxxxxxxx
```

可选参数：`--根 <工程根>`（缺省 cwd）、`--账本 <账本目录>`（缺省 `<工程根>\账本`）。

- 输出：stdout 只输出原料文本（≤1500 字符），依次含目标（id、标题、验收口径、状态、父目标/进行中子目标约束）、适用要求（按 `lib\switch\requirements-section.js` 的 `evaluateRequirements` 筛出总控生效且适用者，R# + 短规则）、相关事实（同目标已发/进行中/待验收环节 P#、关联未清待处理 G#、相关决策 D#、最近证据或回执路径）、执行约束（六字段/发单规则、只读探查模板、dsh-checks 预检入口与 v2 字段来源路径）。相关决策按完整文本做 token 边界匹配，只认唯一标识：目标稳定 id（`goal-…`）与关联环节编号（`P#`）；目标 G 编号与旧待处理 G# 同名，不作匹配 token，避免把旧挂账 G# 引用误收为相关决策。
- 确定性：快照时间取现状数据里的最大时间值，输入哈希取现状 `inputs.hash`，不取墙上时钟；同一输入两次生成逐字节一致。超预算按「目标口径 > 适用要求 > 相关事实 > 执行约束」保留优先级裁剪，并保留各组总数与来源指针。
- 数据源：`lib\common\project-state.js` 的 `ensureState`（读 `现状.json` 校验，过期或缺失时调 `账本\现状生成.py --json` 只读内存快照，不写盘）。
- 失败：缺 `--目标`、目标未知、状态不可读或预算无法满足时退出非 0，错误写 stderr，stdout 不输出半截原料。
- 测试：`lib\common\tests\P22_发单原料.test.mjs`（字段/无关项排除/预算裁剪/确定性/只读/错误目标）。
