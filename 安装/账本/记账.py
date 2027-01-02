#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""账本 v1 的唯一写入口。

字段、枚举、状态机逐字照工程根下的 总控\契约\账本-v1.md。
子命令（含 P186 新增）：
  show / set-state / reject / set-orchestrator / add-part / add-stage /
  touch / set-window / attach / add-debt / clear-debt / add-decision /
  fill-decision-dates / reset-rounds / set-order / init-project / backfill-dirs /
  backfill-events / add-requirement / set-requirement / save-requirement /
  list-requirements / checkpoint / goal-event / restore-requirement /
  retry-event / classify-requirement / link-stages / set-evidence /
  set-adapter / show-adapter / rewrite-debt / plan-add / plan-remove / readiness
其它一律报错、退出码 2。

checkpoint 是员工中途留检查点的唯一写入口（P164）：只向同目录的 进度检查点.jsonl
追加一行，不读写账本四份 JSON、不取账本锁、不备份、不记流水、不重生成索引与简报。
只认账本里已存在、员工窗口与 --window 逐字一致、状态为 已发 或 进行中 的环节；
summary 去首尾空白后 1–200 字，phase / next / blocker 去首尾空白后 0–200 字，
evidence 最多 3 条、每条去首尾空白后 1–300 字。任一校验不过退出码 2、一个字节不写。
成功向 stdout 打一行 JSON：{"ok": true, "id": ..., "at": ..., "round": ...}，
at 就是写进文件那一行的 at，round 是写下时该环节 退回次数 的快照。

「员工窗口」是会话 id（session-…），null 表示不指向任何窗：
add-stage 用 --窗口 建环节时一并写；set-window 只改这一个字段（补登记用），
不动 最近动作（补登记不算该环节的动作），也不碰指挥开关；--session 传空串
把字段清成 null，与老数据同形。touch 是「开窗」动作：写窗口、回填 开窗时间、
刷新 最近动作，并把该会话的指挥开着。

attach 是「开窗一步做完」的唯一入口（P80）：插件开窗成功后调一次，一条命令四步走，全在同一把
文件锁里 —— 环节不存在就建（初始 未发）→ 有 --window 就记窗口并打开该会话的指挥 → 状态从 未发
推到 已发 → 除 --no-brief 外重生成本目录的 简报.md（跑同目录的 简报生成.py）。
参数：--id / --name 必填，--part 缺省 P0，--window 会话 id，--order 发单路径，--no-brief 跳过简报。
建环节时 --part 指的部分必须已在账本里（没有就报错、一个字节不写），与 add-stage 同一口径。
登记前先过发单门禁 check_order_gate（P148/P9）：发单文件必须存在可读、有 `## 判据` 小节且至少一条；
条目缺复跑入口（反引号命令、盘符或斜杠路径、或显式标 〔主观〕）只打「警告：」不阻断，仍登记并
在输出中逐条提示；缺文件、缺小节或空小节仍退出码 2、账本一个字节不写。
幂等：环节已在、窗口相同、状态已不是 未发 → 一行「已存在」，一个字节不写，简报也不重生成。
输出一行带 id / 名称 / 状态 / 窗口 / 动作，中文可读，直接能贴进投递日志。
它不报「退回次数」「回执」，也不改已有环节的 名称 与 部分 —— 那两项以账本为准。

「发单」字段写发单文件相对工程根的路径（如 总控\\发单\\P30-记账字段-第1轮.md），
不写序号。add-stage 用 --发单 写，--order 是给老脚本留的同义别名，两个一起给
就报错、退出码 2、账本不动。set-order 只给已有环节回写「发单」与「最近动作」，
状态、退回次数、员工窗口、开窗时间一个不动；环节不存在退出码 2。

「目录」是环节工作目录相对工程根的路径，一个环节的目录名只有一个来源（P126）：
add-stage 与 attach 建环节时由 stage_dir_name 算好写进账本（员工资料\<id>_<名称>，
名称里的 Windows 非法字符 DIR_ILLEGAL_RE 逐个换成 _），守卫与发单都照它读，
不再各自现拼 —— 名称里带冒号、斜杠也不会让两个目录打架。backfill-dirs 给缺
「目录」的旧环节补上，幂等：已有「目录」的一字不动，一条都不缺就整份不写。
show 的环节明细多打一列「目录」，没回填的显示 -。
show --id <编号>（P154）只展开那一条：G 开头查挂账、P 开头查环节、其余按决策编号，
全部字段中文键名逐行打完（长内容不截断），命中退出码 0；找不到打「账本里没有 <id>」
到 stderr、退出码 2。不给 --id 时整份打印的逻辑与文案一字未改。

要求与口径（P159）：账本\要求.json（顶层数组）是用户长期要求的独立数据源，与 决策.json 分开。
P210 起每条要求的一等字段「短规则」与「受众」：
- 短规则：去首尾空白后非空，按 Unicode 码点计 ≤40 字（中文、标点、代理对都算 1 字），并尽量短；不限总字数与总条数，
  是每轮注入的唯一文本；原文「要求」全文、代价、范围等原文保留只读，不改写。
- 受众：非空数组，元素只能是 总控 / 员工 / 商讨窗；可多选、至少一个；重复给去重保序。
  命令可重复给 --受众 值，或给一个 JSON 字符串数组；空数组、未知值、非数组/非字符串一律拒绝。
- 分类定义（适用类型必填，只能显式选择）：
  全局 = 换做本项目任何其他任务也要照做，不挂具体目标/环节；
  目标 = 只在挂靠目标及其下属工作生效，目标完成/放弃即失效；
  任务 = 只在挂靠环节生效，环节通过/作废即失效；
  长期有效不等于全局；拿不准问用户或先不写。
  「适用类型」必填、不默认全局；全局型要求关联为空是校验，不由空数组反推类型。
add-requirement（P186 起显式归属，P210 起必填短规则与受众）：必填 --要求 --强度 --代价
  --短规则 --受众 与 --适用类型（全局 / 目标 / 任务）；缺 --适用类型 直接拒绝、不默认全局；
  目标型必填 --关联目标（可重复给稳定内部 id 或 JSON 字符串数组），任务型必填 --关联环节
  （可重复给账本 P 号或 JSON 字符串数组），全局型不得带关联；与 save-requirement 共用
  validate_requirement_scope（对象存在/已确认/未结束、互斥、去重保序、不扩写父子）。
  旧描述字段 --用在哪 --不适用 --范围 --到期 --来源 仍可空或省略，只作人读说明；旧 --取代了 逻辑保留。
  R 编号取现有数字最大号 +1（只增不复用），状态默认 生效，写 日期、批次、短规则、受众；
  旧无新字段记录按全局读，缺 短规则/受众 的旧条由 list-requirements 报迁移缺口。
set-requirement --id R# 只改给出的字段（含显式 --短规则 / --受众），没有改正文的入口；状态照 REQ_NEXT：
  生效→停用 | 已被取代，停用→生效 | 已被取代，已被取代 是终态。设成 已被取代 必须同时
  --被取代为 <存在的 R#>，老条记 被取代为，新条可用 --取代了 回指旧条。
show --id R# 展开一条（含 短规则 / 受众）；list-requirements [--json] [--受众 总控|员工|商讨窗]
  列要求（只读、不取锁）：人读输出含每条短规则、受众、字数，以及「缺短规则/受众 N 条」迁移缺口
  与「生效 N 条，短规则共 M 字」；--受众 只留该受众可见的条（缺受众的旧条不命中），--json 原样数组。
写盘沿用写前留底与事件流水（kind=requirement）；任何拒绝退出码 2、要求.json 一个字节不写。

save-requirement（P183，P210 起必填短规则与受众）：看板长期要求正式保存的唯一入口。
- 新增：不传 --id。自动取现有最大 R 号 +1，状态初始固定 生效（--状态 只接受 生效），
  日期取本机当日，批次取 账本.json 的 批次；必填 --要求（去首尾空白后 1–300 字符）、
  --强度（必须/应当/可以）、--短规则（去首尾空白后 1–40 字，按 Unicode 码点计）、
  --受众（总控 / 员工 / 商讨窗，至少一个，去重保序）；--补充说明 可选（去首尾空白后
  1–120 字符，空串不落字段）；--关联目标 / --关联环节 按显式 适用类型 校验（重复给或 JSON 数组，
  去重保序）；全局型两关联都必须为空，清空关联用显式 --适用类型 全局 + 空关联数组。
  旧字段 代价/用在哪/不适用/范围/到期/来源/被取代为/取代了 写空串，保持 REQ_FIELDS 形状。
- 编辑：传 --id R#。只改给出的字段：--要求 / --强度 / --状态 / --补充说明 / --适用类型 /
  --短规则 / --受众 / --关联目标 / --关联环节；至少给一个。id、原日期、批次、未给出的旧字段、
  未知字段与未给出的 短规则/受众 原样保留。
  --补充说明 去首尾空白后为空串 → 删除该字段（不落空值）；关联数组为空且显式 适用类型=全局 → 删除该关联字段。
  状态照 REQ_NEXT：生效→停用、停用→生效 可改；同状态不算迁移；设 已被取代 必须由后继要求
  经 set-requirement --被取代为 指定，本命令明确拒绝并说明；已被取代 是历史终态，
  save-requirement 拒绝对它做任何编辑，记录原样保留。
- 关联目标只写进 要求.json 该条的 关联目标 数组，元素是 同目录 目标树.json 中 source=confirmed
  且存在的目标稳定内部 id（不是派生显示编号，也不是 legacyId）；只校验、不扩写父子祖先后代，
  重复 id 去重保序，原样保留精确集合；绝不改 目标树.json。没有 目标树.json 时非空关联拒绝，
  显式 适用类型=全局 且关联为空时允许；目标树 JSON 坏了或结构不对时拒绝非空关联并报可读原因。
- 校验全部在写盘之前：任一拒绝退出码 2、要求.json 一个字节不写、不留底、不记流水。
  成功回执带「短规则 N/40 字：…　受众=…」入账预览；写盘沿用文件锁、写前/写后留底、
  原子替换、写后回读复核；流水 kind=requirement，--by 记调用会话。

P186 流程减负 B（正式目标记录与要求生命周期；全部先在临时工程/影子账本验证）：
- goal-event：仅本项目总控（--by 必须等于账本 总控.sessionId）记录目标事件到同目录
  目标树.json（顶层对象含 goals 数组；节点 id 稳定内部 id、parentId、title、source=confirmed、
  status active/achieved/abandoned/adjusted、createdAt，可选 验收口径/quotes/notes/stageIds/history）。
  --动作 创建/调整/放弃 只能依用户明确指示，必须给 --原话 与 --出处；--动作 完成 记
  --来源 总控（必带 --依据）或 用户（必带 --原话 与 --出处）。程序不按进度或任务全 pass 推断完成。
  调整可带 --newTitle 新建替任 active 目标，旧目标进 adjusted 历史并保留原话。
  --requestId 稳定幂等：同 requestId 同内容重放返回原结果；不同内容冲突拒绝。
  目标树与关联要求自动停用同一逻辑事件：先追加 目标事件.jsonl planned，再原子写 目标树.json
  与 要求.json（失败回滚，退出码 4，修复后同 requestId 续跑）；写后回读；派生脚本（同目录存在的
  简报生成.py/交接包生成.py/摘要索引生成.py）按依赖映射与输入摘要自动刷新（P291；规则模板不自动跑），
  失败如实标 partial 并写 派生待刷新.json，retry-event --requestId 只补未成功项不改状态。
- save-requirement 扩展：新增必填 --适用类型 全局/目标/任务（显式，缺类型/空关联不默认全局）；
  目标型 --关联目标 非空且只收已确认且未结束的目标稳定内部 id；任务型 --关联环节 非空且只收
  账本存在且未结束的 P 号；全局两者皆空；目标与任务不得混填；多选去重保序不扩写父子。
  编辑改关联同样校验；旧无新字段记录读为全局；只改元数据/关联时原样带回的超 300 字旧正文不误拒、
  不截断（G182）。手工停用/启用照旧并写 停用来源=手工停用；已被取代 仍终态。
- 关联对象全部终态自动停用仍生效的对应要求：状态=停用，写 停用来源=关联对象结束、停用原因、
  停用对象、停用触发事件、停用时间、停用操作者、自动停用事件，保留原文/原关联/历史，不改已被取代。
  任务终态（pass/作废；reject 退回不算）由 set-state 在同一原子提交内停用任务型要求。
- 自动停用的要求普通启用无效：save-requirement / set-requirement 的 停用→生效 被拒；
  restore-requirement --id --用户原话 --出处 [--原因] 仅总控可调，恢复生效并写恢复原因/时间/操作者/
  用户指示/出处/恢复前自动停用事件；恢复不改目标完成记录，旧完成事件重放不得再次停用。
- classify-requirement：迁移期逐条显式归类旧要求（只改适用类型/关联，并可显式写 短规则/受众；
  不改正文、旧字段与状态），不批量、不按关键词猜正式 id 或短规则/受众；同值重放幂等不写盘；
  写前留底沿用统一写盘；短规则与受众同一校验；报错带上述分类定义要点。
- add-requirement（P186 收口）：新增同样必填 --适用类型 全局/目标/任务 与相应 --关联目标/--关联环节，
  共用 validate_requirement_scope；旧描述字段只作人读说明，旧无新字段记录按全局读；
  缺类型/混填/空关联/伪造或已结束对象一律拒绝、退出码 2、要求.json 字节不变、不占 R 号。

P191/P255 任务必挂目标与总控拆解（目标树.json goals[].stageIds 的唯一受控写入）：
- attach 与 add-stage 的 --目标 <稳定内部id> 必填：只收 目标树.json 里 source=confirmed
  且 status=active 的节点（形如 goal-<12位十六进制>，不收 G1/G5.4 显示编号或 legacyId）。
  目标缺失/非字符串/格式错/不存在/非 confirmed/非 active/挂在父目标但其下有进行中子目标/
  同一环节已挂第二个目标 → 退出码 2，写盘前拒绝且零副作用（不占号、不建目录、不改任何文件）。
  attach 在同一把锁、同一次 commit 里写 账本.json、指挥开关.json（需要时）与 目标树.json：
  把环节编号追加进目标 stageIds（去重保序）；同目标重放幂等不重复追加；简报失败时三份文件一起回滚；
  成功行保留「登记：id=…」前缀并打「目标=<稳定id>」。add-stage 同口径，只写 账本.json 与 目标树.json。
- 最具体（P9 起降为告警）：目标下已有进行中的子目标时，默认仍放行挂父目标并打「警告：…不是最具体」；
  显式 --要求最具体（dispatch/dispatch_stage 的 requireMostSpecific=true）才严格拒绝。link-stages 仍要求最具体。
  同一环节只能属于一个目标。
- 总控拆解只在建环节同笔发生：attach/add-stage 带 --新子目标 <标题> --新子目标验收口径 <口径>
  --新子目标依据 <依据>（可选 --新子目标id <稳定id>）时，在同一提交里建子目标（parentId=父目标、
  source=confirmed、status=active、来源=总控拆解、依据、创建者、createdAt）并把新环节挂到它下面；
  父目标须进行中；单独拆解（goal-event --动作 拆解）被拒。从用户目标起向下最多连续拆解 2 层
  （用户目标→子目标→孙目标），默认 2、可配置 1–3（目标树.json 顶层 拆解层数上限，goal-event
  --动作 拆解配置 [--层数 N] 可读可改，越界拒绝）。拆解失败零副作用。
- 顶层候选：goal-event --动作 顶层候选 建 source=candidate 的顶层候选（不生效：不算进行中、不能挂
  环节/派任务、不进进行中目标与完成提醒）；用户明确确认（--原话 --出处）用 --动作 确认候选 转正式
  用户目标（source=confirmed、来源=用户）。创建正式顶层目标、调整/放弃用户目标、改验收口径只认用户
  明确指示（--原话 --出处）；总控可调整/放弃/完成自己拆解的子目标（记 --依据，不动父目标）。
  用户目标登记完成前其下不得有进行中子目标，否则拒绝完成。
- link-stages：总控专用回填/改挂，`--by <本项目总控sessionId> --目标 <稳定id> --环节 <P1>
  [--环节 <P2> …]`；--环节 也支持 JSON 字符串数组，传 [] 清空。只收进行中且最具体的目标；
  同一环节已在别的目标下时拒绝（同一环节只能属于一个目标）。只写 目标树.json 的该目标
  stageIds（不写账本/要求、不改目标状态、不记目标事件、不触发自动停用）；精确设为给定集合，
  单目标内去重保序；每个编号必须在 账本.json 存在。非总控 --by / 坏目标树 / 非 confirmed /
  非进行中 / 最具体不满足 / 不存在或非法编号均在写前拒绝、零改动。
  写前写后留底在 账本\\备份\\（--no-backup 跳过），写后回读核对，失败回滚原字节；
  同集合重放不写盘、不留新备份；成功短回执含目标 id 与链接数量，支持 --json。

P199 全景验收凭据（候选脚本先验，真实账本与本脚本由总控验收后同步）：
- set-evidence：只允许本项目总控（--by 必须逐字等于 账本.json 的 总控.sessionId，缺失/空格/
  员工/普通窗/其它会话一律拒绝）为已存在环节统一登记三项凭据 发单 / 回执 / 验收判定。
  三项均可省略；显式给空串或纯空白表示清空为 null，至少给一项，未给的字段原样保留。
  「发单」「回执」与「验收判定」的文本值必须是相对本项目工程根的文件路径：只收已存在的
  常规文件。拒绝绝对路径、盘符、UNC、前导分隔符、空段、. / .. 段、控制字符与 Windows
  非法字符/保留名；逐段用真实路径解析后仍须位于工程根内，越界符号链接/junction 拒绝。
  「验收判定」额外允许精确引用 `决策:D<数字>`，该编号必须真实存在于同目录 决策.json；
  其它 决策 前缀写法或不存在编号拒绝。路径沿用调用时文本（仅去首尾空白）写入，不改写分隔符。
  同值重放不写盘、不留新备份；校验全部通过才在文件锁内走 commit（原子替换、写前/写后留底），
  写后从磁盘回读逐项核对，不符则还原调用前原字节并报错。只写 账本.json，不改其它账本数据。

编号规则（P123/P9）：一个工程只用一个前缀，编号唯一、不重用。add-stage 与 attach 建环节时
走同一条校验 check_new_stage_id —— 形状是 ^[A-Z]{1,2}[0-9]{1,4}$（如 P12、AB3），
不符就拒；账本已有环节时，新编号的前缀必须是本工程出现次数最多的那个前缀
（并列取最早出现的），且该编号不能在账本里或已被预留占用；破了任一条都拒，并打印一行
「建议编号：<前缀><最大号+1>」。未使用但小于当前最大号的编号放行（编号只要求唯一、不重用）；
新派发仍由 reserve-stage 预留分配，分配按最大号+1、不重用已用号。账本里一个合规编号都没有时
只校验形状，首个编号定前缀。
拒绝一律退出码 2、账本一个字节不写。已有环节的编号不再回头改（历史混排前缀靠新单收敛）。

打回只有一条路（P107）：reject 子命令做 待验收 → 已发 并把 退回次数 +1（已是 2 时
退出码 3 停手）。set-state 不接受 --to reject，退出码 2、账本不动 —— 放行一次就等于
绕开计数，三振停手永远到不了。

决策带 `日期`（YYYY-MM-DD，不带时分秒）：add-decision 缺省写当天，
可用 --日期 指定；fill-decision-dates 给缺日期的旧条目回填，可重复跑。
回填只认两种依据：结论前缀的日期、状态.md「已定口径」最早日期。两种都没有就拒绝
回填那一条、退出码 2（P107 去掉了写死的兜底日期，没依据的日期不再写进账本）。
总控.接手轮次 被测试抬高时用 reset-rounds --to N 改准。

init-project 是零起点新项目的唯一入口（幂等）：
  1. 往登记表 指挥项目.json 的 项目 数组末尾追加一条 {名,根,账本}，只插入，
     顶层 默认 与已有条目一字不动；登记表的「读—改—写」整段在同一把锁里
     （锁文件与登记表同目录，名 .登记表.lock），两个进程同时给两个新目录建档时
     不会各读旧表、互相覆盖（P107）；取锁顺序固定为 登记表 → 目标账本目录；
  2. 在 <root>\\账本\\ 建 账本.json（工程=项目名、批次=B1、部分=[P0]、环节=[]、
     总控.sessionId=null）/ 挂账.json（[]）/ 决策.json（[]）/ 指挥开关.json，
      并先复制 现状生成.py，再复制本脚本、简报生成.py、交接包生成.py、摘要索引生成.py 到 <root>\\账本\\
      （记账.py 的 BASE 是脚本所在目录，新项目要自己那份，四份 JSON 才会跟着新项目走；
      现状生成.py 是状态与文档的唯一实现，交接包生成.py 无条件委托它、简报生成.py 只消费它，
      所以必须先放 现状生成.py 再放 简报生成.py 与 交接包生成.py；
      摘要索引生成.py 让新工程的 账本\\索引\\ 也能自动重生）；
  3. 共用规则写进 <root>\\AGENTS.md（总控专属规则由插件按总控身份注入，不进模板）：
     宿主的会话一进新工程根就自动加载它。目标不存在 → 整份写同层的 规则模板.md；已存在 → 原文
     一个字节不改，末尾空一行追加带标记的规则块（由模板降级：去首行标题、"## " 行
     降一级成 "### "），已有标记块就跳过、重复接管不叠第二块；模板读不到就报错、
     整单回滚。员工规则同理写进 <root>\\员工资料\\AGENTS.md（目标不存在才复制
     规则模板-员工.md，已有不覆盖），并在 <root>\\员工资料\\ 建 .dsh-root 指令根
     标记（已有不覆盖），让员工窗与只读探查窗只加载员工规则。
连跑两次，第二次逐项打「已存在跳过」，登记表与各文件字节不变。
--root 不是绝对路径或目录不存在，--账本 不是绝对路径、不在 --root 内、已被别的根
登记，或已登记但 --账本 与旧条目不同，一律退出码 2、不写任何文件（冲突连账本目录
都不建）。--账本 缺省 <root>\账本\账本.json；指到别人的账本会让两本账打架，直接拒。
登记表路径可用环境变量 DSH_PROJECT_REGISTRY 指到副本，自检用这一条。
三份脚本副本与 AGENTS.md 里的规则块按版本升级（P107）：副本内容与源相同就跳过，
不同就整份换掉（脚本的版本取源文件 sha256 前 8 位）；规则块比标记里的版本 + sha，
新块不同就把整块（start 到 end 标记）换掉、其余字节不动 —— 旧的「见到标记就跳过」
会让旧规则永久压过上方的新规则。

写账本前留底（P137）：任何一次写 账本.json / 挂账.json / 决策.json / 要求.json 之前，先把
当时那份文件复制到 账本\\备份\\<文件名>-<YYYYMMDD-HHMMSS>.json（同一秒再来一份就加
-2、-3…），整个备份目录只留最近 30 份，多余的按文件名里的时间删掉；写成功后同样
再留一份新内容的档，所以目录里最新一份永远是刚写完的账本；--no-backup 跳过留底。
留底失败就拒绝这次写入并报错（退出码 4，一个字节不写）——数据安全优先。

环节流水（P137）：每次状态变更往 账本\\环节事件.jsonl 追加一行
{"at","kind","id","from","to","by","round","note"}，kind 分 stage / decision / debt / requirement。
set-state、reject、attach 记 from→to；touch、set-window 只记 id 与动作，from/to 留空；
add-decision、clear-debt 各记一行。追加写、不重写整文件；流水写失败只在 stderr 报
警告，不让主操作失败。by 取 --by，缺省读环境变量 DSH_SESSION_ID，再缺省写 -。
流水在账本写成功之后才追加，账本没写成就不留流水。

写文件规矩：同目录唯一临时文件（tempfile.mkstemp，名字带随机后缀）写完
fsync，再 os.replace 覆盖；一次操作要写多个文件（touch 写账本 + 开关）时，
先把每份内容都落到临时文件，再逐个 replace，任一失败按调用前的原字节回滚
已替换的文件 —— 要么整体成功，要么整体不动。回滚接 BaseException（P107）：
Ctrl-C、宿主杀进程、SystemExit 都先回滚再原样抛出，不留半写。UTF-8 无 BOM；
2 空格缩进；ensure_ascii=False。

并发：所有写子命令先取锁 账本\\.记账.lock（O_CREAT|O_EXCL），拿不到就最多
等 DSH_LEDGER_LOCK_WAIT 秒（默认 10），到点报一行错误退出；超过
DSH_LEDGER_LOCK_STALE 秒（默认 60）且持有进程已不在的锁按残留清理。
只读子命令（show）不取锁。
出错只往 stderr 打一行「错误：…」，退出码 4，不打 traceback；main 兜底 Exception，
结构坏的账本（例如 环节 是对象）也走这一条，不再吐栈（P107）。KeyboardInterrupt 与
SystemExit 不算 Exception，照常往上抛。

P225/P306 计划账本（账本\计划.json；顶层数组，数组顺序＝显示/执行顺序；只由 记账.py 写）：
- P306 起停新增：add-requirement --计划步骤 不再创建计划，传入即拒绝（退出码 2、零副作用，不写
  要求.json、不占 R/N 号、不创建或改写 计划.json、不留底、不记流水）；历史 计划.json 仍可读取、
  承接、完成、放弃，不自动删除、改写或清空。
- P12 起直接维护：plan-add --动作 <一句话> [--来源要求 R#] [--来源目标 goal-…] 新建 待办 计划
  （缺失时创建 计划.json 数组，编号=现有最大 N 数字+1，已放弃/完成也计数不复用；写满 11 字段，
  历史=[{时间,动作:"建立",操作者}]）；来源要求只校验 R# 形状，来源目标须在 目标树.json 中存在且
  source=confirmed。plan-remove --编号 N# 把 待办/已排单 计划置 放弃（更新 更新时间/操作者，历史追加
  放弃；已排单保留 承接环节 并清空 等），已是 放弃/完成 或不存在 → 退出码 2、零副作用。
  add-requirement --计划步骤 仍停用（传入即拒绝、退出码 2、零副作用）；历史承接/完成/放弃保留。
- 每条固定 11 个字段：编号（N1 起，max(现有编号数字)+1，已用号含完成/放弃永不复用不重排）、
  动作（去首尾空白后非空、≤80 个 Unicode 码点）、状态（待办/已排单/完成/放弃）、
  来源要求（R# 或 ""）、来源目标（正式目标稳定内部 id 或 ""）、承接环节（P# 或 ""）、
  等（字符串，如 "回执"，可 ""）、创建时间、更新时间（带时区 ISO，沿用 now()）、
  更新操作者（该次写入的有效 --by：--by → DSH_SESSION_ID → -）、历史（按发生顺序）。
- 历史每项至少 {时间,动作,操作者}；动作只有 建立/排单/完成/放弃；排单项附 承接环节。
  同一状态变化不重复记历史；attach 同 id、同窗口、同 N# 重放幂等，不重复排单、不追加历史。
- 状态机：待办 → 已排单 → 完成；待办 / 已排单 → 放弃。完成、放弃是终态。
  待办：承接环节=""、等=""；已排单：承接环节=承接的 P#、等="回执"；
  完成、放弃保留承接环节作为事实，等清空为 ""。一条环节最多承接一条计划（任何状态都占着该环节）。
- 入口全是现有命令的可选参数，计划部分与主操作同一把锁、同次全量校验、同一次 commit 写盘：
  add-requirement ... --计划步骤 ...（P306 停新增）：明确拒绝、退出码 2；不创建计划、不占号、零副作用。
  attach ... --计划 N1 / add-stage ... --计划 N1：待办 → 已排单、承接环节=本次 --id、等=回执，
    历史追加 排单；计划不存在/非待办/已排给别的环节/本环节已承接另一条计划 → P9 起仅警告，继续登记；
    成功短回执多一行「已挂计划 N1 → P#」（幂等重放注明未改动）。
  set-state --id P# --to pass：正常迁移成功后同次把该环节承接的 已排单 计划置 完成，
    更新时间/操作者、历史追加 完成；其它 --to 与 reject 子命令不完成、不改计划。
  add-decision ... --放弃计划 N1：可重复给多个不同 N#；仅 待办/已排单 → 放弃，历史追加 放弃；
    不存在或已是 完成/放弃 → 整单拒绝，决策不写；成功短回执多一行「计划：N1 放弃」。
- 计划文件缺省当 []；P306 的 add-requirement --计划步骤 旧入口不再新建 计划.json（只对已有历史文件做
  读取、承接、完成、放弃）；P12 的 plan-add 才新建 计划.json（plan-remove 只改写已有文件）；
  不带上述参数的旧调用不读不写 计划.json，输出/事件/备份与旧版一致。
  计划.json 进 PROTECTED_NAMES：写前/写后留底到 账本\备份\，与其它数据文件共用最近 30 份轮转；
  计划部分写后从磁盘回读全量校验，失败由 commit 按调用前原字节回滚全部已替换文件；
  attach 简报失败时账本/开关/目标树/计划一起回滚。任一部分不合法整次拒绝（参数非法退出码 2，
  计划.json 本身坏或结构不符退出码 4），原文件一个字节不变、不留底、不记流水。
  环节事件.jsonl 不追加计划专用事件（原命令事件照旧），计划历史以 计划.json 的 历史 为权威。
  预留：以后启用 dispatch_stage / accept_stage 时沿用同参 --计划 / 完成口径，本轮不改 lib\dispatch。

P245 插件项目适配登记（账本\插件适配.json；只由本脚本 set-adapter 写，不手改）：
- 字段固定：契约版本（整数 >=1）、已适配插件版本（字符串，形如 1.2.0）、
  适配时间（带时区 ISO，命令写入时取 now()）、最近适配单号（可选，P 号或空串）。
  不写入、也不接受机器绝对路径；任一字段非法或缺必填字段整单拒绝、原文件不动、零副作用。
- set-adapter --契约版本 N --已适配插件版本 X [--最近适配单号 P#] --by <本项目总控sessionId>：
  仅本项目总控可写（--by 必须显式给且逐字等于 账本.json 的 总控.sessionId，否则退出码 2）；
  成功后先备份旧 插件适配.json 到 账本\备份\，再原子替换并回读核对，短回执；
  同值重放（契约版本、已适配插件版本、最近适配单号都相同）视为幂等，不写盘、不新增备份。
- show-adapter [--json]：只读输出登记状态；文件不存在时正常退出 0 并说明未登记。
  文件损坏或字段非法时退出码 4、原文件不动。
- 升级脚本 升级.py --yes 在五份账本脚本对齐并通过 --help 自检后，用项目账本的 总控.sessionId
  作为 --by 调用 set-adapter 登记；任一步失败整批回滚，不留下新登记。
"""

import argparse
import copy
import contextlib
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

BASE = os.path.dirname(os.path.abspath(__file__))
P_LEDGER = os.path.join(BASE, "账本.json")
P_DEBT = os.path.join(BASE, "挂账.json")
P_DECISION = os.path.join(BASE, "决策.json")
# 要求与口径（P159）：独立的 R 编号要求表，和 决策.json 的 D 条不是一回事
P_REQ = os.path.join(BASE, "要求.json")
# 计划账本（P225）：独立小账本，顶层数组，顺序＝显示/执行顺序；只由本脚本写
P_PLAN = os.path.join(BASE, "计划.json")
# 目标树（P183）：只读校验用；关联目标的唯一正式来源在 要求.json 每条记录的 关联目标。
P_GOAL_TREE = os.path.join(BASE, "目标树.json")
# P186：正式目标事件与任务终态停用的可恢复事件日志（只追加，一行一个 JSON）。
P_GOAL_JOURNAL = os.path.join(BASE, "目标事件.jsonl")
P_RESERVATION = os.path.join(BASE, "派发预留.json")
P_SWITCH = os.path.join(BASE, "指挥开关.json")
# P245：项目契约适配登记，只由 set-adapter 写；插件运行期只读比对，不手改。
P_ADAPTER = os.path.join(BASE, "插件适配.json")
BRIEF_SCRIPT = os.path.join(BASE, "简报生成.py")
P_BRIEF = os.path.join(BASE, "简报.md")
INDEX_SCRIPT = os.path.join(BASE, "摘要索引生成.py")
LOCK_PATH = os.path.join(BASE, ".记账.lock")
# 环节流水（P137）：一行一个事件，只追加；看板时间线、复盘生成.py 都读它
P_EVENT = os.path.join(BASE, "环节事件.jsonl")
# 进度检查点（P164）：员工中途留的检查点，一行一条，只追加；与 记账.py 同目录
P_CHECKPOINT = os.path.join(BASE, "进度检查点.jsonl")
CHECKPOINT_KEYS = ("at", "id", "round", "window", "phase", "summary", "next",
                   "blocker", "evidence")
CHECKPOINT_RUNNING_STATES = ("已发", "进行中")
# 写前留底（P137）：账本数据文件共用 备份\，只留最近 30 份
BACKUP_DIR = os.path.join(BASE, "备份")
BACKUP_KEEP = 30
# P274：派发预留.json 与账本数据共用写前/写后留底与原子替换，但不触发派生刷新
# （它只是编号预留与步骤记录，不改变简报/交接包/规则模板的内容）。
PROTECTED_NAMES = ("账本.json", "挂账.json", "决策.json", "要求.json", "计划.json", "派发预留.json")
BACKUP_NAME_RE = re.compile(
    r"^(?P<stem>.+)-(?P<stamp>\d{8}-\d{6})(?:-(?P<seq>\d+))?\.json$")

def env_home():
    """宿主数据目录：读 DSH_HOME，取不到回落 ~/.dsh-new；只在运行期算，不写死机器路径。"""
    configured = os.environ.get("DSH_HOME")
    return Path(configured) if configured else Path.home() / ".dsh-new"


# 全局项目登记表：init-project 只往它的 项目 数组末尾追加条目。
# 默认位置由 DSH_HOME 现算；自检/回归用 DSH_PROJECT_REGISTRY 指到临时副本。
DEFAULT_REGISTRY = str(env_home() / "storages" / "指挥项目.json")


def env_float(name, default):
    """读环境变量里的正数；写坏了就用默认值，绝不在 import 阶段抛 traceback。"""
    try:
        value = float(os.environ.get(name) or default)
    except (TypeError, ValueError):
        return float(default)
    return value if value > 0 else float(default)


LOCK_WAIT = env_float("DSH_LEDGER_LOCK_WAIT", 10)
LOCK_STALE = env_float("DSH_LEDGER_LOCK_STALE", 60)
LOCK_POLL = 0.05
# 状态.md 只读，用来给无前缀的旧决策找日期；两处候选都找不到就拒绝回填
# （P107 去掉了写死的兜底日期常量：没依据的日期不写进账本）
ROOT = os.path.dirname(BASE)
STATUS_CANDIDATES = (
    os.path.join(ROOT, "总控", "状态.md"),
    os.path.join(BASE, "状态.md"),
)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# 环节编号形状（P123）：1–2 个大写字母做前缀 + 1–4 位数字做序号。
STAGE_ID_RE = re.compile(r"^([A-Z]{1,2})([0-9]{1,4})$")
RESERVATION_VERSION = 1
RESERVATION_STEPS = ("reserved", "queued", "order_written", "opening", "window_opened",
                     "registered", "sealed", "delivered", "done", "failed", "blocked")
RESERVATION_STATUSES = ("reserved", "queued", "order_written", "opening", "window_opened",
                        "registered", "sealed", "delivered", "done", "partial", "failed", "blocked")
RESERVATION_QUEUE_STATES = ("queued", "started", "skipped", "blocked", "failed", "done")
RESERVATION_STEP_STATUS = {
    "reserved": "reserved", "queued": "queued", "order_written": "order_written",
    "opening": "opening", "window_opened": "window_opened", "registered": "registered",
    "sealed": "sealed", "delivered": "delivered", "done": "done",
    "failed": "failed", "blocked": "blocked",
}
# 环节目录（P126）：目录名只在建环节时算一次，写进 环节[].目录；守卫与发单都照它。
# 名称里这些字符在 Windows 上当不了文件名，逐个换成 _，免得两个环节撞成一个目录。
STAGE_DIR_PARENT = "员工资料"
# P243：员工资料\ 的指令根标记，宿主据此把员工/探查窗的指令根固定到 员工资料\。
EMPLOYEE_ROOT_MARKER = (
    "员工规则指令根标记：本目录的 AGENTS.md 是员工与只读探查规则；"
    "宿主按此标记把 cwd 在本目录下的会话指令根固定在本目录。\n"
)
DIR_ILLEGAL_RE = re.compile(r'[\\/:*?"<>|]')
# P199：验收凭据三项字段与文本口径；决策引用只认精确的 决策:D<数字>。
EVIDENCE_FIELDS = ("发单", "回执", "验收判定")
EVIDENCE_DECISION_RE = re.compile(r"^决策:(D[0-9]+)$")
EVIDENCE_PATH_ILLEGAL_RE = re.compile(r'[\x00-\x1f\x7f<>:"|?*]')
EVIDENCE_RESERVED_RE = re.compile(
    r"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", re.IGNORECASE)
EVIDENCE_PATH_MAX = 1024
# P245：插件适配登记的字段与合法形状（与插件运行期 lib/switch/plugin-contract.js 同口径）。
ADAPTER_FIELDS = ("契约版本", "已适配插件版本", "适配时间", "最近适配单号")
ADAPTER_VERSION_RE = re.compile(r"^[0-9]+(?:\.[0-9]+)+(?:[-+][0-9A-Za-z.-]+)?$")
ADAPTER_ORDER_RE = re.compile(r"^P[0-9]{1,4}$")

# 契约 §三 枚举（八态：作废收「需求本身没了」的环节，是终态）
STATES = ("未发", "已发", "进行中", "待验收", "pass", "conditional", "reject",
          "作废")
DEBT_STATES = ("未清", "已清")
# P256：待处理新口径字段与枚举（旧条目只有 编号/内容/清偿批次/状态，保持可读）。
DEBT_TYPES = ("验证", "用户要求", "后续事项")
DEBT_REQUIRED_FIELDS = ("类型", "标题", "影响", "下一步")
DEBT_HELP = (
    "待处理新口径与同笔收销（P256；P304 收紧写入口）：\n"
    "  - 新条目字段：编号 / 关联目标（目标稳定内部 id，须是 目标树.json 里 source=confirmed、status=active 的目标）/\n"
    "    类型（只收 验证 / 用户要求 / 后续事项）/ 来源环节（可选，验收通过生成时自动写为该环节编号）/\n"
    "    标题 / 影响 / 下一步 / 细节（可选）/ 状态（未清/已清）/ 清偿原因 / 清偿结果（已清条目）。\n"
    "    标题、影响、下一步、类型、关联目标必填非空；不设字数上限。旧条目只有 编号/内容/清偿批次/状态 仍可读，\n"
    "    旧已清条目缺 清偿结果 仍可读（不迁移、不补写、不复活）；新写入不依赖 清偿批次；\n"
    "    同一目标下已有未清且标题（去首尾空白后）相同的条目时拒绝新增并给出已有编号。\n"
    "  - 身份（P304）：add-debt、clear-debt 与带 --新增待处理/--清偿待处理 的 set-state 仅本项目总控可用：\n"
    "    必须显式给 --by 且去空白后等于 账本.json 的 总控.sessionId；不读环境变量兜底，缺失/不匹配/无总控一律拒绝且零写盘。\n"
    "    不带这两个选项的 set-state（completion-gate / idle-auto-pending / acceptance-engine 等）行为不变。\n"
    "  - add-debt（独立入口，只用于非验收来源的后续事项）：\n"
    "      记账.py add-debt --by <总控sessionId> --编号 G# --目标 goal-… --类型 验证|用户要求|后续事项 --标题 … --影响 … --下一步 … [--细节 …] [--来源环节 P#]\n"
    "    写前校验编号唯一、目标正式且进行中、字段与重复标题；失败零改动。\n"
    "  - clear-debt（总控核对后手工核销，不限条目所属目标/来源环节）：\n"
    "      记账.py clear-debt --by <总控sessionId> --编号 G# --原因 \"…\" --结果 \"…\"\n"
    "    --原因 与 --结果 必填非空；结果是可核对结果/证据引用（路径、决策:D#、回执或具体核对结论，不要求是文件路径、不设长度上限）；\n"
    "    条目不存在或已是已清一律拒绝，零改动；核销原因写入条目「清偿原因」、结果写入「清偿结果」并记入流水。\n"
    "  - 验收通过与待处理同笔（set-state --to pass|conditional 的受控选项，必须显式 --by 总控sessionId）：\n"
    "      记账.py set-state --by <总控sessionId> --id P# --to pass --新增待处理 '<JSON数组>' --清偿待处理 '<JSON数组>'\n"
    "    新增项 [{编号?, 类型, 标题, 影响, 下一步, 细节?}]：关联目标自动取该环节唯一挂的目标、来源环节自动写该环节编号；\n"
    "      总控只给内容与类型，不接受显式 关联目标/来源环节；环节没有目标或挂了多个目标、目标不合法、字段/类型/重复标题不合法整笔拒绝。\n"
    "    清偿项 [{编号, 原因, 结果}]：原因与结果必填非空；核对条目存在且未清，且 关联目标=本环节在目标树里唯一挂的 confirmed+active 目标\n"
    "      或 来源环节=本环节编号（两者都不满足整笔拒绝）；核销写 清偿原因 与 清偿结果，写后回读校验，失败回滚。\n"
    "      历史留存若要清，走上面的 clear-debt（总控显式 --by + 原因 + 结果）。\n"
    "    新增与核销编号冲突、条目状态不符等任一不合法整笔拒绝；状态、待处理（及承接计划/任务终态要求）在同一 commit 落盘，\n"
    "    失败零副作用；不带这两个选项时旧行为不变。\n"
    "  - 存量改写入口（只本项目总控）：\n"
    "      记账.py rewrite-debt --by <总控sessionId> --编号 G# --目标 goal-… --类型 验证|用户要求|后续事项 --标题 … --影响 … --下一步 … [--细节 …]\n"
    "    逐条把旧未清条目补齐新字段，保留 编号、状态，原「内容」自动进入「细节」（与本次 --细节 以空行相连）；单条原子写、失败零改动。\n"
)

# 要求与口径（P159）的枚举与状态机：契约 §八。
# 强度三档从强到弱；已被取代 是终态，只能进不能出。
REQ_STATES = ("生效", "停用", "已被取代")
REQ_STRENGTHS = ("必须", "应当", "可以")
REQ_NEXT = {
    "生效": ("停用", "已被取代"),
    "停用": ("生效", "已被取代"),
    "已被取代": (),
}
# 写入 要求.json 的字段顺序；没填的字符串字段一律写空串。
REQ_FIELDS = ("id", "要求", "状态", "强度", "代价", "用在哪", "不适用", "范围",
              "到期", "来源", "被取代为", "取代了", "批次", "日期")
# P183：save-requirement 的校验上限与可选新字段（非空才写；空值删除字段）。
REQ_TEXT_MAX = 300
REQ_NOTE_MAX = 120
REQ_SAVE_OPTIONAL = ("补充说明", "关联目标")
# P186：要求三类适用范围与生命周期（04 方案）。
REQ_TYPES = ("全局", "目标", "任务")
# P210：要求的一等字段「短规则」「受众」口径（写入口强校验、帮助与列表共用）。P218/R32：上限 40 码点。
REQ_SHORT_RULE_MAX = 40
REQ_AUDIENCES = ("总控", "员工", "商讨窗")
# P297：关键授权字段协议（P281 §5.1/§5.4）。
# 关键授权：布尔（缺省 false，不显式给不写字段）；守卫动作：受控枚举数组（去重保序，缺省 []）。
REQ_GUARD_ACTIONS = ("dispatch", "handoff", "requirement-write", "release", "rule-write")
REQ_GUARD_BOOL_TRUE = ("true", "1", "是", "yes")
REQ_GUARD_BOOL_FALSE = ("false", "0", "否", "no")
REQ_GUARD_REASON_LABELS = {
    "missing-short": "缺短规则",
    "short-empty": "短规则空白",
    "short-over-40": "短规则超过 40 字",
    "audience-missing": "缺受众",
    "audience-invalid": "受众非法",
    "scope-invalid": "范围非法",
    "duplicate-conflict": "同编号内容冲突",
    "scope-unconfirmed": "范围未确认",
    "legacy-global": "旧条缺适用类型按全局读",
}
REQ_GUARD_BLOCKING_REASONS = (
    "missing-short", "short-empty", "short-over-40",
    "audience-missing", "audience-invalid", "scope-invalid", "duplicate-conflict",
)
REQ_SCOPE_DEFINITIONS = (
    "分类定义：\n"
    "  全局 = 换做本项目任何其他任务也要照做，不挂具体目标/环节；\n"
    "  目标 = 只在挂靠目标及其下属工作生效，目标完成/放弃即失效；\n"
    "  任务 = 只在挂靠环节生效，环节通过/作废即失效；\n"
    "  长期有效不等于全局；拿不准问用户或先不写。\n"
    "  适用类型必填，只能显式选择 全局 / 目标 / 任务，不能默认全局。"
)
REQ_SHORT_AUDIENCE_HELP = (
    "短规则与受众（P210 一等字段）：\n"
    "  短规则：去首尾空白后非空，按 Unicode 码点计 ≤%d 字（中文、标点、代理对都算 1 字），\n"
    "    是每轮注入的唯一文本；原文「要求」全文、代价、范围等原文保留只读，不改写。\n"
    "  受众：只能是 总控 / 员工 / 商讨窗，可多选、至少一个；可重复给 --受众 值，\n"
    "    或给一个 JSON 字符串数组（如 [\"总控\",\"员工\"]），重复去重保序；空数组、未知值、\n"
    "    非数组/非字符串一律拒绝。\n"
    "  字数预览：成功回执写「短规则 N/%d 字：<短规则>　受众=<总控、员工…>」。\n"
) % (REQ_SHORT_RULE_MAX, REQ_SHORT_RULE_MAX)
REQ_WRITE_EPILOG = REQ_SHORT_AUDIENCE_HELP + "\n" + REQ_SCOPE_DEFINITIONS
REQ_STOP_AUTO = "关联对象结束"
REQ_STOP_MANUAL = "手工停用"
GOAL_ACTIONS = ("创建", "调整", "放弃", "完成", "拆解", "顶层候选", "确认候选", "拆解配置")
GOAL_STATUSES = ("active", "achieved", "abandoned", "adjusted")
GOAL_TERMINAL = ("achieved", "abandoned", "adjusted")
GOAL_STATUS_TEXT = {"active": "进行中", "achieved": "已达成", "abandoned": "已放弃",
                    "adjusted": "已调整"}
# P191：目标稳定内部 id 的形状（goal-event 生成的 goal-<12位十六进制>，撞号时带 -序号）。
# 显示编号 G1/G5.4 与 legacyId 不是稳定内部 id，不能用来挂环节。
GOAL_ID_RE = re.compile(r"^goal-[0-9a-f]{12}(?:-[0-9]+)?$")
GOAL_SOURCES = ("总控", "用户")
# P255：节点来源（用户 / 总控拆解）与拆解层数上限。
GOAL_ORIGIN_USER = "用户"
GOAL_ORIGIN_DECOMPOSED = "总控拆解"
GOAL_DEPTH_FIELD = "拆解层数上限"
GOAL_DEPTH_DEFAULT = 2
GOAL_DEPTH_MIN = 1
GOAL_DEPTH_MAX = 3
GOAL_HELP = (
    "目标必挂与总控拆解（P255）：\n"
    "  - attach / add-stage / link-stages 与派活工具 dispatch kind:\"new\"、dispatch_stage 一律必须挂目标稳定内部 id\n"
    "    （goal-<12位十六进制>，可带 -序号）：目标须存在、source=confirmed（正式确认；候选不算）、status=active（进行中）。\n"
    "  - 最具体（默认告警、可选严格）：目标下已有进行中的子目标时默认仍放行并打警告；显式 --要求最具体\n"
    "    （dispatch/dispatch_stage 的 requireMostSpecific=true）才严格拒绝；建议优先挂最具体子目标。\n"
    "  - 同一环节只能属于一个目标；attach/add-stage/dispatch 挂到第二个目标一律拒绝、零副作用。link-stages 精确设置某目标\n"
    "    stageIds，同样只收进行中且最具体的目标；同一环节已在别的目标下时拒绝。\n"
    "  - 总控拆解只在建环节同笔发生：attach/add-stage --新子目标 <标题> --新子目标验收口径 <口径> --新子目标依据 <依据>\n"
    "    （dispatch/dispatch_stage 的 newChildGoal {title, acceptance, basis}）在同一原子提交里建子目标并把新环节挂到它下面；\n"
    "    单独拆解（goal-event --动作 拆解）被拒。父目标须进行中；从用户目标起向下最多拆解 %d 层（用户目标→子目标→孙目标），\n"
    "    默认 %d、可配置 1–3（目标树.json 顶层 拆解层数上限；查看/修改用 goal-event --动作 拆解配置 [--层数 N]）。\n"
    "  - 顶层候选：goal-event --动作 顶层候选 建候选（source=candidate，不生效：不算进行中、不能挂环节/派任务、不进进行中目标与\n"
    "    完成提醒）；用户明确确认（--原话 --出处）用 goal-event --动作 确认候选 转正式用户目标。\n"
    "  - 权限：创建正式顶层目标、调整/放弃用户目标、改验收口径只认用户明确指示（--原话 --出处）；总控可调整/放弃/完成自己拆解的\n"
    "    子目标（记 --依据，不动父目标）。用户目标登记完成前其下不得有进行中子目标，否则拒绝完成。\n"
) % (GOAL_DEPTH_MAX, GOAL_DEPTH_DEFAULT)
TASK_TERMINAL = ("pass", "作废")
# P291：派生刷新事务化（方案 #02）。commit 只登记脏任务；最外层命令成功后由
# ensure_derived 统一刷新：同一输入摘要（sha256 stamp）成功过就跳过，失败写
# 派生待刷新.json，后续命令/重试只补未成功项。规则模板不进普通记账自动刷新。
DERIVED_JOB_SCRIPTS = {"简报": "简报生成.py", "交接包": "交接包生成.py",
                       "摘要索引": "摘要索引生成.py", "规则模板": "生成规则模板.py"}
DERIVED_AUTO_JOBS = ("简报", "交接包", "摘要索引")
DERIVED_REQUIRED_JOBS = ("简报", "交接包")
DERIVED_OPTIONAL_JOBS = ("摘要索引",)
DERIVED_EXPLICIT_JOBS = ("规则模板",)
DERIVED_DEPS = {
    "账本.json": ("简报", "交接包", "摘要索引"),
    "挂账.json": ("简报", "交接包", "摘要索引"),
    "决策.json": ("简报", "交接包", "摘要索引"),
    "要求.json": ("交接包", "摘要索引"),
    "目标树.json": ("简报", "交接包"),
    "计划.json": (),
    "进度检查点.jsonl": ("交接包",),
    "AGENTS.md": ("规则模板",),
    "员工资料/AGENTS.md": ("规则模板",),
}
DERIVED_JOB_INPUTS = {
    "简报": ("账本.json", "挂账.json", "决策.json", "目标树.json"),
    "交接包": ("账本.json", "挂账.json", "决策.json", "要求.json", "目标树.json", "进度检查点.jsonl"),
    "摘要索引": ("账本.json", "挂账.json", "决策.json", "要求.json"),
    "规则模板": ("../AGENTS.md", "../员工资料/AGENTS.md"),
}
P_DERIVED_PENDING = os.path.join(BASE, "派生待刷新.json")
P_DERIVED_STATE = os.path.join(BASE, "派生状态.json")
_DIRTY_JOBS = set()
_ATTEMPTED_JOBS = set()
_SUPPRESS_JOBS = set()
_DEFER_DERIVED = False

# P225：计划账本（计划.json）的固定字段、枚举与帮助。字段顺序就是写入顺序。
PLAN_FIELDS = ("编号", "动作", "状态", "来源要求", "来源目标", "承接环节", "等",
               "创建时间", "更新时间", "更新操作者", "历史")
PLAN_STATES = ("待办", "已排单", "完成", "放弃")
PLAN_HISTORY_ACTIONS = ("建立", "排单", "完成", "放弃")
PLAN_ACTION_MAX = 80
PLAN_ID_RE = re.compile(r"^N([1-9][0-9]*)$")
PLAN_REQ_REF_RE = re.compile(r"^R[1-9][0-9]*$")
PLAN_HELP = (
    "计划账本（P225/P306，历史兼容）：账本\\计划.json 是顶层数组，数组顺序＝显示/执行顺序，只由 记账.py 写。\n"
    "  P12 起直接维护：plan-add --动作 <一句话> [--来源要求 R#] [--来源目标 goal-…]\n"
    "    新建 待办 计划（缺 计划.json 时创建；编号=现有最大 N 数字+1，已放弃/完成也计数不复用；写满 11 字段）；\n"
    "    plan-remove --编号 N# 把 待办/已排单 计划置 放弃（移出待办视图，保留承接环节、等清空、历史追加 放弃；\n"
    "    已是 放弃/完成 或不存在 → 拒绝、退出码 2、零副作用）；两者写后回读校验、备份、失败回滚。\n"
    "  P306 起停新增：add-requirement 的 --计划步骤 不再创建计划，传入即拒绝（退出码 2、零副作用）；\n"
    "    历史 计划.json 仍可读取、承接、完成与放弃，不自动删除、改写或清空。\n"
    "  字段（每条固定 11 项）：编号 N1 起只增不复用 / 动作（去首尾空白后 1–80 个 Unicode 码点）/\n"
    "    状态 待办|已排单|完成|放弃 / 来源要求 R# 或空串 / 来源目标 goal-… 或空串 /\n"
    "    承接环节 P# 或空串 / 等（如 回执，可空）/ 创建时间、更新时间（带时区 ISO）/\n"
    "    更新操作者（本次有效 --by）/ 历史（按发生顺序，每项 {时间,动作,操作者,…}）。\n"
    "  状态机：待办 → 已排单 → 完成；待办 / 已排单 → 放弃。完成、放弃为终态；\n"
    "    排单写 承接环节=<环节>、等=回执；完成、放弃保留承接环节，等清空；历史动作只有 建立/排单/完成/放弃。\n"
    "  历史计划仍可用的操作（现有命令的可选参数，与主操作同锁、同次校验、同一次原子提交；任一部分不合法整单拒绝）：\n"
    "    attach ... --计划 N1    /    add-stage ... --计划 N1\n"
    "        登记环节时承接 待办 计划 → 已排单 P#、等回执，历史追加 排单；同 id、同窗口、同 N# 重放幂等不重复历史。\n"
    "    set-state --id P225 --to pass\n"
    "        迁移成功后同次把该环节承接的 已排单 计划置 完成；其它 --to 值与 reject 子命令不完成任务计划。\n"
    "    add-decision ... --放弃计划 N1\n"
    "        记决策的同时把 待办/已排单 计划置 放弃；不存在或已完成/已放弃 → 整单拒绝，决策不写。\n"
    "  一条环节最多承接一条计划；计划不存在/非待办/已排给别的环节 → 仅打警告并继续登记（P9 起不阻断）。\n"
    "  P306 旧入口（add-requirement --计划步骤 已停用，不新建）：计划.json 已存在时照常读取与全量校验（坏文件拒绝、退出码 4、零写入）；不再新建 计划.json。\n"
    "  P12 新入口 plan-add / plan-remove 直接维护计划账本，plan-add 在缺失时创建 计划.json。\n"
    "  不带计划参数的命令不读写 计划.json，输出/事件/备份与旧版一致。\n"
    "  备份：计划.json 与其它账本数据共用 账本\\备份\\ 与最近 30 份轮转；历史以 计划.json 的 历史 为权威。"
)

# 契约 §四 状态机：只有这张表里的边能走。
# 除 pass 与 作废 自己，任何状态都能一步到 作废；pass、作废 都是终态。
NEXT = {
    "未发": ("已发", "作废"),
    "已发": ("进行中", "待验收", "作废"),
    "进行中": ("待验收", "作废"),
    "待验收": ("pass", "conditional", "reject", "作废"),
    "conditional": ("pass", "作废"),
    "reject": ("已发", "作废"),
    "pass": (),
    "作废": (),
}


# ---------- 基础 ----------

class LedgerError(Exception):
    """一行能看懂的账本错误；main 统一捕获后打印，退出码 4。"""


def now():
    """契约 §六：2026-12-03T17:05:00+08:00，不用 Z，不用时间戳。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def today_date():
    """决策日期只到天：2026-12-03，不带时分秒。"""
    return datetime.now().astimezone().strftime("%Y-%m-%d")


def check_date(s):
    if not DATE_RE.match(str(s or "")):
        return False
    try:
        datetime.strptime(s, "%Y-%m-%d")
    except ValueError:
        return False
    return True


def one_line(text):
    return " ".join(str(text).split())


def read_json(path, default):
    if not os.path.exists(path):
        return default
    name = os.path.basename(path)
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            return json.load(f)
    except json.JSONDecodeError as e:
        raise LedgerError("读 %s 失败：不是合法 JSON（第 %d 行：%s）"
                          % (name, e.lineno, e.msg))
    except OSError as e:
        raise LedgerError("读 %s 失败：%s" % (name, one_line(e)))


def read_bytes(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None


def dump_temp(path, data):
    """把 data 写成 path 同目录下名字唯一的临时文件，返回其路径。

    data 是 dict/list 就按账本格式（2 空格缩进、UTF-8、末尾一个换行）序列化；
    是 str 就原样写入（init-project 改登记表、复制 记账.py 用），不补换行、
    不改缩进 —— 旧字节原封不动是「只插入」的前提。
    """
    folder = os.path.dirname(path) or "."
    fd, tmp = tempfile.mkstemp(
        prefix="." + os.path.basename(path) + ".", suffix=".tmp", dir=folder)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            if isinstance(data, str):
                f.write(data)
            else:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write("\n")
            f.flush()
            os.fsync(f.fileno())
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return tmp


def restore(path, raw):
    """把 path 按 raw 原字节写回；raw 为 None 表示调用前没有这个文件。"""
    if raw is None:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        return
    folder = os.path.dirname(path) or "."
    fd, tmp = tempfile.mkstemp(
        prefix="." + os.path.basename(path) + ".", suffix=".rollback", dir=folder)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def commit(changes, backup=True, verify=None):
    """把 [(path, data), ...] 一次写盘：全部成功，或全部回到调用前。

    写之前先按 backup 决定要不要给账本三件套留底（P137）：留底失败直接放弃这次写入，
    一个字节都不动。写成功后把新内容再留一份档（snapshot_after_write），备份目录的最新
    一份因此永远是「刚写完的账本」。回滚接 BaseException（P107）：Ctrl-C、宿主杀进程、SystemExit 都先按 originals
    把已经 replace 的文件还原，再把原异常原样抛出；OSError 仍翻成一行能看懂的
    LedgerError。verify（P225，可选）：全部临时文件 replace 之后、写后留档之前调用的
    回读核对回调；它抛异常同样按 originals 回滚所有已替换文件并原样抛出。旧调用不传，
    行为逐字不变。
    """
    if not changes:
        return
    if backup:
        backup_before_write(changes)
    try:
        originals = [(path, read_bytes(path)) for path, _ in changes]
    except OSError as e:
        raise LedgerError("读原始文件失败：%s；账本未动" % one_line(e))
    prepared = []
    done = []
    try:
        for path, data in changes:
            prepared.append((path, dump_temp(path, data)))
        for path, tmp in prepared:
            os.replace(tmp, path)
            done.append(path)
        if verify is not None:
            verify()
    except BaseException as e:
        if len(done) < len(prepared):
            failed = prepared[len(done)][0]
        elif done:
            failed = done[-1]
        else:
            # 第一条就没落成临时文件：done 与 prepared 都是空的，退回第一条的名字
            failed = [path for path, _ in changes][0]
        rollback_failed = []
        for path, raw in originals:
            if path not in done:
                continue
            try:
                restore(path, raw)
            except OSError as e2:
                rollback_failed.append("%s（%s）"
                                       % (os.path.basename(path), one_line(e2)))
        if not isinstance(e, OSError):
            # 不是写盘失败（Ctrl-C / SystemExit / 其它）：回滚完原样抛出，
            # 不能改成退出码 4 —— 调用方要知道这次是被打断的
            if rollback_failed:
                sys.stderr.write(
                    "错误：写 %s 时被中断：%s；回滚 %s 也失败，需要人工核对\n"
                    % (os.path.basename(failed), one_line(e),
                       "、".join(rollback_failed)))
            raise
        if rollback_failed:
            raise LedgerError(
                "写 %s 失败：%s；回滚 %s 也失败，需要人工核对"
                % (os.path.basename(failed), one_line(e),
                   "、".join(rollback_failed)))
        raise LedgerError("写 %s 失败：%s；本次改动已全部回滚，账本未变"
                          % (os.path.basename(failed), one_line(e)))
    finally:
        for _, tmp in prepared:
            try:
                os.unlink(tmp)
            except OSError:
                pass
    # 走到这里说明整笔改动都落盘了（上面任一失败都会抛出）：再留一份写完后的档
    if backup:
        snapshot_after_write(changes)
    # P291：commit 只登记脏任务；真正刷新由最外层命令成功后统一调用 ensure_derived。
    mark_dirty(changes)


def write_json(path, data, backup=True):
    commit([(path, data)], backup)


# ---------- P291：派生刷新事务化（脏集 / 摘要 stamp / 持久待刷新） ----------

def mark_dirty(changes):
    """commit 成功后只登记脏派生任务，不立即跑生成器。"""
    try:
        for path, _ in changes:
            if os.path.dirname(os.path.abspath(path)) != BASE:
                continue
            base = os.path.basename(path)
            for label in DERIVED_DEPS.get(base, ()):
                if label in DERIVED_AUTO_JOBS:
                    _DIRTY_JOBS.add(label)
    except Exception:
        pass


def reset_derived_transaction():
    """每条最外层命令开始时清空进程内脏集/抑制集。"""
    global _DEFER_DERIVED
    _DIRTY_JOBS.clear()
    _ATTEMPTED_JOBS.clear()
    _SUPPRESS_JOBS.clear()
    _DEFER_DERIVED = False


def load_pending_items():
    """读 派生待刷新.json 的项列表；缺失/损坏按空表（只读）。"""
    try:
        with open(P_DERIVED_PENDING, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return []
    rows = data.get("项") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return []
    out = []
    for row in rows:
        if isinstance(row, dict) and row.get("label") in DERIVED_JOB_SCRIPTS:
            out.append(dict(row))
    return out


def save_pending_items(items):
    order = list(DERIVED_JOB_SCRIPTS.keys())
    rows = sorted([dict(item) for item in items
                   if item.get("label") in DERIVED_JOB_SCRIPTS],
                  key=lambda item: order.index(item["label"]))
    commit([(P_DERIVED_PENDING, {"version": 1, "at": now(), "项": rows})], backup=False)


def load_state_map():
    """读 派生状态.json 的任务 stamp 表；缺失/损坏按空表（只读）。"""
    try:
        with open(P_DERIVED_STATE, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    tasks = data.get("任务") if isinstance(data, dict) else None
    return dict(tasks) if isinstance(tasks, dict) else {}


def save_state_map(tasks):
    commit([(P_DERIVED_STATE, {"version": 1, "任务": tasks})], backup=False)


def job_digest(label):
    """一项派生任务的输入摘要：输入文件相对路径 + 字节 sha256。"""
    digest = hashlib.sha256()
    for rel in DERIVED_JOB_INPUTS.get(label, ()):
        path = os.path.normpath(os.path.join(BASE, rel))
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        data = read_bytes(path)
        if data is None:
            digest.update(b"<missing>")
        else:
            digest.update(hashlib.sha256(data).hexdigest().encode("ascii"))
    return digest.hexdigest()


def _pending_entry(items, label, reason, error, lazy=False, bump=False):
    """在 pending 列表里更新/追加一项，返回该项。"""
    at = now()
    for item in items:
        if item.get("label") == label:
            item["reason"] = reason
            item["error"] = error
            item["lastAt"] = at
            if lazy:
                item["lazy"] = True
            if bump:
                item["attempts"] = int(item.get("attempts") or 0) + 1
            item.setdefault("firstAt", at)
            item.setdefault("script", DERIVED_JOB_SCRIPTS[label])
            return item
    entry = {"label": label, "script": DERIVED_JOB_SCRIPTS[label],
             "reason": reason, "error": error, "attempts": 1 if bump else 0,
             "firstAt": at, "lastAt": at}
    if lazy:
        entry["lazy"] = True
    items.append(entry)
    return entry


def record_lazy_pending(labels=("交接包",)):
    """进度检查点只标懒脏：记入 派生待刷新.json，不立即跑生成器。"""
    items = load_pending_items()
    changed = False
    for label in labels:
        if label not in DERIVED_JOB_SCRIPTS:
            continue
        if not any(item.get("label") == label for item in items):
            _pending_entry(items, label, "checkpoint_lazy",
                           "进度检查点已更新，%s待刷新（交接前或显式 refresh-derived 时跑）" % label,
                           lazy=True, bump=False)
            changed = True
    if changed:
        save_pending_items(items)
    return changed


def _run_derived_script(label):
    """跑一个生成器，返回 (ok, reason, detail)；不抛异常。"""
    script = DERIVED_JOB_SCRIPTS[label]
    path = os.path.join(BASE, script)
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [sys.executable, path]
    if label == "交接包":
        # G217：显式把本工程根与输出路径交给它，不按登记表默认工程解析。
        cmd.extend(["--root", ROOT, "--out", os.path.join(BASE, "交接包.md")])
    try:
        ran = subprocess.run(cmd, cwd=os.path.dirname(BASE), env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
    except subprocess.TimeoutExpired:
        return False, "timeout", "%s 跑了 120 秒还没结束" % script
    except Exception as e:
        return False, "exception", one_line(e)[:200]
    if ran.returncode == 0:
        return True, "ok", ""
    text = (ran.stderr or ran.stdout or b"").decode("utf-8", "replace")
    return False, "exit_%d" % ran.returncode, (one_line(text)[:200] or "退出码 %d" % ran.returncode)


def _parse_only(only):
    wanted = []
    for value in only or []:
        for part in str(value or "").replace("，", ",").split(","):
            name = part.strip()
            if name == "":
                continue
            if name not in DERIVED_JOB_SCRIPTS:
                for label, script in DERIVED_JOB_SCRIPTS.items():
                    if name == script:
                        name = label
                        break
            if name not in wanted:
                wanted.append(name)
    return wanted


def ensure_derived(only=None, force=False, reason="", check=False, explicit=False):
    """P291 唯一刷新执行器：每个任务按输入摘要最多成功跑一次，失败写待刷新。

    返回 {ok, refreshed, skipped, pending, missing, errors}；check=True 只读报告，
    不写状态/待刷新、不跑生成器、不建锁。
    """
    labels = list(DERIVED_JOB_SCRIPTS.keys())
    errors = {}
    wanted = _parse_only(only) if only is not None else None
    if wanted is not None:
        invalid = [name for name in wanted if name not in DERIVED_JOB_SCRIPTS]
        if invalid:
            return {"ok": False, "refreshed": [], "skipped": [], "pending": [],
                    "missing": [], "errors": {"参数": "未知派生任务：%s（只能是 %s）"
                                              % ("、".join(invalid), "、".join(labels))}}

    pending_items = load_pending_items()
    state = load_state_map()
    pending_by_label = dict((item.get("label"), item) for item in pending_items)

    if wanted is not None:
        candidate = list(wanted)
        explicit = True
    elif explicit:
        cand = set(DERIVED_AUTO_JOBS)
        for item in pending_items:
            cand.add(item.get("label"))
        candidate = [label for label in labels if label in cand]
    else:
        cand = set(_DIRTY_JOBS)
        for item in pending_items:
            label = item.get("label")
            if label not in DERIVED_JOB_SCRIPTS:
                continue
            if item.get("lazy") and label not in _DIRTY_JOBS:
                continue
            cand.add(label)
        candidate = [label for label in labels if label in cand]
    candidate = [label for label in candidate if label not in _SUPPRESS_JOBS]

    # --defer-derived：JS 多命令流程的中间步骤只记待刷新，末尾统一 refresh-derived。
    if _DEFER_DERIVED and not check and wanted is None:
        changed = False
        for label in candidate:
            if not any(item.get("label") == label for item in pending_items):
                _pending_entry(pending_items, label, "deferred", "", lazy=False, bump=False)
                changed = True
        if changed:
            save_pending_items(pending_items)
        return {"ok": True, "refreshed": [], "skipped": [], "pending": [],
                "missing": [], "errors": {}, "deferred": candidate}

    refreshed, skipped, pending, missing = [], [], [], []
    pending_changed = False
    state_changed = False

    for label in candidate:
        script = DERIVED_JOB_SCRIPTS[label]
        script_path = os.path.join(BASE, script)
        in_pending = label in pending_by_label
        if not os.path.exists(script_path):
            missing.append(label)
            if label in DERIVED_REQUIRED_JOBS:
                pending.append(label)
                errors[label] = "找不到 %s" % script
                if not check:
                    _pending_entry(pending_items, label, "required_missing",
                                   errors[label], bump=True)
                    pending_by_label[label] = next(i for i in pending_items
                                                   if i.get("label") == label)
                    pending_changed = True
            else:
                skipped.append(label)
            continue
        digest = job_digest(label)
        state_entry = state.get(label) if isinstance(state.get(label), dict) else {}
        state_digest = state_entry.get("inputDigest")
        needs = bool(force or in_pending or state_digest != digest)
        if in_pending and not force and state_digest == digest:
            needs = False
            if not check:
                pending_items = [i for i in pending_items if i.get("label") != label]
                pending_by_label.pop(label, None)
                pending_changed = True
        if check:
            if needs:
                pending.append(label)
            else:
                skipped.append(label)
            continue
        if not needs:
            skipped.append(label)
            continue
        if label in _ATTEMPTED_JOBS:
            if in_pending:
                pending.append(label)
                errors[label] = (pending_by_label.get(label) or {}).get("error") or "派生待刷新"
            continue
        _ATTEMPTED_JOBS.add(label)
        ok, why, detail = _run_derived_script(label)
        if ok:
            refreshed.append(label)
            state[label] = {"inputDigest": digest, "at": now(), "ok": True,
                            "script": script}
            state_changed = True
            if in_pending:
                pending_items = [i for i in pending_items if i.get("label") != label]
                pending_by_label.pop(label, None)
                pending_changed = True
        else:
            pending.append(label)
            errors[label] = detail
            _pending_entry(pending_items, label, why, detail, bump=True)
            pending_by_label[label] = next(i for i in pending_items
                                           if i.get("label") == label)
            pending_changed = True

    if not check:
        if pending_changed:
            save_pending_items(pending_items)
        if state_changed:
            save_state_map(state)
    return {"ok": len(pending) == 0, "refreshed": refreshed, "skipped": skipped,
            "pending": pending, "missing": missing, "errors": errors}


def refresh_derived():
    """旧入口兼容包装：按脏集/待刷新调 ensure_derived（失败只报不抛）。"""
    return ensure_derived(reason="refresh_derived")


# ---------- 写前留底（P137） ----------

def want_backup(args):
    """这次写要不要留底：--no-backup 关掉，缺省开。"""
    return not bool(getattr(args, "no_backup", False))


def backup_path_of(path, stamp, seq):
    """备份文件名：<文件名>-<YYYYMMDD-HHMMSS>.json；同一秒第 N 份加 -N。"""
    stem, ext = os.path.splitext(os.path.basename(path))
    if seq <= 1:
        return os.path.join(BACKUP_DIR, "%s-%s%s" % (stem, stamp, ext))
    return os.path.join(BACKUP_DIR, "%s-%s-%d%s" % (stem, stamp, seq, ext))


def backup_file(path):
    """把 path 的当时字节复制到 账本\\备份\\，返回备份路径（源文件不存在返回 None）。

    按「写前留底」的口径取复制那一刻的内容；同一秒再来一份就换下一个序号，
    不覆盖前一份。复制失败抛 OSError，由 backup_before_write 翻成拒绝写入。
    """
    if not os.path.exists(path):
        return None
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
    seq = 1
    target = backup_path_of(path, stamp, seq)
    while os.path.exists(target):
        seq += 1
        target = backup_path_of(path, stamp, seq)
    shutil.copyfile(path, target)
    return target


def backup_key(name):
    """备份文件名 → 排序键 (时间, 序号)；名字不认识的排最前（最先被删）。"""
    match = BACKUP_NAME_RE.match(name)
    if match is None:
        return ("00000000-000000", 0)
    return (match.group("stamp"), int(match.group("seq") or 1))


def prune_backups():
    """只留最近 BACKUP_KEEP 份：按文件名里的时间排序，老的先删。

    删不掉就跳过（不挡写）：备份目录清不动不该让账本写不进去。
    """
    try:
        names = [n for n in os.listdir(BACKUP_DIR) if n.lower().endswith(".json")]
    except OSError:
        return
    if len(names) <= BACKUP_KEEP:
        return
    names.sort(key=backup_key)
    for name in names[:len(names) - BACKUP_KEEP]:
        try:
            os.unlink(os.path.join(BACKUP_DIR, name))
        except OSError:
            pass


def backup_before_write(changes):
    """写前留底：三件套里凡是要写的，先复制一份，再把整个备份目录裁到 30 份。

    备份失败抛 LedgerError（数据安全优先）：这次写入直接放弃，账本一个字节不动。
    新建文件（还不存在）没有可留的底，跳过。
    """
    if not changes:
        return
    try:
        for path, _ in changes:
            if os.path.basename(path) in PROTECTED_NAMES:
                backup_file(path)
        prune_backups()
    except OSError as e:
        raise LedgerError("留底失败：%s；这次写入已放弃，账本未动" % one_line(e))


def snapshot_after_write(changes):
    """写成功后把新内容再复制一份到 备份\\，命名规则与写前那份一样。

    这样备份目录里最新的一份正好是「刚写完的账本」：坏掉了照它恢复就是最近一次
    成功写入的状态，复盘也拿得到终版。这一步失败只在 stderr 报警告——账本已经写好，
    不能因为多留的一档没落成再把主操作判失败。
    """
    try:
        for path, _ in changes:
            if os.path.basename(path) in PROTECTED_NAMES:
                backup_file(path)
        prune_backups()
    except OSError as e:
        try:
            sys.stderr.write("警告：写后留档失败：%s\n" % one_line(e))
        except Exception:
            pass


# ---------- 环节流水（P137） ----------

def event_by(args):
    """事件里的「谁改的」：--by → 环境变量 DSH_SESSION_ID → -。"""
    value = one_line(getattr(args, "by", None) or "")
    if value:
        return value
    return one_line(os.environ.get("DSH_SESSION_ID") or "") or "-"


def append_event(event):
    """往 环节事件.jsonl 追加一行；失败只在 stderr 报警告，主操作照常成功。"""
    try:
        with open(P_EVENT, "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(event, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())
    except Exception as e:  # 流水写坏了不能连累账本（P137）
        try:
            sys.stderr.write("警告：写环节流水失败（%s）：%s\n"
                             % (os.path.basename(P_EVENT), one_line(e)))
        except Exception:
            pass


def record_event(args, kind, sid, from_state="", to_state="", round_no=0, note=""):
    """拼一行事件并追加：kind 分 stage / decision / debt，from/to 可空。"""
    append_event({
        "at": now(),
        "kind": kind,
        "id": str(sid or "-"),
        "from": str(from_state or ""),
        "to": str(to_state or ""),
        "by": event_by(args),
        "round": int(round_no or 0),
        "note": one_line(note or "")[:200],
    })


def pid_alive(pid):
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        ctypes.windll.kernel32.CloseHandle(handle)
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


class FileLock(object):
    """跨进程写锁：O_CREAT|O_EXCL 建锁；有限等待；清异常退出留下的旧锁。"""

    def __init__(self, path=LOCK_PATH, wait=LOCK_WAIT, stale=LOCK_STALE):
        self.path = path
        self.wait = wait
        self.stale = stale
        self.held = False

    def __enter__(self):
        deadline = time.monotonic() + self.wait
        while True:
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
            except FileExistsError:
                self.drop_stale()
                if time.monotonic() >= deadline:
                    raise LedgerError(
                        "账本正被另一个进程写（锁 %s），已等 %.0f 秒；稍后重试"
                        % (os.path.basename(self.path), self.wait))
                time.sleep(LOCK_POLL)
                continue
            except OSError as e:
                raise LedgerError("建账本锁失败（%s）：%s"
                                  % (os.path.basename(self.path), one_line(e)))
            try:
                os.write(fd, ("%d %s\n" % (os.getpid(), now())).encode("utf-8"))
            finally:
                os.close(fd)
            self.held = True
            return self

    def drop_stale(self):
        try:
            age = time.time() - os.path.getmtime(self.path)
        except OSError:
            return
        if age < self.stale:
            return
        pid = 0
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                pid = int((f.read().split() or ["0"])[0])
        except (OSError, ValueError, IndexError):
            pid = 0
        if pid and pid_alive(pid):
            return
        try:
            os.unlink(self.path)
        except OSError:
            pass

    def __exit__(self, exc_type, exc, tb):
        if self.held:
            try:
                os.unlink(self.path)
            except OSError:
                pass
            self.held = False
        return False


def project_name():
    """工程名回落：脚本所在账本目录的上一级目录名；不写死任何工程名。"""
    return os.path.basename(ROOT.rstrip("\\/")) or "工程"


def new_ledger():
    return {
        "工程": project_name(),
        "批次": "B1",
        "部分": [],
        "环节": [],
        "总控": {"sessionId": None, "接手轮次": 1},
    }


def new_project_ledger(name):
    """init-project 建的新账本：一个部分 P0[流程搭建]，没有环节，总控待认领。"""
    return {
        "工程": name,
        "批次": "B1",
        "部分": [{"id": "P0", "名称": "流程搭建", "负责人": None}],
        "环节": [],
        "总控": {"sessionId": None, "接手轮次": 1},
    }


def new_project_switch():
    """和本工程 账本\\指挥开关.json 同结构：默认关、会话空表、继承空表。"""
    return {"默认": False, "会话": {}, "继承": [], "note": "输入框开关改这里"}


def registry_path():
    return os.environ.get("DSH_PROJECT_REGISTRY") or DEFAULT_REGISTRY


def same_path(a, b):
    if not a or not b:
        return False
    return (os.path.normcase(os.path.normpath(str(a)))
            == os.path.normcase(os.path.normpath(str(b))))


def is_under(path, root):
    """path 是否落在 root 内（逐段比较、忽略大小写）；跨盘或取不到共同段就 False。"""
    try:
        p = os.path.normcase(os.path.abspath(path))
        r = os.path.normcase(os.path.abspath(root))
        return os.path.commonpath([p, r]) == r
    except ValueError:
        return False


def registry_lock_path(reg_file):
    """登记表那把锁：与登记表同目录，名字固定 —— 所有进程锁的是同一个文件。"""
    return os.path.join(os.path.dirname(reg_file) or ".", ".登记表.lock")


def read_text_file(path):
    """按原样读文本，返回 (文字, 是否带 BOM)；文件不存在返回 (None, False)。"""
    try:
        with open(path, "rb") as f:
            raw = f.read()
    except FileNotFoundError:
        return None, False
    except OSError as e:
        raise LedgerError("读 %s 失败：%s" % (os.path.basename(path), one_line(e)))
    bom = raw.startswith(b"\xef\xbb\xbf")
    try:
        return raw.decode("utf-8-sig"), bom
    except UnicodeDecodeError as e:
        raise LedgerError("读 %s 失败：不是 UTF-8（%s）"
                          % (os.path.basename(path), one_line(e)))


def match_bracket(text, start):
    """text[start] 是 '['，返回与它配对的 ']' 下标；跳过字符串里的括号和转义。"""
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                return i
    raise LedgerError("登记表里 项目 数组没闭合")


def line_indent(text, pos):
    """pos 所在行、行首到 pos 之间全是空白就返回这段空白，否则返回空串。"""
    head = text[text.rfind("\n", 0, pos) + 1:pos]
    return head if head.strip() == "" else ""


def find_array(text, key, expected):
    """找 key 的数组（左右括号下标）；用解析结果核对，避开同名字符串。"""
    for m in re.finditer('"' + re.escape(key) + '"\\s*:\\s*\\[', text):
        start = m.end() - 1
        end = match_bracket(text, start)
        try:
            parsed = json.loads(text[start:end + 1])
        except ValueError:
            continue
        if parsed == expected:
            return start, end
    raise LedgerError("登记表结构不对：找不到与读数一致的 %s 数组" % key)


def append_entry_text(text, key, items, entry):
    """把 entry 追加到数组 key 末尾：只在插入处加字，其余字节原样保留。"""
    start, end = find_array(text, key, items)
    nl = "\r\n" if "\r\n" in text else "\n"
    close_indent = line_indent(text, end)
    inner = text[start + 1:end]
    filled = [ln for ln in inner.split(nl) if ln.strip()]
    if filled:
        elem_indent = filled[0][:len(filled[0]) - len(filled[0].lstrip())]
    else:
        elem_indent = close_indent + "  "
    item = nl.join(elem_indent + ln
                   for ln in json.dumps(entry, ensure_ascii=False,
                                        indent=2).split("\n"))
    if filled:
        last = start
        for i in range(start + 1, end):
            if text[i] not in " \t\r\n":
                last = i
        return text[:last + 1] + "," + nl + item + text[last + 1:]
    return text[:start + 1] + nl + item + nl + close_indent + text[end:]


def check_ledger_shape(ledger):
    """账本结构自检（P107）：结构不对就报一行中文，别等 .get 抛 AttributeError。

    以前 `环节` 成了对象、`总控` 成了数组时，cmd_show 直接对字符串调 .get，
    抛出的 AttributeError 穿过 main 的三类捕获，用户看到的是一段 traceback。
    """
    if not isinstance(ledger, dict):
        raise LedgerError("账本结构不对：顶层要是对象，读到的是 %s"
                          % type(ledger).__name__)
    for key in ("部分", "环节"):
        items = ledger.get(key)
        if items is None:
            continue
        if not isinstance(items, list):
            raise LedgerError("账本结构不对：%s 要是数组，读到的是 %s"
                              % (key, type(items).__name__))
        for index, item in enumerate(items):
            if not isinstance(item, dict):
                raise LedgerError("账本结构不对：%s 第 %d 项要是对象，读到的是 %s"
                                  % (key, index + 1, type(item).__name__))
    zk = ledger.get("总控")
    if zk is not None and not isinstance(zk, dict):
        raise LedgerError("账本结构不对：总控 要是对象，读到的是 %s"
                          % type(zk).__name__)


def check_dict_list(items, name):
    """待处理（挂账.json）/ 决策 同一口径：顶层是数组、每项是对象。"""
    if not isinstance(items, list):
        raise LedgerError("%s 结构不对：顶层要是数组，读到的是 %s"
                          % (name, type(items).__name__))
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise LedgerError("%s 结构不对：第 %d 项要是对象，读到的是 %s"
                              % (name, index + 1, type(item).__name__))


def load_ledger():
    ledger = read_json(P_LEDGER, new_ledger())
    check_ledger_shape(ledger)
    return ledger


def load_debt():
    items = read_json(P_DEBT, [])
    check_dict_list(items, "挂账.json")
    return items


def load_decision():
    items = read_json(P_DECISION, [])
    check_dict_list(items, "决策")
    return items


def load_requirements():
    """读 要求.json：顶层数组、每项对象；文件还没建时当空表，首次 add 再落盘。"""
    items = read_json(P_REQ, [])
    check_dict_list(items, "要求.json")
    return items


def find_requirement(items, rid):
    for item in items:
        if item.get("id") == rid:
            return item
    return None


# ---------- P225：计划账本（计划.json）读校验、编号、排单/完成/放弃 ----------

def _plan_is_iso(value):
    """带时区的 ISO 字符串（沿用 now() 的 +08:00 口径；只读兼容 Z）。"""
    if not isinstance(value, str) or value == "" or value != value.strip():
        return False
    text = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return False
    return parsed.tzinfo is not None


def _plan_bad(message):
    raise LedgerError("计划.json 结构不对：%s" % message)


def check_plan_items(items):
    """全量校验 计划.json：顶层数组、固定 11 字段、枚举、引用形状、历史与状态一致、编号/承接唯一。"""
    if not isinstance(items, list):
        _plan_bad("顶层要是数组，读到的是 %s" % type(items).__name__)
    seen = {}
    bound = {}
    expected = set(PLAN_FIELDS)
    for index, item in enumerate(items):
        where = "第 %d 项" % (index + 1)
        if not isinstance(item, dict):
            _plan_bad("%s 要是对象，读到的是 %s" % (where, type(item).__name__))
        keys = set(item.keys())
        if keys != expected:
            missing = [k for k in PLAN_FIELDS if k not in keys]
            extra = [str(k) for k in item.keys() if k not in expected]
            detail = []
            if missing:
                detail.append("缺字段 %s" % "、".join(missing))
            if extra:
                detail.append("多字段 %s" % "、".join(extra))
            _plan_bad("%s 字段与契约不符（%s）" % (where, "；".join(detail)))
        pid = item["编号"]
        if not isinstance(pid, str) or PLAN_ID_RE.match(pid) is None:
            _plan_bad("%s 的 编号 要是 N+正整数（如 N1），收到 %r" % (where, pid))
        if pid in seen:
            _plan_bad("编号 %s 重复（%s 与%s）" % (pid, seen[pid], where))
        seen[pid] = where
        where = "计划 %s（第 %d 项）" % (pid, index + 1)
        action = item["动作"]
        if (not isinstance(action, str) or action == "" or action != action.strip()
                or len(action) > PLAN_ACTION_MAX):
            _plan_bad("%s 的 动作 要去首尾空白后非空且不超过 %d 个 Unicode 码点" % (where, PLAN_ACTION_MAX))
        status = item["状态"]
        if status not in PLAN_STATES:
            _plan_bad("%s 的 状态 不合法（%r）；只能是 %s" % (where, status, " / ".join(PLAN_STATES)))
        req_ref = item["来源要求"]
        if not isinstance(req_ref, str) or (req_ref != "" and PLAN_REQ_REF_RE.match(req_ref) is None):
            _plan_bad("%s 的 来源要求 要是 R# 或空串，收到 %r" % (where, req_ref))
        goal_ref = item["来源目标"]
        if not isinstance(goal_ref, str) or (goal_ref != "" and GOAL_ID_RE.match(goal_ref) is None):
            _plan_bad("%s 的 来源目标 要是正式目标稳定内部 id（goal-…）或空串，收到 %r" % (where, goal_ref))
        stage_ref = item["承接环节"]
        if not isinstance(stage_ref, str) or (stage_ref != "" and STAGE_ID_RE.match(stage_ref) is None):
            _plan_bad("%s 的 承接环节 要是 P# 形式或空串，收到 %r" % (where, stage_ref))
        wait = item["等"]
        if not isinstance(wait, str):
            _plan_bad("%s 的 等 要是字符串" % where)
        for key in ("创建时间", "更新时间"):
            if not _plan_is_iso(item[key]):
                _plan_bad("%s 的 %s 要是带时区的 ISO 时间（如 2026-12-22T22:30:00+08:00）" % (where, key))
        operator = item["更新操作者"]
        if not isinstance(operator, str) or operator.strip() == "" or operator != operator.strip():
            _plan_bad("%s 的 更新操作者 要去首尾空白后非空" % where)
        history = item["历史"]
        if not isinstance(history, list) or not history:
            _plan_bad("%s 的 历史 要是非空数组" % where)
        actions = []
        for hindex, entry in enumerate(history, 1):
            if not isinstance(entry, dict):
                _plan_bad("%s 的 历史第 %d 条要是对象" % (where, hindex))
            for key in ("时间", "动作", "操作者"):
                if key not in entry:
                    _plan_bad("%s 的 历史第 %d 条缺 %s" % (where, hindex, key))
            if not _plan_is_iso(entry["时间"]):
                _plan_bad("%s 的 历史第 %d 条 时间 要是带时区的 ISO 时间" % (where, hindex))
            if entry["动作"] not in PLAN_HISTORY_ACTIONS:
                _plan_bad("%s 的 历史第 %d 条 动作 只能是 %s"
                          % (where, hindex, " / ".join(PLAN_HISTORY_ACTIONS)))
            actor = entry["操作者"]
            if not isinstance(actor, str) or actor.strip() == "" or actor != actor.strip():
                _plan_bad("%s 的 历史第 %d 条 操作者 要去首尾空白后非空" % (where, hindex))
            if "承接环节" in entry and (not isinstance(entry["承接环节"], str)
                                       or STAGE_ID_RE.match(entry["承接环节"]) is None):
                _plan_bad("%s 的 历史第 %d 条 承接环节 要是 P# 形式" % (where, hindex))
            actions.append(entry["动作"])
        if actions[0] != "建立":
            _plan_bad("%s 的 历史 第一条动作要是 建立" % where)
        if len(actions) >= 2 and "承接环节" in history[1] and history[1]["承接环节"] != stage_ref:
            _plan_bad("%s 的 历史排单项 承接环节 与顶层不一致" % where)
        if status == "待办":
            ok = actions == ["建立"] and stage_ref == "" and wait == ""
        elif status == "已排单":
            ok = actions == ["建立", "排单"] and stage_ref != "" and wait == "回执"
        elif status == "完成":
            ok = actions == ["建立", "排单", "完成"] and stage_ref != "" and wait == ""
        else:
            ok = ((actions == ["建立", "放弃"] and stage_ref == "" and wait == "")
                  or (actions == ["建立", "排单", "放弃"] and stage_ref != "" and wait == ""))
        if not ok:
            _plan_bad("%s 的 状态=%s 与 承接环节/等/历史 不一致（历史动作：%s）"
                      % (where, status, "→".join(actions)))
        if stage_ref != "":
            if stage_ref in bound:
                _plan_bad("承接环节 %s 同时被 %s 与 %s 承接；一条环节最多承接一条计划"
                          % (stage_ref, bound[stage_ref], pid))
            bound[stage_ref] = pid
    return items


def load_plans():
    """读 计划.json：缺省当 []；存在就全量校验，坏文件抛 LedgerError（退出码 4，不写任何文件）。"""
    return check_plan_items(read_json(P_PLAN, []))


def find_plan(plans, pid):
    for item in plans:
        if item.get("编号") == pid:
            return item
    return None


def abandon_plan_item(target, at, operator):
    """把 待办/已排单 计划置 放弃：保留 承接环节，清空 等，写更新时间/操作者并追加 放弃 历史。"""
    target["状态"] = "放弃"
    target["等"] = ""
    target["更新时间"] = at
    target["更新操作者"] = operator
    target["历史"].append({"时间": at, "动作": "放弃", "操作者": operator})


def verify_plan_saved(expected):
    """写后回读 计划.json 全量校验并与期望逐字段比对；不一致抛 LedgerError 由 commit 回滚。"""
    saved = load_plans()
    if saved != expected:
        raise LedgerError("写后回读不一致：计划.json 落盘内容与本次写入不一致，本次改动已全部回滚")
    return True


def assign_plan_to_stage(plans, raw_pid, stage_id, stage_exists, at, by):
    """attach/add-stage 承接计划：返回 (是否改动, 警告或 None, 短回执句)。

    P9（L18）：历史计划情况（不存在/非待办/已排给别的环节/本环节已承接另一条）不再拒绝登记，
    只返回可读警告并继续。只有 待办 可排单；已排单且承接环节就是本次环节＝幂等重放（要求该环节
    原本已在账本）。一条环节最多承接一条计划。
    """
    if not isinstance(raw_pid, str) or raw_pid.strip() == "":
        return False, "警告：--计划 必须给 N# 编号（N + 正整数，如 N1）；本次不承接计划，继续登记", ""
    pid = raw_pid.strip()
    if PLAN_ID_RE.match(pid) is None:
        return False, ("警告：--计划 %s 不是 N# 形式（N + 正整数，如 N1）；本次不承接计划，继续登记"
                       % one_line(pid)), ""
    if not isinstance(stage_id, str) or STAGE_ID_RE.match(stage_id) is None:
        return False, ("警告：环节编号 %s 形状不合规，不能承接计划（要 1–2 个大写字母 + 1–4 位数字，如 P225）；"
                       "继续登记" % one_line(str(stage_id))), ""
    target = find_plan(plans, pid)
    if target is None:
        return False, ("警告：计划 %s 不存在，不能挂单（独立计划账本已停新增，不再创建计划条目，"
                       "请核对 计划.json 与 N#）；继续登记" % pid), ""
    for other in plans:
        if other is not target and other.get("承接环节") == stage_id:
            return False, ("警告：环节 %s 已由计划 %s 承接（状态=%s），不能再挂计划 %s；"
                           "一条环节最多承接一条计划，本次不承接，继续登记"
                           % (stage_id, other["编号"], other["状态"], pid)), ""
    status = target["状态"]
    if status == "已排单":
        if target["承接环节"] == stage_id:
            if stage_exists:
                return False, None, "已挂计划 %s → %s（已排单，幂等未改动）" % (pid, stage_id)
            return False, ("警告：计划 %s 记为已排单给 %s，但账本里没有该环节，状态不一致，不能当作幂等重放；"
                           "请核对 计划.json 与 账本.json，本次继续登记" % (pid, stage_id)), ""
        return False, ("警告：计划 %s 已排单给环节 %s，不能再挂给 %s；只有 待办 可排单（或同一环节的幂等重放），"
                       "本次不承接，继续登记" % (pid, target["承接环节"], stage_id)), ""
    if status != "待办":
        return False, ("警告：计划 %s 状态为 %s，只有 待办 可排单（或同一环节已排单的幂等重放），"
                       "本次不承接，继续登记" % (pid, status)), ""
    target["状态"] = "已排单"
    target["承接环节"] = stage_id
    target["等"] = "回执"
    target["更新时间"] = at
    target["更新操作者"] = by
    target["历史"].append({"时间": at, "动作": "排单", "操作者": by, "承接环节": stage_id})
    return True, None, "已挂计划 %s → %s" % (pid, stage_id)


def refuse(msg, code=2):
    """拒绝：保留原句，再补一行可行动的修法（不改退出码，不写盘）。"""
    print(msg)
    if not any(mark in msg for mark in ("改用", "先", "请", "填", "补", "修法", "--")):
        print("修法：用 show --id <编号> 核对现值；各子命令参数与字段说明见 记账.py <子命令> --help。")
    return code


def print_warnings(warnings):
    """把「警告：」行的可读提示逐条打到 stdout，不阻断、不改退出码。"""
    for item in warnings or []:
        text = str(item or "").strip()
        if text == "":
            continue
        if not text.startswith("警告："):
            text = "警告：" + text
        print(text)


def prepare_dispatch(session_id):
    """登记员工窗时一并把指挥开上，返回 (开关内容, 是否有改动)。

    只登记不开指挥时，员工窗调 send_to_agent 会在第 ① 关被守卫拒成
    dispatch_disabled，回执发不回来（G29）。写盘由调用方和账本放进同一次
    commit，开关写不进去时账本跟着回滚。
    """
    if not session_id:
        return None, False
    switch = read_json(P_SWITCH, {
        "默认": False, "会话": {}, "继承": [], "note": "输入框开关改这里"})
    if not isinstance(switch, dict):
        raise LedgerError("指挥开关.json 结构不对：顶层要是对象")
    sessions = switch.setdefault("会话", {})
    inherit = switch.setdefault("继承", [])
    if not isinstance(sessions, dict) or not isinstance(inherit, list):
        raise LedgerError("指挥开关.json 结构不对：会话 要是对象、继承 要是数组")
    changed = False
    if sessions.get(session_id) is not True:
        sessions[session_id] = True
        changed = True
    if session_id not in inherit:
        inherit.append(session_id)
        changed = True
    return switch, changed


def find_stage(ledger, sid):
    for s in ledger["环节"]:
        if s.get("id") == sid:
            return s
    return None


def stage_id_parts(sid):
    """编号拆成 (前缀, 序号)；形状不对返回 None。前缀 1–2 个大写字母，序号 1–4 位数字。"""
    match = STAGE_ID_RE.match(sid or "")
    if match is None:
        return None
    return match.group(1), int(match.group(2))


def stage_dir_name(stage_id, name):
    """环节目录：`员工资料\\<id>_<名称>`，名称里的 Windows 非法字符逐个换成 _（P126）。

    账本里只有这一个来源：add-stage / attach 建环节时把它写进 环节[].目录，
    守卫与发单都照它读，不再各自现拼。名称换成 _ 后为空就只用编号，
    与「没有名称」时的老口径同形（守卫回落分支也是这个形状）。
    """
    sid = str(stage_id or "").strip()
    title = DIR_ILLEGAL_RE.sub("_", str(name or "")).strip()
    leaf = sid if title == "" else "%s_%s" % (sid, title)
    return os.path.join(STAGE_DIR_PARENT, leaf or "未命名")


# ---------- P284：结构化任务模式与授权写路径（唯一权威：账本 环节[].任务模式/授权写路径） ----------
TASK_MODE_VALUES = ("实施", "只读探查")
TASK_MODE_FIELD = "任务模式"
WRITE_PATHS_FIELD = "授权写路径"
PY_PROTECTED_LEDGER_SCRIPTS = frozenset((
    "现状生成.py", "简报生成.py", "交接包生成.py", "摘要索引生成.py", "生成规则模板.py", "复盘生成.py",
))


def one_line(text):
    """把任意值压成一行（P284 写路径拒绝信息复用）。"""
    try:
        return " ".join(str(text or "").split())
    except Exception:
        return ""


def parse_write_path_args(values):
    """CLI --授权写路径（可重复，或单个 JSON 数组）→ (list|None, error|None)。"""
    if values is None:
        return None, None
    out = []
    for value in values:
        text = str(value if value is not None else "").strip()
        if text.startswith("["):
            try:
                parsed = json.loads(text)
            except Exception:
                return None, "write_path_invalid：--授权写路径 的 JSON 数组解析失败"
            if not isinstance(parsed, list):
                return None, "write_manifest_invalid：--授权写路径 的 JSON 必须是数组"
            out.extend(parsed)
        else:
            out.append(value)
    return out, None


def _py_normalize_manifest_entry(raw):
    if not isinstance(raw, str):
        return None, False, "write_manifest_invalid", "授权写路径每一项必须是字符串"
    original = raw.strip()
    if original == "":
        return None, False, "write_manifest_invalid", "授权写路径不能有空项"
    if any(ch in original for ch in ("\0", "\r", "\n", "\t")):
        return None, False, "write_path_invalid", "写路径含控制字符：%s" % one_line(original)
    if re.match(r"^[A-Za-z]:", original) or original.startswith("\\") or original.startswith("/"):
        return None, False, "write_path_invalid", "写路径必须是相对工程根的路径，不能是绝对路径或 UNC：%s" % original
    if re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://", original):
        return None, False, "write_path_invalid", "写路径不能是 URL/UNC：%s" % original
    if ":" in original:
        return None, False, "write_path_invalid", "写路径不能含盘符或冒号：%s" % original
    is_prefix = original.endswith("\\") or original.endswith("/")
    unified = re.sub(r"[\\/]+", "\\\\", original)
    kept = []
    for segment in unified.split("\\"):
        if segment == "" or segment == ".":
            continue
        if segment == "..":
            return None, False, "write_path_invalid", "写路径不能含 .. 段或越出工程根：%s" % original
        kept.append(segment)
    if not kept:
        return None, False, "write_path_invalid", "写路径为空或只有分隔符：%s" % original
    return "\\".join(kept), is_prefix, None, None


def _py_protected_reason(rel, own_stage_dir):
    low = rel.replace("/", "\\").lower()
    base = os.path.basename(low.replace("\\", "/"))
    if base in ("指挥项目.json", "超级智能体-设置.json"):
        return "登记表或设置文件"
    if low in ("agents.md", "员工资料\\agents.md", "员工资料\\.dsh-root") or base == ".dsh-root":
        return "规则文件"
    for prefix in ("总控", "归档", ".git", "成品\\发布", "成品\\规则精简", "成品\\证据"):
        if low == prefix.lower() or low.startswith(prefix.lower() + "\\"):
            return "受保护目录 %s" % prefix
    if re.match(r"^成品\\[^\\]+\.py$", low):
        return "成品顶层生成/门禁脚本"
    if low == "账本" or low.startswith("账本\\"):
        inside = "" if low == "账本" else low[len("账本\\"):]
        if not inside.endswith(".py"):
            return "账本数据文件"
        if inside in PY_PROTECTED_LEDGER_SCRIPTS:
            return "账本生成脚本 %s" % inside
        return None
    if low == "员工资料" or low.startswith("员工资料\\"):
        own = str(own_stage_dir or "").strip().lower()
        if own:
            own_rel = "员工资料\\" + own
            if low == own_rel or low.startswith(own_rel + "\\"):
                return None
        return "其他环节的 员工资料 目录"
    return None


def _py_real_inside_root(rel):
    try:
        root_real = os.path.realpath(ROOT)
    except Exception:
        return True
    target = os.path.join(ROOT, rel.replace("\\", os.sep))
    probe = target
    rest = ""
    while True:
        if os.path.exists(probe):
            try:
                real = os.path.realpath(probe)
            except Exception:
                return False
            full = os.path.join(real, rest) if rest else real
            try:
                common = os.path.commonpath([root_real, os.path.abspath(full)])
            except Exception:
                return False
            return os.path.normcase(common) == os.path.normcase(os.path.abspath(root_real))
        parent = os.path.dirname(probe)
        if parent == probe:
            return False
        rest = os.path.join(os.path.basename(probe), rest) if rest else os.path.basename(probe)
        probe = parent


def validate_write_paths_py(raw_paths, stage_id, name, task_type, own_stage_dir=None):
    """登记时校验授权写路径；返回 (paths, code, error)。不写盘。"""
    if raw_paths is None:
        return [], None, None
    if not isinstance(raw_paths, list):
        return [], "write_manifest_invalid", "授权写路径必须是字符串数组"
    task = str(task_type or "").strip()
    if task not in TASK_MODE_VALUES:
        return [], "write_manifest_invalid", "任务模式未知，不能写入授权写路径"
    if task == "只读探查" and len(raw_paths) > 0:
        return [], "write_manifest_invalid", "只读探查模式不允许授权写路径（writePaths 必须为空）"
    own_dir = own_stage_dir if own_stage_dir else os.path.basename(stage_dir_name(stage_id, name))
    paths = []
    seen = set()
    for item in raw_paths:
        rel, is_prefix, code, why = _py_normalize_manifest_entry(item)
        if code:
            return [], code, why
        low = rel.replace("/", "\\").lower()
        own_low = ("员工资料\\" + str(own_dir or "").strip()).lower()
        is_own = bool(own_dir) and (low == own_low or low.startswith(own_low + "\\"))
        if not is_own:
            reason = _py_protected_reason(rel, own_dir)
            if reason:
                return [], "write_path_protected", "写路径受保护（%s）：%s" % (reason, rel)
        if not _py_real_inside_root(rel):
            return [], "write_path_invalid", "写路径经符号链接逃出工程根：%s" % rel
        stored = rel + "\\" if is_prefix and not rel.endswith("\\") else rel
        key = stored.lower()
        if key in seen:
            continue
        seen.add(key)
        paths.append(stored)
    return paths, None, None


def _scope_of_stage(stage):
    if not isinstance(stage, dict):
        return None, None
    mode = str(stage.get(TASK_MODE_FIELD) or "").strip() or None
    paths = stage.get(WRITE_PATHS_FIELD) if isinstance(stage.get(WRITE_PATHS_FIELD), list) else None
    return mode, paths


def project_stage_prefix(ledger):
    """本工程的前缀与最大号，返回 (前缀, 该前缀现有最大序号)；读不到合规编号返回 None。

    前缀 = 出现次数最多的那个（并列取最早出现的）：按 环节 顺序扫一遍，
    次数严格更大才换人，所以并列时留下的就是先出现的那个。
    形状不合规的老编号（如 P111_B1收口）不参与统计，免得一个错字定死前缀。
    """
    tally = {}
    for stage in ledger.get("环节") or []:
        parts = stage_id_parts((stage or {}).get("id") if isinstance(stage, dict) else None)
        if parts is None:
            continue
        prefix, number = parts
        slot = tally.get(prefix)
        if slot is None:
            tally[prefix] = [1, number]
        else:
            slot[0] += 1
            slot[1] = max(slot[1], number)
    best_prefix = None
    for prefix, slot in tally.items():
        if best_prefix is None or slot[0] > tally[best_prefix][0]:
            best_prefix = prefix
    if best_prefix is None:
        return None
    return best_prefix, tally[best_prefix][1]


# ---------- P274：派发编号持久预留（唯一分配器，记账.py 项目锁内读写） ----------

def new_reservations():
    return {"版本": RESERVATION_VERSION, "预留": []}


def load_reservations():
    """读 派发预留.json；不存在返回空结构，读坏/结构不符按结构错误拒绝（退出码 4）。"""
    data = read_json(P_RESERVATION, None)
    if data is None:
        return new_reservations()
    if not isinstance(data, dict) or data.get("版本") != RESERVATION_VERSION:
        raise LedgerError("读 派发预留.json 失败：需要 {\"版本\": %d, \"预留\": [...]}" % RESERVATION_VERSION)
    records = data.get("预留")
    if not isinstance(records, list) or not all(isinstance(item, dict) for item in records):
        raise LedgerError("读 派发预留.json 失败：预留 必须是对象数组")
    return data


def reservation_item_key(args_or_record, default="default"):
    raw = getattr(args_or_record, "itemKey", None) if not isinstance(args_or_record, dict) else args_or_record.get("itemKey")
    text = str(raw if raw is not None else "").strip()
    return text or default


def find_reservation(data, request_id, item_key):
    rid = str(request_id or "").strip()
    key = str(item_key or "").strip()
    for item in data.get("预留", []):
        if str(item.get("requestId") or "").strip() == rid \
                and str(item.get("项键") or "").strip() == key:
            return item
    return None


def reservations_for_request(data, request_id):
    rid = str(request_id or "").strip()
    return [item for item in data.get("预留", [])
            if str(item.get("requestId") or "").strip() == rid]


def reservation_by_stage_id(data, sid):
    for item in data.get("预留", []):
        if str(item.get("编号") or "").strip() == str(sid or "").strip():
            return item
    return None


def stage_prefix_ceiling(ledger, reservations=None):
    """本工程前缀与此前缀现有最大号（已落账环节 ∪ 全部预留记录）。

    预留记录永不释放，所以终态记录也计入最大号（分配按最大号+1、不重用已用号）。
    返回 (prefix, max_no) 或 None；账本没有合规编号时以预留记录里的多数前缀为准。
    """
    current = project_stage_prefix(ledger)
    records = (reservations or {}).get("预留", []) if reservations else []
    tally = {}
    for rec in records:
        parts = stage_id_parts(str(rec.get("编号") or "").strip())
        if parts is None:
            continue
        prefix, number = parts
        slot = tally.get(prefix)
        if slot is None:
            tally[prefix] = [1, number]
        else:
            slot[0] += 1
            slot[1] = max(slot[1], number)
    reserved_prefix = None
    for prefix, slot in tally.items():
        if reserved_prefix is None or slot[0] > tally[reserved_prefix][0]:
            reserved_prefix = prefix
    if current is None:
        if reserved_prefix is None:
            return None
        return reserved_prefix, tally[reserved_prefix][1]
    prefix, max_no = current
    if prefix in tally:
        max_no = max(max_no, tally[prefix][1])
    return prefix, max_no


def next_reserved_stage(ledger, reservations, prefix_wanted=None):
    """在锁内算下一个可用号（不写盘）。返回 (prefix, number, error)。"""
    wanted = str(prefix_wanted or "").strip()
    if wanted and re.match(r"^[A-Z]{1,2}$", wanted) is None:
        return None, None, "前缀 %s 形状不对（1–2 个大写字母）" % wanted
    ceiling = stage_prefix_ceiling(ledger, reservations)
    if ceiling is None:
        prefix, max_no = (wanted or "P"), 0
    else:
        prefix, max_no = ceiling
        if wanted and wanted != prefix:
            return None, None, ("本工程只用前缀 %s（一个工程一个前缀）；不能预留前缀 %s"
                                % (prefix, wanted))
    number = max_no + 1
    if number > 9999:
        return None, None, "本工程前缀 %s 的序号已到 9999，不能再预留新号" % prefix
    return prefix, number, None


def check_new_stage_id(ledger, sid, reservations=None):
    """新编号按「一个工程一个前缀 + 编号唯一、不重用」校验：合规返回 None，不合规返回一行拒绝话术。

    P9（L11）：旧入口 attach/add-stage 只拒绝账本里已存在或已被 派发预留.json 占用的编号；
    未使用但小于当前最大号的编号放行。新派发由 reserve-stage 按最大号+1 分配、不重用已用号。
    """
    parts = stage_id_parts(sid)
    if parts is None:
        return ("拒绝：编号 %s 形状不对。正确形状是 1–2 个大写字母 + 1–4 位数字"
                "（如 P12、AB3）；一个工程只用一个前缀、编号唯一、不重用" % sid)
    prefix, number = parts
    if reservations is None:
        reservations = load_reservations()
    ceiling = stage_prefix_ceiling(ledger, reservations)
    if ceiling is None:
        return None
    want_prefix, max_no = ceiling
    suggest = "%s%d" % (want_prefix, max_no + 1)
    if prefix != want_prefix:
        return ("拒绝：编号 %s 的前缀是 %s，本工程只用前缀 %s（一个工程一个前缀）；"
                "建议编号：%s" % (sid, prefix, want_prefix, suggest))
    if find_stage(ledger, sid) is not None:
        return ("拒绝：编号 %s 已存在（账本已有该环节；编号唯一、不重用）；建议编号：%s"
                % (sid, suggest))
    if reservation_by_stage_id(reservations, sid) is not None:
        return ("拒绝：编号 %s 已被预留占用（编号唯一、不重用）；建议编号：%s"
                % (sid, suggest))
    return None


def reservation_fingerprint(fields):
    """P274 自动指纹：结构化关键字段的 canonical JSON sha256。

    调用方也可显式给 --指纹（如 flow 用整份请求载荷哈希）；不给时按这些字段算。
    """
    payload = {
        "名称": str(fields.get("名称") or ""),
        "任务类型": str(fields.get("任务类型") or ""),
        "授权写路径": [str(item) for item in (fields.get("授权写路径") or [])],
        "部分": str(fields.get("部分") or ""),
        "目标": str(fields.get("目标") or ""),
        "新子目标声明": fields.get("新子目标声明") or None,
        "入口": str(fields.get("入口") or ""),
        "调用方": str(fields.get("调用方") or ""),
    }
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def verify_reservation_saved(request_id, item_key, number=None):
    data = load_reservations()
    rec = find_reservation(data, request_id, item_key)
    if rec is None:
        raise LedgerError("写后回读 派发预留.json 失败：找不到 requestId=%s 项键=%s"
                          % (request_id, item_key))
    if number is not None and rec.get("编号") != number:
        raise LedgerError("写后回读 派发预留.json 失败：编号应为 %s，实为 %s"
                          % (number, rec.get("编号")))
    return rec


# ---------- P294：验收事件编号预留与原子编排（D/G/R 只在本脚本项目锁内分配） ----------

ACCEPT_PLAN_KEY = "编号预留"
ACCEPT_PLAN_STEPS = ("状态已写", "决策已写", "挂账已写", "要求已写", "凭据已写")
ACCEPT_REQ_OP_FIELDS = ("action", "id", "要求", "强度", "状态", "补充说明", "适用类型",
                        "短规则", "受众", "关联目标", "关联环节", "被取代为")


def accept_plan_records(data=None):
    """读 派发预留.json 里的 编号预留 列表（不存在按空表；结构坏按结构错误拒绝）。"""
    data = load_reservations() if data is None else data
    records = data.get(ACCEPT_PLAN_KEY)
    if records is None:
        records = []
        data[ACCEPT_PLAN_KEY] = records
    if not isinstance(records, list) or not all(isinstance(item, dict) for item in records):
        raise LedgerError("读 派发预留.json 失败：编号预留 必须是对象数组")
    return records


def find_accept_plan(request_id, data=None):
    rid = str(request_id or "").strip()
    for item in accept_plan_records(data):
        if str(item.get("requestId") or "").strip() == rid:
            return item
    return None


def reserved_number_sets(data=None, exclude_request=None):
    """(D 集, G 集, R 集)：验收计划已预留、尚未落账的编号；读坏时按空集（不让旁路命令失败）。"""
    ds, gs, rs = set(), set(), set()
    try:
        records = accept_plan_records(data)
    except LedgerError:
        return ds, gs, rs
    for rec in records:
        if exclude_request is not None and str(rec.get("requestId") or "").strip() == exclude_request:
            continue
        plan = rec.get("计划") if isinstance(rec.get("计划"), dict) else {}
        did = str(plan.get("决策") or "").strip()
        if re.match(r"^D[0-9]+$", did):
            ds.add(did)
        for entry in plan.get("新增挂账") or []:
            if not isinstance(entry, dict):
                continue
            gid = str(entry.get("id") or entry.get("编号") or "").strip()
            if re.match(r"^G[0-9]+$", gid):
                gs.add(gid)
        for op in plan.get("要求") or []:
            if not isinstance(op, dict) or op.get("action") != "add":
                continue
            rid = str(op.get("plannedId") or "").strip()
            if re.match(r"^R[0-9]+$", rid):
                rs.add(rid)
    return ds, gs, rs


def step_entry(step, ok, by, detail=None, error=None):
    entry = {"ok": bool(ok), "at": now(), "by": by}
    if detail is not None:
        entry["detail"] = detail
    if error:
        entry["error"] = error
    return entry


def parse_result_value(raw):
    if raw is None:
        return None
    text = str(raw)
    stripped = text.strip()
    if stripped == "":
        return ""
    try:
        return json.loads(stripped)
    except Exception:
        return text


def order_value(args):
    """取「发单」的值：--发单 是正名，--order 是给老脚本留的同义别名。

    两个同时给已被 argparse 的互斥组挡在门外（退出码 2，账本不动），
    所以这里只需按正名优先取值。
    """
    value = getattr(args, "发单", None)
    if value is None:
        value = getattr(args, "order", None)
    return value


def check_enum_state(s):
    if s.get("状态") not in STATES:
        return False
    return True


# ---------- 子命令 ----------

# ---------- show --id：按编号展开一条 ----------

# 一条账的字段打印顺序（P154）：先按这张表排，表里没有的字段接在后面按原顺序补。
SHOW_FIELDS = {
    "待处理": ("编号", "标题", "类型", "关联目标", "来源环节", "影响", "下一步", "细节",
               "内容", "清偿批次", "状态", "清偿原因"),
    "环节": ("id", "名称", "部分", "目录", "状态", "退回次数", "员工窗口",
             "开窗时间", "最近动作", "发单", "回执"),
    "决策": ("id", "结论", "影响面", "批次", "日期"),
    "要求": ("id", "短规则", "受众", "要求", "状态", "强度", "代价", "用在哪", "不适用", "范围",
             "到期", "来源", "被取代为", "取代了", "批次", "日期",
             "补充说明", "关联目标", "关联环节"),
}

# 找这一条用哪个字段当编号。
SHOW_KEY = {"待处理": "编号", "环节": "id", "决策": "id", "要求": "id"}


def field_text(value):
    """一个字段的值折成一行字：None 写 -，字符串只压空白不截断，别的转成 JSON 文本。"""
    if value is None:
        return "-"
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return one_line(value)


def cmd_show_one(ident):
    """show --id：按编号展开一条，全部字段逐行打出来，退出码 0。

    编号路由按发单写死：G 开头查挂账、P 开头查环节、R 开头查要求、其余按决策编号。
    找不到就往 stderr 打一行「账本里没有 <id>」，退出码 2（与其它拒绝同一口径）。
    只读三份 JSON，不取锁、不写盘；长内容原样打完，不截断、不打 JSON。
    """
    if ident.startswith(("G", "g")):
        what = "待处理"
        items = load_debt()
    elif ident.startswith(("P", "p")):
        what = "环节"
        items = load_ledger().get("环节") or []
    elif ident.startswith(("R", "r")):
        what = "要求"
        items = load_requirements()
    else:
        what = "决策"
        items = load_decision()
    key = SHOW_KEY[what]
    hit = None
    for item in items:
        if not isinstance(item, dict):
            continue
        if str(item.get(key) or "") == ident:
            hit = item
            break
    if hit is None:
        sys.stderr.write("账本里没有 %s\n" % ident)
        return 2

    out = ["%s %s" % (what, ident)]
    order = list(SHOW_FIELDS[what])
    for name in list(hit.keys()):
        if name not in order:
            order.append(name)
    for name in order:
        if name in hit:
            out.append("  %s：%s" % (name, field_text(hit.get(name))))
    print("\n".join(out))
    return 0


def cmd_show(args):
    ident = (getattr(args, "id", None) or "").strip()
    if ident:
        return cmd_show_one(ident)
    ledger = load_ledger()
    debt = load_debt()
    decision = load_decision()
    zk = ledger.get("总控") or {}
    out = []
    out.append("工程：%s　批次：%s" % (ledger.get("工程"), ledger.get("批次")))
    out.append("总控：第 %s 任　sessionId=%s"
               % (zk.get("接手轮次"), zk.get("sessionId")))
    out.append("")
    out.append("部分（%d）" % len(ledger.get("部分", [])))
    for p in ledger.get("部分", []):
        out.append("  %s　%s　负责人=%s"
                   % (p.get("id"), p.get("名称"), p.get("负责人")))
    out.append("")
    out.append("环节（%d）" % len(ledger.get("环节", [])))
    out.append("  id | 名称 | 目录 | 部分 | 状态 | 退回 | 员工窗口 | 最近动作 | 发单")
    for s in ledger.get("环节", []):
        out.append("  %s | %s | %s | %s | %s | %s | %s | %s | %s"
                   % (s.get("id"), s.get("名称"), s.get("目录") or "-",
                      s.get("部分"), s.get("状态"),
                      s.get("退回次数"), s.get("员工窗口"), s.get("最近动作"),
                      s.get("发单")))
    out.append("")
    out.append("待处理（未清 %d，共 %d）" % (sum(1 for d in debt if d.get("状态") == "未清"),
                                        len(debt)))
    for d in debt:
        if isinstance(d, dict) and (d.get("标题") is not None or d.get("类型") is not None):
            out.append("  %s | [%s] %s | 目标 %s%s | %s"
                       % (d.get("编号"), d.get("类型"), d.get("标题"), d.get("关联目标"),
                          ("｜来源 %s" % d.get("来源环节")) if d.get("来源环节") else "",
                          d.get("状态")))
        else:
            out.append("  %s | %s | 待 %s 清 | %s"
                       % (d.get("编号"), d.get("内容"), d.get("清偿批次"), d.get("状态")))
    out.append("")
    out.append("决策（%d）" % len(decision))
    for d in decision:
        out.append("  %s | %s | 影响面=%s | %s"
                   % (d.get("id"), d.get("结论"), d.get("影响面"), d.get("批次")))
    print("\n".join(out))
    return 0


def prepare_stage_evidence(args, ledger, stage, to):
    """P266：验收通过时自动登记凭据（只总控）。返回 (字段更新 dict, 错误文本或 None)。

    未显式给出的字段不猜填：发单沿用环节已登记值，回执留空就不补；验收判定只在
    显式给 --验收判定（决策:D# 或成文文件）时写。同值不写，显式空串表示清空。
    """
    updates = {}
    explicit = [(field, getattr(args, field, None)) for field in EVIDENCE_FIELDS
                if getattr(args, field, None) is not None]
    if to not in ("pass", "conditional"):
        if explicit:
            return None, "「%s」不接受 --发单/--回执/--验收判定（凭据只在验收通过/有条件通过时自动登记）" % to
        return updates, None
    by = event_by(args)
    controller = one_line((ledger.get("总控") or {}).get("sessionId") or "")
    if controller == "" or by != controller:
        if explicit:
            return None, ("只有本项目总控可以为验收通过登记凭据（--by=%s，本项目总控=%s）"
                          % (by or "未提供", controller or "未设置"))
        return updates, None
    for field, value in explicit:
        try:
            normalized = validate_evidence_value(value, field)
        except ValueError as error:
            return None, str(error)
        if stage.get(field) != normalized:
            updates[field] = normalized
    return updates, None


def print_stage_evidence(stage_id, updates):
    if not updates:
        return
    desc = "、".join(field + ("=清空" if value is None else "=" + str(value))
                    for field, value in updates.items())
    print("凭据：%s 自动登记：%s" % (stage_id, desc))


def cmd_set_state(args):
    # P304：带债务选项时只认本项目总控显式 --by；纯状态迁移（自动待验收等）保持原行为。
    if getattr(args, "新增待处理", None) is not None or getattr(args, "清偿待处理", None) is not None:
        _by, _ledger, denied = require_debt_controller(
            args, "在 set-state 同笔新增/核销待处理（--新增待处理/--清偿待处理）")
        if denied is not None:
            return refuse("拒绝：%s" % denied)
    ledger = load_ledger()
    stage = find_stage(ledger, args.id)
    if stage is None:
        return refuse("拒绝：环节 %s 不存在" % args.id)
    if not check_enum_state(stage):
        return refuse("拒绝：环节 %s 状态值非法（%s）" % (args.id, stage.get("状态")))
    cur = stage["状态"]
    to = args.to
    if to not in STATES:
        return refuse("拒绝：%s → %s" % (cur, to))
    if to == "reject":
        # 打回只有一条路（P107）：退回次数 +1 与「已是 2 就停手」只在 reject 子命令里，
        # set-state 放行一次就等于绕开计数，三振停手永远到不了
        return refuse("拒绝：打回只有 reject 子命令一条路（set-state 不接受 --to reject）；"
                      "改用 记账.py reject --id %s" % args.id)
    if to not in NEXT.get(cur, ()):
        return refuse("拒绝：%s → %s" % (cur, to))
    # P256：验收通过与待处理新增/核销同一次校验、同一次 commit（失败零副作用）。
    debt_plan, debt_error = prepare_stage_debt_transaction(args, stage, to)
    if debt_error:
        return refuse(debt_error)
    evidence_updates, evidence_error = prepare_stage_evidence(args, ledger, stage, to)
    if evidence_error:
        return refuse("拒绝：%s" % evidence_error)
    at = now()
    stage["状态"] = to
    stage["最近动作"] = at
    for field, value in evidence_updates.items():
        stage[field] = value
    # P225：只有正常迁移到 pass 才完成承接计划；其它目标值、失败迁移都不碰计划。
    plan_items, plan_done = None, None
    if to == "pass":
        plan_items = load_plans()
        bound_plans = [item for item in plan_items
                       if item.get("状态") == "已排单" and item.get("承接环节") == args.id]
        if bound_plans:
            plan_done = bound_plans[0]
            operator = event_by(args)
            plan_done["状态"] = "完成"
            plan_done["等"] = ""
            plan_done["更新时间"] = at
            plan_done["更新操作者"] = operator
            plan_done["历史"].append({"时间": at, "动作": "完成", "操作者": operator})
    items = load_requirements()
    relevant = False
    for item in items:
        if isinstance(item, dict) and item.get("状态") == "生效" and item.get("适用类型") == "任务" \
                and isinstance(item.get("关联环节"), list) and args.id in item.get("关联环节"):
            relevant = True
            break
    if to in TASK_TERMINAL and relevant:
        # P186：任务终态与任务型要求自动停用是同一逻辑事件（账本+要求原子提交，日志可续跑）。
        seed = re.sub(r"[^A-Za-z0-9_.:-]", "_", "%s|%s|%s|%s" % (args.id, to, cur, stage.get("开窗时间") or ""))
        request_id = ("task-" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:24])
        fingerprint = hashlib.sha256(json.dumps({"动作": "任务终态", "id": args.id, "to": to},
                                                ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
        by = event_by(args)
        prior = journal_latest(P_GOAL_JOURNAL, request_id)
        if prior is not None and prior.get("指纹") not in (None, fingerprint):
            return refuse("拒绝：任务终态事件 requestId 冲突（%s）" % request_id)
        if prior is None:
            append_journal(P_GOAL_JOURNAL, {"requestId": request_id, "类型": "任务", "指纹": fingerprint,
                                            "状态": "planned", "计划": {"动作": "任务终态", "id": args.id, "to": to},
                                            "at": at, "by": by})
        terminal_tasks = []
        for other in ledger.get("环节", []):
            if isinstance(other, dict) and str(other.get("状态") or "") in TASK_TERMINAL:
                terminal_tasks.append(str(other.get("id")))
        stopped = auto_disable_requirements(items, "任务", terminal_tasks, request_id, by, at,
                                            skip_request=request_id)
        changes = [(P_LEDGER, ledger)]
        if stopped:
            changes.append((P_REQ, items))
        if plan_done is not None:
            changes.append((P_PLAN, plan_items))
        if debt_plan is not None:
            changes.append((P_DEBT, debt_plan["debt"]))

        def verify_terminal_plan():
            check_items = load_requirements()
            for sid in stopped:
                hit = find_requirement(check_items, sid)
                if hit is None or hit.get("状态") != "停用" or hit.get("停用触发事件") != request_id:
                    raise LedgerError("写后回读不一致：要求 %s 未按任务事件 %s 自动停用" % (sid, request_id))
            if plan_done is not None:
                verify_plan_saved(plan_items)
            verify_debt_plan(debt_plan)

        commit(changes, want_backup(args), verify=verify_terminal_plan)
        if stopped:
            check_items = load_requirements()
            for sid in stopped:
                hit = find_requirement(check_items, sid)
                if hit is None or hit.get("状态") != "停用" or hit.get("停用触发事件") != request_id:
                    raise LedgerError("写后回读不一致：要求 %s 未按任务事件 %s 自动停用" % (sid, request_id))
        for sid in stopped:
            record_event(args, "requirement", sid, from_state="生效", to_state="停用",
                         note="自动停用：关联任务全部终态；事件=%s" % request_id)
        record_event(args, "stage", args.id, cur, to, round_no=stage.get("退回次数") or 0,
                     note="set-state：任务终态事件=%s" % request_id)
        record_stage_debt_events(args, debt_plan)
        derived = ensure_derived(reason="set-state")
        derived_text = ("已刷新（%s）" % ("、".join(derived["refreshed"]) or "无派生文件")) if derived["ok"] \
            else ("待刷新（%s）" % "、".join(derived["pending"]))
        summary = "任务终态 %s→%s；停用 %s；派生：%s" % (args.id, to, "、".join(stopped) or "无", derived_text)
        append_journal(P_GOAL_JOURNAL, {"requestId": request_id, "类型": "任务", "指纹": fingerprint,
                                        "状态": "done" if derived["ok"] else "partial", "at": now(),
                                        "结果": {"ok": True, "requestId": request_id, "action": "任务终态",
                                                 "goalId": args.id, "stoppedRequirements": stopped,
                                                 "derived": derived, "status": "done" if derived["ok"] else "partial",
                                                 "summary": summary}})
        print("已迁：%s %s → %s　下一步：等回执后按分级验收" % (args.id, cur, to))
        print("要求生命周期：%s" % summary)
        if plan_done is not None:
            print("计划：%s 完成" % plan_done["编号"])
        print_stage_debt_summary(debt_plan)
        print_stage_evidence(args.id, evidence_updates)
        return 0
    changes = [(P_LEDGER, ledger)]
    if plan_done is not None:
        changes.append((P_PLAN, plan_items))
    if debt_plan is not None:
        changes.append((P_DEBT, debt_plan["debt"]))
    if plan_done is not None or debt_plan is not None:
        def verify_plan_transition():
            if plan_done is not None:
                verify_plan_saved(plan_items)
            verify_debt_plan(debt_plan)

        commit(changes, want_backup(args), verify=verify_plan_transition)
    else:
        write_json(P_LEDGER, ledger, want_backup(args))
    record_event(args, "stage", args.id, cur, to,
                 round_no=stage.get("退回次数") or 0, note="set-state")
    record_stage_debt_events(args, debt_plan)
    print("已迁：%s %s → %s　下一步：等回执后按分级验收" % (args.id, cur, to))
    if plan_done is not None:
        print("计划：%s 完成" % plan_done["编号"])
    print_stage_debt_summary(debt_plan)
    print_stage_evidence(args.id, evidence_updates)
    return 0


def cmd_reject(args):
    """待验收 → 已发，退回次数 +1；退回次数已是 2 时退出码 3，账本不动。

    作废是终态：先按终态拒掉，避免落进「退回次数已 2」的停手话术，
    退回次数一刀不动。待验收 的路径逐字不变。
    """
    ledger = load_ledger()
    stage = find_stage(ledger, args.id)
    if stage is None:
        return refuse("拒绝：环节 %s 不存在" % args.id)
    cur = stage["状态"]
    if cur == "作废":
        return refuse("拒绝：作废 → 已发（作废是终态，不算退回）")
    back = int(stage.get("退回次数") or 0)
    if back >= 2:
        return refuse("停手：%s 退回次数已 %d，不再 reject，等人定夺" % (args.id, back), 3)
    if cur != "待验收":
        return refuse("拒绝：%s → 已发" % cur)
    stage["状态"] = "已发"
    stage["退回次数"] = back + 1
    stage["最近动作"] = now()
    write_json(P_LEDGER, ledger, want_backup(args))
    record_event(args, "stage", args.id, cur, "已发", round_no=back + 1,
                 note="reject：退回次数=%d" % (back + 1))
    print("退回：%s %s → 已发　退回次数=%d　下一步：等员工返工" % (args.id, cur, stage["退回次数"]))
    return 0


def cmd_set_orchestrator(args):
    ledger = load_ledger()
    zk = ledger.setdefault("总控", {"sessionId": None, "接手轮次": 1})
    old = zk.get("sessionId")
    if old and old != args.session:
        zk["接手轮次"] = int(zk.get("接手轮次") or 1) + 1
    zk["sessionId"] = args.session
    write_json(P_LEDGER, ledger, want_backup(args))
    print("总控：第 %s 任　sessionId=%s" % (zk["接手轮次"], zk["sessionId"]))
    return 0


def cmd_add_part(args):
    ledger = load_ledger()
    for p in ledger["部分"]:
        if p.get("id") == args.id:
            return refuse("拒绝：部分 %s 已存在" % args.id)
    ledger["部分"].append({"id": args.id, "名称": args.name, "负责人": None})
    write_json(P_LEDGER, ledger, want_backup(args))
    print("加部分：%s %s" % (args.id, args.name))
    return 0


def apply_reserved_record(args, reservations=None, warnings=None):
    """把 --requestId/--itemKey 预留记录应用到 attach/add-stage 的参数上。

    返回 (record, reservations, error)。无 requestId 时返回 (None, None, None)（旧入口）。
    同请求但字段与预留内容不一致、同号异窗、指纹不符一律拒绝且不写盘。
    P9（T19/T29）：--id 与预留号不一致不再拒绝，以预留号为准并把差异追加进 warnings。
    """
    request_id = str(getattr(args, "requestId", None) or "").strip()
    if request_id == "":
        return None, None, None
    item_key = reservation_item_key(args, "default")
    if reservations is None:
        reservations = load_reservations()
    rec = find_reservation(reservations, request_id, item_key)
    if rec is None:
        return None, None, ("未找到预留记录 requestId=%s 项键=%s；先 reserve-stage 预留编号"
                            % (request_id, item_key))
    explicit_fp = str(getattr(args, "指纹", None) or "").strip()
    if explicit_fp and explicit_fp != rec.get("载荷指纹"):
        return None, None, ("request_conflict：requestId=%s 项键=%s 指纹与预留记录不符"
                            % (request_id, item_key))
    sid = str(rec.get("编号") or "").strip()
    given_id = str(getattr(args, "id", None) or "").strip()
    if given_id and given_id != sid:
        if warnings is not None:
            warnings.append("警告：以预留号 %s 为准，忽略传入的 stageId %s" % (sid, given_id))
    if rec.get("要求最具体") is True and hasattr(args, "要求最具体"):
        setattr(args, "要求最具体", True)
    setattr(args, "id", sid)
    given_name = str(getattr(args, "name", None) or "").strip()
    if given_name and given_name != str(rec.get("名称") or ""):
        return None, None, ("request_conflict：--name %s 与预留名称 %s 不一致"
                            % (given_name, rec.get("名称")))
    setattr(args, "name", str(rec.get("名称") or ""))
    given_part = str(getattr(args, "part", None) or "").strip()
    if given_part and given_part != str(rec.get("部分") or ""):
        return None, None, ("request_conflict：部分 %s 与预留部分 %s 不一致"
                            % (given_part, rec.get("部分")))
    setattr(args, "part", str(rec.get("部分") or "P0"))
    new_child = rec.get("新子目标") if isinstance(rec.get("新子目标"), dict) else None
    expected_goal = str(rec.get("父目标id") or "").strip() if new_child is not None \
        else str(rec.get("目标id") or "").strip()
    given_goal = str(getattr(args, "目标", None) or "").strip()
    if given_goal and expected_goal and given_goal != expected_goal:
        return None, None, ("request_conflict：--目标 %s 与预留目标 %s 不一致"
                            % (given_goal, expected_goal))
    if expected_goal:
        setattr(args, "目标", expected_goal)
    if new_child is not None:
        given_decl, decl_error = check_new_child_args(args)
        if decl_error is not None:
            return None, None, decl_error
        wanted = {"title": new_child.get("title", ""), "acceptance": new_child.get("acceptance", ""),
                  "basis": new_child.get("basis", ""), "id": new_child.get("id", "")}
        if given_decl is not None:
            if given_decl.get("title") != wanted["title"] \
                    or given_decl.get("acceptance") != wanted["acceptance"] \
                    or given_decl.get("basis") != wanted["basis"] \
                    or (given_decl.get("id") and given_decl.get("id") != wanted["id"]):
                return None, None, "request_conflict：新子目标声明与预留记录不一致"
        setattr(args, "新子目标", wanted["title"])
        setattr(args, "新子目标验收口径", wanted["acceptance"])
        setattr(args, "新子目标依据", wanted["basis"])
        setattr(args, "新子目标id", wanted["id"])
    window = str(getattr(args, "window", None) or getattr(args, "窗口", None) or "").strip()
    rec_window = str(rec.get("窗口") or "").strip()
    if window and rec_window and window != rec_window:
        return None, None, ("request_conflict：编号 %s 已绑定窗口 %s，不能改为 %s"
                            % (sid, rec_window, window))
    if rec_window and not window:
        if hasattr(args, "window"):
            setattr(args, "window", rec_window)
        if hasattr(args, "窗口"):
            setattr(args, "窗口", rec_window)
    order = str(order_value(args) or "").strip()
    rec_order = str(rec.get("发单路径") or "").strip()
    if order and rec_order and order != rec_order:
        return None, None, ("request_conflict：发单路径 %s 与预留记录 %s 不一致"
                            % (order, rec_order))
    if not order and rec_order and hasattr(args, "order"):
        setattr(args, "order", rec_order)
    # P284：任务模式与授权写路径随预留记录透传；给定不一致按 request_conflict 拒绝。
    rec_task = str(rec.get("任务类型") or "实施").strip() or "实施"
    given_mode = str(getattr(args, "任务模式", None) or "").strip()
    if given_mode and given_mode != rec_task:
        return None, None, ("request_conflict：--任务模式 %s 与预留任务类型 %s 不一致"
                            % (given_mode, rec_task))
    if hasattr(args, "任务模式"):
        setattr(args, "任务模式", rec_task)
    raw_paths, path_arg_error = parse_write_path_args(getattr(args, "授权写路径", None))
    if path_arg_error is not None:
        return None, None, path_arg_error
    rec_paths = rec.get("授权写路径") if isinstance(rec.get("授权写路径"), list) else []
    rec_valid, rec_code, rec_error = validate_write_paths_py(
        rec_paths, sid, str(rec.get("名称") or ""), rec_task)
    if rec_error is not None:
        return None, None, "%s：预留记录授权写路径无效（%s）" % (rec_code, rec_error)
    if raw_paths is not None:
        given_valid, given_code, given_error = validate_write_paths_py(
            raw_paths, sid, str(rec.get("名称") or ""), rec_task)
        if given_error is not None:
            return None, None, "%s：%s" % (given_code, given_error)
        if [item.lower() for item in given_valid] != [item.lower() for item in rec_valid]:
            return None, None, ("request_conflict：--授权写路径 与预留记录不一致（编号 %s）" % sid)
    if hasattr(args, "授权写路径"):
        setattr(args, "授权写路径", rec_valid)
    return rec, reservations, None


def mark_reservation_registered(rec, args, window, order):
    """在登记命令的同一 commit 里推进预留记录到 registered（不重复占号）。"""
    by = event_by(args)
    rec["状态"] = "registered"
    rec["错误"] = None
    if window:
        rec["窗口"] = window
    if order:
        rec["发单路径"] = order
    steps = rec.setdefault("步骤", {})
    steps["registered"] = step_entry("registered", True, by, "登记：" + str(rec.get("编号")))
    rec["更新时间"] = now()
    rec.setdefault("历史", []).append({
        "at": rec["更新时间"], "by": by, "步骤": "registered", "状态": "registered",
        "窗口": rec.get("窗口"),
    })


def cmd_reserve_stage(args):
    """P274：在项目锁内预留一个环节号并落 派发预留.json。

    同 requestId + 同项键 + 同指纹重放返回原记录（不改号）；同键异内容拒绝零写入。
    新预留取 max(账本已有环节号, 所有预留记录号)+1，不重用已用号、失败不释放。
    P9：目标非最具体默认只打警告；--要求最具体 或记录里的 要求最具体 才严格拒绝。
    """
    request_id = str(getattr(args, "requestId", None) or "").strip()
    item_key = reservation_item_key(args, "default")
    if request_id == "":
        return refuse("拒绝：--requestId 必填（稳定请求标识）")
    if len(request_id) > 120 or len(item_key) > 120:
        return refuse("拒绝：requestId 与 itemKey 最长 120 字符")
    prefix_arg = str(getattr(args, "前缀", None) or "").strip()
    ledger = load_ledger()
    reservations = load_reservations()
    existing = find_reservation(reservations, request_id, item_key)

    # 先做与记录无关的字段校验，再比对已有预留。
    name = str(getattr(args, "name", None) or "").strip()
    task_type_given = getattr(args, "任务类型", None)
    task_type = str(task_type_given).strip() if task_type_given is not None and str(task_type_given).strip() != "" else ""
    part = str(getattr(args, "part", None) or "P0").strip() or "P0"
    by = event_by(args)
    explicit_fp = str(getattr(args, "指纹", None) or "").strip()
    raw_paths_arg, path_arg_error = parse_write_path_args(getattr(args, "授权写路径", None))
    if path_arg_error is not None:
        return refuse("拒绝：%s" % path_arg_error)

    if existing is not None:
        compare_fields = existing
        existing_task = str(existing.get("任务类型") or "实施").strip() or "实施"
        effective_task = task_type or existing_task
        replay_paths_raw = raw_paths_arg if raw_paths_arg is not None else (
            existing.get("授权写路径") if isinstance(existing.get("授权写路径"), list) else [])
        replay_paths, replay_code, replay_error = validate_write_paths_py(
            replay_paths_raw, str(existing.get("编号") or ""), str(existing.get("名称") or ""), effective_task)
        if replay_error is not None:
            return refuse("拒绝：%s：%s" % (replay_code, replay_error))
        replay_decl, replay_decl_error = check_new_child_args(args)
        if replay_decl_error is not None:
            return refuse("拒绝：%s" % replay_decl_error)
        computed = explicit_fp or reservation_fingerprint({
            "名称": name or existing.get("名称"),
            "任务类型": effective_task,
            "授权写路径": replay_paths,
            "部分": part or existing.get("部分"),
            "目标": str(getattr(args, "目标", None) or existing.get("目标id") or "").strip(),
            "新子目标声明": replay_decl if replay_decl is not None else existing.get("新子目标"),
            "入口": str(getattr(args, "入口", None) or existing.get("入口") or "cli"),
            "调用方": by or existing.get("调用方"),
        })
        if compare_fields.get("载荷指纹") != computed:
            return refuse("拒绝：request_conflict：requestId=%s 项键=%s 已预留为 %s，内容指纹不同；"
                          "同一请求只能重放原内容，改内容请换新的 requestId/项键"
                          % (request_id, item_key, compare_fields.get("编号")))
        payload_hash = str(getattr(args, "载荷", None) or "").strip()
        if payload_hash:
            old_payload = str(compare_fields.get("载荷哈希") or "").strip()
            if old_payload and old_payload != payload_hash:
                return refuse("拒绝：request_conflict：requestId=%s 项键=%s 已预留为 %s，请求载荷不同"
                              % (request_id, item_key, compare_fields.get("编号")))
        changed = False
        if str(getattr(args, "载荷", None) or "").strip() \
                and not str(compare_fields.get("载荷哈希") or "").strip():
            compare_fields["载荷哈希"] = str(getattr(args, "载荷")).strip()
            changed = True
        for arg_name, field in (("标题", "标题"), ("发单", "发单路径"),
                                ("工作目录", "工作目录"), ("任务类型", "任务类型"),
                                ("入口", "入口")):
            value = str(getattr(args, arg_name, None) or "").strip()
            if value and value != str(compare_fields.get(field) or ""):
                compare_fields[field] = value
                changed = True
        if changed:
            compare_fields["更新时间"] = now()
            compare_fields.setdefault("历史", []).append({
                "at": now(), "by": by, "动作": "重放补全展示字段",
                "状态": compare_fields.get("状态"),
            })
            commit([(P_RESERVATION, reservations)], want_backup(args),
                   verify=lambda: verify_reservation_saved(request_id, item_key, compare_fields.get("编号")))
        print("预留：编号=%s 状态=%s requestId=%s 项键=%s 重放=1"
              % (compare_fields.get("编号"), compare_fields.get("状态"), request_id, item_key))
        print_warnings(compare_fields.get("警告"))
        return 0

    if name == "":
        return refuse("拒绝：--名称 必填（环节短名称）")
    if DIR_ILLEGAL_RE.search(name) or "\n" in name or "\r" in name or len(name) > 60:
        return refuse("拒绝：--名称 不能含 \\ / : * ? \" < > | 或换行，最长 60 字符")
    task_type = task_type or "实施"
    if task_type not in ("实施", "只读探查"):
        return refuse("拒绝：--任务类型 只能是 实施 / 只读探查")
    if not any(str(p.get("id")) == part for p in ledger.get("部分", []) if isinstance(p, dict)):
        return refuse("拒绝：部分 %s 不存在，先 add-part" % part)
    child_decl, decl_error = check_new_child_args(args)
    if decl_error is not None:
        return refuse("拒绝：%s" % decl_error)
    goal_arg = getattr(args, "目标", None)
    require_ms = bool(getattr(args, "要求最具体", False))
    goal, goal_tree, goal_error, goal_warnings = check_link_goal(
        goal_arg, require_active=True, check_specific=child_decl is None,
        require_most_specific=require_ms)
    if goal_error is not None:
        return refuse("拒绝：%s" % goal_error)
    warnings = list(goal_warnings)
    parent_goal_id = str(goal["id"]).strip()
    prefix, number, alloc_error = next_reserved_stage(ledger, reservations, prefix_arg)
    if alloc_error is not None:
        return refuse("拒绝：%s" % alloc_error)
    candidate_id = "%s%d" % (prefix, number)
    write_paths, path_code, path_error = validate_write_paths_py(
        raw_paths_arg or [], candidate_id, name, task_type)
    if path_error is not None:
        return refuse("拒绝：%s：%s" % (path_code, path_error))
    child_goal = None
    if child_decl is not None:
        tree_copy = copy.deepcopy(goal_tree)
        child_goal, _child_created, child_error = prepare_new_child_goal(
            tree_copy, parent_goal_id, child_decl, candidate_id, by, "reserve-stage", now())
        if child_error is not None:
            return refuse("拒绝：%s" % child_error)
        effective_goal_id = str(child_goal["id"]).strip()
        parent_entry = parent_goal_id
        new_child = {
            "title": child_decl["title"],
            "acceptance": child_decl["acceptance"],
            "basis": child_decl["basis"],
            "id": effective_goal_id,
        }
        links = stage_goal_links(goal_tree, candidate_id)
        if links and (len(links) > 1 or links[0] != effective_goal_id):
            return refuse(goal_conflict_message(candidate_id, links, effective_goal_id))
    else:
        effective_goal_id = parent_goal_id
        parent_entry = ""
        new_child = None
        links = stage_goal_links(goal_tree, candidate_id)
        if links and (len(links) > 1 or links[0] != parent_goal_id):
            return refuse(goal_conflict_message(candidate_id, links, parent_goal_id))
    raw_decl = child_decl if child_decl is not None else None
    fields = {
        "名称": name, "任务类型": task_type, "授权写路径": write_paths, "部分": part,
        "目标": parent_goal_id,
        "新子目标声明": raw_decl,
        "入口": str(getattr(args, "入口", None) or "cli").strip() or "cli",
        "调用方": by,
    }
    fingerprint = explicit_fp or reservation_fingerprint(fields)
    stamp = now()
    record = {
        "requestId": request_id,
        "项键": item_key,
        "载荷指纹": fingerprint,
        "入口": fields["入口"],
        "名称": name,
        "任务类型": task_type,
        "授权写路径": write_paths,
        "部分": part,
        "目标id": effective_goal_id,
        "父目标id": parent_entry,
        "新子目标": new_child,
        "调用方": by,
        "载荷哈希": str(getattr(args, "载荷", None) or "").strip() or None,
        "标题": str(getattr(args, "标题", None) or "").strip(),
        "编号": candidate_id,
        "前缀": prefix,
        "序号": number,
        "发单路径": str(getattr(args, "发单", None) or "").strip(),
        "工作目录": str(getattr(args, "工作目录", None) or "").strip(),
        "窗口": None,
        "状态": "reserved",
        "步骤": {"reserved": step_entry("reserved", True, by, "预留：" + candidate_id)},
        "结果": None,
        "错误": None,
        "要求最具体": require_ms,
        "警告": warnings,
        "创建时间": stamp,
        "更新时间": stamp,
        "历史": [{"at": stamp, "by": by, "动作": "预留编号", "状态": "reserved", "编号": candidate_id}],
    }
    reservations.setdefault("预留", []).append(record)
    commit([(P_RESERVATION, reservations)], want_backup(args),
           verify=lambda: verify_reservation_saved(request_id, item_key, candidate_id))
    print("预留：编号=%s 状态=reserved requestId=%s 项键=%s 重放=0"
          % (candidate_id, request_id, item_key))
    print_warnings(warnings)
    return 0


def _resolve_stage_status_record(args, reservations):
    sid = str(getattr(args, "编号", None) or "").strip()
    if sid:
        return reservation_by_stage_id(reservations, sid)
    request_id = str(getattr(args, "requestId", None) or "").strip()
    if request_id == "":
        return None
    item_key = getattr(args, "itemKey", None)
    if item_key is not None and str(item_key).strip() != "":
        return find_reservation(reservations, request_id, str(item_key).strip())
    matches = reservations_for_request(reservations, request_id)
    if len(matches) == 1:
        return matches[0]
    return None


def cmd_stage_status(args):
    """只读查看预留记录（--requestId/--itemKey 或 --编号；--json 输出原始 JSON）。"""
    reservations = load_reservations()
    request_id = str(getattr(args, "requestId", None) or "").strip()
    sid = str(getattr(args, "编号", None) or "").strip()
    want_json = bool(getattr(args, "json", False))
    if request_id == "" and sid == "":
        records = list(reservations.get("预留", []))
        if want_json:
            print(json.dumps(records, ensure_ascii=False))
            return 0
        if not records:
            print("没有预留记录")
            return 0
        for rec in records:
            print("%s requestId=%s 项键=%s 状态=%s 窗口=%s"
                  % (rec.get("编号"), rec.get("requestId"), rec.get("项键"),
                     rec.get("状态"), rec.get("窗口") or "无"))
        return 0
    rec = _resolve_stage_status_record(args, reservations)
    if rec is None:
        if request_id and getattr(args, "itemKey", None) in (None, "") \
                and len(reservations_for_request(reservations, request_id)) > 1:
            return refuse("拒绝：requestId=%s 有多个项键，请用 --itemKey 指定" % request_id)
        return refuse("拒绝：未找到预留记录（requestId=%s 编号=%s）" % (request_id or "-", sid or "-"))
    if want_json:
        print(json.dumps(rec, ensure_ascii=False))
        return 0
    steps = [name for name, value in (rec.get("步骤") or {}).items()
             if isinstance(value, dict) and value.get("ok")]
    print("预留：编号=%s requestId=%s 项键=%s 状态=%s 窗口=%s 步骤=%s%s"
          % (rec.get("编号"), rec.get("requestId"), rec.get("项键"), rec.get("状态"),
             rec.get("窗口") or "无", ",".join(steps) or "-",
             (" 错误=" + str(rec.get("错误"))) if rec.get("错误") else ""))
    return 0


def cmd_stage_step(args):
    """P274：推进预留记录的步骤/状态，保留号位与恢复点；只改给定字段，不重复占号。"""
    request_id = str(getattr(args, "requestId", None) or "").strip()
    if request_id == "":
        return refuse("拒绝：--requestId 必填")
    item_key = reservation_item_key(args, "")
    reservations = load_reservations()
    if item_key == "":
        matches = reservations_for_request(reservations, request_id)
        if len(matches) == 1:
            rec = matches[0]
            item_key = str(rec.get("项键") or "")
        elif len(matches) > 1:
            return refuse("拒绝：requestId=%s 有多个项键，请用 --itemKey 指定" % request_id)
        else:
            return refuse("拒绝：未找到预留记录 requestId=%s" % request_id)
    else:
        rec = find_reservation(reservations, request_id, item_key)
    if rec is None:
        return refuse("拒绝：未找到预留记录 requestId=%s 项键=%s" % (request_id, item_key))
    step = str(getattr(args, "步骤", None) or "").strip()
    if step not in RESERVATION_STEPS:
        return refuse("拒绝：--步骤 只能是 %s（收到 %s）" % (" / ".join(RESERVATION_STEPS), step or "空"))
    explicit_fp = str(getattr(args, "指纹", None) or "").strip()
    if explicit_fp and explicit_fp != rec.get("载荷指纹"):
        return refuse("拒绝：request_conflict：requestId=%s 项键=%s 指纹不一致" % (request_id, item_key))
    given_id = str(getattr(args, "id", None) or "").strip()
    if given_id and given_id != rec.get("编号"):
        return refuse("拒绝：request_conflict：环节 %s 与预留编号 %s 不一致"
                      % (given_id, rec.get("编号")))
    window = str(getattr(args, "window", None) or "").strip()
    if window and rec.get("窗口") and window != rec.get("窗口"):
        return refuse("拒绝：request_conflict：编号 %s 已绑定窗口 %s，不能改为 %s"
                      % (rec.get("编号"), rec.get("窗口"), window))
    status_arg = str(getattr(args, "状态", None) or "").strip()
    if status_arg and status_arg not in RESERVATION_STATUSES:
        return refuse("拒绝：--状态 只能是 %s" % " / ".join(RESERVATION_STATUSES))
    queue_ticket = str(getattr(args, "票据", None) or "").strip()
    queue_state = str(getattr(args, "队列状态", None) or "").strip()
    if queue_state and queue_state not in RESERVATION_QUEUE_STATES:
        return refuse("拒绝：--队列状态 只能是 %s" % " / ".join(RESERVATION_QUEUE_STATES))
    queue_reason = getattr(args, "原因", None)
    queue_reason = None if queue_reason is None else (str(queue_reason).strip() or None)
    rec_ticket = str(rec.get("票据") or "").strip()
    if queue_ticket and rec_ticket and queue_ticket != rec_ticket:
        return refuse("拒绝：request_conflict：编号 %s 的票据 %s 与 %s 不一致"
                      % (rec.get("编号"), rec_ticket, queue_ticket))
    error_text = getattr(args, "错误", None)
    error_text = None if error_text is None else (str(error_text).strip() or None)
    by = event_by(args)
    result_raw = getattr(args, "结果", None)
    result_value = parse_result_value(result_raw)
    result_is_failed = isinstance(result_value, dict) and result_value.get("ok") is not True

    steps = rec.setdefault("步骤", {})
    previous = steps.get(step) if isinstance(steps.get(step), dict) else {}
    desired_ok = error_text is None
    new_entry = step_entry(step, desired_ok, by, error=error_text)
    if result_raw is not None and result_value is not None:
        new_entry["detail"] = result_value
    changed = False
    if desired_ok:
        if previous.get("ok") is not True:
            changed = True
    elif previous.get("ok") is not False or previous.get("error") != error_text:
        changed = True
    if previous.get("ok") is not desired_ok or previous.get("error") != error_text \
            or (result_raw is not None and previous.get("detail") != (result_value if result_value is not None else previous.get("detail"))):
        changed = True
    if changed:
        steps[step] = new_entry
    for arg_name, field in (("发单", "发单路径"), ("工作目录", "工作目录"), ("标题", "标题")):
        value = str(getattr(args, arg_name, None) or "").strip()
        if value and value != str(rec.get(field) or ""):
            rec[field] = value
            changed = True
    if window and rec.get("窗口") != window:
        rec["窗口"] = window
        changed = True
    if result_raw is not None and rec.get("结果") != result_value:
        rec["结果"] = result_value
        changed = True
    if error_text is None:
        new_status = status_arg or RESERVATION_STEP_STATUS.get(step, rec.get("状态"))
        if rec.get("错误") is not None and desired_ok \
                and not (queue_state == "done" and result_is_failed):
            rec["错误"] = None
            changed = True
    else:
        new_status = status_arg or ("blocked" if step == "blocked" else
                                    ("failed" if step in ("opening", "window_opened", "reserved") else "partial"))
        if rec.get("错误") != error_text:
            rec["错误"] = error_text
            changed = True
    if status_arg:
        new_status = status_arg
    elif queue_state:
        if queue_state in ("skipped", "failed"):
            new_status = "failed"
        elif queue_state == "blocked":
            new_status = "blocked"
        elif queue_state == "queued":
            new_status = "queued"
        elif queue_state == "done":
            if result_is_failed:
                new_status = "failed" if rec.get("状态") in ("queued", "reserved") else rec.get("状态")
            else:
                new_status = "done"
    if rec.get("状态") != new_status:
        rec["状态"] = new_status
        changed = True
    queue_changed = False
    if queue_ticket or queue_state or queue_reason:
        old_queue = rec.get("队列") if isinstance(rec.get("队列"), dict) else {}
        new_queue = dict(old_queue)
        effective_ticket = queue_ticket or rec_ticket or str(old_queue.get("票据") or "").strip()
        if effective_ticket:
            new_queue["票据"] = effective_ticket
            if rec.get("票据") != effective_ticket:
                rec["票据"] = effective_ticket
                changed = True
        if queue_state:
            new_queue["状态"] = queue_state
        if queue_reason:
            new_queue["原因"] = queue_reason
        if error_text is not None:
            new_queue["错误"] = error_text
        if result_raw is not None and result_value is not None:
            new_queue["结果"] = result_value
        if new_queue != old_queue:
            rec["队列"] = new_queue
            queue_changed = True
            changed = True
    if changed:
        stamp = now()
        if queue_changed and isinstance(rec.get("队列"), dict):
            rec["队列"]["更新时间"] = stamp
        rec["更新时间"] = stamp
        rec.setdefault("历史", []).append({
            "at": stamp, "by": by, "步骤": step, "状态": rec.get("状态"),
            "ok": desired_ok, **({"错误": error_text} if error_text else {}),
            **({"票据": rec.get("票据")} if (queue_ticket or queue_state) and rec.get("票据") else {}),
            **({"队列状态": queue_state} if queue_state else {}),
        })
        commit([(P_RESERVATION, reservations)], want_backup(args),
               verify=lambda: verify_reservation_saved(request_id, item_key, rec.get("编号")))
    print("进度：编号=%s requestId=%s 项键=%s 步骤=%s 状态=%s%s"
          % (rec.get("编号"), request_id, item_key, step, rec.get("状态"),
             "" if changed else "（未变化）"))
    return 0


def cmd_add_stage(args):
    ledger = load_ledger()
    warnings = []
    rec, reservations, reserve_error = apply_reserved_record(args, warnings=warnings)
    if reserve_error is not None:
        return refuse("拒绝：%s" % reserve_error)
    raw_scope_paths, scope_path_error = parse_write_path_args(getattr(args, "授权写路径", None))
    if scope_path_error is not None:
        return refuse("拒绝：%s" % scope_path_error)
    given_scope_mode = str(getattr(args, "任务模式", None) or "").strip() or None
    if given_scope_mode is not None and given_scope_mode not in TASK_MODE_VALUES:
        return refuse("拒绝：--任务模式 只能是 实施 / 只读探查")
    if rec is None:
        if not str(getattr(args, "id", None) or "").strip():
            return refuse("拒绝：--id 必填（旧入口无 --requestId 时）")
        if not str(getattr(args, "name", None) or "").strip():
            return refuse("拒绝：--name 必填（旧入口无 --requestId 时）")
        if not str(getattr(args, "目标", None) or "").strip():
            return refuse("拒绝：--目标 必填（旧入口无 --requestId 时）")
    goal_arg = getattr(args, "目标", None)
    child_decl, decl_error = check_new_child_args(args)
    if decl_error is not None:
        return refuse("拒绝：%s" % decl_error)
    require_ms = bool(getattr(args, "要求最具体", False)) or bool(rec and rec.get("要求最具体"))
    goal, goal_tree, goal_error, goal_warnings = check_link_goal(
        goal_arg, require_active=True, check_specific=child_decl is None,
        require_most_specific=require_ms)
    if goal_error is not None:
        return refuse("拒绝：%s" % goal_error)
    warnings.extend(goal_warnings)
    goal_id = goal["id"].strip()
    parent_goal_id = goal_id
    if find_stage(ledger, args.id) is not None:
        return refuse("拒绝：环节 %s 已存在" % args.id)
    # P9（L11）：旧入口只拒绝已存在/已预留的编号；未使用但小于最大号的编号放行。
    bad_id = check_new_stage_id(ledger, args.id) if rec is None else None
    if bad_id:
        return refuse(bad_id)
    if not any(p.get("id") == args.part for p in ledger["部分"]):
        return refuse("拒绝：部分 %s 不存在，先 add-part" % args.part)
    linked = stage_goal_links(goal_tree, args.id)
    if child_decl is not None:
        if linked:
            return refuse(goal_conflict_message(args.id, linked, goal_id))
    elif linked and (len(linked) > 1 or linked[0] != goal_id):
        return refuse(goal_conflict_message(args.id, linked, goal_id))
    plans, plan_changed, plan_note = None, False, ""
    plan_arg = getattr(args, "计划", None)
    if plan_arg is not None:
        plans = load_plans()
        plan_changed, plan_warning, plan_note = assign_plan_to_stage(
            plans, plan_arg, args.id, False, now(), event_by(args))
        if plan_warning:
            warnings.append(plan_warning)
    child_goal, child_created = None, False
    if child_decl is not None:
        child_goal, child_created, child_error = prepare_new_child_goal(
            goal_tree, parent_goal_id, child_decl, args.id, event_by(args), "add-stage", now())
        if child_error is not None:
            return refuse("拒绝：%s" % child_error)
        goal_id = child_goal["id"].strip()
    tree_changed = False
    if child_goal is not None:
        if append_goal_stage(child_goal, args.id):
            tree_changed = True
        if child_created:
            tree_changed = True
    elif append_goal_stage(goal, args.id):
        tree_changed = True
    window = getattr(args, "窗口", None) or None
    scope_fields = {}
    if given_scope_mode is not None or raw_scope_paths is not None:
        if given_scope_mode is None:
            return refuse("拒绝：write_manifest_invalid：给 --授权写路径 时必须同时给 --任务模式")
        scope_paths, scope_code, scope_error = validate_write_paths_py(
            raw_scope_paths or [], args.id, args.name, given_scope_mode)
        if scope_error is not None:
            return refuse("拒绝：%s：%s" % (scope_code, scope_error))
        scope_fields = {TASK_MODE_FIELD: given_scope_mode, WRITE_PATHS_FIELD: scope_paths}
    stage_entry = {
        "id": args.id,
        "部分": args.part,
        "名称": args.name,
        "目录": stage_dir_name(args.id, args.name),
        "状态": "未发",
        "退回次数": 0,
        "员工窗口": window,
        "开窗时间": None,
        "最近动作": now(),
        "发单": order_value(args),
        "回执": None,
    }
    stage_entry.update(scope_fields)
    ledger["环节"].append(stage_entry)
    raw_ledger = read_bytes(P_LEDGER)
    raw_tree = read_bytes(P_GOAL_TREE) if tree_changed else None
    raw_plan = read_bytes(P_PLAN) if plan_changed else None
    raw_reservation = read_bytes(P_RESERVATION) if rec is not None else None
    backup = want_backup(args)
    if tree_changed and backup:
        try:
            backup_file(P_GOAL_TREE)
            prune_backups()
        except OSError as e:
            raise LedgerError("留底失败：%s；这次写入已放弃，账本与目标树未动" % one_line(e))
    changes = [(P_LEDGER, ledger)]
    if tree_changed:
        changes.append((P_GOAL_TREE, goal_tree))
    if plan_changed:
        changes.append((P_PLAN, plans))
    if rec is not None:
        mark_reservation_registered(rec, args, window, order_value(args))
        changes.append((P_RESERVATION, reservations))
    if plan_changed:
        def verify_add_stage_plan():
            verify_plan_saved(plans)

        commit(changes, backup, verify=verify_add_stage_plan)
    else:
        commit(changes, backup)
    if tree_changed:
        try:
            verify_goal_stage_linked(goal_id, args.id)
        except LedgerError as e:
            try:
                restore(P_LEDGER, raw_ledger)
                restore(P_GOAL_TREE, raw_tree)
                if plan_changed:
                    restore(P_PLAN, raw_plan)
                if rec is not None:
                    restore(P_RESERVATION, raw_reservation)
            except OSError as e2:
                raise LedgerError("写后回读 目标树.json 失败：%s；回滚也失败（%s），需要人工核对"
                                  % (one_line(e), one_line(e2)))
            raise LedgerError("写后回读 目标树.json 失败：%s；本次写入已回滚，%s"
                              % (one_line(e), "账本、目标树与计划未变" if plan_changed else "账本与目标树未变"))
        if backup:
            backup_goal_tree_quietly()
    goal_part = "　目标=%s" % goal_id
    if child_goal is not None and goal_id != parent_goal_id:
        goal_part += "（总控拆解自 %s）" % parent_goal_id
    print("加环节：%s（未发）　目录=%s%s　下一步：touch/attach 登记窗口"
          % (args.id, stage_dir_name(args.id, args.name), goal_part))
    if plan_note:
        print(plan_note)
    print_warnings(warnings)
    return 0


def cmd_touch(args):
    ledger = load_ledger()
    stage = find_stage(ledger, args.id)
    if stage is None:
        return refuse("拒绝：环节 %s 不存在" % args.id)
    stage["员工窗口"] = args.window
    if not stage.get("开窗时间"):
        stage["开窗时间"] = now()
    stage["最近动作"] = now()
    switch, changed = prepare_dispatch(args.window)
    changes = [(P_LEDGER, ledger)]
    if changed:
        changes.append((P_SWITCH, switch))
    commit(changes, want_backup(args))
    record_event(args, "stage", args.id, note="touch：记窗口 %s" % args.window)
    print("记窗：%s 员工窗口=%s　指挥开关=%s　下一步：等回执"
          % (args.id, args.window, "本次新开" if changed else "原本已开"))
    return 0


def cmd_set_window(args):
    """只改 员工窗口 一个字段：补登记用，不算该环节的动作。

    不动 最近动作、开窗时间、状态，也不碰指挥开关（那是 touch 的事）。
    --session 传空串就是清掉指向，写 null（与老数据同形），退出码 0；
    环节不存在退出码 2，账本一个字节不动。
    """
    ledger = load_ledger()
    stage = find_stage(ledger, args.id)
    if stage is None:
        return refuse("拒绝：环节 %s 不存在" % args.id)
    old = stage.get("员工窗口")
    new = args.session or None
    stage["员工窗口"] = new
    write_json(P_LEDGER, ledger, want_backup(args))
    record_event(args, "stage", args.id,
                 note="set-window：%s → %s" % (old or "无", new or "无"))
    print("记窗：%s 员工窗口=%s → %s（最近动作未改）" % (args.id, old, new))
    return 0


def regenerate_brief():
    """跑同目录的 简报生成.py，让 简报.md 跟上账本；失败抛一行能看懂的错误。

    P291：改走 ensure_derived(only=["简报"])，同一摘要只跑一次；失败时把错误交给
    attach 的既有回滚分支（由调用方清理脏集/待刷新）。
    """
    result = ensure_derived(only=["简报"], reason="attach")
    if "简报" in (result.get("refreshed") or []) or "简报" in (result.get("skipped") or []):
        return P_BRIEF
    if "简报" in (result.get("pending") or []):
        detail = (result.get("errors") or {}).get("简报", "派生刷新失败")
        if not os.path.exists(BRIEF_SCRIPT):
            detail = ("找不到 %s（本工程账本目录里没有它；attach 加 --no-brief 可跳过这一步）"
                      % os.path.basename(BRIEF_SCRIPT))
        raise LedgerError("重生成简报失败：%s" % detail)
    raise LedgerError("重生成简报失败：%s"
                      % ((result.get("errors") or {}).get("参数") or "派生刷新失败"))


def regenerate_index():
    """跑同目录的 摘要索引生成.py 重生 账本\\索引\\（P162）。

    自动更新是派生视图，不能反过来连累记账：脚本缺失、超时、报错都只向 stderr
    打一行警告并返回 False，不抛异常、不改调用方的退出码与 stdout。
    """
    try:
        if not os.path.exists(INDEX_SCRIPT):
            sys.stderr.write("警告：重生成摘要索引失败：找不到 %s\n"
                             % os.path.basename(INDEX_SCRIPT))
            return False
        env = dict(os.environ)
        env["PYTHONIOENCODING"] = "utf-8"
        try:
            proc = subprocess.run(
                [sys.executable, INDEX_SCRIPT], cwd=BASE, env=env,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        except subprocess.TimeoutExpired:
            raise LedgerError("%s 跑了 30 秒还没结束" % os.path.basename(INDEX_SCRIPT))
        except OSError as e:
            raise LedgerError(one_line(e))
        if proc.returncode != 0:
            text = ((proc.stderr or b"").decode("utf-8", "replace").strip()
                    or (proc.stdout or b"").decode("utf-8", "replace").strip())
            raise LedgerError("退出码 %d：%s"
                              % (proc.returncode, one_line(text) or "脚本没输出"))
        return True
    except Exception as e:
        try:
            sys.stderr.write("警告：重生成摘要索引失败：%s\n" % one_line(e))
        except Exception:
            pass
        return False


CRITERIA_TITLE_RE = re.compile(r"^##[ \t]*判据")
CRITERIA_END_RE = re.compile(r"^##(?:\s|$)")
CRITERIA_ITEM_RE = re.compile(r"^\s*(?:(\d+)[.、]|[-*][ \t]+)")
SUBJECTIVE_MARKS = ("〔主观〕", "【主观】", "[主观]")


def split_criteria(text):
    """把发单的 `## 判据` 小节切成条目，返回 [{"label": 条目号, "text": 全文}]；没有小节返回 None。

    小节从 `## 判据……` 那行之后开始，到下一个 `## ` 标题为止（`###` 小标题算在小节里）。
    条目以 `1.` / `1、` / `- ` / `* ` 开头；不以条目开头的非空行并进上一条（跨行条目）。
    label 取条目自己的编号，`- ` 这种没编号的取它的位置号（1 起）。
    """
    lines = text.splitlines()
    start = None
    for i, line in enumerate(lines):
        if CRITERIA_TITLE_RE.match(line.strip()):
            start = i + 1
            break
    if start is None:
        return None
    items = []
    for line in lines[start:]:
        stripped = line.strip()
        if CRITERIA_END_RE.match(stripped):
            break
        head = CRITERIA_ITEM_RE.match(line)
        if head:
            label = head.group(1) or str(len(items) + 1)
            items.append({"label": label, "text": line[head.end():].strip()})
        elif items and stripped:
            items[-1]["text"] += "\n" + stripped
    return items


def criteria_ok(text):
    """一条判据算不算有复跑入口：反引号命令、盘符或斜杠路径、或显式标 〔主观〕。"""
    if any(mark in text for mark in SUBJECTIVE_MARKS):
        return True
    if re.search(r"`[^`]+`", text, re.S):
        return True
    if re.search(r"[A-Za-z]:[\\/]", text):
        return True
    return ("/" in text) or ("\\" in text)


def check_order_gate_detail(order):
    """P148/P9 的发单门禁：返回 (拒绝原因 或 None, 判据条数, 主观条数, 警告列表)。

    P9（L16）：文件不存在/不可读、缺 `## 判据` 小节、该小节为空（0 条）仍拒绝；
    任一条缺命令/路径/〔主观〕只进警告列表，不阻断登记。
    不传 --order 时放行（老脚本兼容），返回 (None, 0, 0, [])。
    """
    if not order:
        return None, 0, 0, []
    path = order if os.path.isabs(order) else os.path.join(
        os.path.dirname(os.path.dirname(P_LEDGER)), order)
    if not os.path.isfile(path):
        return "拒绝：发单文件不存在（%s）；先写发单再登记" % order, 0, 0, []
    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
    except Exception as e:
        return "拒绝：读不了发单文件（%s）：%s" % (order, e), 0, 0, []
    items = split_criteria(text)
    if items is None:
        return ("拒绝：发单 %s 缺「## 判据（我会逐条复算）」小节（照 总控\\发单\\00_发单模板.md 补）："
                "每条判据都要带 `命令` 或证据路径，纯主观判断在条目里标 〔主观〕。" % order), 0, 0, []
    if not items:
        return ("拒绝：发单 %s 的「## 判据」小节一条都没写；至少写一条带复跑入口的判据"
                "（`命令`、证据路径，或标 〔主观〕）。" % order), 0, 0, []
    subjective = 0
    bad = []
    for item in items:
        if any(mark in item["text"] for mark in SUBJECTIVE_MARKS):
            subjective += 1
            continue
        if criteria_ok(item["text"]):
            continue
        bad.append(item)
    warnings = []
    if bad:
        parts = []
        for item in bad:
            parts.append("第 %s 条「%s」" % (item["label"], one_line(item["text"])[:40]))
        warnings.append(
            "警告：发单 %s 的「## 判据」有 %d 条缺命令/证据落点（共 %d 条；不阻断，仍登记）：%s；"
            "可补 `命令`、证据路径（形如 成品\\证据\\01_xx.txt）或标 〔主观〕"
            % (order, len(bad), len(items), "、".join(parts)))
    return None, len(items), subjective, warnings


def check_order_gate(order):
    """发单门禁（P148）：返回原因字符串 = 拒绝，None = 放行。

    P148 查 `## 判据` 小节每条有没有复跑入口。
    不传 --order 时放行（老脚本兼容）；传了但文件不存在也拒绝。
    """
    return check_order_gate_detail(order)[0]


def cmd_attach(args):
    """开窗后一条命令登记：建环节 → 记窗口 → 推到已发 → 重生成简报；幂等（P80）。

    四步在 main 取的那把文件锁里一次做完。环节不存在就按 --part 建（初始 未发）；
    有 --window 才记窗口（并像 touch 一样打开该会话的指挥，写盘与账本同一次 commit）；
    状态从 未发 推到 已发，别的一律不动（进行中 / 待验收 / pass 不回退）。
    幂等：环节已在、窗口相同（或不传窗口）、状态已不是 未发 → 一行「已存在」，
    一个字节不写，简报也不重生成。建环节时 --part 必须已在账本里，缺了退出码 2、不写任何文件；
    建环节的编号与 add-stage 过同一条编号校验（P123），不合规同样退出码 2、不写任何文件。
    简报生成失败时把账本与开关回滚到调用前，重跑一次还能把四步都走完。
    流水（P137）：整次登记只记一行，from 取登记前的状态（新建就是 未发），
    to 取登记后的状态，note 里写这次做了哪几步；账本没写成就不记。
    P191：--目标 <稳定内部id> 只挂到 source=confirmed 且 status=active 的目标，把环节编号
    追加进该目标 stageIds（去重保序），与账本/开关同一次 commit；写前校验不通过一字节不写。
    已挂在别的目标下时拒绝并提示先用 link-stages 改挂；同一目标重放幂等；简报失败时
    账本、开关与目标树一起回滚到调用前。
    """
    ledger = load_ledger()
    warnings = []
    rec, reservations, reserve_error = apply_reserved_record(args, warnings=warnings)
    if reserve_error is not None:
        return refuse("拒绝：%s" % reserve_error)
    raw_scope_paths, scope_path_error = parse_write_path_args(getattr(args, "授权写路径", None))
    if scope_path_error is not None:
        return refuse("拒绝：%s" % scope_path_error)
    given_scope_mode = str(getattr(args, "任务模式", None) or "").strip() or None
    if given_scope_mode is not None and given_scope_mode not in TASK_MODE_VALUES:
        return refuse("拒绝：--任务模式 只能是 实施 / 只读探查")
    if rec is None:
        if not str(getattr(args, "id", None) or "").strip():
            return refuse("拒绝：--id 必填（旧入口无 --requestId 时）")
        if not str(getattr(args, "name", None) or "").strip():
            return refuse("拒绝：--name 必填（旧入口无 --requestId 时）")
        if not str(getattr(args, "目标", None) or "").strip():
            return refuse("拒绝：--目标 必填（旧入口无 --requestId 时）")
    window = getattr(args, "window", None) or None
    order = getattr(args, "order", None)
    gate, criteria_total, criteria_subjective, gate_warnings = check_order_gate_detail(order)
    if gate:
        return refuse(gate)
    warnings.extend(gate_warnings)
    goal_arg = getattr(args, "目标", None)
    child_decl, decl_error = check_new_child_args(args)
    if decl_error is not None:
        return refuse("拒绝：%s" % decl_error)
    require_ms = bool(getattr(args, "要求最具体", False)) or bool(rec and rec.get("要求最具体"))
    goal, goal_tree, goal_error, goal_warnings = check_link_goal(
        goal_arg, require_active=True, check_specific=child_decl is None,
        require_most_specific=require_ms)
    if goal_error is not None:
        return refuse("拒绝：%s" % goal_error)
    warnings.extend(goal_warnings)
    goal_id = goal["id"].strip()
    parent_goal_id = goal_id
    links = stage_goal_links(goal_tree, args.id)
    child_goal, child_created = None, False
    if child_decl is not None:
        child_goal, child_created, child_error = prepare_new_child_goal(
            goal_tree, parent_goal_id, child_decl, args.id, event_by(args), "attach", now())
        if child_error is not None:
            return refuse("拒绝：%s" % child_error)
        goal_id = child_goal["id"].strip()
        if links and (len(links) > 1 or links[0] != goal_id):
            return refuse(goal_conflict_message(args.id, links, goal_id))
        goal_link_needed = goal_id not in (child_goal.get("stageIds") or [])
    else:
        if links and (len(links) > 1 or links[0] != goal_id):
            return refuse(goal_conflict_message(args.id, links, goal_id))
        goal_link_needed = goal_id not in links
    part = (getattr(args, "part", None) or "").strip() or "P0"
    no_brief = bool(getattr(args, "no_brief", False))
    stage = find_stage(ledger, args.id)
    stage_existed = stage is not None
    before_state = stage.get("状态") if isinstance(stage, dict) else "未发"
    scope_update = None
    if given_scope_mode is not None or raw_scope_paths is not None:
        existing_mode = str(stage.get("任务模式") or "").strip() if isinstance(stage, dict) else ""
        effective_mode = given_scope_mode or existing_mode
        if effective_mode not in TASK_MODE_VALUES:
            return refuse("拒绝：write_manifest_invalid：给 --授权写路径 时必须能确认任务模式（给 --任务模式 或账本已有）")
        existing_paths = stage.get("授权写路径") if isinstance(stage, dict) and isinstance(stage.get("授权写路径"), list) else []
        base_paths = raw_scope_paths if raw_scope_paths is not None else existing_paths
        if isinstance(stage, dict) and str(stage.get("目录") or "").strip():
            own_dir = os.path.basename(os.path.normpath(str(stage.get("目录"))))
        else:
            own_dir = os.path.basename(os.path.normpath(stage_dir_name(args.id, args.name)))
        paths_val, scope_code, scope_error = validate_write_paths_py(
            base_paths, args.id, args.name, effective_mode, own_stage_dir=own_dir)
        if scope_error is not None:
            return refuse("拒绝：%s：%s" % (scope_code, scope_error))
        scope_update = (effective_mode, paths_val)
    actions = []
    changed = False
    if stage is None:
        bad_id = None if rec is not None else check_new_stage_id(ledger, args.id)
        if bad_id:
            return refuse(bad_id)
        if not any(p.get("id") == part for p in ledger.get("部分", [])):
            return refuse("拒绝：部分 %s 不存在，先 add-part --id %s --name 名称，"
                          "或用 --part 指一个已有的部分" % (part, part))
        stage = {
            "id": args.id,
            "部分": part,
            "名称": args.name,
            "目录": stage_dir_name(args.id, args.name),
            "状态": "未发",
            "退回次数": 0,
            "员工窗口": None,
            "开窗时间": None,
            "最近动作": now(),
            "发单": order,
            "回执": None,
        }
        if scope_update is not None:
            stage[TASK_MODE_FIELD] = scope_update[0]
            stage[WRITE_PATHS_FIELD] = scope_update[1]
        ledger["环节"].append(stage)
        changed = True
        actions.append("建环节")
    # 已有环节：名称与部分以账本为准，不覆盖；这里只补窗口、发单、状态这三件
    if window and stage.get("员工窗口") != window:
        stage["员工窗口"] = window
        if not stage.get("开窗时间"):
            stage["开窗时间"] = now()
        stage["最近动作"] = now()
        changed = True
        actions.append("记窗口")
    if scope_update is not None:
        if stage.get(TASK_MODE_FIELD) != scope_update[0]:
            stage[TASK_MODE_FIELD] = scope_update[0]
            changed = True
            actions.append("记任务模式")
        if stage.get(WRITE_PATHS_FIELD) != scope_update[1]:
            stage[WRITE_PATHS_FIELD] = scope_update[1]
            changed = True
            actions.append("记授权写路径")
    if order and stage.get("发单") != order:
        stage["发单"] = order
        stage["最近动作"] = now()
        changed = True
        actions.append("记发单")
    if stage.get("状态") == "未发":
        stage["状态"] = "已发"
        stage["最近动作"] = now()
        changed = True
        actions.append("未发→已发")
    if goal_link_needed:
        changed = True
        actions.append("挂目标")
    if child_created:
        actions.append("拆解子目标")
    plans, plan_changed, plan_note = None, False, ""
    plan_arg = getattr(args, "计划", None)
    if plan_arg is not None:
        plans = load_plans()
        plan_changed, plan_warning, plan_note = assign_plan_to_stage(
            plans, plan_arg, args.id, stage_existed, now(), event_by(args))
        if plan_warning:
            warnings.append(plan_warning)
        if plan_changed:
            changed = True
            actions.append("挂计划")
    rec_needs_update = bool(rec is not None and (
        rec.get("状态") != "registered"
        or not (rec.get("步骤") or {}).get("registered", {}).get("ok")
        or (window and rec.get("窗口") != window)
        or (order and rec.get("发单路径") != order)))
    if rec_needs_update:
        changed = True
        actions.append("推进预留")
    if not changed:
        print("已存在：id=%s 状态=%s 窗口=%s 目标=%s（未改动）"
              % (stage.get("id"), stage.get("状态"), stage.get("员工窗口") or "无", goal_id))
        if plan_note:
            print(plan_note)
        print_warnings(warnings)
        return 0
    if goal_link_needed:
        append_goal_stage(child_goal if child_goal is not None else goal, args.id)
    switch, switch_changed = prepare_dispatch(window)
    raw_ledger = read_bytes(P_LEDGER)
    raw_switch = read_bytes(P_SWITCH) if switch_changed else None
    raw_tree = read_bytes(P_GOAL_TREE) if goal_link_needed else None
    raw_plan = read_bytes(P_PLAN) if plan_changed else None
    raw_reservation = read_bytes(P_RESERVATION) if rec_needs_update else None
    changes = [(P_LEDGER, ledger)]
    if switch_changed:
        changes.append((P_SWITCH, switch))
    if goal_link_needed:
        changes.append((P_GOAL_TREE, goal_tree))
    if plan_changed:
        changes.append((P_PLAN, plans))
    if rec_needs_update:
        mark_reservation_registered(rec, args, window, order)
        changes.append((P_RESERVATION, reservations))
    backup = want_backup(args)
    if goal_link_needed and backup:
        try:
            backup_file(P_GOAL_TREE)
            prune_backups()
        except OSError as e:
            raise LedgerError("留底失败：%s；这次写入已放弃，账本与目标树未动" % one_line(e))

    def rollback_registration():
        restore(P_LEDGER, raw_ledger)
        if switch_changed:
            restore(P_SWITCH, raw_switch)
        if goal_link_needed:
            restore(P_GOAL_TREE, raw_tree)
        if plan_changed:
            restore(P_PLAN, raw_plan)
        if rec_needs_update:
            restore(P_RESERVATION, raw_reservation)

    pending_before = load_pending_items()
    pending_existed_before = os.path.exists(P_DERIVED_PENDING)

    def restore_derived_after_rollback():
        # P291：回滚后不留下按回滚前状态生成的脏集或待刷新项。
        _DIRTY_JOBS.clear()
        try:
            if load_pending_items() != pending_before:
                if not pending_before and not pending_existed_before:
                    try:
                        os.unlink(P_DERIVED_PENDING)
                    except OSError:
                        save_pending_items(pending_before)
                else:
                    save_pending_items(pending_before)
        except Exception:
            pass

    if plan_changed:
        def verify_attach_plan():
            verify_plan_saved(plans)

        commit(changes, backup, verify=verify_attach_plan)
    else:
        commit(changes, backup)
    if goal_link_needed:
        try:
            verify_goal_stage_linked(goal_id, args.id)
        except LedgerError as e:
            try:
                rollback_registration()
            except OSError as e2:
                raise LedgerError("%s；回滚也失败（%s），需要人工核对" % (one_line(e), one_line(e2)))
            restore_derived_after_rollback()
            raise LedgerError("%s；本次写入已回滚，账本与目标树未变" % one_line(e))
    brief = "未重生成（--no-brief）"
    if not no_brief:
        try:
            regenerate_brief()
        except LedgerError as e:
            try:
                rollback_registration()
            except OSError as e2:
                raise LedgerError("%s；回滚账本也失败（%s），需要人工核对"
                                  % (one_line(e), one_line(e2)))
            restore_derived_after_rollback()
            if goal_link_needed:
                raise LedgerError("%s；本次登记已回滚，账本与目标树未变" % one_line(e))
            raise LedgerError("%s；本次登记已回滚，账本未变" % one_line(e))
        brief = "已重生成"
    if goal_link_needed and backup:
        backup_goal_tree_quietly()
    record_event(args, "stage", stage.get("id"), before_state, stage.get("状态"),
                 round_no=stage.get("退回次数") or 0,
                 note="attach：" + "+".join(actions))
    goal_note = goal_id
    if child_goal is not None and goal_id != parent_goal_id:
        goal_note += "（总控拆解自 %s）" % parent_goal_id
    print("登记：id=%s 状态=%s 窗口=%s 目标=%s 动作=%s 简报=%s　下一步：等回执"
          % (stage.get("id"), stage.get("状态"), stage.get("员工窗口") or "无",
             goal_note, "+".join(actions), brief))
    if plan_note:
        print(plan_note)
    print_warnings(warnings)
    return 0


def cmd_backfill_stage_scope(args):
    """P284：给在办/历史环节回填结构化 任务模式 与 授权写路径（幂等、先全量校验、零副作用）。"""
    ids = [str(item or "").strip() for item in (getattr(args, "id", None) or [])]
    ids = [item for item in ids if item != ""]
    if not ids:
        return refuse("拒绝：--id 必填（可重复给多个环节）")
    raw_paths, path_error = parse_write_path_args(getattr(args, "授权写路径", None))
    if path_error is not None:
        return refuse("拒绝：%s" % path_error)
    given_mode = str(getattr(args, "任务模式", None) or "").strip() or None
    if given_mode is not None and given_mode not in TASK_MODE_VALUES:
        return refuse("拒绝：--任务模式 只能是 实施 / 只读探查")
    if given_mode is None and raw_paths is None:
        return refuse("拒绝：至少给 --任务模式 或 --授权写路径 之一")
    ledger = load_ledger()
    planned = []
    missing = []
    for sid in ids:
        stage = find_stage(ledger, sid)
        if stage is None:
            missing.append(sid)
            continue
        existing_mode = str(stage.get(TASK_MODE_FIELD) or "").strip() or None
        effective_mode = given_mode or existing_mode
        if effective_mode not in TASK_MODE_VALUES:
            return refuse("拒绝：write_manifest_invalid：环节 %s 任务模式未登记，回填必须明确给 --任务模式" % sid)
        existing_paths = stage.get(WRITE_PATHS_FIELD) if isinstance(stage.get(WRITE_PATHS_FIELD), list) else []
        base_paths = raw_paths if raw_paths is not None else existing_paths
        if str(stage.get("目录") or "").strip():
            own_dir = os.path.basename(os.path.normpath(str(stage.get("目录"))))
        else:
            own_dir = os.path.basename(os.path.normpath(stage_dir_name(sid, str(stage.get("名称") or ""))))
        paths, code, error = validate_write_paths_py(
            base_paths, sid, str(stage.get("名称") or ""), effective_mode, own_stage_dir=own_dir)
        if error is not None:
            return refuse("拒绝：%s：%s" % (code, error))
        planned.append((sid, stage, effective_mode, paths))
    if missing:
        return refuse("拒绝：环节不存在：%s；本次一个字节都没写" % "、".join(missing))
    changed_any = False
    for sid, stage, mode, paths in planned:
        if stage.get(TASK_MODE_FIELD) != mode:
            stage[TASK_MODE_FIELD] = mode
            changed_any = True
        if stage.get(WRITE_PATHS_FIELD) != paths:
            stage[WRITE_PATHS_FIELD] = paths
            changed_any = True
    if not changed_any:
        print("回填：未变化（%s 已有相同 任务模式/授权写路径）" % "、".join(ids))
        return 0
    commit([(P_LEDGER, ledger)], want_backup(args))
    for sid, stage, mode, paths in planned:
        print("回填：id=%s 任务模式=%s 授权写路径=%s"
              % (sid, stage.get(TASK_MODE_FIELD), json.dumps(stage.get(WRITE_PATHS_FIELD), ensure_ascii=False)))
    return 0


# ---------- P256：待处理新口径校验、独立入口、同笔收销与存量改写 ----------

def _debt_required_text(value, label):
    """必填文本：必须是字符串、去首尾空白后非空；不限字数。返回 (text, error)。"""
    if not isinstance(value, str) or value.strip() == "":
        return None, "「%s」必填且必须是非空字符串" % label
    return value.strip(), None


def _debt_optional_text(value, label):
    """可选文本：None 当空串；非字符串拒绝；字符串去首尾空白。返回 (text, error)。"""
    if value is None:
        return "", None
    if not isinstance(value, str):
        return None, "「%s」必须是字符串" % label
    return value.strip(), None


def _goal_active_confirmed_problem(goal_id, tree):
    """P256：关联目标必须是 目标树.json 里 source=confirmed、status=active 的目标。"""
    goals = tree.get("goals") if isinstance(tree, dict) else None
    hit = None
    for goal in goals or []:
        if isinstance(goal, dict) and str(goal.get("id") or "").strip() == goal_id:
            hit = goal
            break
    if hit is None:
        return "目标 %s 不在 目标树.json 里" % one_line(goal_id)
    source = str(hit.get("source") or "").strip()
    if source != "confirmed":
        return "目标 %s 不是正式确认目标（source=%s）" % (one_line(goal_id), source or "空")
    status = str(hit.get("status") or "").strip()
    if status != "active":
        return "目标 %s 不是进行中（status=%s）" % (one_line(goal_id), status or "空")
    return None


def validate_debt_fields(raw, goal_id=None):
    """校验一条待处理的新字段；返回 (normalized, error)，无副作用。"""
    if not isinstance(raw, dict):
        return None, "待处理条目必须是对象"
    values = {}
    for field in ("类型", "标题", "影响", "下一步"):
        text, error = _debt_required_text(raw.get(field), field)
        if error is not None:
            return None, error
        values[field] = text
    if values["类型"] not in DEBT_TYPES:
        return None, "类型只能是 %s（收到 %s）" % (" / ".join(DEBT_TYPES), one_line(values["类型"]))
    detail, error = _debt_optional_text(raw.get("细节"), "细节")
    if error is not None:
        return None, error
    values["细节"] = detail
    if goal_id is not None:
        text, error = _debt_required_text(goal_id, "关联目标")
        if error is not None:
            return None, error
        tree, tree_error = load_goal_tree_strict()
        if tree_error is not None:
            return None, "关联目标校验失败：%s" % tree_error
        problem = _goal_active_confirmed_problem(text, tree)
        if problem is not None:
            return None, problem
        values["关联目标"] = text
    return values, None


def duplicate_open_debt_title(items, goal_id, title, skip_index=None, exclude_ids=None):
    """同一目标下未清且标题（去首尾空白后）相同的已有编号；无则 None。"""
    wanted = (title or "").strip()
    if wanted == "":
        return None
    excluded = exclude_ids or set()
    for index, item in enumerate(items):
        if not isinstance(item, dict) or index == skip_index:
            continue
        if item.get("状态") != "未清":
            continue
        item_id = str(item.get("编号") or "").strip()
        if item_id in excluded:
            continue
        if str(item.get("关联目标") or "").strip() != (goal_id or "").strip():
            continue
        if str(item.get("标题") or "").strip() == wanted:
            return item_id or "（无编号）"
    return None


def build_new_debt_entry(debt_id, goal_id, source_stage, fields):
    """按固定字段顺序拼一条新待处理；空的可选字段不写。"""
    entry = {
        "编号": debt_id,
        "关联目标": goal_id,
        "类型": fields["类型"],
    }
    if source_stage:
        entry["来源环节"] = source_stage
    entry["标题"] = fields["标题"]
    entry["影响"] = fields["影响"]
    entry["下一步"] = fields["下一步"]
    if fields.get("细节"):
        entry["细节"] = fields["细节"]
    entry["状态"] = "未清"
    return entry


def cmd_add_debt(args):
    """P256：独立新增待处理（非验收来源的后续事项），必带目标与新字段。"""
    _by, _ledger, denied = require_debt_controller(args, "新增待处理（add-debt）")
    if denied is not None:
        return refuse("拒绝：%s" % denied)
    ident, error = _debt_required_text(getattr(args, "编号", None), "编号")
    if error is not None:
        return refuse("拒绝：%s" % error)
    goal_id, error = _debt_required_text(getattr(args, "目标", None), "关联目标")
    if error is not None:
        return refuse("拒绝：%s" % error)
    fields, error = validate_debt_fields({
        "类型": getattr(args, "类型", None),
        "标题": getattr(args, "标题", None),
        "影响": getattr(args, "影响", None),
        "下一步": getattr(args, "下一步", None),
        "细节": getattr(args, "细节", None),
    }, goal_id)
    if error is not None:
        return refuse("拒绝：%s" % error)
    source_stage, error = _debt_optional_text(getattr(args, "来源环节", None), "来源环节")
    if error is not None:
        return refuse("拒绝：%s" % error)
    debt = load_debt()
    for item in debt:
        if isinstance(item, dict) and str(item.get("编号") or "").strip() == ident:
            return refuse("拒绝：待处理 %s 已存在" % ident)
    duplicate = duplicate_open_debt_title(debt, goal_id, fields["标题"])
    if duplicate is not None:
        return refuse("拒绝：目标 %s 下已有未清的同标题待处理 %s（标题：%s）"
                      % (goal_id, duplicate, fields["标题"]))
    entry = build_new_debt_entry(ident, goal_id, source_stage or None, fields)
    debt.append(entry)

    def verify_added():
        now_items = load_debt()
        hit = next((d for d in now_items if isinstance(d, dict)
                    and str(d.get("编号") or "").strip() == ident), None)
        if hit != entry:
            raise LedgerError("写后回读不一致：待处理 %s 未按本次写入落盘，本次改动已回滚" % ident)

    commit([(P_DEBT, debt)], want_backup(args), verify=verify_added)
    record_event(args, "debt", ident, "", "未清",
                 note="新增待处理（%s）：%s" % (fields["类型"], fields["标题"]))
    print("待处理：%s（未清｜类型 %s｜目标 %s）　下一步：按类型与目标跟进"
          % (ident, fields["类型"], goal_id))
    return 0


def cmd_clear_debt(args):
    """P256/P304：只本项目总控可核销；必须给原因与可核对结果；不存在或已清拒绝且零改动。"""
    _by, _ledger, denied = require_debt_controller(args, "核销待处理（clear-debt）")
    if denied is not None:
        return refuse("拒绝：%s" % denied)
    ident, error = _debt_required_text(getattr(args, "编号", None), "编号")
    if error is not None:
        return refuse("拒绝：%s" % error)
    reason, error = _debt_required_text(getattr(args, "原因", None), "原因")
    if error is not None:
        return refuse("拒绝：核销必须带原因：%s" % error)
    result, error = _debt_required_text(getattr(args, "结果", None), "结果")
    if error is not None:
        return refuse("拒绝：核销必须带可核对结果/证据引用（--结果）：%s" % error)
    debt = load_debt()
    hit = None
    for item in debt:
        if isinstance(item, dict) and str(item.get("编号") or "").strip() == ident:
            hit = item
            break
    if hit is None:
        return refuse("拒绝：待处理 %s 不存在" % ident)
    status = str(hit.get("状态") or "").strip()
    if status != "未清":
        return refuse("拒绝：待处理 %s 状态是「%s」，不是未清，不能核销" % (ident, status or "空"))
    hit["状态"] = "已清"
    hit["清偿原因"] = reason
    hit["清偿结果"] = result

    def verify_cleared():
        now_items = load_debt()
        now_hit = next((d for d in now_items if isinstance(d, dict)
                        and str(d.get("编号") or "").strip() == ident), None)
        if now_hit is None or now_hit.get("状态") != "已清" or now_hit.get("清偿原因") != reason \
                or now_hit.get("清偿结果") != result:
            raise LedgerError("写后回读不一致：待处理 %s 未核销落盘，本次改动已回滚" % ident)

    commit([(P_DEBT, debt)], want_backup(args), verify=verify_cleared)
    record_event(args, "debt", ident, "未清", "已清", note="核销原因：%s；结果：%s" % (reason, result))
    print("待处理已清：%s　原因：%s　结果：%s　下一步：在验收回执写明依据" % (ident, reason, result))
    return 0


def cmd_rewrite_debt(args):
    """P256：存量未清条目一次性改写入口（只本项目总控）；单条原子写、失败零改动。"""
    by, ledger, denied = require_controller(args)
    if denied is not None:
        return refuse("拒绝：%s" % denied)
    ident, error = _debt_required_text(getattr(args, "编号", None), "编号")
    if error is not None:
        return refuse("拒绝：%s" % error)
    goal_id, error = _debt_required_text(getattr(args, "目标", None), "关联目标")
    if error is not None:
        return refuse("拒绝：%s" % error)
    fields, error = validate_debt_fields({
        "类型": getattr(args, "类型", None),
        "标题": getattr(args, "标题", None),
        "影响": getattr(args, "影响", None),
        "下一步": getattr(args, "下一步", None),
        "细节": getattr(args, "细节", None),
    }, goal_id)
    if error is not None:
        return refuse("拒绝：%s" % error)
    debt = load_debt()
    index, hit = None, None
    for pos, item in enumerate(debt):
        if isinstance(item, dict) and str(item.get("编号") or "").strip() == ident:
            index, hit = pos, item
            break
    if hit is None:
        return refuse("拒绝：待处理 %s 不存在" % ident)
    if str(hit.get("状态") or "").strip() != "未清":
        return refuse("拒绝：待处理 %s 状态是「%s」，只有未清存量项可改写"
                      % (ident, str(hit.get("状态") or "").strip() or "空"))
    duplicate = duplicate_open_debt_title(debt, goal_id, fields["标题"], skip_index=index)
    if duplicate is not None:
        return refuse("拒绝：目标 %s 下已有未清的同标题待处理 %s（标题：%s）"
                      % (goal_id, duplicate, fields["标题"]))
    old_content = hit.get("内容")
    old_content = old_content.strip() if isinstance(old_content, str) else ""
    detail = fields["细节"]
    if old_content:
        detail = ("%s\n\n%s" % (detail, old_content)) if detail else old_content
    source_stage = hit.get("来源环节") if isinstance(hit.get("来源环节"), str) else ""
    entry = build_new_debt_entry(ident, goal_id, source_stage.strip() or None, fields)
    if detail:
        entry["细节"] = detail
    debt[index] = entry

    def verify_rewritten():
        now_items = load_debt()
        now_hit = next((d for d in now_items if isinstance(d, dict)
                        and str(d.get("编号") or "").strip() == ident), None)
        if now_hit != entry:
            raise LedgerError("写后回读不一致：待处理 %s 未按改写落盘，本次改动已回滚" % ident)

    commit([(P_DEBT, debt)], want_backup(args), verify=verify_rewritten)
    record_event(args, "debt", ident, "未清", "未清", note="存量改写：%s" % fields["标题"])
    print("待处理已改写：%s（类型 %s｜目标 %s）" % (ident, fields["类型"], goal_id))
    return 0


def _json_array_option(raw, label):
    """解析 JSON 数组选项；未传返回 (None, None)。"""
    if raw is None:
        return None, None
    try:
        value = json.loads(raw)
    except ValueError as e:
        return None, "%s 不是合法 JSON：%s" % (label, one_line(e))
    if not isinstance(value, list):
        return None, "%s 必须是 JSON 数组" % label
    return value, None


def next_debt_number(items):
    """下一个 G 数字编号（只看 G<正整数> 形状；取已有最大值 +1，只增不复用）。"""
    highest = 0
    for item in items or []:
        if not isinstance(item, dict):
            continue
        match = re.match(r"^G([0-9]+)$", str(item.get("编号") or "").strip())
        if match:
            highest = max(highest, int(match.group(1)))
    return highest + 1


def _stage_confirmed_active_goal(stage_id):
    """P304：环节在目标树里挂的唯一 confirmed+active 目标；返回 (goal_id or None, tree_error or None)。"""
    tree, tree_error = load_goal_tree_strict()
    if tree_error is not None:
        return None, tree_error
    links = []
    for goal in tree.get("goals") or []:
        if not isinstance(goal, dict):
            continue
        stage_ids = goal.get("stageIds")
        if isinstance(stage_ids, list) and stage_id in [str(x).strip() for x in stage_ids]:
            if str(goal.get("source") or "").strip() == "confirmed" \
                    and str(goal.get("status") or "").strip() == "active":
                links.append(str(goal.get("id") or "").strip())
    links = [gid for gid in links if gid]
    if len(links) == 1:
        return links[0], None
    return None, None


def prepare_stage_debt_transaction(args, stage, to):
    """P256：为 set-state --to pass|conditional 校验并生成待处理同笔变更。

    返回 (plan, error)：plan 为 None（未带选项）或 {debt, added, cleared}；任一不合法给 error，
    调用方拒绝且不写任何文件。这里只改内存里的待处理副本，真正落盘由 set-state 的 commit 负责。
    """
    raw_add = getattr(args, "新增待处理", None)
    raw_clear = getattr(args, "清偿待处理", None)
    if raw_add is None and raw_clear is None:
        return None, None
    if to not in ("pass", "conditional"):
        return None, "拒绝：--新增待处理/--清偿待处理 只随 --to pass|conditional 同笔提交"
    adds, error = _json_array_option(raw_add, "--新增待处理")
    if error is not None:
        return None, "拒绝：%s" % error
    clears, error = _json_array_option(raw_clear, "--清偿待处理")
    if error is not None:
        return None, "拒绝：%s" % error
    adds = adds or []
    clears = clears or []
    if not adds and not clears:
        return None, ""
    stage_id = str(stage.get("id") or "").strip()
    debt = load_debt()
    by_id = {}
    for item in debt:
        if isinstance(item, dict):
            item_id = str(item.get("编号") or "").strip()
            if item_id != "" and item_id not in by_id:
                by_id[item_id] = item
    # 1) 清偿清单：编号、原因、结果必填；必须存在且未清；同批不重复；须与本次环节有同笔关系。
    unique_goal, goal_error = (None, None)
    if clears:
        unique_goal, goal_error = _stage_confirmed_active_goal(stage_id)
    clear_fields = {}
    for index, raw in enumerate(clears):
        label = "清偿待处理[%d]" % index
        if not isinstance(raw, dict):
            return None, "拒绝：%s 必须是对象" % label
        item_id, error = _debt_required_text(raw.get("编号"), "%s.编号" % label)
        if error is not None:
            return None, "拒绝：%s" % error
        reason, error = _debt_required_text(raw.get("原因"), "%s.原因" % label)
        if error is not None:
            return None, "拒绝：%s" % error
        result, error = _debt_required_text(raw.get("结果"), "%s.结果" % label)
        if error is not None:
            return None, ("拒绝：%s（结果必须写可核对结果/证据引用：路径、决策:D#、回执或具体核对结论）"
                          % error)
        if item_id in clear_fields:
            return None, "拒绝：清偿待处理重复点名 %s" % item_id
        target = by_id.get(item_id)
        if target is None:
            return None, "拒绝：清偿待处理指向的条目 %s 不存在" % item_id
        status = str(target.get("状态") or "").strip()
        if status != "未清":
            return None, "拒绝：待处理 %s 状态是「%s」，不是未清，不能核销" % (item_id, status or "空")
        item_goal = str(target.get("关联目标") or "").strip()
        item_source = str(target.get("来源环节") or "").strip()
        related = (unique_goal is not None and item_goal == unique_goal) or item_source == stage_id
        if not related:
            if goal_error:
                detail = "目标树读不出来（%s），无法核对关联目标" % goal_error
            else:
                detail = "本环节唯一 confirmed+active 目标=%s" % (unique_goal or "无")
            return None, ("拒绝：本次环节 %s 不能核销待处理 %s（条目关联目标=%s、来源环节=%s；%s）；"
                          "只可核销 关联目标=本环节唯一 confirmed+active 目标 或 来源环节=本环节编号 的条目；"
                          "历史留存改由总控显式 clear-debt --by <总控sessionId> --原因 <原因> --结果 <可核对结果> 单独核销"
                          % (stage_id, item_id, item_goal or "无", item_source or "无", detail))
        clear_fields[item_id] = (reason, result)
    # 2) 新增清单：需要环节唯一挂的 confirmed+active 目标；字段/类型/重复标题校验。
    goal_id = ""
    if adds:
        tree, tree_error = load_goal_tree_strict()
        if tree_error is not None:
            return None, "拒绝：%s" % tree_error
        links = []
        for goal in tree.get("goals") or []:
            if not isinstance(goal, dict):
                continue
            stage_ids = goal.get("stageIds")
            if isinstance(stage_ids, list) and stage_id in [str(x).strip() for x in stage_ids]:
                links.append(str(goal.get("id") or "").strip())
        links = [gid for gid in links if gid]
        if len(links) == 0:
            return None, ("拒绝：环节 %s 没有挂目标，不能新增待处理；先补齐唯一目标归属再通过"
                          % stage_id)
        if len(links) > 1:
            return None, ("拒绝：环节 %s 挂了多个目标（%s），不能确定新增待处理的关联目标；"
                          "先补齐唯一归属再通过" % (stage_id, "、".join(links)))
        goal_id = links[0]
        problem = _goal_active_confirmed_problem(goal_id, tree)
        if problem is not None:
            return None, "拒绝：环节 %s 的关联目标不合法：%s" % (stage_id, problem)
    next_no = next_debt_number(debt)
    reserved_g = reserved_number_sets()[1]
    pending_ids = set()
    pending_titles = set()
    new_entries = []
    for index, raw in enumerate(adds):
        label = "新增待处理[%d]" % index
        if not isinstance(raw, dict):
            return None, "拒绝：%s 必须是对象" % label
        for forbidden in ("关联目标", "来源环节"):
            if forbidden in raw and raw.get(forbidden) not in (None, ""):
                return None, ("拒绝：%s 不接受 %s（由环节唯一目标/来源环节自动写入，总控只给内容与类型）"
                              % (label, forbidden))
        fields, error = validate_debt_fields({
            "类型": raw.get("类型"),
            "标题": raw.get("标题"),
            "影响": raw.get("影响"),
            "下一步": raw.get("下一步"),
            "细节": raw.get("细节"),
        })
        if error is not None:
            return None, "拒绝：%s：%s" % (label, error)
        raw_id = raw.get("编号")
        if raw_id is not None and str(raw_id).strip() != "":
            entry_id = str(raw_id).strip()
            if entry_id in by_id or entry_id in clear_fields or entry_id in pending_ids:
                return None, "拒绝：%s 的编号 %s 与已有/同笔核销/同批条目冲突" % (label, entry_id)
        else:
            while True:
                entry_id = "G%d" % next_no
                next_no += 1
                if entry_id not in by_id and entry_id not in clear_fields \
                        and entry_id not in pending_ids and entry_id not in reserved_g:
                    break
        duplicate = duplicate_open_debt_title(debt, goal_id, fields["标题"],
                                              exclude_ids=set(clear_fields))
        if duplicate is not None:
            return None, ("拒绝：%s 的标题与目标 %s 下未清待处理 %s 重复（标题：%s）"
                          % (label, goal_id, duplicate, fields["标题"]))
        if fields["标题"] in pending_titles:
            return None, "拒绝：%s 的标题与同批新增重复（标题：%s）" % (label, fields["标题"])
        pending_ids.add(entry_id)
        pending_titles.add(fields["标题"])
        new_entries.append(build_new_debt_entry(entry_id, goal_id, stage_id, fields))
    # 3) 在内存副本上应用核销后追加新增（同一次 commit 落盘）。
    for item_id, (reason, result) in clear_fields.items():
        by_id[item_id]["状态"] = "已清"
        by_id[item_id]["清偿原因"] = reason
        by_id[item_id]["清偿结果"] = result
    debt.extend(new_entries)
    return {
        "debt": debt,
        "added": new_entries,
        "cleared": [{"编号": item_id, "原因": reason, "结果": result}
                    for item_id, (reason, result) in clear_fields.items()],
    }, None


def verify_debt_plan(plan):
    """P256：同笔（或独立改写）写后回读核对；失败由 commit 回滚。"""
    if plan is None:
        return
    now_items = load_debt()
    by_id = {}
    for item in now_items:
        if isinstance(item, dict):
            item_id = str(item.get("编号") or "").strip()
            if item_id and item_id not in by_id:
                by_id[item_id] = item
    for expected in plan.get("added") or []:
        item_id = expected.get("编号")
        hit = by_id.get(item_id)
        if hit != expected:
            raise LedgerError("写后回读不一致：新增待处理 %s 未按本次写入落盘，本次改动已回滚" % item_id)
    for cleared in plan.get("cleared") or []:
        item_id = cleared.get("编号")
        hit = by_id.get(item_id)
        if hit is None or hit.get("状态") != "已清" \
                or hit.get("清偿原因") != cleared.get("原因") \
                or hit.get("清偿结果") != cleared.get("结果"):
            raise LedgerError("写后回读不一致：待处理 %s 未按本次核销落盘，本次改动已回滚" % item_id)


def record_stage_debt_events(args, plan):
    """P256：验收同笔新增/核销的待处理各记一行流水（写盘已成功后调）。"""
    if plan is None:
        return
    for entry in plan.get("added") or []:
        record_event(args, "debt", entry.get("编号"), "", "未清",
                     note="验收同笔新增（%s）：%s" % (entry.get("类型") or "", entry.get("标题") or ""))
    for cleared in plan.get("cleared") or []:
        record_event(args, "debt", cleared.get("编号"), "未清", "已清",
                     note="验收同笔核销：%s；结果：%s"
                     % (cleared.get("原因") or "", cleared.get("结果") or ""))


def print_stage_debt_summary(plan):
    """P256：set-state 成功回执补充待处理同笔变更摘要。"""
    if plan is None:
        return
    added = [entry.get("编号") for entry in plan.get("added") or []]
    cleared = [entry.get("编号") for entry in plan.get("cleared") or []]
    if added or cleared:
        print("待处理同笔：新增 %s；核销 %s"
              % ("、".join(added) or "无", "、".join(cleared) or "无"))


def cmd_add_decision(args):
    ledger = load_ledger()
    decision = load_decision()
    date = args.日期 if args.日期 else today_date()
    if not check_date(date):
        return refuse("拒绝：日期格式不对（%s），要 YYYY-MM-DD" % date)
    # P225：--放弃计划 与本次决策同一次校验、同一次提交；任一 N# 不合法整单拒绝。
    abandon_raw = getattr(args, "放弃计划", None)
    plans, abandoned = None, []
    if abandon_raw is not None:
        plans = load_plans()
        operator = event_by(args)
        at = now()
        seen = set()
        for raw in abandon_raw:
            if not isinstance(raw, str) or raw.strip() == "":
                return refuse("拒绝：--放弃计划 必须给 N# 编号（N + 正整数，如 N1）")
            pid = raw.strip()
            if PLAN_ID_RE.match(pid) is None:
                return refuse("拒绝：--放弃计划 %s 不是 N# 形式（N + 正整数，如 N1）" % one_line(pid))
            if pid in seen:
                continue
            seen.add(pid)
            target = find_plan(plans, pid)
            if target is None:
                return refuse("拒绝：计划 %s 不存在，不能放弃；先核对 N#" % pid)
            status = target["状态"]
            if status not in ("待办", "已排单"):
                return refuse("拒绝：计划 %s 状态为 %s，不能放弃（只有 待办 / 已排单 → 放弃）"
                              % (pid, status))
            abandon_plan_item(target, at, operator)
            abandoned.append(pid)
    used = set()
    for d in decision:
        did = str(d.get("id") or "")
        if did.startswith("D") and did[1:].isdigit():
            used.add(int(did[1:]))
    explicit = str(getattr(args, "预留编号", None) or "").strip()
    if explicit != "":
        if re.match(r"^D[0-9]+$", explicit) is None:
            return refuse("拒绝：--预留编号 必须是 D + 正整数（如 D12）")
        n = int(explicit[1:])
        if n in used:
            return refuse("拒绝：决策 D%d 已存在，不能重复写入" % n)
    else:
        # P294：默认分配避开验收计划已预留、尚未写入决策.json 的 D 号。
        for did in reserved_number_sets()[0]:
            if did[1:].isdigit():
                used.add(int(did[1:]))
        n = 1
        while n in used:
            n += 1
    decision.append({
        "id": "D%d" % n,
        "结论": args.结论,
        "影响面": args.影响面,
        "批次": ledger.get("批次") or "B1",
        "日期": date,
    })
    if abandoned:
        def verify_decision_plan():
            if load_decision() != decision:
                raise LedgerError("写后回读不一致：决策.json 落盘内容与本次写入不一致，本次改动已全部回滚")
            verify_plan_saved(plans)

        commit([(P_DECISION, decision), (P_PLAN, plans)], want_backup(args),
               verify=verify_decision_plan)
    else:
        write_json(P_DECISION, decision, want_backup(args))
    record_event(args, "decision", "D%d" % n, note=args.结论)
    print("记口径：D%d　日期=%s　摘要=%s　下一步：show --id D%d 看原文"
          % (n, date, one_line(args.结论)[:40], n))
    if abandoned:
        print("计划：%s 放弃" % "、".join(abandoned))
    return 0


def cmd_plan_add(args):
    """P12：直接新增一条 待办 计划（缺 计划.json 时创建；写后回读、备份、失败回滚）。"""
    raw_action = getattr(args, "动作", None)
    if not isinstance(raw_action, str):
        return refuse("拒绝：--动作 必填，去首尾空白后非空且不超过 %d 个 Unicode 码点"
                      % PLAN_ACTION_MAX)
    action = raw_action.strip()
    if action == "" or len(action) > PLAN_ACTION_MAX:
        return refuse("拒绝：--动作 去首尾空白后必须非空且不超过 %d 个 Unicode 码点" % PLAN_ACTION_MAX)
    raw_req = getattr(args, "来源要求", None)
    req_ref = ""
    if raw_req is not None:
        req_ref = raw_req.strip() if isinstance(raw_req, str) else ""
        if PLAN_REQ_REF_RE.match(req_ref) is None:
            return refuse("拒绝：--来源要求 要是 R# 形状（R + 正整数，如 R12），收到 %s"
                          % one_line(str(raw_req)))
    raw_goal = getattr(args, "来源目标", None)
    goal_ref = ""
    if raw_goal is not None:
        goal_ref = raw_goal.strip() if isinstance(raw_goal, str) else ""
        if GOAL_ID_RE.match(goal_ref) is None:
            return refuse("拒绝：--来源目标 要是正式目标稳定内部 id（goal-…），收到 %s"
                          % one_line(str(raw_goal)))
        confirmed, error = confirmed_goal_ids()
        if error is not None:
            return refuse("拒绝：%s" % error)
        if confirmed is None:
            return refuse("拒绝：本项目没有 目标树.json，不能给 --来源目标；请去掉该参数或先建立正式目标")
        if goal_ref not in confirmed:
            return refuse("拒绝：--来源目标 %s 不是 目标树.json 中已确认（source=confirmed）且存在的稳定内部 id"
                          % goal_ref)
    plans = load_plans()
    max_n = 0
    for item in plans:
        matched = PLAN_ID_RE.match(item["编号"])
        if matched is not None:
            max_n = max(max_n, int(matched.group(1)))
    pid = "N%d" % (max_n + 1)
    operator = event_by(args)
    at = now()
    item = {
        "编号": pid,
        "动作": action,
        "状态": "待办",
        "来源要求": req_ref,
        "来源目标": goal_ref,
        "承接环节": "",
        "等": "",
        "创建时间": at,
        "更新时间": at,
        "更新操作者": operator,
        "历史": [{"时间": at, "动作": "建立", "操作者": operator}],
    }
    plans.append(item)

    def verify_added():
        saved = load_plans()
        hit = find_plan(saved, pid)
        if hit != item:
            raise LedgerError("写后回读不一致：计划 %s 未按本次写入落盘，本次改动已回滚" % pid)

    commit([(P_PLAN, plans)], want_backup(args), verify=verify_added)
    print("记计划：%s　动作=%s　状态=待办　下一步：show --id %s 看详情"
          % (pid, one_line(action)[:40], pid))
    return 0


def cmd_plan_remove(args):
    """P12：把 待办/已排单 计划置 放弃（移出待办视图，历史保留）；终态/不存在拒绝且零写入。"""
    raw_pid = getattr(args, "编号", None)
    if not isinstance(raw_pid, str) or raw_pid.strip() == "":
        return refuse("拒绝：--编号 必填，给 N# 编号（N + 正整数，如 N1）")
    pid = raw_pid.strip()
    if PLAN_ID_RE.match(pid) is None:
        return refuse("拒绝：--编号 %s 不是 N# 形式（N + 正整数，如 N1）" % one_line(pid))
    plans = load_plans()
    target = find_plan(plans, pid)
    if target is None:
        return refuse("拒绝：计划 %s 不存在，不能移出待办视图；先核对 N#" % pid)
    status = target["状态"]
    if status not in ("待办", "已排单"):
        return refuse("拒绝：计划 %s 状态为 %s，不能移出（只有 待办 / 已排单 → 放弃）" % (pid, status))
    operator = event_by(args)
    at = now()
    abandon_plan_item(target, at, operator)
    commit([(P_PLAN, plans)], want_backup(args), verify=lambda: verify_plan_saved(plans))
    print("移出待办视图：%s → 放弃　动作=%s　历史保留在 计划.json"
          % (pid, one_line(target["动作"])[:40]))
    return 0


# ---------- 要求与口径（P159）：要求.json 的唯一写入口 ----------

def next_requirement_id(items, reserved=None):
    """下一个 R 编号 = 现有/已预留 R 数字最大号 + 1；只增不复用，空表从 R1 起。"""
    used = set()
    for item in items:
        rid = str(item.get("id") or "")
        if rid.startswith("R") and rid[1:].isdigit():
            used.add(int(rid[1:]))
    for rid in reserved or ():
        rid = str(rid)
        if rid.startswith("R") and rid[1:].isdigit():
            used.add(int(rid[1:]))
    return "R%d" % ((max(used) + 1) if used else 1)


def refuse_requirement(msg, code=2):
    """P210：要求写入口的拒绝——保留原句，并带分类定义要点（add/save/set/classify 共用）。"""
    return refuse("%s\n%s" % (msg, REQ_SCOPE_DEFINITIONS), code)


def validate_short_rule(raw):
    """P210/P218：校验 短规则（去首尾空白后非空，按 Unicode 码点计 ≤40，尽量短；不限总字数与总条数）。返回 (文本, 错误)。

    Python 3 的 len(str) 以 Unicode 码点计数，与 JS 的 Array.from(s).length 同口径：
    中文、标点、代理对（非 BMP 字符如 emoji）都算 1 字。
    """
    if not isinstance(raw, str):
        return None, "短规则必须是字符串（去首尾空白后 1–%d 字）" % REQ_SHORT_RULE_MAX
    text = raw.strip()
    if text == "":
        return None, ("短规则不能为空：去首尾空白后必须非空，实测 0 字，上限 %d 字；"
                      "写每轮注入的那一句短规则" % REQ_SHORT_RULE_MAX)
    count = len(text)
    if count > REQ_SHORT_RULE_MAX:
        return None, ("短规则最多 %d 字（按 Unicode 码点计，中文、标点、代理对都算 1 字）；"
                      "实测 %d 字，超出 %d 字，请压缩到 %d 字以内"
                      % (REQ_SHORT_RULE_MAX, count, count - REQ_SHORT_RULE_MAX, REQ_SHORT_RULE_MAX))
    return text, None


def parse_requirement_audience(values):
    """P210：解析 --受众（可重复给单个值，或给一个 JSON 字符串数组）。

    返回 (受众列表, 错误)。values 为 None 表示没有给这个字段 → (None, None)。
    合法值只收 总控 / 员工 / 商讨窗；至少一个；去重保序；空数组、未知值、非数组/非字符串均报错。
    """
    if values is None:
        return None, None
    tokens = []
    for value in values:
        if not isinstance(value, str):
            return None, ("受众元素必须是字符串：只能是 %s 之一（收到 %s）"
                          % (" / ".join(REQ_AUDIENCES), type(value).__name__))
        text = value.strip()
        if text.startswith("["):
            try:
                parsed = json.loads(text)
            except ValueError:
                return None, ("受众 JSON 不是合法数组（%s）；只能是 %s 的字符串数组"
                              % (one_line(text), " / ".join(REQ_AUDIENCES)))
            if not isinstance(parsed, list):
                return None, ("受众 JSON 必须是字符串数组，只能是 %s 之一（收到 %s）"
                              % (" / ".join(REQ_AUDIENCES), type(parsed).__name__))
            for entry in parsed:
                if not isinstance(entry, str):
                    return None, ("受众只能是字符串数组：元素只能是 %s 之一（收到 %s）"
                                  % (" / ".join(REQ_AUDIENCES), type(entry).__name__))
                tokens.append(entry)
        else:
            tokens.append(text)
    out = []
    for token in tokens:
        entry = token.strip()
        if entry == "":
            return None, ("受众不能为空；元素只能是 %s 之一，至少选一个"
                          % " / ".join(REQ_AUDIENCES))
        if entry not in REQ_AUDIENCES:
            return None, ("受众值不合法：%s；只能是 %s 之一（至少选一个，可多选）"
                          % (one_line(entry), " / ".join(REQ_AUDIENCES)))
        if entry not in out:
            out.append(entry)
    if not out:
        return None, ("受众至少选一个：只能是 %s 之一（收到空数组 []）"
                      % " / ".join(REQ_AUDIENCES))
    return out, None


def parse_guard_bool(raw):
    """P297：解析 --关键授权；None=未给，不写字段。非法值返回错误（不默认 false）。"""
    if raw is None:
        return None, None
    if isinstance(raw, bool):
        return raw, None
    if not isinstance(raw, str):
        return None, "关键授权 必须是布尔值 true / false（收到 %s）" % type(raw).__name__
    text = raw.strip().lower()
    if text in REQ_GUARD_BOOL_TRUE:
        return True, None
    if text in REQ_GUARD_BOOL_FALSE:
        return False, None
    return None, "关键授权 必须是布尔值 true / false（收到 %s）" % (one_line(raw) or "空串")


def parse_guard_actions(values):
    """P297：解析 --守卫动作（可重复单个值，或一个 JSON 字符串数组）。

    None=未给（不写字段）；显式 JSON [] 返回 []（清空语义由调用方决定写字段）。
    元素只能是 REQ_GUARD_ACTIONS；空串/非字符串/非枚举一律拒绝；去重保序。
    """
    if values is None:
        return None, None
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple)):
        return None, "守卫动作 必须是字符串数组（收到 %s）" % type(values).__name__
    tokens = []
    for value in values:
        if not isinstance(value, str):
            return None, ("守卫动作 元素必须是字符串：只能是 %s 之一（收到 %s）"
                          % (" / ".join(REQ_GUARD_ACTIONS), type(value).__name__))
        text = value.strip()
        if text.startswith("["):
            try:
                parsed = json.loads(text)
            except ValueError:
                return None, ("守卫动作 JSON 不是合法数组（%s）；只能是 %s 的字符串数组"
                              % (one_line(text), " / ".join(REQ_GUARD_ACTIONS)))
            if not isinstance(parsed, list):
                return None, ("守卫动作 JSON 必须是字符串数组（收到 %s）"
                              % type(parsed).__name__)
            for entry in parsed:
                if not isinstance(entry, str):
                    return None, ("守卫动作 只能是字符串数组：元素只能是 %s 之一（收到 %s）"
                                  % (" / ".join(REQ_GUARD_ACTIONS), type(entry).__name__))
                tokens.append(entry)
        else:
            tokens.append(text)
    out = []
    for token in tokens:
        entry = token.strip()
        if entry == "":
            return None, ("守卫动作 不能含空串；元素只能是 %s 之一"
                          % " / ".join(REQ_GUARD_ACTIONS))
        if entry not in REQ_GUARD_ACTIONS:
            return None, ("守卫动作值不合法：%s；只能是 %s 之一"
                          % (one_line(entry), " / ".join(REQ_GUARD_ACTIONS)))
        if entry not in out:
            out.append(entry)
    return out, None


def requirement_guarded_actions(item):
    """P297：读侧取一条要求的 守卫动作（只收受控枚举、去重保序）；坏形状安全回空列表。"""
    if not isinstance(item, dict):
        return []
    value = item.get("守卫动作")
    if not isinstance(value, list):
        return []
    out = []
    for entry in value:
        if not isinstance(entry, str):
            continue
        text = entry.strip()
        if text in REQ_GUARD_ACTIONS and text not in out:
            out.append(text)
    return out


def read_requirements_status():
    """P297：读 要求.json 并返回 (items, fileStatus, error)。

    fileStatus: ok | missing | unreadable | broken（坏 JSON / 顶层非数组不再静默当空表）。
    """
    if not os.path.exists(P_REQ):
        return [], "missing", None
    try:
        with open(P_REQ, "r", encoding="utf-8-sig") as f:
            value = json.load(f)
    except json.JSONDecodeError as e:
        return [], "broken", "不是合法 JSON（第 %d 行：%s）" % (e.lineno, e.msg)
    except OSError as e:
        return [], "unreadable", one_line(e)
    if not isinstance(value, list):
        return [], "broken", "顶层不是数组（收到 %s）" % type(value).__name__
    return value, "ok", None


def _req_strength_rank(value):
    order = ("必须", "应当", "可以")
    return order.index(value) if value in order else len(order)


def _req_number(rid):
    m = re.match(r"^[Rr](\d+)$", str(rid or ""))
    return int(m.group(1)) if m else float("inf")


def _req_char_count(text):
    return len(text if isinstance(text, str) else "")


def _req_sort_key(entry):
    rid = str(entry.get("id") or "")
    number = _req_number(rid)
    return (_req_strength_rank(entry.get("strength")), number, rid.lower())


def evaluate_requirements(items=None, file_status=None, audience=None, context=None):
    """P297：要求统一只读评估（与 lib/switch/requirements-section.js 的 evaluateRequirements 同口径）。

    返回 fileStatus / active / gaps / criticalGaps / rendered / budget / legacySemantics。
    纯函数：不改入参，不读写文件。
    """
    if file_status is None:
        if items is None:
            file_status = "missing"
        elif not isinstance(items, list):
            file_status = "broken"
        else:
            file_status = "ok"
    if file_status not in ("ok", "missing", "unreadable", "broken"):
        file_status = "broken"
    result = {
        "fileStatus": file_status,
        "active": [],
        "gaps": [],
        "criticalGaps": [],
        "rendered": {
            "audiences": {name: {"lines": 0, "chars": 0} for name in REQ_AUDIENCES},
            "sectionText": None,
        },
        "budget": {
            "requirements": {"chars": 0, "count": 0, "limit": 1500, "overBy": 0},
            "goals": {"chars": 0, "count": 0, "limit": 600, "overBy": 0},
            "plans": {"chars": 0, "count": 0, "limit": 300, "overBy": 0},
            "debts": {"chars": 0, "count": 0},
            "sectionChars": 0,
            "promptChars": None,
        },
        "legacySemantics": {"missingScopeAsGlobal": True},
    }
    if file_status != "ok":
        return result
    raw_items = items if isinstance(items, list) else []
    # 只看 状态=生效 的条目（非对象跳过；停用/已被取代不参与生效缺口）。
    groups = {}
    order = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        if item.get("状态") != "生效":
            continue
        rid = item.get("id").strip() if isinstance(item.get("id"), str) else ""
        key = rid or "(无编号)"
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(item)
    ctx = context if isinstance(context, dict) else {}
    goal_ctx = ctx.get("goalIds") if isinstance(ctx.get("goalIds"), list) else None
    stage_ctx = ctx.get("stageIds") if isinstance(ctx.get("stageIds"), list) else None
    goal_ctx = set(str(x).strip() for x in goal_ctx if isinstance(x, str) and str(x).strip()) if goal_ctx is not None else None
    stage_ctx = set(str(x).strip() for x in stage_ctx if isinstance(x, str) and str(x).strip()) if stage_ctx is not None else None
    active_entries = []
    for rid in order:
        group = groups[rid]
        canon = set(json.dumps(item, ensure_ascii=False, sort_keys=True, separators=(",", ":")) for item in group)
        conflict = len(canon) > 1
        item = group[0]
        strength = item.get("强度").strip() if isinstance(item.get("强度"), str) else ""
        critical = any(one.get("关键授权") is True for one in group)
        guarded = []
        for one in group:
            for action in requirement_guarded_actions(one):
                if action not in guarded:
                    guarded.append(action)
        reasons = []
        blocking = []
        # 短规则
        short_raw = item.get("短规则")
        if not isinstance(short_raw, str):
            reasons.append("missing-short")
            short_text = ""
        else:
            short_text = short_raw.strip()
            count = _req_char_count(short_text)
            if count == 0:
                reasons.append("short-empty")
            elif count > REQ_SHORT_RULE_MAX:
                reasons.append("short-over-40")
        # 受众
        aud_raw = item.get("受众")
        known_aud = []
        audiences = None
        if aud_raw is None or (isinstance(aud_raw, list) and len(aud_raw) == 0):
            reasons.append("audience-missing")
        elif not isinstance(aud_raw, list):
            reasons.append("audience-invalid")
        else:
            valid = True
            for entry in aud_raw:
                if isinstance(entry, str) and entry.strip() in REQ_AUDIENCES:
                    text = entry.strip()
                    if text not in known_aud:
                        known_aud.append(text)
                else:
                    valid = False
            if valid and known_aud:
                audiences = known_aud
            else:
                reasons.append("audience-invalid")
        # 适用范围
        raw_scope = item.get("适用类型")
        scope_text = raw_scope.strip() if isinstance(raw_scope, str) else ""
        scope_source = "declared"
        scope_invalid = False
        scope_type = scope_text
        if scope_text == "":
            scope_type = "全局"
            scope_source = "legacy-global"
            reasons.append("legacy-global")
        elif scope_text not in REQ_TYPES:
            scope_source = "invalid"
            scope_invalid = True
        def id_list(value):
            if value is None:
                return []
            if not isinstance(value, list):
                return None
            out = []
            for entry in value:
                if not isinstance(entry, str) or entry.strip() == "":
                    return None
                text = entry.strip()
                if text not in out:
                    out.append(text)
            return out
        target_links = id_list(item.get("关联目标"))
        task_links = id_list(item.get("关联环节"))
        if target_links is None or task_links is None:
            scope_invalid = True
        else:
            if scope_type == "全局":
                if target_links or task_links:
                    scope_invalid = True
            elif scope_type == "目标":
                if task_links or not target_links:
                    scope_invalid = True
            elif scope_type == "任务":
                if target_links or not task_links:
                    scope_invalid = True
        if scope_invalid:
            scope_source = "invalid"
            reasons.append("scope-invalid")
        in_scope = True
        if not conflict and not scope_invalid:
            if scope_type == "目标":
                if goal_ctx is None:
                    reasons.append("scope-unconfirmed")
                elif not any(x in goal_ctx for x in (target_links or [])):
                    in_scope = False
                    reasons.append("scope-excluded")
            elif scope_type == "任务":
                if stage_ctx is None:
                    reasons.append("scope-unconfirmed")
                elif not any(x in stage_ctx for x in (task_links or [])):
                    in_scope = False
                    reasons.append("scope-excluded")
        if conflict:
            reasons = ["duplicate-conflict"]
            in_scope = False
        block_set = set(REQ_GUARD_BLOCKING_REASONS)
        blocking = [r for r in reasons if r in block_set]
        status = "gap" if blocking else "inject"
        visible = []
        if status == "inject" and in_scope and audiences:
            visible = list(audiences)
        entry = {
            "id": rid,
            "strength": strength,
            "status": status,
            "reasons": reasons,
            "critical": critical,
            "guardedActions": guarded,
            "audienceSource": "declared" if audiences else ("invalid" if "audience-invalid" in reasons else "missing"),
            "audiences": audiences or [],
            "knownAudiences": known_aud,
            "scope": {"type": scope_type, "source": scope_source},
            "linkage": {"goals": target_links or [], "tasks": task_links or []},
            "shortRule": short_text,
            "inScope": in_scope if not conflict else False,
            "visibleTo": visible,
        }
        active_entries.append(entry)
    active_entries.sort(key=_req_sort_key)
    result["active"] = active_entries
    gap_reason_set = set(REQ_GUARD_BLOCKING_REASONS) | {"scope-unconfirmed"}
    gaps = []
    critical_gaps = []
    for entry in active_entries:
        gap_reasons = [r for r in entry["reasons"] if r in gap_reason_set]
        if not gap_reasons:
            continue
        gap = {
            "id": entry["id"],
            "reasons": gap_reasons,
            "knownAudiences": entry["knownAudiences"],
            "critical": entry["critical"],
            "guardedActions": entry["guardedActions"],
        }
        gaps.append(gap)
        if entry["critical"] and any(r in REQ_GUARD_BLOCKING_REASONS for r in gap_reasons):
            critical_gaps.append({
                "id": entry["id"],
                "guardedActions": entry["guardedActions"],
                "reasons": gap_reasons,
            })
    result["gaps"] = gaps
    result["criticalGaps"] = critical_gaps
    # 渲染预算读数（按受众；未给受众时按所有受众的并集去重）。
    def line_of(entry):
        return "- [%s] %s｜%s" % (entry["strength"], entry["id"], entry["shortRule"])
    for name in REQ_AUDIENCES:
        lines = [line_of(e) for e in active_entries
                 if e["status"] == "inject" and e["inScope"] and name in e["visibleTo"]]
        result["rendered"]["audiences"][name] = {
            "lines": len(lines),
            "chars": _req_char_count("\n".join(lines)),
        }
    if audience in REQ_AUDIENCES:
        chosen = [e for e in active_entries
                  if e["status"] == "inject" and e["inScope"] and audience in e["visibleTo"]]
    else:
        seen = set()
        chosen = []
        for e in active_entries:
            if e["status"] != "inject" or not e["inScope"] or not e["visibleTo"]:
                continue
            if e["id"] in seen:
                continue
            seen.add(e["id"])
            chosen.append(e)
    body = "\n".join(line_of(e) for e in chosen)
    chars = _req_char_count(body)
    limit = 1500
    result["budget"]["requirements"] = {
        "chars": chars,
        "count": len(chosen),
        "limit": limit,
        "overBy": max(0, chars - limit),
    }
    result["budget"]["sectionChars"] = chars
    return result


def requirement_guard_violation(action, items=None, file_status=None, error=None):
    """P297：关键授权守卫（与 lib/switch/requirements-section.js 的 requirementGuardViolation 同口径）。

    返回 None 表示放行；否则 {"code","message"}。文件 broken/unreadable 失败关闭；
    文件缺失/空数组=可读空表不阻断；只有 关键授权===true 且 守卫动作 包含 action 的阻断性缺口才拦截。
    """
    if items is None or file_status is None:
        items, file_status, read_error = read_requirements_status()
        error = read_error if error is None else error
    if file_status in ("broken", "unreadable"):
        detail = ("：%s" % error) if error else ""
        return {
            "code": "requirement_guard_file",
            "message": ("requirement_guard_file：要求.json 读不出来或已损坏（文件状态=%s%s），无法确认关键授权；"
                        "动作「%s」失败关闭且零副作用。修法：先核对并修复 要求.json（可从 账本\\备份\\ 恢复要求旧版，"
                        "或用 记账.py restore-requirement --by 本项目总控 / save-requirement 逐条恢复），"
                        "再用 记账.py list-requirements 看文件状态与评估摘要；只读查看放行。"
                        % (file_status, detail, action))
        }
    evaluated = evaluate_requirements(items, file_status=file_status)
    hits = [gap for gap in evaluated["criticalGaps"] if action in (gap.get("guardedActions") or [])]
    if not hits:
        return None
    labels = dict(REQ_GUARD_REASON_LABELS)
    parts = []
    repairs = []
    for gap in hits:
        why = "、".join("%s（%s）" % (labels.get(r, r), r) for r in gap["reasons"])
        parts.append("%s：%s" % (gap["id"], why))
        repairs.append("记账.py save-requirement --id %s --短规则 <1-40字> --受众 <总控|员工|商讨窗>" % gap["id"])
    return {
        "code": "requirement_guard_gap",
        "message": ("requirement_guard_gap：以下关键授权要求存在缺口，动作「%s」被拒绝且零副作用：%s。"
                    "修法：%s（或由总控核对 关键授权 / 守卫动作 并补齐相应字段），补好后重试；"
                    "只读诊断用 记账.py list-requirements。"
                    % (action, "；".join(parts), "；".join(repairs)))
    }


def load_requirements_for_write():
    """P297：受守卫的要求写命令读要求文件；坏/读不出立即返回守卫拒绝（带 code 与修法）。"""
    items, status, error = read_requirements_status()
    if status in ("broken", "unreadable"):
        return None, requirement_guard_violation("requirement-write", items=[], file_status=status, error=error)
    if status == "ok":
        check_dict_list(items, "要求.json")
    return items, None


def requirement_audience_list(item):
    """P210：读侧把一条要求的 受众 规整成去重保序的字符串列表；缺失/坏形状安全回空列表。"""
    if not isinstance(item, dict):
        return []
    value = item.get("受众")
    if not isinstance(value, list):
        return []
    out = []
    for entry in value:
        if not isinstance(entry, str):
            continue
        text = entry.strip()
        if text != "" and text not in out:
            out.append(text)
    return out


def requirement_short_text(item):
    """P210：读侧取一条要求的 短规则 文本；缺失/非字符串安全回空串。"""
    if not isinstance(item, dict):
        return ""
    value = item.get("短规则")
    return value if isinstance(value, str) else ""


def requirement_short_preview(item):
    """P210/P218：成功回执里的「短规则 N/40 字」入账预览 + 受众（缺字段时如实写未填）。"""
    short = requirement_short_text(item)
    audiences = requirement_audience_list(item)
    return ("短规则 %d/%d 字：%s　受众=%s"
            % (len(short), REQ_SHORT_RULE_MAX,
               one_line(short) if short != "" else "（未填）",
               "、".join(audiences) if audiences else "（未填）"))


def cmd_add_requirement(args):
    """新增一条要求：必填 要求 / 强度 / 代价 / 适用类型，关联按类型必填且互斥；状态固定从 生效 起步。

    P186：新增必须显式给 --适用类型 全局/目标/任务，不再默认全局；目标型 --关联目标 非空，
    任务型 --关联环节 非空，全局型两者皆空；与 save-requirement 共用 validate_requirement_scope。
    P210/P218：新增必填 --短规则（去首尾空白后 1–40 字，按 Unicode 码点计，尽量短）与 --受众
    （总控 / 员工 / 商讨窗，至少一个，去重保序）；原文 要求 照写，不改写。
    旧描述字段 用在哪/不适用/范围/到期/来源 仍可写，只作人读说明；旧无新字段记录读为全局。
    所有校验都在写盘之前：任一项不合法就退出码 2，要求.json 一个字节不写、不留底、不记流水。
    R 编号只增不复用；没填的可选字段写空串。
    P306：--计划步骤 已停新增，传入即拒绝（退出码 2、零副作用），不再创建计划条目。
    """
    if getattr(args, "计划步骤", None) is not None:
        return refuse("拒绝：独立计划账本已停新增，不再创建计划条目；"
                      "历史计划仍可读取、承接、完成与放弃，请核对 计划.json 后重试")
    text = str(getattr(args, "要求", None) or "").strip()
    strength = str(getattr(args, "强度", None) or "").strip()
    cost = str(getattr(args, "代价", None) or "").strip()
    if not text:
        return refuse_requirement("拒绝：--要求 不能为空")
    if strength not in REQ_STRENGTHS:
        return refuse_requirement("拒绝：强度只能是 %s（收到 %s）"
                                  % (" / ".join(REQ_STRENGTHS), strength or "空"))
    if not cost:
        return refuse_requirement("拒绝：--代价 不能为空（写清这条要求牺牲了什么）")
    type_given = getattr(args, "适用类型", None) is not None
    scope_type = str(getattr(args, "适用类型", None) or "").strip() if type_given else None
    if not type_given:
        return refuse_requirement("拒绝：新增要求必须显式给 --适用类型 全局 / 目标 / 任务 之一，不能默认全局")
    links, links_error = parse_id_array(getattr(args, "关联目标", None), "关联目标")
    if links_error is not None:
        return refuse_requirement("拒绝：%s" % links_error)
    task_links, task_error = parse_id_array(getattr(args, "关联环节", None), "关联环节")
    if task_error is not None:
        return refuse_requirement("拒绝：%s" % task_error)
    if getattr(args, "短规则", None) is None:
        return refuse_requirement("拒绝：新增要求必须给 --短规则（去首尾空白后 1–%d 字，每轮注入的唯一文本）"
                                  % REQ_SHORT_RULE_MAX)
    short_rule, short_error = validate_short_rule(args.短规则)
    if short_error is not None:
        return refuse_requirement("拒绝：%s" % short_error)
    audiences, audience_error = parse_requirement_audience(getattr(args, "受众", None))
    if audience_error is not None:
        return refuse_requirement("拒绝：%s" % audience_error)
    if audiences is None:
        return refuse_requirement("拒绝：新增要求必须给 --受众，至少选一个：%s（可重复给或给 JSON 字符串数组，去重保序）"
                                  % " / ".join(REQ_AUDIENCES))
    critical, critical_error = parse_guard_bool(getattr(args, "关键授权", None))
    if critical_error is not None:
        return refuse_requirement("拒绝：%s" % critical_error)
    guard_actions, guard_error = parse_guard_actions(getattr(args, "守卫动作", None))
    if guard_error is not None:
        return refuse_requirement("拒绝：%s" % guard_error)
    date = getattr(args, "日期", None) or today_date()
    if not check_date(date):
        return refuse_requirement("拒绝：日期格式不对（%s），要 YYYY-MM-DD" % date)
    ledger = load_ledger()
    items, read_violation = load_requirements_for_write()
    if read_violation is not None:
        return refuse_requirement("拒绝：%s" % read_violation["message"])
    scope_error = validate_requirement_scope(scope_type, links, task_links, items)
    if scope_error is not None:
        return refuse_requirement("拒绝：%s" % scope_error)
    replaced = str(getattr(args, "取代了", None) or "").strip()
    if replaced and find_requirement(items, replaced) is None:
        return refuse_requirement("拒绝：--取代了 指向的要求 %s 不存在" % replaced)
    violation = requirement_guard_violation("requirement-write")
    if violation is not None:
        return refuse_requirement("拒绝：%s" % violation["message"])
    rid = next_requirement_id(items, reserved_number_sets()[2])
    record = dict((name, "") for name in REQ_FIELDS)
    record.update({
        "id": rid,
        "要求": text,
        "状态": "生效",
        "强度": strength,
        "代价": cost,
        "适用类型": scope_type,
        "取代了": replaced,
        "批次": ledger.get("批次") or "B1",
        "日期": date,
        "短规则": short_rule,
        "受众": list(audiences),
    })
    if links:
        record["关联目标"] = list(links)
    if task_links:
        record["关联环节"] = list(task_links)
    if critical is not None:
        record["关键授权"] = critical
    if guard_actions is not None:
        record["守卫动作"] = list(guard_actions)
    for name in ("用在哪", "不适用", "范围", "到期", "来源"):
        value = getattr(args, name, None)
        if value is not None:
            record[name] = str(value).strip()
    items.append(record)
    write_json(P_REQ, items, want_backup(args))
    verify_requirement_saved(rid, record)
    record_event(args, "requirement", rid, to_state="生效",
                 note="add-requirement：强度=%s；适用类型=%s；%s；%s"
                      % (strength, scope_type, requirement_short_preview(record), text))
    scope_label = {"全局": "全局适用", "目标": "目标专属 %d 个" % len(links or []),
                   "任务": "任务专属 %d 个" % len(task_links or [])}[scope_type]
    print("记要求：%s（%s｜%s）　范围=%s　日期=%s　%s　下一步：show --id %s 看全文"
          % (rid, record["状态"], strength, scope_label, date,
             requirement_short_preview(record), rid))
    return 0


def cmd_set_requirement(args):
    """按状态机改一条要求：只改给出的字段，正文没有改的入口。

    状态边：生效→停用 | 已被取代，停用→生效 | 已被取代，已被取代 是终态。
    设成 已被取代 必须同时给 --被取代为 一个存在且不是自己的 R#；--被取代为 不许单独给。
    P210：可显式设置/更新 --短规则 / --受众（与新增同一校验），原文 要求 不可改。
    全部校验通过才写盘：任一拒绝退出码 2、要求.json 一个字节不写、不记流水。
    """
    rid = str(getattr(args, "id", None) or "").strip()
    items, read_violation = load_requirements_for_write()
    if read_violation is not None:
        return refuse_requirement("拒绝：%s" % read_violation["message"])
    item = find_requirement(items, rid)
    if item is None:
        return refuse_requirement("拒绝：要求 %s 不存在" % rid)
    cur = str(item.get("状态") or "")
    if cur not in REQ_STATES:
        return refuse_requirement("拒绝：要求 %s 的状态值非法（%s）" % (rid, cur or "空"))

    optional_names = ("用在哪", "不适用", "范围", "到期", "来源")
    status_given = getattr(args, "状态", None) is not None
    strength_given = getattr(args, "强度", None) is not None
    cost_given = getattr(args, "代价", None) is not None
    sup_given = getattr(args, "被取代为", None) is not None
    replaced_given = getattr(args, "取代了", None) is not None
    short_given = getattr(args, "短规则", None) is not None
    audience_given = getattr(args, "受众", None) is not None
    critical_given = getattr(args, "关键授权", None) is not None
    guard_given = getattr(args, "守卫动作", None) is not None
    optional_given = [name for name in optional_names
                      if getattr(args, name, None) is not None]
    if not (status_given or strength_given or cost_given or sup_given
            or replaced_given or optional_given or short_given or audience_given
            or critical_given or guard_given):
        return refuse_requirement("拒绝：没有给出要改的字段；至少给 状态 / 强度 / 代价 / 短规则 / 受众 / 用在哪 / "
                                  "不适用 / 范围 / 到期 / 来源 / 取代了 / 关键授权 / 守卫动作 中的一个")

    target = None
    if status_given:
        target = str(args.状态 or "").strip()
        if target not in REQ_STATES:
            return refuse_requirement("拒绝：状态只能是 %s（收到 %s）"
                                      % (" / ".join(REQ_STATES), target or "空"))
        if target not in REQ_NEXT.get(cur, ()):
            if cur == "已被取代":
                return refuse_requirement("拒绝：要求 %s 已被取代，是终态，不能再改为 %s"
                                          % (rid, target))
            if target == cur:
                return refuse_requirement("拒绝：要求 %s 的状态已是 %s，不算迁移；%s 可迁往：%s"
                                          % (rid, cur, cur, " / ".join(REQ_NEXT[cur])))
            return refuse_requirement("拒绝：状态迁移不合法 %s → %s；%s 只能迁往：%s"
                                      % (cur, target, cur, " / ".join(REQ_NEXT[cur])))

    strength = None
    if strength_given:
        strength = str(args.强度 or "").strip()
        if strength not in REQ_STRENGTHS:
            return refuse_requirement("拒绝：强度只能是 %s（收到 %s）"
                                      % (" / ".join(REQ_STRENGTHS), strength or "空"))
    cost = None
    if cost_given:
        cost = str(args.代价 or "").strip()
        if not cost:
            return refuse_requirement("拒绝：--代价 不能为空（写清这条要求牺牲了什么）")

    short_rule = None
    if short_given:
        short_rule, short_error = validate_short_rule(args.短规则)
        if short_error is not None:
            return refuse_requirement("拒绝：%s" % short_error)
    audiences = None
    if audience_given:
        audiences, audience_error = parse_requirement_audience(args.受众)
        if audience_error is not None:
            return refuse_requirement("拒绝：%s" % audience_error)
    critical = None
    if critical_given:
        critical, critical_error = parse_guard_bool(args.关键授权)
        if critical_error is not None:
            return refuse_requirement("拒绝：%s" % critical_error)
    guard_actions = None
    if guard_given:
        guard_actions, guard_error = parse_guard_actions(args.守卫动作)
        if guard_error is not None:
            return refuse_requirement("拒绝：%s" % guard_error)

    sup = str(getattr(args, "被取代为", None) or "").strip()
    if sup_given and not (status_given and target == "已被取代"):
        return refuse_requirement("拒绝：--被取代为 只能和 --状态 已被取代 一起给；"
                                  "它指向取代这条要求的新要求")
    if status_given and target == "已被取代":
        if not sup:
            return refuse_requirement("拒绝：设成「已被取代」必须同时给 --被取代为 <R#>，"
                                      "指向取代它的那条要求")
        if sup == rid:
            return refuse_requirement("拒绝：--被取代为 不能指向自己（%s）" % rid)
        if find_requirement(items, sup) is None:
            return refuse_requirement("拒绝：--被取代为 指向的要求 %s 不存在" % sup)
    if status_given and cur == "停用" and target == "生效" and item.get("停用来源") == REQ_STOP_AUTO:
        return refuse_requirement("拒绝：要求 %s 因关联对象结束自动停用，普通启用无效；"
                                  "只有用户明确指示后可经 restore-requirement 记录原话与出处恢复" % rid)

    replaced = str(getattr(args, "取代了", None) or "").strip()
    if replaced_given and replaced:
        if replaced == rid:
            return refuse_requirement("拒绝：--取代了 不能指向自己（%s）" % rid)
        if find_requirement(items, replaced) is None:
            return refuse_requirement("拒绝：--取代了 指向的要求 %s 不存在" % replaced)
    violation = requirement_guard_violation("requirement-write", items=items, file_status="ok")
    if violation is not None:
        return refuse_requirement("拒绝：%s" % violation["message"])

    # 校验全部通过，下面才改内存里的副本并一次写盘
    changes = []
    for name in REQ_FIELDS:
        item.setdefault(name, "")
    if status_given:
        item["状态"] = target
        changes.append("状态 %s→%s" % (cur, target))
        if target == "已被取代":
            item["被取代为"] = sup
            changes.append("被取代为=%s" % sup)
        elif target == "停用":
            item["停用来源"] = REQ_STOP_MANUAL
            item["停用原因"] = "总控手工停用"
            item["停用对象"] = []
            item["停用触发事件"] = ""
            item["停用时间"] = now()
            item["停用操作者"] = one_line(getattr(args, "by", None) or "") or "-"
            item.pop("自动停用事件", None)
        elif target == "生效" and cur == "停用":
            for key in ("停用来源", "停用原因", "停用对象", "停用触发事件", "停用时间",
                        "停用操作者", "自动停用事件"):
                item.pop(key, None)
    if strength_given:
        item["强度"] = strength
        changes.append("强度=%s" % strength)
    if cost_given:
        item["代价"] = cost
        changes.append("代价=%s" % cost)
    if short_given:
        item["短规则"] = short_rule
        changes.append("短规则=%s（%d/%d 字）"
                       % (one_line(short_rule), len(short_rule), REQ_SHORT_RULE_MAX))
    if audience_given:
        item["受众"] = list(audiences)
        changes.append("受众=%s" % "、".join(audiences))
    if critical_given:
        item["关键授权"] = critical
        changes.append("关键授权=%s" % ("true" if critical else "false"))
    if guard_given:
        item["守卫动作"] = list(guard_actions)
        changes.append("守卫动作=%s" % (json.dumps(guard_actions, ensure_ascii=False) if guard_actions else "[]"))
    for name in optional_given:
        item[name] = str(getattr(args, name, "") or "").strip()
        changes.append("%s=%s" % (name, item[name] or "（空）"))
    if replaced_given:
        item["取代了"] = replaced
        changes.append("取代了=%s" % (replaced or "（空）"))
    write_json(P_REQ, items, want_backup(args))
    record_event(args, "requirement", rid, from_state=cur, to_state=item["状态"],
                 note="set-requirement：" + "；".join(changes))
    print("改要求：%s（%s）　%s　%s　下一步：show --id %s 核对"
          % (rid, item["状态"], one_line("；".join(changes))[:140],
             requirement_short_preview(item), rid))
    return 0


def parse_requirement_links(values):
    """解析 --关联目标：可重复给单个稳定内部 id，也可给一个 JSON 字符串数组。

    返回 (ids, error)。ids 去重保序；error 非空表示参数形状不合法。
    values 为 None 表示没有给这个字段（返回 (None, None)）。
    """
    if values is None:
        return None, None
    tokens = []
    for value in values:
        text = str(value if value is not None else "").strip()
        if text.startswith("["):
            try:
                parsed = json.loads(text)
            except ValueError:
                return None, "关联目标 JSON 不是合法数组（%s）" % one_line(text)
            if not isinstance(parsed, list):
                return None, "关联目标 JSON 必须是字符串数组"
            for item in parsed:
                if not isinstance(item, str):
                    return None, ("关联目标 JSON 只能是字符串数组（收到 %s）"
                                  % type(item).__name__)
                tokens.append(item)
        else:
            tokens.append(text)
    out = []
    for token in tokens:
        item = str(token).strip()
        if item == "":
            return None, "关联目标不能包含空字符串"
        if item not in out:
            out.append(item)
    return out, None


def confirmed_goal_ids():
    """读同目录 目标树.json，返回 (confirmed_ids, error)。

    文件不存在 → (None, None)：本项目没有目标树，只允许全局（不关联目标）。
    坏 JSON / 结构不对 → (None, 可读原因)：拒绝非空关联，绝不改目标树。
    否则 confirmed_ids 是可用正式目标的稳定内部 id 集合：与看板契约同口径，
    只收 source=confirmed、必填字段合法、不是孤儿/环/重复项的节点（被隔离的节点不算存在）。
    """
    if not os.path.exists(P_GOAL_TREE):
        return None, None
    try:
        with open(P_GOAL_TREE, "r", encoding="utf-8-sig") as f:
            tree = json.load(f)
    except ValueError as e:
        return None, "目标树.json 不是合法 JSON（%s），无法校验关联目标" % one_line(e)
    except OSError as e:
        return None, "读 目标树.json 失败（%s），无法校验关联目标" % one_line(e)
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return None, "目标树.json 结构不对（顶层应为对象且含 goals 数组），无法校验关联目标"
    accepted = {}
    parents = {}
    for goal in tree.get("goals"):
        if not isinstance(goal, dict):
            continue
        gid = goal.get("id")
        if not isinstance(gid, str) or gid.strip() == "":
            continue
        gid = gid.strip()
        if gid in accepted:
            continue  # 重复 id：后出现的被隔离
        title = goal.get("title")
        if not isinstance(title, str) or title.strip() == "":
            continue
        if str(goal.get("source") or "").strip() != "confirmed":
            continue
        if str(goal.get("status") or "").strip() not in ("active", "achieved", "abandoned", "adjusted"):
            continue
        created = goal.get("createdAt")
        if not isinstance(created, str) or created.strip() == "":
            continue
        try:
            datetime.fromisoformat(created.strip().replace("Z", "+00:00"))
        except ValueError:
            continue
        parent = goal.get("parentId")
        if parent is not None and parent != "":
            if not isinstance(parent, str) or parent.strip() == "":
                continue
            parent = parent.strip()
        else:
            parent = None
        accepted[gid] = True
        parents[gid] = parent
    # 孤儿：父节点不存在或已被隔离，迭代清掉整棵子树
    changed = True
    while changed:
        changed = False
        for gid in list(accepted):
            parent = parents.get(gid)
            if parent is not None and parent not in accepted:
                del accepted[gid]
                changed = True
    # 环/挂在环下：只保留能从根（parent 为空）到达的节点
    children = {}
    for gid in accepted:
        children.setdefault(parents.get(gid), []).append(gid)
    reached = set()
    stack = list(children.get(None, []))
    while stack:
        gid = stack.pop()
        if gid in reached:
            continue
        reached.add(gid)
        stack.extend(children.get(gid, []))
    return reached, None


def check_requirement_links(ids):
    """校验关联目标：非空时每个 id 都必须是同目录目标树里已确认且存在的稳定内部 id。

    只校验、不扩写：不自动加父/子/祖先/后代，不写目标树。返回 None 表示通过，
    否则返回一句可读的拒绝原因（调用方退出码 2）。
    """
    if not ids:
        return None
    confirmed, error = confirmed_goal_ids()
    if error is not None:
        return error
    if confirmed is None:
        return "本项目没有 目标树.json，不能关联目标；全局适用请显式选 全局，或改用任务型关联环节"
    missing = [item for item in ids if item not in confirmed]
    if missing:
        return ("关联目标不是目标树.json 中已确认（source=confirmed）且存在的稳定内部 id：%s"
                % "、".join(missing))
    return None


# ---------- P191：任务挂目标（目标树.json goals[].stageIds 的受控写入口） ----------

def load_goal_tree_strict():
    """P191：读同目录 目标树.json 并做写前结构校验，返回 (tree, error)。

    文件不存在、不是合法 JSON、顶层不是对象/缺 goals 数组、节点缺稳定 id 或标题、
    节点 stageIds 不是字符串数组 → 拒绝写入（error 是一句可读原因）。
    缺失的 stageIds 视为空数组（契约里它是可选字段）。
    """
    if not os.path.exists(P_GOAL_TREE):
        return None, ("本项目没有 目标树.json，不能挂目标；先用总控 goal-event 建立正式目标，"
                      "或去掉 --目标/--goalId")
    try:
        with open(P_GOAL_TREE, "r", encoding="utf-8-sig") as f:
            tree = json.load(f)
    except (ValueError, OSError) as e:
        return None, ("目标树.json 不可读或不是合法 JSON（%s），不能挂目标；先修复 "
                      "账本\\目标树.json" % one_line(e))
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return None, ("目标树.json 结构不对（顶层应为对象且含 goals 数组），不能挂目标；"
                      "先修复 账本\\目标树.json")
    for goal in tree["goals"]:
        if not isinstance(goal, dict) or not isinstance(goal.get("id"), str) \
                or goal["id"].strip() == "":
            return None, "目标树.json 有缺少稳定 id 或不是对象的节点，不能挂目标；先修复目标树"
        if not isinstance(goal.get("title"), str) or goal["title"].strip() == "":
            return None, "目标树.json 有缺少标题的节点，不能挂目标；先修复目标树"
        ids = goal.get("stageIds")
        if ids is not None and (not isinstance(ids, list)
                                or any(not isinstance(item, str) for item in ids)):
            return None, ("目标树.json 的目标 %s 的 stageIds 不是字符串数组，不能挂目标；"
                          "先修复目标树" % goal["id"].strip())
    return tree, None


def goal_valid_formal_ids(tree_or_goals):
    """P255：与 confirmed_goal_ids 同口径的纯内存版本，返回可用正式目标 id 集合。"""
    goals = tree_or_goals.get("goals") if isinstance(tree_or_goals, dict) else tree_or_goals
    if not isinstance(goals, list):
        return set()
    accepted, parents = {}, {}
    for goal in goals:
        if not isinstance(goal, dict):
            continue
        gid = goal.get("id")
        if not isinstance(gid, str) or gid.strip() == "":
            continue
        gid = gid.strip()
        if gid in accepted:
            continue
        title = goal.get("title")
        if not isinstance(title, str) or title.strip() == "":
            continue
        if str(goal.get("source") or "").strip() != "confirmed":
            continue
        if str(goal.get("status") or "").strip() not in ("active", "achieved", "abandoned", "adjusted"):
            continue
        created = goal.get("createdAt")
        if not isinstance(created, str) or created.strip() == "":
            continue
        try:
            datetime.fromisoformat(created.strip().replace("Z", "+00:00"))
        except ValueError:
            continue
        parent = goal.get("parentId")
        if parent is not None and parent != "":
            if not isinstance(parent, str) or parent.strip() == "":
                continue
            parent = parent.strip()
        else:
            parent = None
        accepted[gid] = True
        parents[gid] = parent
    changed = True
    while changed:
        changed = False
        for gid in list(accepted):
            parent = parents.get(gid)
            if parent is not None and parent not in accepted:
                del accepted[gid]
                changed = True
    children = {}
    for gid in accepted:
        children.setdefault(parents.get(gid), []).append(gid)
    reached = set()
    stack = list(children.get(None, []))
    while stack:
        gid = stack.pop()
        if gid in reached:
            continue
        reached.add(gid)
        stack.extend(children.get(gid, []))
    return reached


def goal_origin_of(goal):
    raw = str(goal.get("来源") or "").strip() if isinstance(goal, dict) else ""
    return raw or GOAL_ORIGIN_USER


def goal_active_children(tree, goal_id):
    """P255：返回该目标下正式确认且 status=active 的后代 id 列表（最具体判定用）。"""
    formal = goal_valid_formal_ids(tree)
    by_id = {}
    for goal in (tree.get("goals") if isinstance(tree, dict) else []) or []:
        if isinstance(goal, dict):
            by_id.setdefault(str(goal.get("id") or "").strip(), goal)
    out = []
    for gid in goal_descendants(tree, goal_id):
        if gid in formal and str(by_id.get(gid, {}).get("status") or "").strip() == "active":
            out.append(gid)
    return out


def goal_descendants(tree, goal_id):
    """P255：返回该目标下全部后代节点 id（任意层级）。"""
    goals = [g for g in (tree.get("goals") if isinstance(tree, dict) else []) or [] if isinstance(g, dict)]
    children = {}
    for goal in goals:
        gid = str(goal.get("id") or "").strip()
        parent = str(goal.get("parentId") or "").strip()
        if gid != "" and parent != "":
            children.setdefault(parent, []).append(gid)
    out, stack, seen = [], list(children.get(goal_id, [])), set()
    while stack:
        gid = stack.pop()
        if gid in seen or gid == goal_id:
            continue
        seen.add(gid)
        out.append(gid)
        stack.extend(children.get(gid, []))
    return out


def goal_active_descendants(tree, goal_id):
    """P255：该目标下仍未收口的正式确认进行中后代节点 id 列表。"""
    formal = goal_valid_formal_ids(tree)
    by_id = {}
    for goal in (tree.get("goals") if isinstance(tree, dict) else []) or []:
        if isinstance(goal, dict):
            by_id.setdefault(str(goal.get("id") or "").strip(), goal)
    return [gid for gid in goal_descendants(tree, goal_id)
            if gid in formal and str(by_id.get(gid, {}).get("status") or "").strip() == "active"]


def goal_depth(tree, goal_id):
    """P255：节点距顶层根目标的边数（顶层=0，子=1，孙=2…）；断链/成环返回 None。"""
    by_id = {}
    for goal in (tree.get("goals") if isinstance(tree, dict) else []) or []:
        if isinstance(goal, dict):
            by_id.setdefault(str(goal.get("id") or "").strip(), goal)
    depth, seen, cur = 0, set(), goal_id
    while True:
        if cur in seen or cur not in by_id:
            return None
        seen.add(cur)
        parent = by_id[cur].get("parentId")
        if not isinstance(parent, str) or parent.strip() == "":
            return depth
        depth += 1
        if depth > 100:
            return None
        cur = parent.strip()


def max_decompose_depth(tree):
    """P255：读 目标树.json 顶层 拆解层数上限；缺省 2，只收 1–3 整数。返回 (值, 错误)。"""
    raw = tree.get(GOAL_DEPTH_FIELD) if isinstance(tree, dict) else None
    if raw is None or raw == "":
        return GOAL_DEPTH_DEFAULT, None
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < GOAL_DEPTH_MIN or raw > GOAL_DEPTH_MAX:
        return None, ("目标树.json 的 %s 必须是 %d–%d 的整数（收到 %r）"
                      % (GOAL_DEPTH_FIELD, GOAL_DEPTH_MIN, GOAL_DEPTH_MAX, raw))
    return raw, None


GOAL_ERROR_CODES = (
    "goal_invalid", "goal_not_active", "goal_not_specific",
    "goal_conflict", "goal_depth_exceeded", "goal_tree_invalid",
)


def goal_validation_error(code, message):
    """P11：目标校验错误统一带稳定错误码前缀，与 lib/dispatch/goal.js 对齐。"""
    return "%s：%s" % (code, message)


def check_link_goal(goal_arg, require_active=True, check_specific=True, require_most_specific=False):
    """P255/P9：校验要挂载的目标，返回 (goal, tree, error, warnings)；只读校验，不写盘。

    goal_arg 必填，必须是目标树里节点的稳定内部 id（goal-…），不收 G1/G5.4 这类显示编号或
    legacyId。只收 source=confirmed 且 status=active 的目标。默认对「目标下已有进行中子目标」（非最具体）
    只告警放行；check_specific=True 且 require_most_specific=True 时才硬拒（保留严格开关）。
    任何失败都不写盘。
    """
    raw = str(goal_arg if goal_arg is not None else "").strip()
    if raw == "":
        return None, None, goal_validation_error(
            "goal_invalid",
            "目标稳定内部 id 必填；传目标树里的 goal-… 稳定内部 id，不再允许不挂目标"), []
    if GOAL_ID_RE.match(raw) is None:
        return None, None, goal_validation_error(
            "goal_invalid",
            "目标 %s 不是稳定内部 id（形如 goal-0123456789ab，由 goal-event 返回）；"
            "只收目标树.json 里的稳定内部 id，不收 G1/G5.4 这类显示编号或 legacyId。"
            "修法：用 goal-event 返回的 goalId 或读 目标树.json 的 goals[].id"
            % raw), []
    tree, tree_error = load_goal_tree_strict()
    if tree_error is not None:
        return None, None, goal_validation_error("goal_tree_invalid", tree_error), []
    goal = None
    for item in tree["goals"]:
        if item["id"].strip() == raw:
            goal = item
            break
    if goal is None:
        return None, None, goal_validation_error(
            "goal_invalid",
            "目标 %s 不存在于本项目 目标树.json；请核对 goal_event 返回的稳定内部 id"
            "（不是显示编号 G1/G5.4，也不是 legacyId）" % raw), []
    source = str(goal.get("source") or "").strip()
    if source != "confirmed":
        return None, None, goal_validation_error(
            "goal_invalid",
            "目标 %s 不是正式确认目标（source=%s，需要 confirmed），不能挂环节；"
            "候选不生效，先由用户明确确认（goal-event --动作 确认候选）或走正式目标创建流程。"
            % (raw, source or "空")), []
    confirmed, confirmed_error = confirmed_goal_ids()
    if confirmed_error is not None:
        return None, None, goal_validation_error("goal_tree_invalid", confirmed_error), []
    if raw not in goal_valid_formal_ids(tree):
        return None, None, goal_validation_error(
            "goal_invalid",
            "目标 %s 节点无效（孤立、成环、重复 id 或缺字段），不能挂环节；"
            "先修复 目标树.json。" % raw), []
    status = str(goal.get("status") or "").strip()
    if require_active and status != "active":
        return None, None, goal_validation_error(
            "goal_not_active",
            "目标 %s 当前状态 %s（%s），只能把新任务挂到 active 进行中目标；"
            "改挂进行中目标。"
            % (raw, status or "空", GOAL_STATUS_TEXT.get(status, status or "未知"))), []
    warnings = []
    if require_active and check_specific:
        active_children = goal_active_children(tree, raw)
        if active_children:
            if require_most_specific:
                return None, None, goal_validation_error(
                    "goal_not_specific",
                    "目标 %s 下已有进行中的子目标（%s），不是最具体目标；"
                    "新环节必须挂到其中某个进行中子目标（其下没有进行中子目标时才可挂父目标）。"
                    % (raw, "、".join(active_children))), []
            warnings.append("警告：目标 %s 下已有进行中的子目标（%s），不是最具体目标；"
                            "默认仅告警放行（建议改挂最具体子目标；需要严格拒绝时显式 "
                            "requireMostSpecific=true 或 --要求最具体）。"
                            % (raw, "、".join(active_children)))
    return goal, tree, None, warnings


def check_new_child_args(args):
    """P255：解析 attach/add-stage 的「新子目标」声明；返回 (decl, error)。

    decl 为 None 表示没有声明；否则含 title / acceptance / basis / id（可选）。
    任一项给了就要求三项必填，空值拒绝。
    """
    title = str(getattr(args, "新子目标", None) or "").strip()
    acceptance = str(getattr(args, "新子目标验收口径", None) or "").strip()
    basis = str(getattr(args, "新子目标依据", None) or "").strip()
    raw_id = str(getattr(args, "新子目标id", None) or "").strip()
    given = any(v is not None and str(v).strip() != "" for v in (
        getattr(args, "新子目标", None), getattr(args, "新子目标验收口径", None),
        getattr(args, "新子目标依据", None), getattr(args, "新子目标id", None)))
    if not given:
        return None, None
    if title == "" or acceptance == "" or basis == "":
        return None, goal_validation_error(
            "goal_invalid",
            "--新子目标 / --新子目标验收口径 / --新子目标依据 三项必须同时给且非空"
            "（拆解子目标须有标题、验收口径与依据）")
    if raw_id != "" and GOAL_ID_RE.match(raw_id) is None:
        return None, goal_validation_error(
            "goal_invalid",
            "--新子目标id 不是稳定内部 id（形如 goal-0123456789ab，收到 %s）" % raw_id)
    return {"title": title, "acceptance": acceptance, "basis": basis, "id": raw_id}, None


def prepare_new_child_goal(tree, parent_id, decl, stage_id, creator, event_name, at):
    """P255：在内存目标树里准备同笔拆解子目标（不写盘）。

    返回 (child, created, error)：child 为子目标节点（重放时返回已有节点），created 表示本次
    新建；校验失败返回 error（调用方零副作用退回）。
    """
    child_id = decl.get("id") or ""
    if child_id == "":
        seed = ("拆解|%s|%s" % (parent_id, stage_id)).encode("utf-8")
        child_id = "goal-" + hashlib.sha256(seed).hexdigest()[:12]
    by_id = {}
    for goal in tree.get("goals", []):
        if isinstance(goal, dict):
            by_id.setdefault(str(goal.get("id") or "").strip(), goal)
    existing = by_id.get(child_id)
    if existing is not None:
        if str(existing.get("parentId") or "").strip() == parent_id \
                and str(existing.get("source") or "").strip() == "confirmed" \
                and goal_origin_of(existing) == GOAL_ORIGIN_DECOMPOSED \
                and stage_id in (existing.get("stageIds") or []):
            return existing, False, None
        return None, False, goal_validation_error(
            "goal_conflict",
            "拆解子目标 id %s 已存在且不属于父目标 %s / 未挂本环节 %s；换目标或核对目标树"
            % (child_id, parent_id, stage_id))
    limit, limit_error = max_decompose_depth(tree)
    if limit_error is not None:
        return None, False, goal_validation_error("goal_tree_invalid", limit_error)
    parent_depth = goal_depth(tree, parent_id)
    if parent_depth is None:
        return None, False, goal_validation_error(
            "goal_invalid", "父目标 %s 的层级链断链或成环，不能拆解。" % parent_id)
    if parent_depth + 1 > limit:
        return None, False, goal_validation_error(
            "goal_depth_exceeded",
            "拆解层数超限：从用户目标起最多拆解 %d 层（用户目标→子目标→孙目标），"
            "父目标 %s 已在该上限；可用 记账.py goal-event --动作 拆解配置 --层数 1–%d 调整。"
            % (limit, parent_id, GOAL_DEPTH_MAX))
    child = {
        "id": child_id, "parentId": parent_id, "title": decl["title"],
        "source": "confirmed", "status": "active", "createdAt": at,
        "验收口径": decl["acceptance"], "来源": GOAL_ORIGIN_DECOMPOSED,
        "依据": decl["basis"], "创建者": creator, "quotes": [], "notes": [],
        "stageIds": [],
        "history": [{"动作": "拆解", "事件": event_name, "at": at, "by": creator,
                     "依据": decl["basis"], "验收口径": decl["acceptance"]}],
    }
    tree.setdefault("goals", []).append(child)
    return child, True, None


def stage_goal_links(tree, stage_id):
    """P191：返回 目标树.json 里已声明该环节的目标稳定内部 id 列表（按目标顺序、去重）。"""
    out = []
    for goal in tree.get("goals", []) if isinstance(tree, dict) else []:
        ids = goal.get("stageIds") if isinstance(goal, dict) else None
        if isinstance(ids, list) and stage_id in ids and goal["id"].strip() not in out:
            out.append(goal["id"].strip())
    return out


def goal_conflict_message(stage_id, linked, goal_id):
    return ("拒绝：%s" % goal_validation_error(
        "goal_conflict",
        "环节 %s 已挂在目标 %s 下，同一环节只能属于一个目标，不能挂到 %s；"
        "先用 记账.py link-stages 调整原归属。"
        % (stage_id, "、".join(linked), goal_id)))


def append_goal_stage(goal, stage_id):
    """把 stage_id 追加进 goal.stageIds（去重保序）；返回是否新增了链接。"""
    ids = goal.get("stageIds")
    if ids is None:
        ids = []
        goal["stageIds"] = ids
    if stage_id in ids:
        return False
    ids.append(stage_id)
    return True


def verify_goal_stage_linked(goal_id, stage_id):
    """P191：写后回读 目标树.json，确认目标 goal_id 的 stageIds 精确包含 stage_id。"""
    tree, error = load_goal_tree_strict()
    if error is not None:
        raise LedgerError("写后回读 目标树.json 失败：%s" % error)
    for goal in tree["goals"]:
        if goal["id"].strip() == goal_id:
            if stage_id not in (goal.get("stageIds") or []):
                raise LedgerError("写后回读不一致：目标 %s 的 stageIds 里没有 %s" % (goal_id, stage_id))
            return
    raise LedgerError("写后回读不一致：目标树.json 里找不到目标 %s" % goal_id)


def backup_goal_tree_quietly():
    """写成功后给 目标树.json 留一份新档；失败只警告，不改主操作成功与否。"""
    try:
        backup_file(P_GOAL_TREE)
        prune_backups()
    except OSError as e:
        try:
            sys.stderr.write("警告：写后留档 目标树.json 失败：%s\n" % one_line(e))
        except Exception:
            pass


def verify_requirement_saved(rid, expected):
    """写后回读复核：重读磁盘上的 要求.json，确认该条与内存期望逐字段一致。"""
    saved = load_requirements()
    hit = find_requirement(saved, rid)
    if hit is None:
        raise LedgerError("写后复核失败：要求.json 里找不到刚写入的 %s" % rid)
    if hit != expected:
        raise LedgerError("写后复核失败：要求 %s 的落盘内容与本次写入不一致，请人工核对" % rid)


def parse_id_array(values, label):
    """P186：把可重复参数或 JSON 字符串数组解析成去重保序的字符串数组。"""
    if values is None:
        return None, None
    tokens = []
    for value in values:
        text = str(value if value is not None else "").strip()
        if text.startswith("["):
            try:
                parsed = json.loads(text)
            except ValueError:
                return None, "%s JSON 不是合法数组（%s）" % (label, one_line(text))
            if not isinstance(parsed, list):
                return None, "%s JSON 必须是字符串数组" % label
            for entry in parsed:
                if not isinstance(entry, str):
                    return None, "%s JSON 只能是字符串数组（收到 %s）" % (label, type(entry).__name__)
                tokens.append(entry)
        else:
            tokens.append(text)
    out = []
    for token in tokens:
        entry = str(token).strip()
        if entry == "":
            return None, "%s不能包含空字符串" % label
        if entry not in out:
            out.append(entry)
    return out, None


def goal_status_map():
    """P186：返回 (id -> status, error)；只含已确认且存在的正式目标。"""
    if not os.path.exists(P_GOAL_TREE):
        return None, "本项目没有 目标树.json，不能关联目标；全局适用请显式选 全局，或改用任务型关联环节"
    confirmed, error = confirmed_goal_ids()
    if error is not None:
        return None, error
    if confirmed is None:
        return {}, None
    try:
        tree = read_json(P_GOAL_TREE, {})
    except LedgerError as e:
        return None, one_line(e)
    out = {}
    for goal in tree.get("goals", []) if isinstance(tree, dict) else []:
        if not isinstance(goal, dict):
            continue
        gid = str(goal.get("id") or "").strip()
        if gid in confirmed and gid not in out:
            out[gid] = str(goal.get("status") or "").strip()
    return out, None


def validate_requirement_scope(scope_type, target_links, task_links, items):
    """P186：校验一条要求最终的三类适用组合；返回 None 或可读拒绝原因。"""
    targets = list(target_links or [])
    tasks = list(task_links or [])
    if scope_type not in REQ_TYPES:
        return "适用类型只能是 %s（收到 %s）；新增要求必须显式选择，不能默认全局" % (
            " / ".join(REQ_TYPES), scope_type or "空")
    if scope_type == "全局":
        if targets or tasks:
            return "适用类型=全局 时 关联目标 与 关联环节 都必须为空；要绑定对象请选 目标 或 任务"
        return None
    if scope_type == "目标":
        if tasks:
            return "目标与任务不能混填：适用类型=目标 只能填 关联目标，关联环节 必须为空"
        if not targets:
            return "适用类型=目标 时 关联目标 不能为空；全局适用请显式选 全局"
        statuses, error = goal_status_map()
        if error is not None:
            return error
        for gid in targets:
            if gid not in statuses:
                return "关联目标 %s 不是同目录 目标树.json 中已确认（source=confirmed）且存在的稳定内部 id" % gid
            if statuses[gid] in GOAL_TERMINAL:
                return "不能关联已结束的目标 %s（状态=%s）；请另选仍在进行的目标" % (gid, statuses[gid])
        return None
    # 任务
    if targets:
        return "目标与任务不能混填：适用类型=任务 只能填 关联环节，关联目标 必须为空"
    if not tasks:
        return "适用类型=任务 时 关联环节 不能为空；全局适用请显式选 全局"
    ledger = load_ledger()
    stages = ledger.get("环节") if isinstance(ledger, dict) else None
    by_id = {}
    for stage in stages if isinstance(stages, list) else []:
        if isinstance(stage, dict) and stage.get("id") is not None:
            by_id[str(stage.get("id"))] = stage
    for sid in tasks:
        stage = by_id.get(sid)
        if stage is None:
            return "关联环节 %s 不在本项目账本 环节 里；任务型关联只收正式账本的 P 号" % sid
        if str(stage.get("状态") or "") in TASK_TERMINAL:
            return "不能关联已结束的环节 %s（状态=%s）；请另选尚未结束的任务" % (sid, stage.get("状态"))
    return None


def auto_disable_requirements(items, kind, terminal_ids, request_id, operator, at, skip_request=None):
    """P186：关联对象全部终态时自动停用仍生效的要求；返回被停用的 R 号列表。"""
    stopped = []
    terminal = set(terminal_ids or [])
    for item in items:
        if not isinstance(item, dict) or item.get("状态") != "生效":
            continue
        if str(item.get("适用类型") or "") != kind:
            continue
        field = "关联目标" if kind == "目标" else "关联环节"
        linked = [str(x) for x in item.get(field, [])] if isinstance(item.get(field), list) else []
        if not linked or any(x not in terminal for x in linked):
            continue
        if skip_request and item.get("恢复前自动停用事件") == skip_request:
            continue
        item["状态"] = "停用"
        item["停用来源"] = REQ_STOP_AUTO
        item["停用原因"] = ("关联%s全部到达终态：%s" % (kind, "、".join(linked)))
        item["停用对象"] = list(linked)
        item["停用触发事件"] = request_id
        item["停用时间"] = at
        item["停用操作者"] = operator
        item["自动停用事件"] = request_id
        stopped.append(str(item.get("id") or ""))
    return stopped


def read_journal(path):
    rows = []
    if not os.path.exists(path):
        return rows
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    value = json.loads(line)
                except ValueError:
                    continue
                if isinstance(value, dict):
                    rows.append(value)
    except OSError:
        return rows
    return rows


def append_journal(path, record):
    """追加一行事件日志并 fsync；失败抛 LedgerError（调用方据此不落半条）。"""
    try:
        with open(path, "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())
    except OSError as e:
        raise LedgerError("写 %s 失败：%s" % (os.path.basename(path), one_line(e)))


def journal_latest(path, request_id):
    hit = None
    for row in read_journal(path):
        if row.get("requestId") == request_id:
            hit = row
    return hit


def require_controller(args):
    """P186：只有本项目账本 总控.sessionId 与 --by 一致才可写目标/恢复事件。"""
    by = one_line(getattr(args, "by", None) or "")
    ledger = load_ledger()
    controller = one_line((ledger.get("总控") or {}).get("sessionId") or "") if isinstance(ledger, dict) else ""
    if controller == "":
        return None, None, "本项目还没有总控会话，不能写目标或恢复要求"
    if by == "" or by != controller:
        return None, None, "只有本项目总控会话可以写目标事件/恢复要求（调用者=%s）" % (by or "未提供")
    return by, ledger, None


def require_debt_controller(args, action):
    """P304：债务写入口只认本项目总控显式 --by（不读环境变量兜底），拒绝给出可行动说明。"""
    by, ledger, denied = require_controller(args)
    if denied is None:
        return by, ledger, None
    ledger_now = load_ledger()
    controller = (one_line((ledger_now.get("总控") or {}).get("sessionId") or "")
                  if isinstance(ledger_now, dict) else "")
    given = one_line(getattr(args, "by", None) or "")
    if controller == "":
        return None, None, ("本项目还没有总控会话，不能%s；先由总控接手（set-orchestrator --session <总控会话>），"
                            "再由总控显式给 --by <总控sessionId> 重试" % action)
    return None, None, ("只有本项目总控可以%s：必须显式给 --by <总控sessionId> 且等于当前账本 总控.sessionId=%s"
                        "（不读环境变量兜底；本次 --by=%s）"
                        % (action, controller, given or "未提供"))


def cmd_save_requirement(args):
    """P183/P186/P210：正式保存一条要求（新增或编辑已有），看板与脚本共用的唯一写入口。

    新增必须显式给 --适用类型 全局/目标/任务、--短规则 与 --受众，并给合法关联；
    旧无新字段记录读为全局。编辑只改给出的字段（含显式 --短规则 / --受众）；
    只改元数据/关联时沿用原文，不受 300 字上限误拒，原文不截断。
    自动停用（停用来源=关联对象结束）只能经 restore-requirement 带用户明确指示恢复。
    """
    raw_id = getattr(args, "id", None)
    rid = str(raw_id or "").strip()
    text_given = getattr(args, "要求", None) is not None
    strength_given = getattr(args, "强度", None) is not None
    status_given = getattr(args, "状态", None) is not None
    note_given = getattr(args, "补充说明", None) is not None
    links_given = getattr(args, "关联目标", None) is not None
    tasks_given = getattr(args, "关联环节", None) is not None
    type_given = getattr(args, "适用类型", None) is not None
    short_given = getattr(args, "短规则", None) is not None
    audience_given = getattr(args, "受众", None) is not None
    critical_given = getattr(args, "关键授权", None) is not None
    guard_given = getattr(args, "守卫动作", None) is not None

    text = str(getattr(args, "要求", None) or "").strip() if text_given else None
    strength = str(getattr(args, "强度", None) or "").strip() if strength_given else None
    target = str(getattr(args, "状态", None) or "").strip() if status_given else None
    note = str(getattr(args, "补充说明", None) or "").strip() if note_given else None
    scope_type = str(getattr(args, "适用类型", None) or "").strip() if type_given else None
    links = None
    if links_given:
        links, links_error = parse_id_array(args.关联目标, "关联目标")
        if links_error is not None:
            return refuse_requirement("拒绝：%s" % links_error)
    task_links = None
    if tasks_given:
        task_links, task_error = parse_id_array(args.关联环节, "关联环节")
        if task_error is not None:
            return refuse_requirement("拒绝：%s" % task_error)

    if strength_given and strength not in REQ_STRENGTHS:
        return refuse_requirement("拒绝：强度只能是 %s（收到 %s）"
                                  % (" / ".join(REQ_STRENGTHS), strength or "空"))
    if note_given and len(note) > REQ_NOTE_MAX:
        return refuse_requirement("拒绝：--补充说明 去首尾空白后最多 %d 字符（收到 %d 字符）"
                                  % (REQ_NOTE_MAX, len(note)))
    short_rule = None
    if short_given:
        short_rule, short_error = validate_short_rule(args.短规则)
        if short_error is not None:
            return refuse_requirement("拒绝：%s" % short_error)
    audiences = None
    if audience_given:
        audiences, audience_error = parse_requirement_audience(args.受众)
        if audience_error is not None:
            return refuse_requirement("拒绝：%s" % audience_error)
    critical = None
    if critical_given:
        critical, critical_error = parse_guard_bool(args.关键授权)
        if critical_error is not None:
            return refuse_requirement("拒绝：%s" % critical_error)
    guard_actions = None
    if guard_given:
        guard_actions, guard_error = parse_guard_actions(args.守卫动作)
        if guard_error is not None:
            return refuse_requirement("拒绝：%s" % guard_error)

    items = load_requirements()

    if rid == "":
        # ── 新增 ───────────────────────────────────────────────────────
        if not text_given or not text:
            return refuse_requirement("拒绝：--要求 不能为空（新增要求必填，去首尾空白后 1–%d 字符）" % REQ_TEXT_MAX)
        if len(text) > REQ_TEXT_MAX:
            return refuse_requirement("拒绝：--要求 去首尾空白后最多 %d 字符（收到 %d 字符）"
                                      % (REQ_TEXT_MAX, len(text)))
        if not strength_given:
            return refuse_requirement("拒绝：新增要求必须给 --强度（%s）" % " / ".join(REQ_STRENGTHS))
        if status_given and target != "生效":
            return refuse_requirement("拒绝：新增要求的初始状态固定为 生效（收到 %s）；保存后可再停用"
                                      % (target or "空"))
        if scope_type is None or scope_type == "":
            return refuse_requirement("拒绝：新增要求必须显式给 --适用类型 全局 / 目标 / 任务 之一，不能默认全局")
        if not short_given:
            return refuse_requirement("拒绝：新增要求必须给 --短规则（去首尾空白后 1–%d 字，每轮注入的唯一文本）"
                                      % REQ_SHORT_RULE_MAX)
        if not audience_given:
            return refuse_requirement("拒绝：新增要求必须给 --受众，至少选一个：%s（可重复给或给 JSON 字符串数组，去重保序）"
                                      % " / ".join(REQ_AUDIENCES))
        scope_error = validate_requirement_scope(scope_type, links, task_links, items)
        if scope_error is not None:
            return refuse_requirement("拒绝：%s" % scope_error)
        ledger = load_ledger()
        reserved_rid = str(getattr(args, "预留编号", None) or "").strip()
        if reserved_rid != "":
            if re.match(r"^R[0-9]+$", reserved_rid) is None:
                return refuse_requirement("拒绝：--预留编号 必须是 R + 正整数（如 R12）")
            if find_requirement(items, reserved_rid) is not None:
                return refuse_requirement("拒绝：要求 %s 已存在，不能再用作新增预留编号" % reserved_rid)
            new_id = reserved_rid
        else:
            new_id = next_requirement_id(items, reserved_number_sets()[2])
        date = today_date()
        record = dict((name, "") for name in REQ_FIELDS)
        record.update({
            "id": new_id,
            "要求": text,
            "状态": "生效",
            "强度": strength,
            "适用类型": scope_type,
            "批次": ledger.get("批次") or "B1",
            "日期": date,
            "短规则": short_rule,
            "受众": list(audiences),
        })
        if critical is not None:
            record["关键授权"] = critical
        if guard_actions is not None:
            record["守卫动作"] = list(guard_actions)
        if note:
            record["补充说明"] = note
        if links:
            record["关联目标"] = list(links)
        if task_links:
            record["关联环节"] = list(task_links)
        items.append(record)
        write_json(P_REQ, items, want_backup(args))
        verify_requirement_saved(new_id, record)
        record_event(args, "requirement", new_id, to_state="生效",
                     note="save-requirement：新增；强度=%s；适用类型=%s；%s；%s"
                          % (strength, scope_type, requirement_short_preview(record), text))
        scope_label = {"全局": "全局适用", "目标": "目标专属 %d 个" % len(links or []),
                       "任务": "任务专属 %d 个" % len(task_links or [])}[scope_type]
        print("记要求：%s（生效｜%s）　范围=%s　日期=%s　%s　下一步：show --id %s 看全文"
              % (new_id, strength, scope_label, date,
                 requirement_short_preview(record), new_id))
        return 0

    # ── 编辑已有 ───────────────────────────────────────────────────────
    if not (text_given or strength_given or status_given or note_given or links_given
            or tasks_given or type_given or short_given or audience_given
            or critical_given or guard_given):
        return refuse_requirement("拒绝：没有给出要改的字段；至少给 要求 / 强度 / 状态 / 补充说明 / 适用类型 / 短规则 / 受众 / 关联目标 / 关联环节 / 关键授权 / 守卫动作 中的一个")
    item = find_requirement(items, rid)
    if item is None:
        return refuse_requirement("拒绝：要求 %s 不存在" % rid)
    cur = str(item.get("状态") or "")
    if cur not in REQ_STATES:
        return refuse_requirement("拒绝：要求 %s 的状态值非法（%s）" % (rid, cur or "空"))
    if cur == "已被取代":
        return refuse_requirement("拒绝：要求 %s 已被取代，是历史终态，只读保留，不能再编辑正文、状态、补充说明、短规则、受众或关联"
                                  % rid)
    if text_given:
        if not text:
            return refuse_requirement("拒绝：--要求 不能为空")
        old_text = str(item.get("要求") or "")
        # G182：只改元数据/关联时原文原样带回不受 300 字上限误拒；改正文仍限 300 且不截断。
        if text != old_text and len(text) > REQ_TEXT_MAX:
            return refuse_requirement("拒绝：--要求 去首尾空白后最多 %d 字符（收到 %d 字符）"
                                      % (REQ_TEXT_MAX, len(text)))
    if status_given:
        if target not in REQ_STATES:
            return refuse_requirement("拒绝：状态只能是 %s（收到 %s）"
                                      % (" / ".join(REQ_STATES), target or "空"))
        if target == cur:
            return refuse_requirement("拒绝：要求 %s 的状态已是 %s，不算迁移；%s 可迁往：%s"
                                      % (rid, cur, cur, " / ".join(REQ_NEXT[cur])))
        if target not in REQ_NEXT.get(cur, ()):
            return refuse_requirement("拒绝：状态迁移不合法 %s → %s；%s 只能迁往：%s"
                                      % (cur, target, cur, " / ".join(REQ_NEXT[cur])))
        if target == "已被取代":
            return refuse_requirement("拒绝：不能直接设为 已被取代，需由取代它的后继要求指定："
                                      "set-requirement --id %s --状态 已被取代 --被取代为 <R#>；本次未写入" % rid)
        if cur == "停用" and target == "生效" and item.get("停用来源") == REQ_STOP_AUTO:
            return refuse_requirement("拒绝：要求 %s 因关联对象结束自动停用，普通启用无效；"
                                      "只有用户明确指示后可经 restore-requirement 记录原话与出处恢复" % rid)
    scope_touched = bool(type_given or links_given or tasks_given)
    final_type = None
    final_targets = None
    final_tasks = None
    if scope_touched:
        final_type = scope_type if type_given else str(item.get("适用类型") or "").strip()
        final_targets = list(links) if links_given else list(item.get("关联目标") or [])
        final_tasks = list(task_links) if tasks_given else list(item.get("关联环节") or [])
        if final_type == "":
            # 兼容 P183 旧记录：已带 关联目标/关联环节 的旧条按既有结构化关联推断类型；都没有才是全局。
            if final_targets and not final_tasks:
                final_type = "目标"
            elif final_tasks and not final_targets:
                final_type = "任务"
            elif final_targets and final_tasks:
                return refuse_requirement("拒绝：目标与任务不能混填：%s" % rid)
            else:
                final_type = "全局"
        scope_error = validate_requirement_scope(final_type, final_targets, final_tasks, items)
        if scope_error is not None:
            return refuse_requirement("拒绝：%s" % scope_error)

    changes = []
    if text_given and text != str(item.get("要求") or ""):
        item["要求"] = text
        changes.append("要求=%s" % text)
    if strength_given:
        item["强度"] = strength
        changes.append("强度=%s" % strength)
    if status_given:
        item["状态"] = target
        changes.append("状态 %s→%s" % (cur, target))
        if target == "停用":
            item["停用来源"] = REQ_STOP_MANUAL
            item["停用原因"] = "总控手工停用"
            item["停用对象"] = []
            item["停用触发事件"] = ""
            item["停用时间"] = now()
            item["停用操作者"] = one_line(getattr(args, "by", None) or "") or "-"
            item.pop("自动停用事件", None)
        elif target == "生效" and cur == "停用":
            for key in ("停用来源", "停用原因", "停用对象", "停用触发事件", "停用时间",
                        "停用操作者", "自动停用事件"):
                item.pop(key, None)
    if short_given:
        item["短规则"] = short_rule
        changes.append("短规则=%s（%d/%d 字）"
                       % (one_line(short_rule), len(short_rule), REQ_SHORT_RULE_MAX))
    if audience_given:
        item["受众"] = list(audiences)
        changes.append("受众=%s" % "、".join(audiences))
    if critical_given:
        item["关键授权"] = critical
        changes.append("关键授权=%s" % ("true" if critical else "false"))
    if guard_given:
        item["守卫动作"] = list(guard_actions)
        changes.append("守卫动作=%s" % (json.dumps(guard_actions, ensure_ascii=False) if guard_actions else "[]"))
    if note_given:
        if note:
            item["补充说明"] = note
            changes.append("补充说明=%s" % note)
        else:
            item.pop("补充说明", None)
            changes.append("补充说明=（删除字段）")
    if scope_touched:
        item["适用类型"] = final_type
        changes.append("适用类型=%s" % final_type)
        if final_targets:
            item["关联目标"] = list(final_targets)
            changes.append("关联目标=%s" % json.dumps(final_targets, ensure_ascii=False))
        else:
            item.pop("关联目标", None)
        if final_tasks:
            item["关联环节"] = list(final_tasks)
            changes.append("关联环节=%s" % json.dumps(final_tasks, ensure_ascii=False))
        else:
            item.pop("关联环节", None)
    write_json(P_REQ, items, want_backup(args))
    verify_requirement_saved(rid, item)
    record_event(args, "requirement", rid, from_state=cur, to_state=item.get("状态") or "",
                 note="save-requirement：" + "；".join(changes))
    print("改要求：%s（%s）　%s　%s　下一步：show --id %s 核对"
          % (rid, item.get("状态") or cur, one_line("；".join(changes))[:140],
             requirement_short_preview(item), rid))
    return 0


def cmd_link_stages(args):
    """P255：总控专用回填/改挂——把某目标的 stageIds 精确设为给定环节集合。

    只写 目标树.json 的该目标 stageIds（不写 账本.json / 要求.json、不改目标状态、
    不追加目标事件日志、不触发自动停用）。--by 必须等于本项目账本 总控.sessionId。
    --目标 只收 source=confirmed、status=active 且最具体（其下没有进行中子目标）的目标。
    --环节 可重复给单个编号，或给 JSON 字符串数组；[] 清空。结果去重保序，全部必须在
    账本.json 里已存在；同一环节只能属于一个目标，已在别的目标下时拒绝。
    写前校验失败零改动；写前/写后留底到 账本\\备份\\；同集合重放不写盘、不产生新备份。
    """
    by, ledger, denied = require_controller(args)
    if denied is not None:
        return refuse("拒绝：%s" % denied)
    goal, tree, goal_error, _goal_warnings = check_link_goal(
        getattr(args, "目标", None), require_active=True, check_specific=True,
        require_most_specific=True)
    if goal_error is not None:
        return refuse("拒绝：%s" % goal_error)
    goal_id = goal["id"].strip()
    stages, parse_error = parse_id_array(getattr(args, "环节", None), "环节")
    if parse_error is not None:
        return refuse("拒绝：%s" % parse_error)
    if stages is None:
        return refuse("拒绝：link-stages 必须给 --环节（至少一个环节编号，或用 JSON 数组 [] 清空）")
    bad = []
    for sid in stages:
        if stage_id_parts(sid) is None:
            bad.append("%s（编号形状不对，应如 P191）" % sid)
        elif find_stage(ledger, sid) is None:
            bad.append("%s（账本.json 里没有这个环节）" % sid)
    if bad:
        return refuse("拒绝：--环节 只能给账本里已存在的环节编号；以下不合法：%s"
                      % "、".join(bad))
    conflicts = []
    for sid in stages:
        for other in tree.get("goals", []):
            if not isinstance(other, dict):
                continue
            other_id = str(other.get("id") or "").strip()
            if other_id == goal_id:
                continue
            ids = other.get("stageIds") if isinstance(other.get("stageIds"), list) else []
            if sid in ids:
                conflicts.append("%s 已挂在目标 %s 下" % (sid, other_id))
    if conflicts:
        return refuse("拒绝：%s" % goal_validation_error(
            "goal_conflict",
            "同一环节只能属于一个目标；%s。先把原目标的 stageIds 精确改掉，再挂到 %s"
            % ("；".join(conflicts), goal_id)))
    current = goal.get("stageIds")
    if current is None:
        current = []
    if current == stages:
        if stages:
            print("回填：目标=%s 环节=%d 个（%s）（未改动）　下一步：刷新全景核对展开"
                  % (goal_id, len(stages), "、".join(stages)))
        else:
            print("回填：目标=%s 环节=0 个（已清空）（未改动）　下一步：刷新全景核对展开" % goal_id)
        return 0
    goal["stageIds"] = stages
    raw_tree = read_bytes(P_GOAL_TREE)
    backup = want_backup(args)
    if backup:
        try:
            backup_file(P_GOAL_TREE)
            prune_backups()
        except OSError as e:
            raise LedgerError("留底失败：%s；这次写入已放弃，目标树未动" % one_line(e))
    commit([(P_GOAL_TREE, tree)], backup=False)
    try:
        check_tree, check_error = load_goal_tree_strict()
        if check_error is not None:
            raise LedgerError("写后回读 目标树.json 失败：%s" % check_error)
        hit = None
        for item in check_tree["goals"]:
            if item["id"].strip() == goal_id:
                hit = item
                break
        if hit is None or (hit.get("stageIds") or []) != stages:
            raise LedgerError("写后回读不一致：目标 %s 的 stageIds 与本次给定集合不一致" % goal_id)
    except LedgerError as e:
        try:
            restore(P_GOAL_TREE, raw_tree)
        except OSError as e2:
            raise LedgerError("%s；回滚也失败（%s），需要人工核对" % (one_line(e), one_line(e2)))
        raise LedgerError("%s；本次改动已回滚，目标树未变" % one_line(e))
    if backup:
        backup_goal_tree_quietly()
    if stages:
        print("回填：目标=%s 环节=%d 个（%s）　只改 目标树.json 的 stageIds　下一步：刷新全景核对展开"
              % (goal_id, len(stages), "、".join(stages)))
    else:
        print("回填：目标=%s 环节=0 个（已清空）　只改 目标树.json 的 stageIds　下一步：刷新全景核对展开"
              % goal_id)
    return 0


def load_goal_tree_for_write():
    """P186：读正式目标树；不存在=新建空树；坏文件拒绝写入。返回 (tree, error)。"""
    if not os.path.exists(P_GOAL_TREE):
        return {"version": 1, "root": {"title": "", "subtitle": "", "ultimate": None}, "goals": []}, None
    try:
        with open(P_GOAL_TREE, "r", encoding="utf-8-sig") as f:
            tree = json.load(f)
    except (ValueError, OSError) as e:
        return None, "目标树.json 不可读或不是合法 JSON（%s），不能写目标事件" % one_line(e)
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return None, "目标树.json 结构不对（顶层应为对象且含 goals 数组），不能写目标事件"
    for goal in tree["goals"]:
        if not isinstance(goal, dict) or not isinstance(goal.get("id"), str) or goal["id"].strip() == "":
            return None, "目标树.json 有缺少稳定 id 的节点，不能写目标事件"
        if not isinstance(goal.get("title"), str) or goal.get("title").strip() == "":
            return None, "目标树.json 有缺少标题的节点，不能写目标事件"
    return tree, None


def cmd_goal_event(args):
    """P186/P255：总控专用目标事件（创建/调整/放弃/完成/拆解/顶层候选/确认候选/拆解配置）。"""
    action = str(getattr(args, "动作", None) or "").strip()
    raw_layer = getattr(args, "层数", None)
    layer_text = str(raw_layer).strip() if raw_layer is not None else ""
    if action == "拆解配置" and layer_text == "":
        by, ledger, denied = require_controller(args)
        if denied is not None:
            return refuse("拒绝：%s" % denied)
        tree, tree_error = load_goal_tree_for_write()
        if tree_error is not None:
            return refuse("拒绝：%s" % tree_error)
        limit, limit_error = max_decompose_depth(tree)
        if limit_error is not None:
            return refuse("拒绝：%s" % limit_error)
        print("拆解层数上限=%d（默认 %d，可配置 %d–%d）"
              % (limit, GOAL_DEPTH_DEFAULT, GOAL_DEPTH_MIN, GOAL_DEPTH_MAX))
        return 0
    request_id = str(getattr(args, "requestId", None) or "").strip()
    if not re.match(r"^[A-Za-z0-9_.:-]{3,100}$", request_id):
        return refuse("拒绝：--requestId 必填，3–100 位字母数字或 _ . : -，重试沿用同一个")
    if action not in GOAL_ACTIONS:
        return refuse("拒绝：--动作 只能是 %s（收到 %s）" % (" / ".join(GOAL_ACTIONS), action or "空"))
    by, ledger, denied = require_controller(args)
    if denied is not None:
        return refuse("拒绝：%s" % denied)
    title = str(getattr(args, "title", None) or "").strip()
    parent = getattr(args, "parentId", None)
    parent = str(parent).strip() if parent not in (None, "") else None
    acceptance = str(getattr(args, "验收口径", None) or "").strip()
    quote = str(getattr(args, "原话", None) or "").strip()
    ref = str(getattr(args, "出处", None) or "").strip()
    basis = str(getattr(args, "依据", None) or "").strip()
    source = str(getattr(args, "来源", None) or "").strip()
    target_id = str(getattr(args, "id", None) or "").strip()
    new_title = str(getattr(args, "newTitle", None) or "").strip()
    layer = None
    if action == "拆解配置":
        if not re.match(r"^[0-9]+$", layer_text):
            return refuse("拒绝：--层数 必须是 %d–%d 的整数（收到 %s）"
                          % (GOAL_DEPTH_MIN, GOAL_DEPTH_MAX, layer_text or "空"))
        layer = int(layer_text)
        if layer < GOAL_DEPTH_MIN or layer > GOAL_DEPTH_MAX:
            return refuse("拒绝：--层数 必须是 %d–%d 的整数（收到 %d）"
                          % (GOAL_DEPTH_MIN, GOAL_DEPTH_MAX, layer))

    if action == "创建":
        if title == "":
            return refuse("拒绝：创建目标必须给 --title")
        if quote == "" or ref == "":
            return refuse("拒绝：创建目标只能依用户明确指示记录，必须给 --原话 与 --出处")
        if parent is not None:
            return refuse("拒绝：创建正式顶层目标不带 --parentId；子目标只在建环节同笔拆解"
                          "（attach/add-stage --新子目标 / dispatch newChildGoal），顶层候选走 --动作 顶层候选")
    elif action == "顶层候选":
        if title == "":
            return refuse("拒绝：顶层候选必须给 --title")
        if parent is not None:
            return refuse("拒绝：顶层候选只能是顶层（不带 --parentId）")
    elif action == "确认候选":
        if target_id == "":
            return refuse("拒绝：确认候选必须给 --id")
        if quote == "" or ref == "":
            return refuse("拒绝：候选转正只认用户明确确认，必须给 --原话 与 --出处")
    elif action == "拆解":
        return refuse("拒绝：拆解只在建环节同笔发生（attach/add-stage --新子目标… 或 dispatch/dispatch_stage "
                      "goalId+newChildGoal），单独拆解被拒")
    elif action == "拆解配置":
        if target_id != "":
            return refuse("拒绝：拆解配置只改 目标树.json 顶层 拆解层数上限，不带 --id")
    elif action == "完成":
        if target_id == "":
            return refuse("拒绝：完成目标必须给 --id")
        if source not in GOAL_SOURCES:
            return refuse("拒绝：记录完成必须给 --来源 总控 或 用户（收到 %s）" % (source or "空"))
        if source == "总控" and basis == "":
            return refuse("拒绝：总控判定完成必须给 --依据（验收口径、直接环节与交付物判断）")
        if source == "用户" and (quote == "" or ref == ""):
            return refuse("拒绝：记录用户确认完成必须给用户 --原话 与 --出处")
    else:
        if target_id == "":
            return refuse("拒绝：%s目标必须给 --id" % action)
        if action == "调整" and not (basis or title or acceptance or parent or new_title or quote or ref):
            return refuse("拒绝：调整目标至少要说明改什么：--依据 / --title / --验收口径 / --parentId / --newTitle"
                          "（用户目标还须 --原话 与 --出处）")

    plan = {
        "动作": action, "id": target_id, "title": title, "parentId": parent,
        "验收口径": acceptance, "原话": quote, "出处": ref, "依据": basis,
        "来源": source, "newTitle": new_title, "层数": layer,
    }
    fingerprint = hashlib.sha256(json.dumps(plan, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    existing = journal_latest(P_GOAL_JOURNAL, request_id)
    if existing is not None:
        if existing.get("类型") != "目标" or existing.get("指纹") != fingerprint:
            return refuse("拒绝：requestId 冲突：%s 已用于不同内容的目标事件；重试请沿用原参数" % request_id)
        state = existing.get("状态")
        stored = existing.get("结果") or {}
        if state == "done":
            print("目标事件：%s 已处理（重放返回原结果，不重复写入）　%s"
                  % (request_id, stored.get("summary") or ""))
            return 0
        if state == "partial":
            derived = ensure_derived(reason="goal-event-replay")
            result = dict(stored)
            result["派生"] = derived
            result["派生摘要"] = "已刷新（%s）" % ("、".join(derived["refreshed"]) or "无派生文件") if derived["ok"] \
                else "待刷新（%s）" % ("、".join(derived["pending"]) or "派生文件")
            result["status"] = "done" if derived["ok"] else "partial"
            append_journal(P_GOAL_JOURNAL, {"requestId": request_id, "类型": "目标", "指纹": fingerprint,
                                            "状态": result["status"], "结果": result, "at": now()})
            print("目标事件：%s 账本已落；派生%s　%s"
                  % (request_id, result["派生摘要"], result.get("summary") or ""))
            return 0
        plan = existing.get("计划") or plan
    tree, tree_error = load_goal_tree_for_write()
    if tree_error is not None:
        return refuse("拒绝：%s" % tree_error)
    goals = tree["goals"]
    by_id = {}
    for goal in goals:
        by_id.setdefault(goal["id"].strip(), goal)

    if existing is None:
        if action == "创建":
            pass
        elif action in ("顶层候选", "拆解配置"):
            pass
        else:
            if target_id not in by_id:
                return refuse("拒绝：目标 %s 不存在" % target_id)
            node = by_id[target_id]
            node_source = str(node.get("source") or "").strip()
            if str(node.get("status") or "") in GOAL_TERMINAL:
                return refuse("拒绝：目标 %s 已终态（%s），不能再%s"
                              % (target_id, node.get("status"), action))
            origin = goal_origin_of(node)
            if action == "确认候选":
                if node_source != "candidate":
                    return refuse("拒绝：目标 %s 不是顶层候选（source=%s），无需确认候选"
                                  % (target_id, node_source or "空"))
                if str(node.get("parentId") or "").strip() != "":
                    return refuse("拒绝：目标 %s 不是顶层候选（带父目标），不能确认候选转正式顶层目标"
                                  % target_id)
            elif action == "调整":
                if node_source != "confirmed":
                    return refuse("拒绝：目标 %s 是候选（source=%s），不生效不能调整；先走 确认候选 转正式用户目标"
                                  % (target_id, node_source or "空"))
                if origin == GOAL_ORIGIN_DECOMPOSED:
                    if basis == "":
                        return refuse("拒绝：总控调整自己拆解的子目标必须给 --依据")
                    if parent is not None:
                        return refuse("拒绝：调整拆解子目标不动父目标，不能带 --parentId")
                elif quote == "" or ref == "":
                    return refuse("拒绝：调整用户目标（含改验收口径）只认用户明确指示，必须给 --原话 与 --出处")
                if new_title:
                    if parent is not None and parent not in by_id:
                        return refuse("拒绝：父目标 %s 不存在" % parent)
                    seed = "%s|%s|%s" % (request_id, target_id, new_title)
                    candidate = "goal-" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:12]
                    if candidate in by_id:
                        return refuse("拒绝：生成的新目标 id 已存在（%s）" % candidate)
            elif action == "放弃":
                if origin == GOAL_ORIGIN_DECOMPOSED:
                    if basis == "":
                        return refuse("拒绝：总控放弃自己拆解的子目标必须给 --依据")
                elif node_source == "candidate":
                    if basis == "":
                        return refuse("拒绝：放弃顶层候选必须给 --依据")
                elif quote == "" or ref == "":
                    return refuse("拒绝：放弃用户目标只认用户明确指示，必须给 --原话 与 --出处")
            elif action == "完成":
                if node_source != "confirmed":
                    return refuse("拒绝：候选目标 %s 未生效，不能登记完成" % target_id)
                active_kids = goal_active_descendants(tree, target_id)
                if active_kids:
                    return refuse("拒绝：目标 %s 下仍有进行中的子目标（%s），须先逐个收口再登记完成"
                                  % (target_id, "、".join(active_kids)))
        seed = "%s|%s|%s" % (request_id, action, title)
        candidate = "goal-" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:12]
        if candidate in by_id:
            suffix = 2
            while ("%s-%d" % (candidate, suffix)) in by_id:
                suffix += 1
            candidate = "%s-%d" % (candidate, suffix)
        plan["新id"] = candidate
        append_journal(P_GOAL_JOURNAL, {"requestId": request_id, "类型": "目标", "指纹": fingerprint,
                                        "状态": "planned", "计划": plan, "at": now(), "by": by})
    else:
        plan = existing.get("计划") or plan

    action = plan.get("动作")
    target_id = plan.get("id") or ""
    new_id = plan.get("新id") or ""
    at = now()
    quote_time = at
    if existing is not None and existing.get("at"):
        quote_time = existing.get("at")
    pending = journal_latest(P_GOAL_JOURNAL, request_id)
    events = read_journal(P_GOAL_JOURNAL)
    planned_at = at
    for row in events:
        if row.get("requestId") == request_id and row.get("状态") == "planned" and row.get("at"):
            planned_at = row.get("at")
            break
    changed_tree = False
    summary_action = action

    def quote_entry():
        return {"text": plan.get("原话") or plan.get("依据") or "", "excerpt": False,
                "ref": plan.get("出处") or "", "time": planned_at, "session": by, "seq": None}

    if action == "创建":
        if new_id not in by_id:
            goals.append({
                "id": new_id, "parentId": plan.get("parentId"), "title": plan["title"],
                "source": "confirmed", "status": "active", "createdAt": planned_at,
                "验收口径": plan.get("验收口径") or "", "quotes": [quote_entry()],
                "notes": [], "stageIds": [], "来源": GOAL_ORIGIN_USER,
                "依据": plan.get("依据") or "", "创建者": by,
                "history": [{"动作": "创建", "事件": request_id, "at": planned_at, "by": by,
                             "原话": plan.get("原话"), "出处": plan.get("出处"), "依据": plan.get("依据")}],
            })
            changed_tree = True
        summary_action = "创建 %s" % new_id
    elif action == "顶层候选":
        if new_id not in by_id:
            goals.append({
                "id": new_id, "parentId": None, "title": plan["title"],
                "source": "candidate", "status": "active", "createdAt": planned_at,
                "验收口径": plan.get("验收口径") or "", "quotes": [], "notes": [],
                "stageIds": [], "来源": "总控", "依据": plan.get("依据") or "",
                "创建者": by,
                "history": [{"动作": "顶层候选", "事件": request_id, "at": planned_at,
                             "by": by, "依据": plan.get("依据")}],
            })
            changed_tree = True
        summary_action = "顶层候选 %s" % new_id
    elif action == "拆解配置":
        tree[GOAL_DEPTH_FIELD] = plan.get("层数")
        changed_tree = True
        summary_action = "拆解层数上限=%s" % plan.get("层数")
    elif action == "确认候选":
        goal = by_id.get(target_id)
        if goal is None:
            raise LedgerError("目标事件 %s 无法续跑：目标 %s 在目标树里不存在" % (request_id, target_id))
        if str(goal.get("source") or "").strip() == "candidate":
            goal["source"] = "confirmed"
            goal["来源"] = GOAL_ORIGIN_USER
            goal["updatedAt"] = planned_at
            quotes = goal.get("quotes")
            if not isinstance(quotes, list):
                quotes = []
                goal["quotes"] = quotes
            quotes.append(quote_entry())
            history = goal.get("history")
            if not isinstance(history, list):
                history = []
                goal["history"] = history
            history.append({"动作": "确认候选", "事件": request_id, "at": planned_at, "by": by,
                            "原话": plan.get("原话"), "出处": plan.get("出处"),
                            "依据": plan.get("依据")})
            changed_tree = True
        summary_action = "确认候选 %s" % target_id
    else:
        goal = by_id.get(target_id)
        if goal is None:
            raise LedgerError("目标事件 %s 无法续跑：目标 %s 在目标树里不存在" % (request_id, target_id))
        history = goal.get("history")
        if not isinstance(history, list):
            history = []
            goal["history"] = history
        applied = any(isinstance(h, dict) and h.get("事件") == request_id for h in history)
        if not applied:
            if action == "调整":
                goal["status"] = "adjusted"
                goal["statusNote"] = plan.get("依据") or plan.get("原话") or ""
                goal["updatedAt"] = planned_at
                if plan.get("title"):
                    goal["title"] = plan["title"]
                if plan.get("验收口径"):
                    goal["验收口径"] = plan["验收口径"]
                history.append({"动作": "调整", "事件": request_id, "at": planned_at, "by": by,
                                "原话": plan.get("原话"), "出处": plan.get("出处"),
                                "依据": plan.get("依据"), "新目标": new_id or None})
                changed_tree = True
                summary_action = "调整 %s%s" % (target_id, ("→" + new_id) if new_id else "")
                if new_id and new_id not in by_id:
                    if plan.get("newTitle"):
                        goals.append({
                            "id": new_id, "parentId": goal.get("parentId"),
                            "title": plan["newTitle"], "source": "confirmed", "status": "active",
                            "createdAt": planned_at,
                            "验收口径": plan.get("验收口径") or goal.get("验收口径") or "",
                            "quotes": [quote_entry()], "notes": [], "stageIds": [],
                            "调整自": target_id, "来源": goal_origin_of(goal),
                            "依据": plan.get("依据") or goal.get("依据") or "",
                            "创建者": by,
                            "history": [{"动作": "创建（调整产生）", "事件": request_id, "at": planned_at,
                                         "by": by, "原话": plan.get("原话"), "出处": plan.get("出处"),
                                         "依据": plan.get("依据")}],
                        })
            elif action == "放弃":
                goal["status"] = "abandoned"
                goal["statusNote"] = plan.get("依据") or plan.get("原话") or ""
                goal["updatedAt"] = planned_at
                history.append({"动作": "放弃", "事件": request_id, "at": planned_at, "by": by,
                                "原话": plan.get("原话"), "出处": plan.get("出处"), "依据": plan.get("依据")})
                changed_tree = True
                summary_action = "放弃 %s" % target_id
            elif action == "完成":
                goal["status"] = "achieved"
                goal["statusNote"] = plan.get("依据") or plan.get("原话") or ""
                goal["updatedAt"] = planned_at
                history.append({"动作": "完成", "事件": request_id, "at": planned_at, "by": by,
                                "来源": plan.get("来源"), "依据": plan.get("依据"),
                                "原话": plan.get("原话"), "出处": plan.get("出处")})
                changed_tree = True
                summary_action = "完成 %s（来源=%s）" % (target_id, plan.get("来源"))

    items = load_requirements()
    statuses = {}
    for goal in goals:
        if isinstance(goal, dict) and isinstance(goal.get("id"), str):
            statuses.setdefault(goal["id"].strip(), str(goal.get("status") or ""))
    terminal_ids = sorted([gid for gid, st in statuses.items() if st in GOAL_TERMINAL])
    before_states = dict((str(it.get("id")), it.get("状态")) for it in items if isinstance(it, dict))
    stopped = auto_disable_requirements(items, "目标", terminal_ids, request_id, by, planned_at,
                                        skip_request=request_id)
    already_stopped = []
    if not stopped:
        for entry in items:
            if isinstance(entry, dict) and entry.get("状态") == "停用" \
                    and entry.get("停用触发事件") == request_id and entry.get("自动停用事件") == request_id:
                already_stopped.append(str(entry.get("id") or ""))
    stopped_report = stopped or already_stopped
    changes = []
    if changed_tree:
        changes.append((P_GOAL_TREE, tree))
    if stopped:
        changes.append((P_REQ, items))
    if changes:
        commit(changes, want_backup(args))
    # 写后回读
    if changed_tree:
        check_tree, check_err = load_goal_tree_for_write()
        if check_err is not None:
            raise LedgerError("写后回读 目标树.json 失败：%s" % check_err)
        check_by = dict((g["id"].strip(), g) for g in check_tree["goals"])
        if action in ("完成", "放弃", "调整") and str(check_by.get(target_id, {}).get("status")) != \
                {"完成": "achieved", "放弃": "abandoned", "调整": "adjusted"}[action]:
            raise LedgerError("写后回读不一致：目标 %s 状态未落盘" % target_id)
        if action == "创建" and new_id not in check_by:
            raise LedgerError("写后回读不一致：新目标 %s 不在 目标树.json" % new_id)
        if action == "顶层候选":
            cand = check_by.get(new_id, {})
            if new_id not in check_by or str(cand.get("source") or "").strip() != "candidate":
                raise LedgerError("写后回读不一致：顶层候选 %s 未以 candidate 落盘" % new_id)
        if action == "确认候选":
            if str(check_by.get(target_id, {}).get("source") or "").strip() != "confirmed":
                raise LedgerError("写后回读不一致：候选 %s 未转正" % target_id)
        if action == "拆解配置" and check_tree.get(GOAL_DEPTH_FIELD) != plan.get("层数"):
            raise LedgerError("写后回读不一致：拆解层数上限未落盘")
        if action == "调整" and new_id and plan.get("newTitle") and new_id not in check_by:
            raise LedgerError("写后回读不一致：调整产生的新目标 %s 不在 目标树.json" % new_id)
    if stopped:
        check_items = load_requirements()
        for sid in stopped:
            hit = find_requirement(check_items, sid)
            if hit is None or hit.get("状态") != "停用" or hit.get("停用触发事件") != request_id:
                raise LedgerError("写后回读不一致：要求 %s 未按事件 %s 自动停用" % (sid, request_id))

    for sid in stopped:
        record_event(args, "requirement", sid, from_state=before_states.get(sid) or "生效", to_state="停用",
                     note="自动停用：关联目标全部终态；事件=%s" % request_id)
    record_event(args, "goal", target_id or new_id, from_state="", to_state=summary_action,
                 note="goal-event %s" % action)
    derived = ensure_derived(reason="goal-event")
    derived_text = ("已刷新（%s）" % ("、".join(derived["refreshed"]) or "无派生文件")) if derived["ok"] \
        else ("待刷新（%s；同一 requestId 重放只重试派生）" % "、".join(derived["pending"]))
    stopped_text = ("；停用 " + "、".join(stopped_report)) if stopped_report else "；没有需停用的关联要求"
    summary = "%s：%s%s；派生：%s" % (request_id, summary_action, stopped_text, derived_text)
    result = {"ok": True, "requestId": request_id, "action": action,
              "goalId": new_id if action in ("创建", "顶层候选") or (action == "调整" and new_id) else target_id,
              "status": "done" if derived["ok"] else "partial", "stoppedRequirements": stopped_report,
              "derived": derived, "summary": summary}
    append_journal(P_GOAL_JOURNAL, {"requestId": request_id, "类型": "目标", "指纹": fingerprint,
                                    "状态": result["status"], "结果": result, "at": now()})
    print("目标事件：%s" % summary)
    return 0


def cmd_retry_event(args):
    """P186：重试部分成功事件仅重刷派生，不重复改目标或要求状态。"""
    request_id = str(getattr(args, "requestId", None) or "").strip()
    by, ledger, denied = require_controller(args)
    if denied is not None:
        return refuse("拒绝：%s" % denied)
    latest = journal_latest(P_GOAL_JOURNAL, request_id)
    if latest is None:
        return refuse("拒绝：找不到事件 %s" % (request_id or "（空）"))
    result = dict(latest.get("结果") or {})
    if latest.get("状态") == "done":
        print("事件 %s 已完成，无需重试：%s" % (request_id, result.get("summary") or ""))
        return 0
    if latest.get("状态") != "partial" or not result:
        return refuse("拒绝：事件 %s 当前状态为 %s，不是可重试的派生待刷新" % (request_id, latest.get("状态")))
    derived = ensure_derived(reason="retry-event")
    result["derived"] = derived
    result["status"] = "done" if derived["ok"] else "partial"
    old_summary = str(result.get("summary") or "")
    tail = ("已刷新（%s）" % ("、".join(derived["refreshed"]) or "无派生文件")) if derived["ok"] \
        else ("待刷新（%s）" % "、".join(derived["pending"]))
    if "；派生：" in old_summary:
        old_summary = old_summary.rsplit("；派生：", 1)[0]
    result["summary"] = old_summary + "；派生：" + tail
    append_journal(P_GOAL_JOURNAL, {"requestId": request_id, "类型": latest.get("类型"),
                                    "状态": result["status"], "结果": result, "at": now(), "重试": True})
    print("重试事件：%s　派生：%s" % (request_id, tail))
    return 0


def cmd_classify_requirement(args):
    """P186/P210：迁移期逐条显式归类旧要求（改结构化适用范围，并可显式写 短规则/受众；不改正文/旧字段/状态）。

    逐条显式给 --适用类型（及合法关联）或 --短规则 / --受众；不批量、不按关键词猜目标 id
    或短规则/受众。短规则与受众与新增同一校验。旧正文、原日期、批次、未知字段与旧说明字段
    原样保留；同值重放幂等（不写盘、不留底、不记流水）；有改动时写前留底由统一写盘承担。
    """
    rid = str(getattr(args, "id", None) or "").strip()
    scope_given = getattr(args, "适用类型", None) is not None
    scope_type = str(getattr(args, "适用类型", None) or "").strip() if scope_given else None
    links_given = getattr(args, "关联目标", None) is not None
    tasks_given = getattr(args, "关联环节", None) is not None
    short_given = getattr(args, "短规则", None) is not None
    audience_given = getattr(args, "受众", None) is not None
    if rid == "":
        return refuse_requirement("拒绝：归类必须逐条给 --id R#")
    if not (scope_given or short_given or audience_given):
        return refuse_requirement("拒绝：归类必须显式给 --适用类型 全局/目标/任务，或显式给 --短规则 / --受众；"
                                  "不按关键词或文本猜归属")
    if scope_given and scope_type == "":
        return refuse_requirement("拒绝：归类必须显式给 --适用类型 全局/目标/任务；不按关键词或文本猜归属")
    if not scope_given and (links_given or tasks_given):
        return refuse_requirement("拒绝：改 --关联目标 / --关联环节 必须同时显式给 --适用类型 全局/目标/任务")
    links = None
    if links_given:
        links, err = parse_id_array(args.关联目标, "关联目标")
        if err is not None:
            return refuse_requirement("拒绝：%s" % err)
    task_links = None
    if tasks_given:
        task_links, err = parse_id_array(args.关联环节, "关联环节")
        if err is not None:
            return refuse_requirement("拒绝：%s" % err)
    short_rule = None
    if short_given:
        short_rule, short_error = validate_short_rule(args.短规则)
        if short_error is not None:
            return refuse_requirement("拒绝：%s" % short_error)
    audiences = None
    if audience_given:
        audiences, audience_error = parse_requirement_audience(args.受众)
        if audience_error is not None:
            return refuse_requirement("拒绝：%s" % audience_error)
    items, read_violation = load_requirements_for_write()
    if read_violation is not None:
        return refuse_requirement("拒绝：%s" % read_violation["message"])
    item = find_requirement(items, rid)
    if item is None:
        return refuse_requirement("拒绝：要求 %s 不存在" % rid)
    cur = str(item.get("状态") or "")
    if cur == "已被取代":
        return refuse_requirement("拒绝：要求 %s 已被取代，是历史终态，归类只读保留" % rid)
    if scope_given:
        error = validate_requirement_scope(scope_type, links, task_links, items)
        if error is not None:
            return refuse_requirement("拒绝：%s" % error)

    def list_field(item_obj, name):
        value = item_obj.get(name)
        return list(value) if isinstance(value, list) else []

    def same_list_field(item_obj, name, desired):
        if desired:
            return name in item_obj and list_field(item_obj, name) == list(desired)
        return name not in item_obj

    desired_targets = list(links or []) if scope_given else None
    desired_tasks = list(task_links or []) if scope_given else None
    scope_same = True
    if scope_given:
        scope_same = (
            item.get("适用类型") == scope_type
            and same_list_field(item, "关联目标", desired_targets)
            and same_list_field(item, "关联环节", desired_tasks)
        )
    short_same = (not short_given) or (item.get("短规则") == short_rule)
    audience_same = (not audience_given) or (
        isinstance(item.get("受众"), list) and item.get("受众") == list(audiences)
    )
    final_scope = scope_type if scope_given else str(item.get("适用类型") or "")
    final_targets_for_label = desired_targets if scope_given else list_field(item, "关联目标")
    final_tasks_for_label = desired_tasks if scope_given else list_field(item, "关联环节")
    if final_scope not in REQ_TYPES:
        label = "适用类型未归（%s）" % (final_scope or "空")
    else:
        label = {"全局": "全局", "目标": "目标：" + "、".join(final_targets_for_label),
                 "任务": "任务：" + "、".join(final_tasks_for_label)}[final_scope]
    if scope_same and short_same and audience_same:
        print("归类要求：%s（保持%s）　适用=%s　%s　无需改动（同值幂等）　下一步：show --id %s 核对原文"
              % (rid, cur, label, requirement_short_preview(item), rid))
        return 0
    violation = requirement_guard_violation("requirement-write", items=items, file_status="ok")
    if violation is not None:
        return refuse_requirement("拒绝：%s" % violation["message"])

    before_text = item.get("要求")
    changes = []
    if scope_given and not scope_same:
        item["适用类型"] = scope_type
        changes.append("适用类型=%s" % scope_type)
        if desired_targets:
            if item.get("关联目标") != desired_targets:
                item["关联目标"] = list(desired_targets)
                changes.append("关联目标=%s" % json.dumps(desired_targets, ensure_ascii=False))
        elif "关联目标" in item:
            item.pop("关联目标", None)
            changes.append("关联目标=（清空）")
        if desired_tasks:
            if item.get("关联环节") != desired_tasks:
                item["关联环节"] = list(desired_tasks)
                changes.append("关联环节=%s" % json.dumps(desired_tasks, ensure_ascii=False))
        elif "关联环节" in item:
            item.pop("关联环节", None)
            changes.append("关联环节=（清空）")
    if short_given and not short_same:
        item["短规则"] = short_rule
        changes.append("短规则=%s（%d/%d 字）"
                       % (one_line(short_rule), len(short_rule), REQ_SHORT_RULE_MAX))
    if audience_given and not audience_same:
        item["受众"] = list(audiences)
        changes.append("受众=%s" % "、".join(audiences))
    write_json(P_REQ, items, want_backup(args))
    verify_requirement_saved(rid, item)
    if item.get("要求") != before_text:
        raise LedgerError("归类后正文发生变化，已拒绝提交，请核对 %s" % rid)
    record_event(args, "requirement", rid, from_state=cur, to_state=cur,
                 note="classify-requirement：%s；不改正文与状态" % "；".join(changes))
    print("归类要求：%s（保持%s）　适用=%s　%s　%s　下一步：show --id %s 核对原文"
          % (rid, cur, label, requirement_short_preview(item),
             one_line("；".join(changes))[:140], rid))
    return 0


def cmd_restore_requirement(args):
    """P186：用户明确指示恢复自动停用的要求；总控代记原话/出处、原因、时间与操作者。"""
    rid = str(getattr(args, "id", None) or "").strip()
    quote = str(getattr(args, "用户原话", None) or "").strip()
    ref = str(getattr(args, "出处", None) or "").strip()
    reason = str(getattr(args, "原因", None) or "").strip() or "用户明确指示恢复"
    by, ledger, denied = require_controller(args)
    if denied is not None:
        return refuse("拒绝：%s" % denied)
    if quote == "" or ref == "":
        return refuse("拒绝：恢复自动停用的要求必须同时给 --用户原话 与 --出处（用户明确指示及其来源）")
    items = load_requirements()
    item = find_requirement(items, rid)
    if item is None:
        return refuse("拒绝：要求 %s 不存在" % rid)
    cur = str(item.get("状态") or "")
    if cur != "停用" or item.get("停用来源") != REQ_STOP_AUTO:
        return refuse("拒绝：要求 %s 不是因关联对象结束自动停用的（当前状态=%s，停用来源=%s）；手工停用走普通启用"
                      % (rid, cur or "空", item.get("停用来源") or "无"))
    at = now()
    prev_event = str(item.get("停用触发事件") or "")
    item["状态"] = "生效"
    item["恢复原因"] = reason
    item["恢复时间"] = at
    item["恢复操作者"] = by
    item["恢复用户指示"] = quote
    item["恢复出处"] = ref
    if prev_event:
        item["恢复前自动停用事件"] = prev_event
    item["恢复次数"] = int(item.get("恢复次数") or 0) + 1
    write_json(P_REQ, items, want_backup(args))
    verify_requirement_saved(rid, item)
    record_event(args, "requirement", rid, from_state="停用", to_state="生效",
                 note="restore-requirement：用户明确指示恢复；原话=%s；出处=%s" % (quote, ref))
    derived = ensure_derived(reason="restore-requirement")
    suffix = "派生已刷新" if derived["ok"] else "派生待刷新（%s）" % "、".join(derived["pending"])
    print("恢复要求：%s（生效｜用户明确指示）　%s　派生：%s" % (rid, one_line(reason)[:60], suffix))
    return 0


def requirement_migration_stats(items):
    """P210：一条要求的短规则/受众迁移缺口与短规则字数读数（只读，不因坏形状抛错）。"""
    stats = {
        "total": len(items),
        "missing_short": 0,
        "missing_audience": 0,
        "gap": 0,
        "short_total": 0,
        "effective": 0,
        "effective_short_total": 0,
    }
    for item in items:
        if not isinstance(item, dict):
            stats["missing_short"] += 1
            stats["missing_audience"] += 1
            stats["gap"] += 1
            continue
        short_len = len(requirement_short_text(item).strip())
        has_short = short_len > 0
        has_audience = len(requirement_audience_list(item)) > 0
        if not has_short:
            stats["missing_short"] += 1
        if not has_audience:
            stats["missing_audience"] += 1
        if not has_short or not has_audience:
            stats["gap"] += 1
        stats["short_total"] += short_len
        if item.get("状态") == "生效":
            stats["effective"] += 1
            stats["effective_short_total"] += short_len
    return stats


def cmd_list_requirements(args):
    """P210：列要求（含停用、已被取代）；--受众 只留该受众可见的条；--json 原样输出数组（可同时过滤）。只读、不取锁。

    人读输出每条带 短规则、受众、字数（N/40 字）；并给迁移缺口「缺短规则/受众 N 条」与
    「生效 N 条，短规则共 M 字」。带 --受众 时条目与「生效 N 条，短规则共 M 字」按筛选结果统计，
    同时注明全体口径；迁移缺口始终按全体要求统计。
    P297：追加只读评估摘要（fileStatus / 生效逐条缺口 / 关键缺口 / 预算读数）；--json 仍保持原数组形状。
    """
    wanted = getattr(args, "受众", None)
    if wanted is not None:
        wanted = str(wanted).strip()
        if wanted not in REQ_AUDIENCES:
            return refuse("拒绝：list-requirements --受众 只能是 %s（收到 %s）；用于按受众筛选要求"
                          % (" / ".join(REQ_AUDIENCES), wanted or "空"))
    items, file_status, read_error = read_requirements_status()
    if file_status in ("broken", "unreadable"):
        if getattr(args, "json", False):
            return refuse("拒绝：要求.json 读不出来或已损坏（文件状态=%s：%s）；不把坏文件当空表输出。"
                          "修法：先核对/修复 要求.json，再用 list-requirements 查看文件状态与评估摘要。"
                          % (file_status, read_error or "未知错误"))
        print("要求文件状态：%s（%s）；不把坏文件当空表" % (file_status, read_error or "读不出来"))
        evaluated = evaluate_requirements([], file_status=file_status)
        print("评估摘要：文件状态=%s；生效 0 条，缺口 0 条，关键缺口 0 条" % evaluated["fileStatus"])
        print("预算读数：要求列表 0/1500 字（超出 0 字），0 条")
        return 0
    raw_items = [item for item in items if isinstance(item, dict)]
    shown = items if wanted is None else [
        item for item in raw_items
        if wanted in requirement_audience_list(item)
    ]
    if getattr(args, "json", False):
        print(json.dumps(shown, ensure_ascii=False, indent=2))
        return 0
    all_stats = requirement_migration_stats(raw_items)
    if wanted is None:
        print("要求（%d 条）" % len(raw_items))
    else:
        print("要求（%d 条；受众筛选=%s，命中 %d 条）" % (len(raw_items), wanted, len(shown)))
    print("迁移缺口：缺短规则/受众 %d 条（缺短规则 %d 条，缺受众 %d 条；全体口径，不随筛选变化）"
          % (all_stats["gap"], all_stats["missing_short"], all_stats["missing_audience"]))
    if wanted is None:
        print("生效 %d 条，短规则共 %d 字"
              % (all_stats["effective"], all_stats["effective_short_total"]))
    else:
        shown_stats = requirement_migration_stats(shown)
        print("生效 %d 条，短规则共 %d 字（当前筛选结果；全体：生效 %d 条，短规则共 %d 字）"
              % (shown_stats["effective"], shown_stats["effective_short_total"],
                 all_stats["effective"], all_stats["effective_short_total"]))
    evaluated = evaluate_requirements(raw_items, file_status=file_status, audience=wanted)
    inject_count = sum(1 for entry in evaluated["active"] if entry["status"] == "inject")
    gap_count = len(evaluated["gaps"])
    print("评估摘要：文件状态=%s；生效 %d 条（可注入 %d 条，缺口 %d 条），关键缺口 %d 条"
          % (evaluated["fileStatus"], len(evaluated["active"]), inject_count,
             gap_count, len(evaluated["criticalGaps"])))
    if evaluated["gaps"]:
        print("生效缺口：%s" % "；".join(
            "%s（%s）" % (gap["id"], "、".join(gap["reasons"])) for gap in evaluated["gaps"]))
    else:
        print("生效缺口：无")
    if evaluated["criticalGaps"]:
        print("关键缺口：%s" % "；".join(
            "%s（%s；动作=%s）" % (gap["id"], "、".join(gap["reasons"]),
                                  "、".join(gap["guardedActions"]) or "无")
            for gap in evaluated["criticalGaps"]))
    else:
        print("关键缺口：无")
    req_budget = evaluated["budget"]["requirements"]
    print("预算读数：要求列表 %d/%d 字（超出 %d 字），%d 条"
          % (req_budget["chars"], req_budget["limit"], req_budget["overBy"], req_budget["count"]))
    for item in shown:
        short_raw = requirement_short_text(item)
        short_trimmed = short_raw.strip()
        short_display = one_line(short_trimmed) if short_trimmed != "" else "（缺）"
        audiences = requirement_audience_list(item)
        audience_display = "、".join(audiences) if audiences else "（缺）"
        print("  %s | %s | %s | 范围=%s | 适用类型=%s | 受众=%s | 短规则 %d/%d 字：%s"
              % (item.get("id"), item.get("状态") or "-", item.get("强度") or "-",
                 item.get("范围") or "-", item.get("适用类型") or "（缺）", audience_display,
                 len(short_trimmed), REQ_SHORT_RULE_MAX, short_display))
        print("     要求=%s\n     代价=%s"
              % (field_text(item.get("要求")), field_text(item.get("代价"))))
    if wanted is not None and not shown:
        print("  （没有受众为 %s 的要求）" % wanted)
    return 0


def earliest_decided_date():
    """状态.md「已定口径」里出现的最早日期；没有这份文件或这一节时返回 None。"""
    for path in STATUS_CANDIDATES:
        if not os.path.exists(path):
            continue
        try:
            with open(path, "r", encoding="utf-8-sig") as f:
                lines = f.read().splitlines()
        except OSError:
            continue
        inside = False
        found = []
        for line in lines:
            s = line.strip()
            if s.startswith("## "):
                inside = s.startswith("## 已定口径")
                continue
            if not inside:
                continue
            m = re.search(r"(\d{4}-\d{2}-\d{2})", s)
            if m and check_date(m.group(1)):
                found.append(m.group(1))
        if found:
            return min(found)
    return None


def cmd_fill_decision_dates(args):
    """给缺 `日期` 的决策回填；取值顺序：结论前缀 → 状态.md 已定口径最早日期。

    两种依据都取不到就拒绝回填那一条（P107 去掉了兜底日期常量）：一条都不写；
    能取到依据的照常写，被拒的至少一条时退出码 2，账本其余字段不动。
    """
    decision = load_decision()
    if not decision:
        print("无改动")
        return 0
    changed = 0
    refused = 0
    lines = []
    status_date = None
    for d in decision:
        did = d.get("id")
        have = d.get("日期")
        if have:
            lines.append("%s / %s / %s" % (did, have, "已有，未改"))
            continue
        m = re.match(r"^\s*(\d{4}-\d{2}-\d{2})：", str(d.get("结论") or ""))
        if m and check_date(m.group(1)):
            val, src = m.group(1), "结论前缀（前缀原文保留）"
        else:
            if status_date is None:
                status_date = earliest_decided_date() or ""
            if not status_date:
                refused += 1
                lines.append("%s / （无依据） / 拒绝回填：结论前缀与 状态.md 已定口径"
                             "都没有日期" % did)
                continue
            val, src = status_date, "状态.md 已定口径最早日期"
        d["日期"] = val
        changed += 1
        lines.append("%s / %s / %s" % (did, val, src))
    if changed == 0 and refused == 0:
        print("无改动")
        return 0
    if changed:
        write_json(P_DECISION, decision, want_backup(args))
    print("\n".join(lines))
    print("回填 %d 条，拒绝 %d 条" % (changed, refused))
    return 2 if refused else 0


def cmd_reset_rounds(args):
    """把 总控.接手轮次 改成 N（正整数）；非法输入退出码 2，账本不动。"""
    raw = str(args.to or "").strip()
    if not re.match(r"^\d+$", raw) or int(raw) <= 0:
        return refuse("拒绝：--to 要是正整数（收到 %s）" % (args.to,))
    to = int(raw)
    ledger = load_ledger()
    zk = ledger.setdefault("总控", {"sessionId": None, "接手轮次": 1})
    old = int(zk.get("接手轮次") or 0)
    zk["接手轮次"] = to
    write_json(P_LEDGER, ledger, want_backup(args))
    print("接手轮次：%d → %d" % (old, to))
    print("总控：第 %d 任　sessionId=%s" % (to, zk.get("sessionId")))
    return 0


def cmd_set_order(args):
    """只回写环节的「发单」与「最近动作」；状态、退回次数、员工窗口、开窗时间不动。"""
    ledger = load_ledger()
    stage = find_stage(ledger, args.id)
    if stage is None:
        return refuse("拒绝：环节 %s 不存在" % args.id)
    old = stage.get("发单")
    new = order_value(args)
    stage["发单"] = new
    stage["最近动作"] = now()
    write_json(P_LEDGER, ledger, want_backup(args))
    print("改发单：%s %s → %s　最近动作=%s"
          % (args.id, old, new, stage["最近动作"]))
    return 0


def evidence_path_parts(value, field):
    """P199：登记前的词法校验；返回按 / 或 \\ 拆开的路径段，任一不合规抛 ValueError。"""
    if len(value) > EVIDENCE_PATH_MAX:
        raise ValueError("%s 路径过长（最多 %d 字符）" % (field, EVIDENCE_PATH_MAX))
    if value.startswith(("/", "\\")):
        raise ValueError("%s 只能用相对工程根的路径，不能以分隔符开头（绝对路径/UNC）" % field)
    if EVIDENCE_PATH_ILLEGAL_RE.search(value):
        raise ValueError(
            "%s 路径含非法字符、盘符或协议样式（不允许 : < > \" | ? * 或控制字符）" % field)
    parts = re.split(r"[\\/]", value)
    for part in parts:
        if part in ("", ".", ".."):
            raise ValueError(
                "%s 路径不能有空段、单点或 ..（拒绝越界/分隔符变体）：%s" % (field, value))
        if part.endswith((" ", ".")):
            raise ValueError("%s 路径段不能以空格或点结尾：%s" % (field, part))
        if EVIDENCE_RESERVED_RE.match(part):
            raise ValueError("%s 路径含系统保留文件名：%s" % (field, part))
    return parts


def validate_evidence_file(value, field):
    """P199：词法 + 真实路径双重校验；文本凭据必须是工程根内已存在的常规文件。"""
    parts = evidence_path_parts(value, field)
    root_real = os.path.realpath(ROOT)
    lexical = os.path.abspath(os.path.join(root_real, *parts))
    if not is_under(lexical, root_real):
        raise ValueError("%s 路径解析后越出本项目工程根，拒绝登记：%s" % (field, value))
    try:
        target_real = str(Path(lexical).resolve(strict=True))
    except (FileNotFoundError, NotADirectoryError, RuntimeError, OSError):
        raise ValueError("%s 指向的文件不存在或无法解析：%s" % (field, value))
    if not is_under(target_real, root_real):
        raise ValueError(
            "%s 路径经符号链接/junction 解析后越出本项目工程根，拒绝登记：%s" % (field, value))
    if not os.path.isfile(target_real):
        raise ValueError("%s 指向的不是常规文件：%s" % (field, value))
    return value


def validate_evidence_value(value, field):
    """P199：把命令行值归一为写入值；空白=清空(null)，验收判定另接受精确决策引用。"""
    text = str(value if value is not None else "").strip()
    if text == "":
        return None
    if field == "验收判定":
        match = EVIDENCE_DECISION_RE.match(text)
        if match is not None:
            decision_id = match.group(1)
            items = load_decision()
            if not any(isinstance(item, dict) and item.get("id") == decision_id for item in items):
                raise ValueError("验收判定引用的决策不存在：%s（请核对 决策.json）" % text)
            return text
        if text.startswith("决策:"):
            raise ValueError("验收判定 的决策引用只接受精确格式 决策:D<数字>，收到：%s" % text)
    return validate_evidence_file(text, field)


def cmd_set_evidence(args):
    """P199：总控统一登记 发单 / 回执 / 验收判定；同值重放不写，失败零改动。"""
    raw_id = getattr(args, "id", None)
    sid = str(raw_id if raw_id is not None else "").strip()
    if sid == "":
        return refuse("拒绝：环节编号 id 不能为空")
    args.given_evidence_fields = []
    args.normalized_evidence = {}
    for field in EVIDENCE_FIELDS:
        if getattr(args, field, None) is not None:
            args.given_evidence_fields.append(field)
    if not args.given_evidence_fields:
        return refuse(
            "拒绝：至少给一项凭据（--发单 / --回执 / --验收判定）；清空请显式给空串")

    by = one_line(getattr(args, "by", None) or "")
    ledger = load_ledger()
    controller = one_line((ledger.get("总控") or {}).get("sessionId") or "")
    if controller == "" or by == "" or by != controller:
        return refuse(
            "拒绝：只有本项目总控会话可以登记验收凭据（--by=%s，本项目总控=%s）"
            % (by or "未提供", controller or "未设置"))
    stage = find_stage(ledger, sid)
    if stage is None:
        return refuse("拒绝：环节 %s 不存在" % sid)

    for field in args.given_evidence_fields:
        try:
            args.normalized_evidence[field] = validate_evidence_value(
                getattr(args, field), field)
        except ValueError as error:
            return refuse("拒绝：%s" % error)

    changed_fields = []
    for field in args.given_evidence_fields:
        new_value = args.normalized_evidence[field]
        if stage.get(field) == new_value:
            continue
        stage[field] = new_value
        changed_fields.append(field)
    if not changed_fields:
        print("设凭据：%s 同值重放，未写盘：%s"
              % (sid, "、".join(args.given_evidence_fields)))
        return 0

    raw_before = read_bytes(P_LEDGER)
    commit([(P_LEDGER, ledger)], want_backup(args))
    try:
        after = load_ledger()
        after_stage = find_stage(after, sid)
        if after_stage is None:
            raise LedgerError("写后回读找不到环节 %s" % sid)
        for field in args.given_evidence_fields:
            if after_stage.get(field) != args.normalized_evidence[field]:
                raise LedgerError("写后回读字段 %s 与写入值不一致" % field)
    except BaseException as error:
        try:
            restore(P_LEDGER, raw_before)
        except OSError as restore_error:
            raise LedgerError("写后回读失败（%s），还原也失败：%s"
                              % (one_line(error), one_line(restore_error)))
        if isinstance(error, LedgerError):
            raise LedgerError("%s；已还原调用前账本字节" % error)
        raise
    desc = "、".join(
        field + ("=清空" if args.normalized_evidence[field] is None else "")
        for field in changed_fields)
    print("设凭据：%s 已写入：%s" % (sid, desc))
    return 0


def cmd_backfill_dirs(args):
    """给账本里所有缺「目录」的环节补上（P126）；幂等，只动 账本.json。

    已有「目录」的一条都不碰；一条都不缺就整份不写（连 mtime 都不动），
    所以连跑两次第二次的 SHA256 与第一次相同。补的值与建环节时同一个算法。
    """
    ledger = load_ledger()
    stages = ledger.get("环节") or []
    filled = []
    for stage in stages:
        if not isinstance(stage, dict):
            continue
        if str(stage.get("目录") or "").strip() != "":
            continue
        stage["目录"] = stage_dir_name(stage.get("id"), stage.get("名称"))
        filled.append(stage)
    if not filled:
        print("无改动：%d 条环节都已有目录" % len(stages))
        return 0
    write_json(P_LEDGER, ledger, want_backup(args))
    for stage in filled:
        print("补目录：%s | %s → %s"
              % (stage.get("id"), stage.get("名称"), stage.get("目录")))
    print("回填 %d 条（共 %d 条环节），账本已写" % (len(filled), len(stages)))
    return 0


# ---------- 规则块（P79 / P107）：已有用户的 AGENTS.md 时追加，按版本 + sha 升级 ----------

RULES_VERSION = "1.0.0"  # 与插件 成品\dsh-superagent\package.json 的 version 同步
RULES_MARK_START = ("<!-- dsh-superagent:rules v%s sha=%s start"
                    "（本块由插件维护，别手改；与上方规则冲突时以本块为准） -->")
RULES_MARK_END = "<!-- dsh-superagent:rules end -->"
RULES_START_RE = re.compile(r"<!--\s*dsh-superagent:rules\s+v\S+\s+sha=\S*\s*start[^>]*-->")
RULES_END_RE = re.compile(r"<!--\s*dsh-superagent:rules\s+end\s*-->")
RULES_TAG_RE = re.compile(r"dsh-superagent:rules\s+v(?P<v>\S+)\s+sha=(?P<sha>\S*)")


def block_tag(marker):
    """从 start 标记行取 (版本, sha)；取不到的那部分给 None —— 比不出来就按不同处理。"""
    m = RULES_TAG_RE.search(marker or "")
    if not m:
        return None, None
    return m.group("v"), (m.group("sha") or None)


def find_rules_block(text):
    """找已有规则块：返回 (起, 止, 标记) 或 None；止 指 end 标记结束处（不含其后换行）。

    只找到 start、没有 end（块被截断）就认到文件末尾 —— 宁可整块换新，不留半块。
    """
    m = RULES_START_RE.search(text)
    if not m:
        return None
    tail = RULES_END_RE.search(text, m.end())
    if tail:
        return m.start(), tail.end(), m.group(0)
    end = len(text)
    while end > m.start() and text[end - 1] in "\r\n":
        end -= 1
    return m.start(), end, m.group(0)


def rules_block_lines(template_text):
    """模板全文 → 规则块的行：标记起行 + 降级正文 + 标记止行。

    降级只有两步：去掉首行标题；正文里「行首刚好是 '## '」的行降一级成 '### '
    （'### ' 不匹配，本来就是三级的行原样保留）。sha 取降级正文按 '\\n' 连接的
    sha256 前 8 位 —— 块内容一变，sha 就跟着变。
    """
    lines = template_text.replace("\r\n", "\n").split("\n")
    while lines and lines[-1] == "":
        lines.pop()
    if lines and lines[0].startswith("# "):
        lines = lines[1:]
    body = ["### " + line[3:] if line.startswith("## ") else line for line in lines]
    digest = hashlib.sha256("\n".join(body).encode("utf-8")).hexdigest()[:8]
    return [RULES_MARK_START % (RULES_VERSION, digest)] + body + [RULES_MARK_END]


def merge_rules_block(old_text, template_text):
    """用户原文 + 模板 → (新文字, 动作说明)；新文字为 None 表示一个字节都不用写。

    没有块 → 末尾空一行追加；有块但标记里的版本或 sha 跟新块不同 → 整块
    （start 到 end 标记）换掉、其余字节原样；版本与 sha 都相同 → 跳过（同版本不覆盖）。
    换行风格跟原文件走，块内正文按模板降级而来。
    """
    lines = rules_block_lines(template_text)
    new_version, new_sha = block_tag(lines[0])
    newline = "\r\n" if "\r\n" in old_text else "\n"
    block = newline.join(lines)
    found = find_rules_block(old_text)
    if found is None:
        head = newline if old_text.endswith("\n") else newline + newline
        return (old_text + head + block + newline,
                "已追加规则块（v%s sha=%s）" % (new_version, new_sha))
    start, end, marker = found
    old_version, old_sha = block_tag(marker)
    if (old_version, old_sha) == (new_version, new_sha):
        return None, "已是最新（v%s sha=%s，跳过）" % (old_version, old_sha)
    return (old_text[:start] + block + old_text[end:],
            "已换新块（v%s sha=%s → v%s sha=%s）"
            % (old_version, old_sha, new_version, new_sha))


def script_digest(text):
    """脚本副本的「版本」：源文件 sha256 前 8 位。三份脚本都能这么比，不用各带头常量。"""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:8]


def upgrade_script_copy(src_path, dst_path, label, changes, lines):
    """按内容版本升级账本脚本副本（P107）：与源相同就跳过，不同就整份换掉。"""
    src, _ = read_text_file(src_path)
    if src is None:
        raise LedgerError("复制 %s 失败：读不到 %s" % (label, src_path))
    dst, _ = read_text_file(dst_path)
    new = script_digest(src)
    if dst is None:
        changes.append((dst_path, src))
        lines.append("%s：已复制（版本 %s，%s）" % (label, new, dst_path))
        return
    old = script_digest(dst)
    if old == new:
        lines.append("%s：已是最新（版本 %s，跳过）" % (label, new))
        return
    changes.append((dst_path, src))
    lines.append("%s：已升级（版本 %s → %s，%s）" % (label, old, new, dst_path))


def cmd_backfill_events(args):
    """P141：给没有流水的环节补两条基线事件（开窗时间 / 最近动作），幂等。

    老环节是在流水上线之前做完的，账本里只有两个时间戳；补出来的两条让看板每行都有时间线。
    补录行 note 一律以「补录：」开头，by 写「-」，与真流水区分得开。
    """
    ledger = load_ledger()
    stages = [s for s in ledger.get("环节", []) if isinstance(s, dict)]
    events = []
    if os.path.isfile(P_EVENT):
        with open(P_EVENT, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    events.append(json.loads(line))
                except Exception:
                    continue
    known = set(str(e.get("id") or "") for e in events)
    todo = [s for s in stages if str(s.get("id")) not in known]
    if getattr(args, "dry_run", False):
        print("补录候选：%d 个环节；已有流水：%d 个环节"
              % (len(todo), len(known & set(str(s.get("id")) for s in stages))))
        return 0
    added = 0
    for s in todo:
        sid = str(s.get("id") or "-")
        opened = one_line(s.get("开窗时间") or "")
        last = one_line(s.get("最近动作") or "")
        state = one_line(s.get("状态") or "")
        back = int(s.get("退回次数") or 0)
        if opened:
            append_event({"at": opened, "kind": "stage", "id": sid, "from": "未发",
                          "to": "已发", "by": "-", "round": 0,
                          "note": "补录：账本开窗时间"})
            added += 1
        if last and state:
            append_event({"at": last, "kind": "stage", "id": sid,
                          "from": "已发" if back == 0 else "待验收",
                          "to": state, "by": "-", "round": back,
                          "note": "补录：账本最近动作"})
            added += 1
    print("补录完成：%d 个环节，%d 条事件" % (len(todo), added))
    return 0


# ---------- P245：插件项目适配登记（账本\插件适配.json） ----------

def adapter_is_iso(value):
    """带时区的 ISO 时间字符串（沿用 now() 的 +08:00 口径；只读兼容 Z）。"""
    if not isinstance(value, str) or value == "" or value != value.strip():
        return False
    text = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return False
    return parsed.tzinfo is not None


def validate_adapter_record(record):
    """校验 插件适配.json 的固定字段；不合法抛 ValueError（正文一行可读原因）。"""
    if not isinstance(record, dict):
        raise ValueError("顶层要是对象")
    for field in ("契约版本", "已适配插件版本", "适配时间"):
        if field not in record:
            raise ValueError("缺字段 %s" % field)
    contract = record.get("契约版本")
    if isinstance(contract, bool) or not isinstance(contract, int) or contract < 1:
        raise ValueError("契约版本 必须是 >=1 的整数")
    version = record.get("已适配插件版本")
    if not isinstance(version, str) or not ADAPTER_VERSION_RE.match(version):
        raise ValueError("已适配插件版本 必须是形如 1.2.0 的版本字符串")
    if not adapter_is_iso(record.get("适配时间")):
        raise ValueError("适配时间 必须是带时区的 ISO 时间")
    order = record.get("最近适配单号", "")
    if not isinstance(order, str) or (order != "" and not ADAPTER_ORDER_RE.match(order)):
        raise ValueError("最近适配单号 只能是 P 号（如 P245）或空串")
    return True


def normalize_adapter_record(record):
    """把已知字段规整成固定形状（缺 最近适配单号 的旧记录按空串读）。"""
    return {
        "契约版本": int(record["契约版本"]),
        "已适配插件版本": str(record["已适配插件版本"]),
        "适配时间": str(record["适配时间"]),
        "最近适配单号": str(record.get("最近适配单号", "")),
    }


def load_adapter():
    """读 插件适配.json；文件不存在返回 None，存在但坏/字段非法抛 LedgerError。"""
    if not os.path.exists(P_ADAPTER):
        return None
    raw = read_json(P_ADAPTER, None)
    try:
        validate_adapter_record(raw)
    except ValueError as error:
        raise LedgerError("插件适配.json 结构不对：%s" % error)
    return normalize_adapter_record(raw)


def cmd_set_adapter(args):
    """P245：只允许本项目总控登记项目契约版本与已适配插件版本；失败零改动。"""
    raw_contract = str(getattr(args, "契约版本", None) or "").strip()
    if not re.match(r"^[0-9]+$", raw_contract) or int(raw_contract) < 1:
        return refuse("拒绝：--契约版本 要是 >=1 的整数（收到 %s）"
                      % one_line(getattr(args, "契约版本", "") or "空"))
    contract = int(raw_contract)
    version = str(getattr(args, "已适配插件版本", None) or "").strip()
    if version == "" or not ADAPTER_VERSION_RE.match(version):
        return refuse("拒绝：--已适配插件版本 要给形如 1.2.0 的版本字符串（收到 %s）"
                      % one_line(getattr(args, "已适配插件版本", "") or "空"))
    order = str(getattr(args, "最近适配单号", None) or "").strip()
    if order != "" and not ADAPTER_ORDER_RE.match(order):
        return refuse("拒绝：--最近适配单号 只能是 P 号（如 P245）或留空（收到 %s）"
                      % one_line(order))
    by = one_line(getattr(args, "by", None) or "")
    ledger = load_ledger()
    controller = one_line((ledger.get("总控") or {}).get("sessionId") or "")
    if controller == "" or by == "" or by != controller:
        return refuse(
            "拒绝：只有本项目总控会话可以登记项目适配（--by=%s，本项目总控=%s）"
            % (by or "未提供", controller or "未设置"))
    existing = load_adapter()
    if existing is not None and existing["契约版本"] == contract \
            and existing["已适配插件版本"] == version \
            and existing.get("最近适配单号", "") == order:
        print("设适配：同值重放，未写盘：契约版本=%d 已适配插件版本=%s 最近适配单号=%s"
              % (contract, version, order or "（空）"))
        return 0
    record = {
        "契约版本": contract,
        "已适配插件版本": version,
        "适配时间": now(),
        "最近适配单号": order,
    }
    raw_before = read_bytes(P_ADAPTER)
    if want_backup(args) and raw_before is not None:
        try:
            backup_file(P_ADAPTER)
            prune_backups()
        except OSError as error:
            raise LedgerError("留底失败：%s；这次写入已放弃，插件适配.json 未动"
                              % one_line(error))
    commit([(P_ADAPTER, record)], backup=False)
    try:
        after = load_adapter()
        if after != record:
            raise LedgerError("写后回读与写入值不一致")
    except BaseException as error:
        try:
            restore(P_ADAPTER, raw_before)
        except OSError as restore_error:
            raise LedgerError("写后回读失败（%s），还原也失败：%s"
                              % (one_line(error), one_line(restore_error)))
        if isinstance(error, LedgerError):
            raise LedgerError("%s；已还原调用前插件适配.json 字节" % error)
        raise
    if want_backup(args):
        try:
            backup_file(P_ADAPTER)
            prune_backups()
        except OSError as error:
            try:
                sys.stderr.write("警告：写后留档失败：%s\n" % one_line(error))
            except Exception:
                pass
    print("设适配：契约版本=%d 已适配插件版本=%s 适配时间=%s 最近适配单号=%s"
          % (contract, version, record["适配时间"], order or "（空）"))
    return 0


def cmd_show_adapter(args):
    """P245：只读输出当前适配登记状态；文件不存在正常退出 0 并说明未登记。"""
    record = load_adapter()
    if getattr(args, "json", False):
        if record is None:
            print(json.dumps({"已登记": False, "说明": "未登记"}, ensure_ascii=False))
        else:
            print(json.dumps(dict({"已登记": True}, **record), ensure_ascii=False))
        return 0
    if record is None:
        print("插件适配：未登记（账本\\插件适配.json 不存在）")
        return 0
    print("插件适配：已登记")
    print("契约版本：%d" % record["契约版本"])
    print("已适配插件版本：%s" % record["已适配插件版本"])
    print("适配时间：%s" % record["适配时间"])
    print("最近适配单号：%s" % (record.get("最近适配单号") or "（空）"))
    return 0


def cmd_init_project(args):
    """登记新项目 + 建 账本\\ 四份文件与脚本副本 + 规则块；幂等，只追加不改旧字节。

    先做完全部不用锁的拒绝判断：--root 不是绝对路径/不是目录、--账本 不是绝对路径、
    不在 --root 内，一律退出码 2 且一个字节都不写（连 <root>\\账本\\ 都不建）。
    通过后进登记表锁（锁文件与登记表同目录，名 .登记表.lock），在锁里读表、判归属、
    拼齐全部要写的文件再 commit —— 读表在锁外是 P99 发现 1 的根因（两个进程各读旧表，
    后写的整体覆盖先写的）。取锁顺序固定：登记表 → 目标账本目录。commit 任一失败整体
    回滚；脚本副本与规则块按版本升级：内容相同跳过，不同整份换掉。
    """
    root = os.path.normpath(args.root)
    if not os.path.isabs(root):
        return refuse("拒绝：--root 要是绝对路径（收到 %s）" % args.root)
    if not os.path.isdir(root):
        return refuse("拒绝：--root 不存在或不是目录：%s" % root)
    name = (args.name or "").strip() or os.path.basename(root.rstrip("\\/")) or root
    ledger = os.path.normpath(args.账本 or os.path.join(root, "账本", "账本.json"))
    if not os.path.isabs(ledger):
        return refuse("拒绝：--账本 要是绝对路径（收到 %s）" % args.账本)
    if not is_under(ledger, root):
        return refuse("拒绝：--账本 必须落在 --root 内（收到 %s；根是 %s）；不写任何文件"
                      % (ledger, root))
    ledger_dir = os.path.dirname(ledger)
    reg_file = registry_path()
    # 新机器上 <DSH_HOME>\storages 可能还没有：登记表与它的锁要落在同一目录，先建出来
    os.makedirs(os.path.dirname(reg_file) or ".", exist_ok=True)
    with FileLock(registry_lock_path(reg_file)):
        return init_project_locked(args, root, name, ledger, ledger_dir, reg_file)


def init_project_locked(args, root, name, ledger, ledger_dir, reg_file):
    """登记表锁里的那一半：读表、判归属、拼改动、一次 commit。"""
    reg_text, reg_bom = read_text_file(reg_file)
    if reg_text is None:
        registry, reg_new = {"默认": root, "项目": []}, True
    else:
        reg_new = False
        try:
            registry = json.loads(reg_text)
        except ValueError as e:
            raise LedgerError("读 %s 失败：不是合法 JSON（%s）"
                              % (os.path.basename(reg_file), one_line(e)))
    if not isinstance(registry, dict) or not isinstance(registry.get("项目"), list):
        raise LedgerError("登记表结构不对：顶层要是对象、项目 要是数组")
    items = registry["项目"]

    # 归属校验（P107）：同一本账只许一个根用，账本必须落在自己的根里。
    # 只比 根 的话，B 能直接读写 A 的账本，两个工程的环节混进同一份文件。
    hit = None
    for e in items:
        if not isinstance(e, dict):
            continue
        if same_path(e.get("根"), root):
            hit = e
            continue
        if same_path(e.get("账本"), ledger):
            return refuse("拒绝：账本 %s 已登记给 %s，不能给 %s 用；不写任何文件"
                          % (ledger, e.get("根") or "（空根）", root))
    if hit is not None and not same_path(hit.get("账本"), ledger):
        return refuse("冲突：%s 已登记，账本为 %s，与 --账本 %s 不同；不写任何文件"
                      % (root, hit.get("账本") or "（空）", ledger))

    entry = {"名": name, "根": root, "账本": ledger}
    changes = []
    lines = []
    if hit is None:
        if reg_new:
            text = json.dumps({"默认": root, "项目": [entry]},
                              ensure_ascii=False, indent=2) + "\n"
            lines.append("登记：已新建登记表（%s）" % reg_file)
        else:
            text = append_entry_text(reg_text, "项目", items, entry)
            try:
                ok = json.loads(text) == dict(registry, 项目=items + [entry])
            except ValueError:
                ok = False
            if not ok:
                raise LedgerError("改登记表失败：插入后不是预期的 JSON；未写任何文件")
            lines.append("登记：已登记（追加到 %s）" % reg_file)
        if reg_bom:
            text = "\ufeff" + text
        changes.append((reg_file, text))
    else:
        lines.append("登记：已存在跳过（%s）" % reg_file)

    os.makedirs(ledger_dir, exist_ok=True)
    os.makedirs(os.path.join(root, "员工资料"), exist_ok=True)
    marker_path = os.path.join(root, "员工资料", ".dsh-root")
    if os.path.exists(marker_path):
        lines.append(".dsh-root：已存在跳过（%s）" % marker_path)
    else:
        changes.append((marker_path, EMPLOYEE_ROOT_MARKER))
        lines.append(".dsh-root：已建（%s）" % marker_path)
    for fname, data in (("账本.json", new_project_ledger(name)),
                        ("挂账.json", []),
                        ("决策.json", []),
                        ("指挥开关.json", new_project_switch())):
        path = os.path.join(ledger_dir, fname)
        if os.path.exists(path):
            lines.append("%s：已存在跳过（%s）" % (fname, path))
        else:
            changes.append((path, data))
            lines.append("%s：已建（%s）" % (fname, path))
    # P15：状态与文档的唯一实现 现状生成.py 最先落到新工程账本目录；
    # 交接包生成.py 无条件委托它、简报生成.py 只消费它，顺序反了新工程初始化会失败。
    upgrade_script_copy(os.path.join(BASE, "现状生成.py"),
                        os.path.join(ledger_dir, "现状生成.py"), "现状生成.py",
                        changes, lines)
    upgrade_script_copy(os.path.abspath(__file__),
                        os.path.join(ledger_dir, "记账.py"), "记账.py",
                        changes, lines)
    # 简报脚本与 记账.py 同一来源目录（BASE）：交接第②步要跑它，新工程建档后就能直接出简报。
    upgrade_script_copy(os.path.join(BASE, "简报生成.py"),
                        os.path.join(ledger_dir, "简报生成.py"), "简报生成.py",
                        changes, lines)
    # 交接包脚本同理（P55，G59 那个坑）：交接第④.5 步要跑它，新工程第一次交接就能出交接包。
    upgrade_script_copy(os.path.join(BASE, "交接包生成.py"),
                        os.path.join(ledger_dir, "交接包生成.py"), "交接包生成.py",
                        changes, lines)
    upgrade_script_copy(os.path.join(BASE, "摘要索引生成.py"),
                        os.path.join(ledger_dir, "摘要索引生成.py"), "摘要索引生成.py",
                        changes, lines)
    # P291：新工程不再天然缺生成规则模板.py/复盘生成.py 与两份模板（P283 §6.2-7）。
    for extra_name in ("生成规则模板.py", "复盘生成.py"):
        upgrade_script_copy(os.path.join(BASE, extra_name),
                            os.path.join(ledger_dir, extra_name), extra_name,
                            changes, lines)
    for tpl_name in ("规则模板.md", "规则模板-员工.md"):
        upgrade_script_copy(os.path.join(BASE, tpl_name),
                            os.path.join(ledger_dir, tpl_name), tpl_name,
                            changes, lines)

    # 规则模板（P56，P79 两态，P107 按版本升级）：新工程根要有一份 AGENTS.md（各窗共用规则；
    # 总控专属规则由插件按总控身份注入，不进模板），宿主的会话按工作目录自动加载它。
    #   目标不存在 → 整份写模板；
    #   目标已存在、还没有标记块 → 原文一个字节不改，末尾空一行追加标记块（模板降级而来）；
    #   已有标记块 → 比版本 + sha：新块不同就把整块换掉，相同就跳过（重复接管不叠第二块）。
    rule_copy = os.path.join(root, "AGENTS.md")
    rule_src = os.path.join(BASE, "规则模板.md")
    rule_old, rule_bom = read_text_file(rule_copy)
    if rule_old is None:
        src, _ = read_text_file(rule_src)
        if src is None:
            raise LedgerError("复制 AGENTS.md 失败：读不到 %s" % rule_src)
        changes.append((rule_copy, src))
        lines.append("AGENTS.md：已复制（%s）" % rule_copy)
    else:
        tpl, _ = read_text_file(rule_src)
        if tpl is None:
            raise LedgerError("升级规则块失败：读不到 %s" % rule_src)
        merged, action = merge_rules_block(rule_old, tpl)
        if merged is None:
            lines.append("规则块：%s" % action)
        else:
            if rule_bom:
                merged = "\ufeff" + merged
            changes.append((rule_copy, merged))
            lines.append("AGENTS.md：%s（%s）" % (action, rule_copy))

    # 员工规则（P243）：新工程在 员工资料\ 下放员工规则与指令根标记。员工规则已有就
    # 不覆盖（老工程的历史改写保留），只在新工程缺文件时复制员工模板。
    employee_dir = os.path.join(root, "员工资料")
    employee_rule = os.path.join(employee_dir, "AGENTS.md")
    employee_src = os.path.join(BASE, "规则模板-员工.md")
    if os.path.exists(employee_rule):
        lines.append("员工资料\\AGENTS.md：已存在跳过（%s）" % employee_rule)
    else:
        emp_text, _ = read_text_file(employee_src)
        if emp_text is None:
            raise LedgerError("复制员工资料\\AGENTS.md 失败：读不到 %s" % employee_src)
        changes.append((employee_rule, emp_text))
        lines.append("员工资料\\AGENTS.md：已复制（%s）" % employee_rule)

    if changes:
        with FileLock(os.path.join(ledger_dir, ".记账.lock")):
            commit(changes, want_backup(args))
        # P291：新工程显式初始化一次规则模板与简报；单份失败只记一行，不回滚已建工程。
        for init_script in ("生成规则模板.py", "简报生成.py"):
            init_path = os.path.join(ledger_dir, init_script)
            if not os.path.exists(init_path):
                continue
            try:
                env = dict(os.environ)
                env["PYTHONIOENCODING"] = "utf-8"
                ran = subprocess.run([sys.executable, init_path], cwd=root, env=env,
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
                if ran.returncode == 0:
                    lines.append("%s：已初始化" % init_script)
                else:
                    lines.append("%s：初始化失败（退出码 %d）" % (init_script, ran.returncode))
            except Exception as e:
                lines.append("%s：初始化失败（%s）" % (init_script, one_line(e)))
    print("\n".join(lines))
    return 0


# ---------- 工程就绪（接管后的幂等补缺） ----------

READY_CONTRACT_KEY = "契约"
READY_CONTRACT_REL = os.path.join("总控", "契约", "账本-v1.md")
READY_EMPTY_GOAL_TREE = {
    "version": 1,
    "root": {"title": "", "subtitle": "", "ultimate": None},
    "goals": [],
}


def _ready_json_problem(path, validate):
    """已存在的 JSON 文件是否有问题：返回 None（可读且结构正常）或一行原因。"""
    if os.path.isdir(path):
        return "读不了：目标是目录"
    if not os.path.isfile(path):
        return "读不了：不是常规文件"
    try:
        with open(path, "rb") as handle:
            raw = handle.read()
    except OSError as error:
        return "读不了：%s" % one_line(error)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        return "读不了：不是 UTF-8（%s）" % one_line(error)
    if text.strip() == "":
        return "结构损坏：空文件不是合法 JSON"
    try:
        data = json.loads(text)
    except json.JSONDecodeError as error:
        return "结构损坏：不是合法 JSON（第 %d 行第 %d 列：%s）" % (
            error.lineno, error.colno, one_line(error.msg))
    except ValueError as error:
        return "结构损坏：不是合法 JSON（%s）" % one_line(error)
    return validate(data)


def _ready_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _ready_validate_ledger(data):
    if not isinstance(data, dict):
        return "结构损坏：顶层不是对象"
    for key in ("工程", "批次"):
        if key not in data:
            return "结构损坏：缺字段 %s" % key
        if not isinstance(data[key], str):
            return "结构损坏：%s 应为字符串" % key
    for key in ("部分", "环节"):
        if key not in data:
            return "结构损坏：缺字段 %s" % key
        if not isinstance(data[key], list):
            return "结构损坏：%s 应为数组" % key
    for index, item in enumerate(data["部分"]):
        if not isinstance(item, dict):
            return "结构损坏：部分[%d] 不是对象" % index
    for index, item in enumerate(data["环节"]):
        if not isinstance(item, dict):
            return "结构损坏：环节[%d] 不是对象" % index
        stage_id = item.get("id")
        if not isinstance(stage_id, str) or stage_id.strip() == "":
            return "结构损坏：环节[%d] 缺 id" % index
        state = item.get("状态")
        if state is not None and state not in STATES:
            return "结构损坏：环节 %s 状态非法（%s）" % (stage_id, state)
    control = data.get("总控")
    if not isinstance(control, dict):
        return "结构损坏：总控 应为对象"
    if "sessionId" not in control:
        return "结构损坏：总控 缺 sessionId"
    if control["sessionId"] is not None and not isinstance(control["sessionId"], str):
        return "结构损坏：总控.sessionId 应为字符串或 null"
    if "接手轮次" in control and (not _ready_int(control["接手轮次"]) or control["接手轮次"] < 1):
        return "结构损坏：总控.接手轮次 应为正整数"
    return None


def _ready_validate_requirements(data):
    if not isinstance(data, list):
        return "结构损坏：顶层不是数组"
    for index, item in enumerate(data):
        if not isinstance(item, dict):
            return "结构损坏：第 %d 条不是对象" % (index + 1)
        if "状态" in item and item["状态"] not in REQ_STATES:
            return "结构损坏：第 %d 条状态非法（%s）" % (index + 1, item["状态"])
        if "强度" in item and item["强度"] not in REQ_STRENGTHS:
            return "结构损坏：第 %d 条强度非法（%s）" % (index + 1, item["强度"])
        if "适用类型" in item and item["适用类型"] not in REQ_TYPES:
            return "结构损坏：第 %d 条适用类型非法（%s）" % (index + 1, item["适用类型"])
        if "受众" in item:
            audit = item["受众"]
            if not isinstance(audit, list) or any(not isinstance(one, str) for one in audit):
                return "结构损坏：第 %d 条受众应为字符串数组" % (index + 1)
        if "短规则" in item and not isinstance(item["短规则"], str):
            return "结构损坏：第 %d 条短规则应为字符串" % (index + 1)
    return None


def _ready_validate_tree(data):
    if not isinstance(data, dict):
        return "结构损坏：顶层不是对象"
    if not _ready_int(data.get("version")):
        return "结构损坏：version 应为整数"
    root = data.get("root")
    if not isinstance(root, dict):
        return "结构损坏：root 应为对象"
    for key in ("title", "subtitle"):
        if key in root and not isinstance(root[key], str):
            return "结构损坏：root.%s 应为字符串" % key
    if "ultimate" in root and root["ultimate"] is not None and not isinstance(root["ultimate"], str):
        return "结构损坏：root.ultimate 应为字符串或 null"
    goals = data.get("goals")
    if not isinstance(goals, list):
        return "结构损坏：goals 应为数组"
    for index, item in enumerate(goals):
        if not isinstance(item, dict):
            return "结构损坏：goals[%d] 不是对象" % index
        goal_id = item.get("id")
        if not isinstance(goal_id, str) or goal_id.strip() == "":
            return "结构损坏：goals[%d] 缺 id" % index
        if "status" in item and item["status"] not in GOAL_STATUSES:
            return "结构损坏：目标 %s 状态非法（%s）" % (goal_id, item["status"])
        if "source" in item and item["source"] not in ("confirmed", "candidate"):
            return "结构损坏：目标 %s 来源非法（%s）" % (goal_id, item["source"])
    depth = data.get(GOAL_DEPTH_FIELD)
    if depth is not None and (not _ready_int(depth) or depth < GOAL_DEPTH_MIN or depth > GOAL_DEPTH_MAX):
        return "结构损坏：%s 应为 %d–%d 的整数" % (GOAL_DEPTH_FIELD, GOAL_DEPTH_MIN, GOAL_DEPTH_MAX)
    return None


def _ready_validate_debts(data):
    if not isinstance(data, list):
        return "结构损坏：顶层不是数组"
    for index, item in enumerate(data):
        if not isinstance(item, dict):
            return "结构损坏：第 %d 条不是对象" % (index + 1)
        if "状态" in item and item["状态"] not in DEBT_STATES:
            return "结构损坏：第 %d 条状态非法（%s）" % (index + 1, item["状态"])
    return None


def _ready_validate_decisions(data):
    if not isinstance(data, list):
        return "结构损坏：顶层不是数组"
    for index, item in enumerate(data):
        if not isinstance(item, dict):
            return "结构损坏：第 %d 条不是对象" % (index + 1)
        if "id" in item and not isinstance(item["id"], str):
            return "结构损坏：第 %d 条 id 应为字符串" % (index + 1)
    return None


def _ready_validate_switch(data):
    if not isinstance(data, dict):
        return "结构损坏：顶层不是对象"
    if not isinstance(data.get("默认"), bool):
        return "结构损坏：默认 应为布尔值"
    if not isinstance(data.get("会话"), dict):
        return "结构损坏：会话 应为对象"
    if not isinstance(data.get("继承"), list):
        return "结构损坏：继承 应为数组"
    return None


def _ready_contract_problem(path):
    if os.path.isdir(path):
        return "读不了：目标是目录"
    if not os.path.isfile(path):
        return "读不了：不是常规文件"
    try:
        with open(path, "rb") as handle:
            raw = handle.read()
    except OSError as error:
        return "读不了：%s" % one_line(error)
    try:
        raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        return "读不了：不是 UTF-8（%s）" % one_line(error)
    return None


def _ready_contract_source(source):
    """读取随包契约基线：返回 (问题|null, 文本)。"""
    if source == "":
        return "缺少随包契约基线（未提供 --contract-source）", None
    if os.path.isdir(source):
        return "读不了随包契约基线：目标是目录（%s）" % source, None
    if not os.path.isfile(source):
        return "缺少随包契约基线：%s" % source, None
    try:
        text, _bom = read_text_file(source)
    except LedgerError as error:
        return "读不了随包契约基线：%s" % one_line(error), None
    if text is None:
        return "缺少随包契约基线：%s" % source, None
    return None, text


def cmd_readiness(args):
    """工程就绪：幂等补齐六份数据空容器与随包契约基线，不覆盖已有文件。"""
    root = os.path.normpath(args.root)
    if not os.path.isabs(root):
        return refuse("拒绝：--root 要是绝对路径（收到 %s）" % args.root)
    if not os.path.isdir(root):
        return refuse("拒绝：--root 不存在或不是目录：%s" % root)
    ledger = os.path.normpath(args.ledger or os.path.join(root, "账本", "账本.json"))
    if not os.path.isabs(ledger):
        return refuse("拒绝：--ledger 要是绝对路径（收到 %s）" % args.ledger)
    if not is_under(ledger, root):
        return refuse("拒绝：--ledger 必须落在 --root 内（收到 %s；根是 %s）；不写任何文件"
                      % (ledger, root))
    name = (getattr(args, "name", None) or "").strip() or os.path.basename(root.rstrip("\\/")) or root
    ledger_dir = os.path.dirname(ledger)
    contract_target = os.path.join(root, READY_CONTRACT_REL)
    contract_source = str(getattr(args, "contract_source", None) or "").strip()
    os.makedirs(ledger_dir, exist_ok=True)
    specs = (
        ("账本.json", ledger, lambda: new_project_ledger(name), _ready_validate_ledger),
        ("要求.json", os.path.join(ledger_dir, "要求.json"), lambda: [], _ready_validate_requirements),
        ("目标树.json", os.path.join(ledger_dir, "目标树.json"), lambda: copy.deepcopy(READY_EMPTY_GOAL_TREE),
         _ready_validate_tree),
        ("挂账.json", os.path.join(ledger_dir, "挂账.json"), lambda: [], _ready_validate_debts),
        ("决策.json", os.path.join(ledger_dir, "决策.json"), lambda: [], _ready_validate_decisions),
        ("指挥开关.json", os.path.join(ledger_dir, "指挥开关.json"), lambda: new_project_switch(),
         _ready_validate_switch),
    )
    items = []
    by_key = {}
    creates = []
    with FileLock(os.path.join(ledger_dir, ".记账.lock")):
        for key, path, blank, validate in specs:
            item = {"key": key, "path": os.path.abspath(path), "status": "", "reason": ""}
            if os.path.lexists(path):
                problem = _ready_json_problem(path, validate)
                if problem:
                    item["status"] = "not-ready"
                    item["reason"] = problem
                else:
                    item["status"] = "existing"
            else:
                item["status"] = "created"
                creates.append((key, path, blank()))
            items.append(item)
            by_key[key] = item
        contract_item = {"key": READY_CONTRACT_KEY, "path": os.path.abspath(contract_target),
                         "status": "", "reason": ""}
        if os.path.lexists(contract_target):
            problem = _ready_contract_problem(contract_target)
            if problem:
                contract_item["status"] = "not-ready"
                contract_item["reason"] = problem
            else:
                contract_item["status"] = "existing"
        else:
            problem, text = _ready_contract_source(contract_source)
            if problem:
                contract_item["status"] = "not-ready"
                contract_item["reason"] = problem
            else:
                contract_item["status"] = "created"
                creates.append((READY_CONTRACT_KEY, contract_target, text))
        items.append(contract_item)
        by_key[READY_CONTRACT_KEY] = contract_item
        if creates:
            try:
                for _key, path, _data in creates:
                    folder = os.path.dirname(path)
                    if folder:
                        os.makedirs(folder, exist_ok=True)
                commit([(path, data) for _key, path, data in creates], backup=False)
            except Exception as error:
                reason = "写入失败：%s" % one_line(error)
                for key, _path, _data in creates:
                    by_key[key]["status"] = "not-ready"
                    by_key[key]["reason"] = reason
    payload = {
        "ok": True,
        "root": os.path.abspath(root),
        "ledger": os.path.abspath(ledger),
        "items": items,
    }
    print(json.dumps(payload, ensure_ascii=False))
    return 0


# ---------- 进度检查点（P164） ----------

def checkpoint_text(raw, name, required, limit):
    """校验一个检查点文本字段：返回 (去首尾空白后的值, None) 或 (None, 拒绝原因)。"""
    text = raw.strip() if isinstance(raw, str) else ""
    if required and len(text) < 1:
        return None, "拒绝：%s 去掉首尾空白后不能为空" % name
    if len(text) > limit:
        return None, "拒绝：%s 去掉首尾空白后 %d 字，超过上限 %d 字" % (
            name, len(text), limit)
    return text, None


def append_checkpoint_line(line):
    """把一行（含换行）以 UTF-8 无 BOM、LF 原样追加到 进度检查点.jsonl。

    只用 O_APPEND 追加，不截断旧行、不建临时文件、不 replace 整份文件；
    写失败抛 LedgerError 并带回系统原文，由 main 打成一行错误、退出码 4。
    """
    data = line.encode("utf-8")
    try:
        # Windows 上 os.open 缺 O_BINARY 会把 \n 翻成 \r\n：显式加二进制标志，落盘固定 LF
        flags = (os.O_WRONLY | os.O_CREAT | os.O_APPEND
                 | getattr(os, "O_BINARY", 0))
        fd = os.open(P_CHECKPOINT, flags, 0o644)
        try:
            view = memoryview(data)
            while view:
                written = os.write(fd, view)
                if written <= 0:
                    raise OSError("写入 0 字节")
                view = view[written:]
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError as e:
        raise LedgerError("追加写 进度检查点.jsonl 失败：%s" % str(e))


def cmd_checkpoint(args):
    """员工中途留检查点：只校验并追加一行 进度检查点.jsonl，不碰其它任何文件。"""
    ledger = load_ledger()
    sid = args.id
    stage = find_stage(ledger, sid)
    if stage is None:
        return refuse("拒绝：环节 %s 不存在" % sid)
    cur = stage.get("员工窗口")
    if not isinstance(cur, str) or cur == "" or args.window != cur:
        return refuse("拒绝：--window 不是环节 %s 当前的员工窗口（窗口未登记或不是调用方本人），不能写检查点" % sid)
    state = stage.get("状态")
    if state not in CHECKPOINT_RUNNING_STATES:
        return refuse("拒绝：环节 %s 当前状态是「%s」，只有在跑环节（已发 / 进行中）能写检查点"
                      % (sid, state))
    summary, why = checkpoint_text(args.summary, "summary", True, 200)
    if why:
        return refuse(why)
    fields = {}
    for name in ("phase", "next", "blocker"):
        raw = getattr(args, name, None)
        if raw is None:
            raw = ""
        text, why = checkpoint_text(raw, name, False, 200)
        if why:
            return refuse(why)
        fields[name] = text
    raw_evidence = getattr(args, "evidence", None)
    if raw_evidence is None:
        raw_evidence = []
    if len(raw_evidence) > 3:
        return refuse("拒绝：evidence 最多 3 条，收到 %d 条" % len(raw_evidence))
    evidence = []
    for index, item in enumerate(raw_evidence, 1):
        text = item.strip() if isinstance(item, str) else ""
        if len(text) < 1:
            return refuse("拒绝：evidence 第 %d 条去掉首尾空白后不能为空" % index)
        if len(text) > 300:
            return refuse("拒绝：evidence 第 %d 条去掉首尾空白后 %d 字，超过上限 300 字"
                          % (index, len(text)))
        evidence.append(text)
    try:
        round_no = int(stage.get("退回次数") or 0)
    except (TypeError, ValueError):
        return refuse("拒绝：环节 %s 的 退回次数 不是整数，不能写检查点" % sid)
    at = now()
    record = {
        "at": at,
        "id": sid,
        "round": round_no,
        "window": args.window,
        "phase": fields["phase"],
        "summary": summary,
        "next": fields["next"],
        "blocker": fields["blocker"],
        "evidence": evidence,
    }
    append_checkpoint_line(json.dumps(record, ensure_ascii=False) + "\n")
    # P291：检查点是 交接包 的懒脏输入：只记待刷新，不在检查点命令里跑生成器。
    try:
        record_lazy_pending(("交接包",))
    except Exception as e:
        try:
            sys.stderr.write("警告：派生刷新失败：%s\n" % one_line(e))
        except Exception:
            pass
    print(json.dumps({"ok": True, "id": sid, "at": at, "round": round_no},
                     ensure_ascii=False))
    return 0


def cmd_refresh_derived(args):
    """P291：显式刷新派生文件；--check 只读报告，--only 收窄任务，--force 忽略 stamp。"""
    only = getattr(args, "only", None)
    check = bool(getattr(args, "check", False))
    force = bool(getattr(args, "force", False))
    result = ensure_derived(only=only, force=force, reason="refresh-derived",
                            check=check, explicit=True)
    payload = {"ok": result.get("ok") is True,
               "refreshed": result.get("refreshed") or [],
               "skipped": result.get("skipped") or [],
               "pending": result.get("pending") or [],
               "missing": result.get("missing") or []}
    if getattr(args, "json", False):
        print(json.dumps(payload, ensure_ascii=False))
        return 0
    errors = result.get("errors") or {}
    if payload["ok"]:
        if check:
            text = "派生检查：无需刷新（跳过 %s）" % ("、".join(payload["skipped"]) or "无")
        else:
            text = "派生刷新：已刷新 %s；跳过 %s" % ("、".join(payload["refreshed"]) or "无",
                                                "、".join(payload["skipped"]) or "无")
    else:
        detail = "、".join("%s（%s）" % (label, errors.get(label) or "待刷新")
                          for label in (payload["pending"] or ["派生文件"]))
        text = "%s：%s" % ("派生检查待刷新" if check else "派生刷新待刷新", detail)
    if payload["missing"]:
        text += "；缺脚本：%s" % "、".join(payload["missing"])
    print(text)
    return 0


# ---------- 入口 ----------

def common_parser():
    """写子命令共用的两颗开关（P137）：--by 记流水里的「谁改的」；--no-backup 跳过留底。"""
    parent = argparse.ArgumentParser(add_help=False)
    parent.add_argument("--by", dest="by", default=None,
                        help="调用会话；set-evidence、set-adapter 与待处理写入口（add-debt / clear-debt / 带 --新增待处理|--清偿待处理 的 set-state）"
                             "必须显式给且等于本项目总控.sessionId（不读环境变量）；其它写命令缺省读 DSH_SESSION_ID，再缺省写 -")
    parent.add_argument("--no-backup", dest="no_backup", action="store_true",
                        help="这一次不写 账本\\备份\\（缺省每次写前都留底）")
    parent.add_argument("--json", dest="json", action="store_true",
                        help="成功时输出结构化 JSON（ok/command/ids/summary），而不是短文本回执；"
                             "失败也输出 JSON 并保留原退出码。")
    parent.add_argument("--defer-derived", dest="defer_derived", action="store_true",
                        help="P291：这次只登记派生待刷新，不立即跑生成器（供 JS 多命令流程末尾统一 refresh-derived）")
    return parent


def build_parser():
    p = argparse.ArgumentParser(
        prog="记账.py", description="账本 v1 唯一写入口（契约 总控\\契约\\账本-v1.md）",
        epilog=GOAL_HELP + "\n" + REQ_WRITE_EPILOG + "\n\n" + PLAN_HELP + "\n\n" + DEBT_HELP,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd")
    common = common_parser()

    s = sub.add_parser("show", help="打印账本、待处理、决策")
    s.add_argument("--id", dest="id", default=None,
                   help="只展开这一条（G 开头查待处理、P 开头查环节、其余按决策编号）；"
                        "不给就整份打印")

    s = sub.add_parser("set-state", parents=[common], help="按状态机迁移环节状态",
                       epilog=PLAN_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--id", required=True)
    s.add_argument("--to", required=True,
                   help="目标状态；--to pass 正常迁移成功后同次完成该环节承接的已排单计划（reject 子命令退回不完成）")
    s.add_argument("--新增待处理", dest="新增待处理", default=None, metavar="JSON",
                   help="P256 可选（只随 --to pass|conditional）：同笔新增待处理，JSON 数组 "
                        "[{编号?, 类型, 标题, 影响, 下一步, 细节?}]；关联目标自动取该环节唯一挂的目标、"
                        "来源环节自动写该环节编号；总控只给内容与类型，不填关联目标/来源环节；"
                        "环节无目标/多目标、字段或类型不合法、同目标重复未清标题、编号冲突任一不合法整笔拒绝零改动")
    s.add_argument("--清偿待处理", dest="清偿待处理", default=None, metavar="JSON",
                   help="P256/P304 可选（只随 --to pass|conditional；带本选项或 --新增待处理 时必须显式 --by 等于本项目 总控.sessionId）："
                        "同笔核销待处理，JSON 数组 [{编号, 原因, 结果}]；原因与结果必填非空（结果=可核对结果/证据引用）；"
                        "只放行 关联目标=本环节在目标树里唯一挂的 confirmed+active 目标 或 来源环节=本环节编号 的未清条目；"
                        "任一条不存在/已清/原因或结果空/越界/编号冲突整笔拒绝零改动")
    s.add_argument("--发单", dest="发单", default=None,
                   help="P266 可选（只随 --to pass|conditional、只本项目总控）：同笔登记发单凭据（相对工程根已存在文件；空串=清空）")
    s.add_argument("--回执", dest="回执", default=None,
                   help="P266 可选（只随 --to pass|conditional、只本项目总控）：同笔登记回执凭据（相对工程根已存在文件；没有就留空不猜填；空串=清空）")
    s.add_argument("--验收判定", dest="验收判定", default=None,
                   help="P266 可选（只随 --to pass|conditional、只本项目总控）：同笔登记验收判定（相对工程根已存在文件或精确 决策:D#；不再需要另跑 set-evidence）")

    s = sub.add_parser("reject", parents=[common], help="待验收打回，退回次数 +1")
    s.add_argument("--id", required=True)

    s = sub.add_parser("set-orchestrator", parents=[common], help="记当前总控会话")
    s.add_argument("--session", required=True)

    s = sub.add_parser("add-part", parents=[common], help="加部分")
    s.add_argument("--id", required=True)
    s.add_argument("--name", required=True)

    s = sub.add_parser("add-stage", parents=[common], help="加环节（初始 未发）",
                       epilog=PLAN_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--id", default=None, help="环节编号；旧入口必填（带 --requestId 时取预留记录）")
    s.add_argument("--part", required=True)
    s.add_argument("--name", default=None, help="环节名称；旧入口必填（带 --requestId 时取预留记录）")
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--发单", dest="发单", default=None,
                   help="发单文件相对工程根的路径")
    g.add_argument("--order", dest="order", default=None,
                   help="同 --发单（老脚本兼容别名）")
    s.add_argument("--窗口", dest="窗口", default=None,
                   help="员工窗口（会话 id）；不传就不写")
    s.add_argument("--目标", dest="目标", default=None,
                   help="P255/P9 旧入口必填、带 --requestId 时取预留记录：目标稳定内部 id（形如 goal-…，不是 G1/G5.4）；只挂到 source=confirmed、status=active 的目标，同一次提交里把编号追加进该目标 stageIds；目标下有进行中子目标时默认仅告警放行，--要求最具体 才严格拒绝；同一环节不得挂第二个目标")
    s.add_argument("--要求最具体", dest="要求最具体", action="store_true", default=False,
                   help="P9 可选：目标下有进行中子目标时严格拒绝（默认只打「警告：」并放行）")
    s.add_argument("--新子目标", dest="新子目标", default=None,
                   help="P255 可选：总控拆解声明——新子目标标题；与 --新子目标验收口径 / --新子目标依据 三项同给；同一提交里建子目标（来源=总控拆解）并把新环节挂到它下面；父目标 --目标 须进行中，层数不超上限（默认 2，可配 1–3）")
    s.add_argument("--新子目标验收口径", dest="新子目标验收口径", default=None,
                   help="P255：与 --新子目标 同给，拆解子目标的验收口径（非空）")
    s.add_argument("--新子目标依据", dest="新子目标依据", default=None,
                   help="P255：与 --新子目标 同给，拆解依据（非空）")
    s.add_argument("--新子目标id", dest="新子目标id", default=None,
                   help="P255 可选：显式指定拆解子目标稳定内部 id（goal-…）；不给则按父目标与环节编号确定性生成")
    s.add_argument("--计划", dest="计划", default=None, metavar="N#",
                   help="P225 历史兼容（P306 停新增）：登记本环节时承接一条已有 待办 计划（如 N1）→ 已排单、承接环节=本次 --id、等=回执、历史追加 排单；与账本同次原子提交。P9 起不阻断登记：计划不存在/非待办/已排给别的环节/本环节已承接另一条 → 仅打「警告：」并继续登记；可与 --目标 同用")
    s.add_argument("--requestId", dest="requestId", default=None,
                   help="P274 可选：已 reserve-stage 预留的稳定请求标识；按预留记录推进登记，不重复占号")
    s.add_argument("--itemKey", dest="itemKey", default=None,
                   help="P274 可选：同一请求内的项键（默认 default）")
    s.add_argument("--指纹", dest="指纹", default=None,
                   help="P274 可选：预留载荷指纹；给了就必须与预留记录一致")
    s.add_argument("--任务模式", "--任务类型", dest="任务模式", default=None,
                   help="P284：实施 / 只读探查（旧无 requestId 入口不给则不写 任务模式，按未知最严处理）")
    s.add_argument("--授权写路径", dest="授权写路径", action="append", default=None,
                   help="P284：结构化授权写路径（相对工程根，可重复或 JSON 数组）；只读探查必须为空")

    s = sub.add_parser("touch", parents=[common], help="记环节的员工窗口")
    s.add_argument("--id", required=True)
    s.add_argument("--window", required=True)

    s = sub.add_parser("set-window", parents=[common],
                       help="给环节补登记员工窗口（不动最近动作）")
    s.add_argument("--id", required=True)
    s.add_argument("--session", required=True,
                   help="会话 id；传空串是清掉指向（不会碰最近动作）")

    s = sub.add_parser("attach", parents=[common],
                       help="开窗后一条命令登记：建环节→记窗口→推到已发→重生成简报（幂等）",
                       epilog=PLAN_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--id", default=None, help="环节编号；旧入口必填（带 --requestId 时取预留记录）")
    s.add_argument("--name", default=None, help="环节名称；旧入口必填（带 --requestId 时取预留记录）")
    s.add_argument("--part", default=None, help="部分 id；缺省 P0（带 --requestId 时取预留记录；必须已在账本里）")
    s.add_argument("--window", default=None, help="员工窗口（会话 id）；不传就只建环节并推到已发")
    s.add_argument("--order", default=None,
                   help="发单文件相对工程根的路径（写进「发单」；不传就不写）。"
                        "传了就查门禁：发单必须存在可读、有「## 判据」小节且至少一条，"
                        "否则退出码 2；条目缺复跑入口（反引号命令 / 盘符或斜杠路径 / 标 〔主观〕）只打「警告：」不阻断")
    s.add_argument("--no-brief", dest="no_brief", action="store_true",
                   help="不重生成 简报.md（默认重生成）")
    s.add_argument("--目标", dest="目标", default=None,
                   help="P255/P9 旧入口必填、带 --requestId 时取预留记录：目标稳定内部 id（形如 goal-…，不是 G1/G5.4）；只挂到 source=confirmed、status=active 的目标；目标下有进行中子目标时默认仅告警放行，--要求最具体 才严格拒绝；同目标重放幂等，已挂别的目标时拒绝（同一环节只能属于一个目标）")
    s.add_argument("--要求最具体", dest="要求最具体", action="store_true", default=False,
                   help="P9 可选：目标下有进行中子目标时严格拒绝（默认只打「警告：」并放行）")
    s.add_argument("--新子目标", dest="新子目标", default=None,
                   help="P255 可选：总控拆解声明——新子目标标题；与 --新子目标验收口径 / --新子目标依据 三项同给；同一提交里建子目标并把新环节挂到它下面；父目标 --目标 须进行中，层数不超上限")
    s.add_argument("--新子目标验收口径", dest="新子目标验收口径", default=None,
                   help="P255：与 --新子目标 同给，拆解子目标的验收口径（非空）")
    s.add_argument("--新子目标依据", dest="新子目标依据", default=None,
                   help="P255：与 --新子目标 同给，拆解依据（非空）")
    s.add_argument("--新子目标id", dest="新子目标id", default=None,
                   help="P255 可选：显式指定拆解子目标稳定内部 id（goal-…）；不给则按父目标与环节编号确定性生成")
    s.add_argument("--计划", dest="计划", default=None, metavar="N#",
                   help="P225 历史兼容（P306 停新增）：登记本环节时承接一条已有 待办 计划（如 N1）→ 已排单、承接环节=本次 --id、等=回执、历史追加 排单；与账本/开关/目标树同次原子提交。P9 起不阻断登记：计划不存在/非待办/已排给别的环节/本环节已承接另一条 → 仅打「警告：」并继续登记；同 id、同窗口、同 N# 且计划已排给本环节＝幂等重放不重复历史；可与 --目标 同用")
    s.add_argument("--requestId", dest="requestId", default=None,
                   help="P274 可选：已 reserve-stage 预留的稳定请求标识；按预留记录取号登记，不重复占号")
    s.add_argument("--itemKey", dest="itemKey", default=None,
                   help="P274 可选：同一请求内的项键（默认 default）")
    s.add_argument("--指纹", dest="指纹", default=None,
                   help="P274 可选：预留载荷指纹；给了就必须与预留记录一致")
    s.add_argument("--任务模式", "--任务类型", dest="任务模式", default=None,
                   help="P284：实施 / 只读探查（带 --requestId 时取预留记录；旧入口不给则不写 任务模式，按未知最严处理）")
    s.add_argument("--授权写路径", dest="授权写路径", action="append", default=None,
                   help="P284：结构化授权写路径（相对工程根，可重复或 JSON 数组）；带 --requestId 时取预留记录")

    s = sub.add_parser("reserve-stage", parents=[common],
                       help="P274：在项目锁内预留环节编号（持久记录；同请求重放/异内容拒绝）")
    s.add_argument("--requestId", dest="requestId", required=True, help="稳定请求标识；重试沿用同一个")
    s.add_argument("--itemKey", dest="itemKey", default=None, help="同一请求内的项键（默认 default）")
    s.add_argument("--指纹", dest="指纹", default=None, help="载荷指纹；不传按结构化字段自动计算")
    s.add_argument("--载荷", dest="载荷", default=None,
                   help="可选：调用方整份请求载荷哈希；同请求重放时若与已存载荷不同则拒绝")
    s.add_argument("--名称", dest="name", required=True, help="环节短名称（写目录与标题）")
    s.add_argument("--任务类型", dest="任务类型", default=None, help="实施 / 只读探查（缺省 实施）")
    s.add_argument("--授权写路径", dest="授权写路径", action="append", default=None,
                   help="P284：结构化授权写路径（相对工程根，可重复或 JSON 数组）；只读探查必须为空")
    s.add_argument("--部分", dest="part", default="P0", help="部分 id（默认 P0，必须已存在）")
    s.add_argument("--目标", dest="目标", default=None,
                   help="必填：目标稳定内部 id（进行中；有 --新子目标 时为父目标；非最具体默认仅告警）")
    s.add_argument("--要求最具体", dest="要求最具体", action="store_true", default=False,
                   help="P9 可选：目标下有进行中子目标时严格拒绝（默认只打「警告：」并放行）")
    s.add_argument("--新子目标", dest="新子目标", default=None, help="总控拆解：子目标标题")
    s.add_argument("--新子目标验收口径", dest="新子目标验收口径", default=None)
    s.add_argument("--新子目标依据", dest="新子目标依据", default=None)
    s.add_argument("--新子目标id", dest="新子目标id", default=None)
    s.add_argument("--标题", dest="标题", default=None, help="展示标题（可后补，不用于识别编号）")
    s.add_argument("--发单", dest="发单", default=None, help="发单文件相对工程根路径（可后补）")
    s.add_argument("--工作目录", dest="工作目录", default=None, help="员工工作目录（可后补）")
    s.add_argument("--入口", dest="入口", default="cli", help="入口标记：cli / dispatch / dispatch_stage")
    s.add_argument("--前缀", dest="前缀", default=None, help="可选：指定前缀（须与工程现有前缀一致）")

    s = sub.add_parser("stage-status",
                       help="P274：只读查看预留记录（--requestId/--itemKey 或 --编号；--json 输出原始 JSON）")
    s.add_argument("--requestId", dest="requestId", default=None)
    s.add_argument("--itemKey", dest="itemKey", default=None)
    s.add_argument("--编号", dest="编号", default=None)
    s.add_argument("--json", dest="json", action="store_true", help="输出原始 JSON")

    s = sub.add_parser("stage-step", parents=[common],
                       help="P274：推进预留记录步骤/状态（保留号位与恢复点；不重复占号）")
    s.add_argument("--requestId", dest="requestId", required=True)
    s.add_argument("--itemKey", dest="itemKey", default=None)
    s.add_argument("--id", dest="id", default=None, help="可选：校验与预留编号一致")
    s.add_argument("--指纹", dest="指纹", default=None, help="可选：校验与预留指纹一致")
    s.add_argument("--步骤", dest="步骤", required=True,
                   help=" / ".join(RESERVATION_STEPS))
    s.add_argument("--状态", dest="状态", default=None,
                   help=" / ".join(RESERVATION_STATUSES))
    s.add_argument("--窗口", dest="window", default=None, help="绑定/报告会话窗口（同号异窗拒绝）")
    s.add_argument("--发单", dest="发单", default=None, help="补全发单路径")
    s.add_argument("--工作目录", dest="工作目录", default=None, help="补全工作目录")
    s.add_argument("--标题", dest="标题", default=None, help="补全展示标题")
    s.add_argument("--结果", dest="结果", default=None, help="JSON 或文本结果（成功返回原文，重放直接回）")
    s.add_argument("--错误", dest="错误", default=None, help="失败原因；给了即该步骤失败，保留号位与恢复点")
    s.add_argument("--票据", dest="票据", default=None,
                   help="P293 可选：队列票据（跨进程唯一，贯穿日志与预留；同号异票拒绝）")
    s.add_argument("--队列状态", dest="队列状态", default=None,
                   help="P293 可选：%s" % " / ".join(RESERVATION_QUEUE_STATES))
    s.add_argument("--原因", dest="原因", default=None,
                   help="P293 可选：队列终态原因（超时/阻塞/失败等）")

    s = sub.add_parser("add-debt", parents=[common],
                       help="P256/P304：独立记一条待处理（非验收来源的后续事项；只本项目总控，必须显式 --by 总控sessionId）",
                       epilog=DEBT_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--编号", dest="编号", required=True, help="唯一编号（如 G226）；重复拒绝")
    s.add_argument("--目标", dest="目标", required=True,
                   help="关联目标：目标稳定内部 id（goal-…），须在 目标树.json 里 source=confirmed、status=active")
    s.add_argument("--类型", dest="类型", required=True,
                   help="只收：验证 / 用户要求 / 后续事项")
    s.add_argument("--标题", dest="标题", required=True, help="必填非空；同一目标下未清同标题（去首尾空白后）拒绝并给出已有编号")
    s.add_argument("--影响", dest="影响", required=True, help="必填非空")
    s.add_argument("--下一步", dest="下一步", required=True, help="必填非空")
    s.add_argument("--细节", dest="细节", default=None, help="可选；不设字数上限")
    s.add_argument("--来源环节", dest="来源环节", default=None,
                   help="可选：来源环节编号（验收通过生成时由系统自动写入）")

    s = sub.add_parser("clear-debt", parents=[common],
                       help="P256/P304：总控核对后手工核销一条待处理（必须显式 --by 总控sessionId + --原因 + --结果）",
                       epilog=DEBT_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--编号", dest="编号", required=True)
    s.add_argument("--原因", dest="原因", required=True,
                   help="必填非空：写清核销原因，写入条目 清偿原因 并记入流水")
    s.add_argument("--结果", dest="结果", required=True,
                   help="必填非空：可核对结果/证据引用（路径、决策:D#、回执或具体核对结论；不要求是文件路径、不设长度上限），"
                        "写入条目 清偿结果 并记入流水")

    s = sub.add_parser("rewrite-debt", parents=[common],
                       help="P256：存量未清待处理一次性改写入口（只本项目总控）",
                       epilog=DEBT_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--编号", dest="编号", required=True)
    s.add_argument("--目标", dest="目标", required=True,
                   help="关联目标：目标稳定内部 id，须 confirmed+active")
    s.add_argument("--类型", dest="类型", required=True,
                   help="只收：验证 / 用户要求 / 后续事项")
    s.add_argument("--标题", dest="标题", required=True)
    s.add_argument("--影响", dest="影响", required=True)
    s.add_argument("--下一步", dest="下一步", required=True)
    s.add_argument("--细节", dest="细节", default=None,
                   help="可选：与旧「内容」合并进 细节（旧原技术内容自动保留）")

    s = sub.add_parser("add-decision", parents=[common], help="记一条口径/裁定",
                       epilog=PLAN_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--结论", dest="结论", required=True)
    s.add_argument("--影响面", dest="影响面", required=True)
    s.add_argument("--日期", dest="日期", default=None,
                   help="YYYY-MM-DD；缺省写当天")
    s.add_argument("--放弃计划", dest="放弃计划", action="append", default=None, metavar="N#",
                   help="P225 历史兼容（P306 停新增）、可重复：记本次决策的同时把指定已有计划置 放弃（仅 待办/已排单 → 放弃；保留承接环节、等清空、历史追加 放弃）；计划不存在或已是 完成/放弃 → 整单拒绝、决策不写；可给多个不同 N#")
    s.add_argument("--预留编号", dest="预留编号", default=None, metavar="D#",
                   help="P294 可选：写入验收计划预留的 D 号（须为 D+正整数且未被占用）；缺省照旧取最小未用号并避开验收计划预留号")

    s = sub.add_parser("plan-add", parents=[common],
                       help="P12：新增一条 待办 计划（直接维护 计划.json；未来事项待办池）",
                       epilog=PLAN_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--动作", dest="动作", required=True,
                   help="必填：去首尾空白后非空且 ≤80 个 Unicode 码点，存去空白文本")
    s.add_argument("--来源要求", dest="来源要求", default=None, metavar="R#",
                   help="可选：只校验 R# 形状（R + 正整数；要求.json 可缺失）")
    s.add_argument("--来源目标", dest="来源目标", default=None, metavar="goal-…",
                   help="可选：目标稳定内部 id（goal-…），须在 目标树.json 中存在且 source=confirmed")

    s = sub.add_parser("plan-remove", parents=[common],
                       help="P12：把 待办/已排单 计划置 放弃（移出待办视图，历史保留）",
                       epilog=PLAN_HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--编号", dest="编号", required=True, metavar="N#",
                   help="待移出的计划编号（N + 正整数，如 N1）；已 放弃/完成 或不存在则拒绝、零副作用")

    s = sub.add_parser("add-requirement", parents=[common],
                       help="记一条用户要求（自动分配 R 编号；新增必填 --适用类型 --短规则 --受众，不能默认全局）",
                       description="新增一条用户要求：必填 --要求 --强度 --代价 --适用类型 --短规则 --受众。",
                       epilog=REQ_WRITE_EPILOG + "\n\n" + PLAN_HELP,
                       formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--要求", dest="要求", required=True,
                   help="要求正文；写进后没有修改入口")
    s.add_argument("--强度", dest="强度", required=True, help="必须 / 应当 / 可以")
    s.add_argument("--代价", dest="代价", required=True,
                   help="这条要求牺牲了什么")
    s.add_argument("--短规则", dest="短规则", default=None,
                    help="P210/P218 必填：每轮注入的唯一文本；去首尾空白后非空，按 Unicode 码点计 ≤40 字（中文、标点、代理对都算 1 字），尽量短，不限总字数与条数；原文「要求」保留只读")
    s.add_argument("--受众", dest="受众", action="append", default=None, metavar="受众",
                   help="P210 必填：总控 / 员工 / 商讨窗，至少一个，可多选；可重复给 --受众 值或给 JSON 字符串数组（如 [\"总控\",\"员工\"]）；去重保序")
    s.add_argument("--关键授权", dest="关键授权", nargs="?", const="true", default=None, metavar="true|false",
                   help="P297 可选：关键授权标记（布尔 true / false；缺省不写字段，旧数据按 false 读）；仅显式给出才写")
    s.add_argument("--守卫动作", dest="守卫动作", action="append", default=None, metavar="动作",
                   help="P297 可选：受控枚举 %s，可重复或给 JSON 字符串数组，去重保序；缺省不写字段；仅关键授权缺口按动作阻断" % " / ".join(REQ_GUARD_ACTIONS))
    s.add_argument("--适用类型", dest="适用类型", default=None,
                   help="必填：全局 / 目标 / 任务（新增必须显式选择，不能默认全局）")
    s.add_argument("--关联目标", dest="关联目标", action="append", default=None,
                   metavar="ID_OR_JSON",
                   help="目标型必填：同目录 目标树.json 里已确认且未结束的目标稳定内部 id，可重复给或给 JSON 字符串数组；去重保序、不扩写")
    s.add_argument("--关联环节", dest="关联环节", action="append", default=None,
                   metavar="P#_OR_JSON",
                   help="任务型必填：账本里存在且未结束的任务 P 号，可重复给或给 JSON 字符串数组；去重保序")
    s.add_argument("--计划步骤", dest="计划步骤", action="append", default=None, metavar="一句话动作",
                   help="P306 已停新增（历史兼容占位）：传入即明确拒绝、退出码 2、零副作用，不再创建计划条目、不占 R/N 号、不碰 计划.json；历史计划仍可读取、承接、完成与放弃（见 attach/add-stage --计划、set-state --to pass、add-decision --放弃计划）；不带就不碰 计划.json")
    s.add_argument("--用在哪", dest="用在哪", default=None, help="可空")
    s.add_argument("--不适用", dest="不适用", default=None, help="可空")
    s.add_argument("--范围", dest="范围", default=None,
                   help="文本，如 全域、B2、看板、P153；可空")
    s.add_argument("--到期", dest="到期", default=None, help="可空")
    s.add_argument("--来源", dest="来源", default=None,
                   help="如「第 7 任窗 / 2026-12-09」；可空")
    s.add_argument("--取代了", dest="取代了", default=None,
                   help="可选：新条回指被它取代的旧 R 编号")
    s.add_argument("--日期", dest="日期", default=None,
                   help="YYYY-MM-DD；缺省写当天")

    s = sub.add_parser("set-requirement", parents=[common],
                       help="按状态机改要求状态，或只改给出的元数据字段（含 --短规则 / --受众）；正文不可改",
                       description="改一条已有要求：只改给出的字段（状态 / 强度 / 代价 / 短规则 / 受众 / 旧说明字段等）；正文不可改。",
                       epilog=REQ_WRITE_EPILOG,
                       formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--id", dest="id", required=True, help="R 编号，如 R1")
    s.add_argument("--状态", dest="状态", default=None,
                   help="生效 / 停用 / 已被取代（只能走状态机允许的边）")
    s.add_argument("--强度", dest="强度", default=None, help="必须 / 应当 / 可以")
    s.add_argument("--代价", dest="代价", default=None)
    s.add_argument("--短规则", dest="短规则", default=None,
                    help="P210/P218 可选：显式设置/更新短规则；去首尾空白后非空，按 Unicode 码点计 ≤40 字，尽量短；不改原文「要求」")
    s.add_argument("--受众", dest="受众", action="append", default=None, metavar="受众",
                   help="P210 可选：显式设置/更新受众；只能是 总控 / 员工 / 商讨窗，至少一个，可重复给或给 JSON 字符串数组，去重保序")
    s.add_argument("--关键授权", dest="关键授权", nargs="?", const="true", default=None, metavar="true|false",
                   help="P297 可选：关键授权标记（布尔 true / false）；显式给出才改，不传保持原样")
    s.add_argument("--守卫动作", dest="守卫动作", action="append", default=None, metavar="动作",
                   help="P297 可选：受控枚举 %s，可重复或给 JSON 字符串数组，去重保序；显式给出才改（[] 清空）" % " / ".join(REQ_GUARD_ACTIONS))
    s.add_argument("--用在哪", dest="用在哪", default=None)
    s.add_argument("--不适用", dest="不适用", default=None)
    s.add_argument("--范围", dest="范围", default=None)
    s.add_argument("--到期", dest="到期", default=None)
    s.add_argument("--来源", dest="来源", default=None)
    s.add_argument("--被取代为", dest="被取代为", default=None,
                   help="R#；设为 已被取代 时必填，必须是已存在的另一条要求")
    s.add_argument("--取代了", dest="取代了", default=None,
                   help="R#；新条回指被它取代的旧要求（可清成空串）")

    s = sub.add_parser("save-requirement", parents=[common],
                       help="P183/P210 正式保存要求：不传 --id 新增（必填 --短规则 --受众），传 --id 编辑（只改给出字段）",
                       description="正式保存一条要求：新增必填 --要求 --强度 --适用类型 --短规则 --受众；编辑只改给出的字段，原文「要求」改写后仍保留。",
                       epilog=REQ_WRITE_EPILOG,
                       formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--id", dest="id", default=None,
                   help="已有要求的 R#；不传=新增，自动取最大 R 号 +1")
    s.add_argument("--预留编号", dest="预留编号", default=None, metavar="R#",
                   help="P294 可选（只在新增时生效）：使用验收计划预留的 R 号（须为 R+正整数且未占用）；缺省照旧取最大已用/已预留号 +1")
    s.add_argument("--要求", dest="要求", default=None,
                   help="正文；去首尾空白后 1–300 字符")
    s.add_argument("--强度", dest="强度", default=None, help="必须 / 应当 / 可以")
    s.add_argument("--短规则", dest="短规则", default=None,
                    help="P210/P218：新增必填、编辑可选；每轮注入的唯一文本，去首尾空白后非空，按 Unicode 码点计 ≤40 字（中文、标点、代理对都算 1 字），尽量短，不限总字数与条数；原文「要求」保留只读")
    s.add_argument("--受众", dest="受众", action="append", default=None, metavar="受众",
                   help="P210：新增必填、编辑可选；只能是 总控 / 员工 / 商讨窗，至少一个，可多选；可重复给 --受众 值或给 JSON 字符串数组；去重保序")
    s.add_argument("--关键授权", dest="关键授权", nargs="?", const="true", default=None, metavar="true|false",
                   help="P297 可选：关键授权标记（布尔 true / false）；显式给出才写/改，不传保持不写或原样")
    s.add_argument("--守卫动作", dest="守卫动作", action="append", default=None, metavar="动作",
                   help="P297 可选：受控枚举 %s，可重复或给 JSON 字符串数组，去重保序；显式给出才写/改（[] 清空）" % " / ".join(REQ_GUARD_ACTIONS))
    s.add_argument("--状态", dest="状态", default=None,
                   help="新增只接受 生效；编辑只走 生效↔停用，已被取代需后继（用 set-requirement）")
    s.add_argument("--补充说明", dest="补充说明", default=None,
                   help="去首尾空白后最多 120 字符；空串=删除该字段")
    s.add_argument("--关联目标", dest="关联目标", action="append", default=None,
                   metavar="ID_OR_JSON",
                   help="目标树中已确认目标的稳定内部 id，可重复给；或给 JSON 字符串数组；去重保序、不扩写；"
                        "是否清空关联由显式 --适用类型 决定（全局型要求关联为空），不由空数组反推类型")
    s.add_argument("--适用类型", dest="适用类型", default=None,
                   help="P186：全局 / 目标 / 任务；新增必填显式选择，编辑改关联时同样校验")
    s.add_argument("--关联环节", dest="关联环节", action="append", default=None,
                   metavar="P#_OR_JSON",
                   help="P186：任务型必填，账本里存在且未结束的任务编号数组（如 P183）；去重保序")

    s = sub.add_parser("restore-requirement", parents=[common],
                       help="P186：用户明确指示后恢复因关联对象结束自动停用的要求（仅本项目总控）")
    s.add_argument("--id", dest="id", required=True, help="R 编号")
    s.add_argument("--用户原话", dest="用户原话", default=None, help="用户明确指示原话，必填")
    s.add_argument("--出处", dest="出处", default=None, help="原话的消息出处/会话，必填")
    s.add_argument("--原因", dest="原因", default=None, help="可选：恢复原因，缺省「用户明确指示恢复」")

    s = sub.add_parser("goal-event", parents=[common],
                       help="P186/P255：总控专用目标事件（创建/调整/放弃/完成/拆解/顶层候选/确认候选/拆解配置），requestId 幂等")
    s.add_argument("--requestId", dest="requestId", default=None,
                   help="稳定请求标识；重试沿用同一个（写目标事件必填；拆解配置不带 --层数 只读时可不给）")
    s.add_argument("--动作", dest="动作", required=True,
                   help="创建 / 调整 / 放弃 / 完成 / 拆解 / 顶层候选 / 确认候选 / 拆解配置；拆解单独调用被拒（只在建环节同笔发生），拆解配置带 --层数 写上限、不带则只读")
    s.add_argument("--id", dest="id", default=None, help="已有目标的稳定内部 id（调整/放弃/完成/确认候选必填）")
    s.add_argument("--title", dest="title", default=None, help="创建时的目标标题")
    s.add_argument("--parentId", dest="parentId", default=None, help="P255：创建正式顶层目标与顶层候选不带父目标（子目标只在建环节同笔拆解）；仅调整时校验引用父目标存在")
    s.add_argument("--验收口径", dest="验收口径", default=None, help="可选：短验收口径")
    s.add_argument("--原话", dest="原话", default=None, help="用户明确指示原话（创建/调整/放弃用户目标、确认候选、用户确认完成必填；总控改拆解子目标只认 --依据）")
    s.add_argument("--出处", dest="出处", default=None, help="原话出处（会话/消息）")
    s.add_argument("--依据", dest="依据", default=None, help="总控判定依据（总控记录完成、总控调整/放弃/完成自己拆解的子目标、顶层候选/放弃候选必填）")
    s.add_argument("--来源", dest="来源", default=None, help="完成记录的来源：总控 / 用户")
    s.add_argument("--newTitle", dest="newTitle", default=None, help="调整时可同时新建的替任目标标题")
    s.add_argument("--层数", dest="层数", default=None,
                   help="P255：拆解配置用，拆解层数上限 1–3（默认 2）；只允许整数 1–3，越界拒绝")

    s = sub.add_parser("accept-commit", parents=[common],
                       help="P294：验收落账事件在项目锁内一次编排（编号由本脚本分配并预留；requestId 幂等续跑）")
    s.add_argument("--requestId", dest="requestId", required=True,
                   help="验收事件 requestId（与 dispatch accept_stage 相同；重放/续跑沿用同一个）")
    s.add_argument("--payload", dest="payload", required=True, metavar="JSON",
                   help="验收落账计划 JSON：requestId/stageId/verdict/by/before/decision/clearDebts/addDebts/requirements/receipt/order")

    s = sub.add_parser("retry-event", parents=[common],
                       help="P186：重试部分成功事件，仅重刷派生，不重复改账")
    s.add_argument("--requestId", dest="requestId", required=True, help="事件请求标识")

    s = sub.add_parser("link-stages", parents=[common],
                       help="P255：总控专用，回填/改挂某目标的 stageIds（只写 目标树.json；只收进行中且最具体目标，同一环节只能属于一个目标）")
    s.add_argument("--目标", dest="目标", required=True,
                   help="目标稳定内部 id（形如 goal-…，不是 G1/G5.4）；须 source=confirmed、status=active 且最具体（其下没有进行中子目标）")
    s.add_argument("--环节", dest="环节", action="append", required=True,
                   metavar="P#_OR_JSON",
                   help="该目标名下的环节编号（账本.json 里必须已存在）；可重复给单个编号，或给 JSON 字符串数组如 [\"P1\",\"P2\"]；传 [] 清空；去重保序、不扩写父子；同一环节已在别的目标下时拒绝")

    s = sub.add_parser("classify-requirement", parents=[common],
                       help="P186/P210：迁移期逐条显式归类旧要求（改适用范围并可显式写 --短规则 / --受众；不改正文/旧字段/状态）",
                       description="逐条显式迁移旧要求：给 --适用类型（及相应关联）与/或 --短规则 / --受众；不按关键词推断、不批量、不改正文与状态；同值重放幂等。",
                       epilog=REQ_WRITE_EPILOG,
                       formatter_class=argparse.RawDescriptionHelpFormatter)
    s.add_argument("--id", dest="id", required=True, help="R 编号")
    s.add_argument("--适用类型", dest="适用类型", default=None,
                   help="全局 / 目标 / 任务（显式选择，不默认全局；不填时保留原值，仅可同时显式给 --短规则 / --受众）")
    s.add_argument("--关联目标", dest="关联目标", action="append", default=None, help="目标型必填：已确认且未结束的目标内部 id")
    s.add_argument("--关联环节", dest="关联环节", action="append", default=None, help="任务型必填：账本 P 号")
    s.add_argument("--短规则", dest="短规则", default=None,
                    help="P210/P218 可选：显式写入短规则；去首尾空白后非空，按 Unicode 码点计 ≤40 字，尽量短；不改原文「要求」")
    s.add_argument("--受众", dest="受众", action="append", default=None, metavar="受众",
                   help="P210 可选：显式写入受众；只能是 总控 / 员工 / 商讨窗，至少一个，可重复给或给 JSON 字符串数组，去重保序")

    s = sub.add_parser("list-requirements",
                       help="列要求（含停用/已被取代）；可按受众过滤并显示短规则字数与迁移缺口；--json 给看板、交接包读")
    s.add_argument("--json", dest="json", action="store_true",
                   help="输出 JSON 数组原文")
    s.add_argument("--受众", dest="受众", default=None, metavar="受众",
                   help="P210：只列受众含该值的要求（总控 / 员工 / 商讨窗）；缺受众的旧条不命中")
    s = sub.add_parser("list", help="同 list-requirements（机器/旧调用方兼容别名）")
    s.add_argument("--json", dest="json", action="store_true",
                   help="输出 JSON 数组原文")
    s.add_argument("--受众", dest="受众", default=None, metavar="受众",
                   help="P210：只列受众含该值的要求（总控 / 员工 / 商讨窗）；缺受众的旧条不命中")

    s = sub.add_parser("checkpoint",
                       help="员工中途留检查点：追加一行 进度检查点.jsonl（不改状态与账本）")
    s.add_argument("--id", required=True, help="环节 id，如 P164")
    s.add_argument("--window", required=True, help="调用方员工窗口（会话 id），必须与账本一致")
    s.add_argument("--summary", required=True, help="进展摘要，去首尾空白后 1–200 字")
    s.add_argument("--phase", default=None, help="可选：阶段，去首尾空白后 0–200 字")
    s.add_argument("--next", dest="next", default=None, help="可选：下一步，去首尾空白后 0–200 字")
    s.add_argument("--blocker", default=None, help="可选：卡点，去首尾空白后 0–200 字")
    s.add_argument("--evidence", action="append", default=None,
                   help="可选：证据路径，可重复最多 3 次，每条去首尾空白后 1–300 字")

    sub.add_parser("fill-decision-dates", parents=[common],
                   help="给缺 日期 的旧决策回填（可重复跑，幂等）")

    s = sub.add_parser("reset-rounds", parents=[common], help="把 总控.接手轮次 改准")
    s.add_argument("--to", dest="to", required=True, help="正整数")

    s = sub.add_parser("set-order", parents=[common],
                       help="给已有环节回写发单路径（别的一律不动）")
    s.add_argument("--id", required=True)
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--发单", dest="发单", default=None,
                   help="发单文件相对工程根的路径")
    g.add_argument("--order", dest="order", default=None,
                   help="同 --发单（老脚本兼容别名）")

    s = sub.add_parser(
        "set-evidence", parents=[common],
        help="P199：总控专用，统一登记环节的 发单 / 回执 / 验收判定（相对路径或 决策:D#）")
    s.add_argument("--id", required=True, help="已存在的环节编号（如 P199）")
    s.add_argument("--发单", dest="发单", default=None,
                   help="发单文件相对工程根的路径；显式给空串或纯空白=清空为 null")
    s.add_argument("--回执", dest="回执", default=None,
                   help="员工回执文件相对工程根的路径；显式给空串或纯空白=清空为 null")
    s.add_argument("--验收判定", dest="验收判定", default=None,
                   help="验收判定文件相对工程根的路径，或精确决策引用 决策:D#（D# 须存在于 决策.json）；显式给空串或纯空白=清空为 null")

    sub.add_parser("backfill-dirs", parents=[common],
                   help="给缺 目录 的环节补上（幂等；已有目录的一字不动）")

    s = sub.add_parser("backfill-stage-scope", parents=[common],
                       help="P284：给在办/历史环节回填 任务模式 / 授权写路径（幂等；先全量校验，未变化零写入）")
    s.add_argument("--id", dest="id", action="append", required=True,
                   help="环节编号（必填，可重复给多个；如 --id P284）")
    s.add_argument("--任务模式", "--任务类型", dest="任务模式", default=None,
                   help="实施 / 只读探查；环节尚无任务模式时必须明确给")
    s.add_argument("--授权写路径", dest="授权写路径", action="append", default=None,
                   help="授权写路径（相对工程根，可重复或 JSON 数组）；不给则保留账本现有值")

    s = sub.add_parser("backfill-events", parents=[common],
                       help="给没有流水的环节补两条基线事件（开窗 / 最近动作），幂等")
    s.add_argument("--dry-run", action="store_true", help="只报数量，不写流水")

    s = sub.add_parser(
        "set-adapter", parents=[common],
        help="P245：总控专用，登记本项目契约版本与已适配插件版本（写 账本\\插件适配.json）")
    s.add_argument("--契约版本", dest="契约版本", required=True,
                   help="本项目已适配的契约版本（>=1 的整数）")
    s.add_argument("--已适配插件版本", dest="已适配插件版本", required=True,
                   help="本项目已适配的插件版本（形如 1.2.0）")
    s.add_argument("--最近适配单号", dest="最近适配单号", default=None,
                   help="可选：最近一次适配的 P 号（如 P245）或留空")

    s = sub.add_parser(
        "show-adapter", help="P245：只读输出项目插件适配登记状态（文件不存在时说明未登记）")
    s.add_argument("--json", dest="json", action="store_true",
                   help="输出 JSON")

    s = sub.add_parser("refresh-derived", parents=[common],
                       help="P291：按待刷新/摘要 stamp 刷新派生文件（--check 只读，--only 收窄，--force 忽略 stamp）")
    s.add_argument("--check", action="store_true",
                   help="只读报告：不写任何文件、不跑生成器")
    s.add_argument("--only", action="append", default=None, metavar="任务",
                   help="只处理指定任务：简报 / 交接包 / 摘要索引 / 规则模板（可重复或用逗号）")
    s.add_argument("--force", action="store_true",
                   help="忽略输入摘要 stamp，强制重跑选定/自动任务")

    s = sub.add_parser("readiness", parents=[common],
                       help="工程就绪：补齐缺失的六份数据空容器与随包契约基线（幂等，不覆盖已有）")
    s.add_argument("--root", required=True, help="项目根目录（绝对路径）")
    s.add_argument("--ledger", default=None, help="账本文件绝对路径；缺省 <root>\\账本\\账本.json")
    s.add_argument("--name", default=None, help="项目名（只在新建 账本.json 时使用）；缺省取目录名")
    s.add_argument("--contract-source", dest="contract_source", default=None,
                   help="随包契约基线 账本-v1.md 的绝对路径；目标 总控\\契约\\账本-v1.md 缺失时复制")

    s = sub.add_parser("init-project", parents=[common],
                       help="登记新项目并建 账本\\、共用规则与员工资料\\（含 .dsh-root 与员工规则；幂等：旧条目一字不动）")
    s.add_argument("--root", required=True, help="项目根目录（绝对路径）")
    s.add_argument("--name", default=None, help="项目名；缺省取目录名")
    s.add_argument("--账本", dest="账本", default=None,
                   help="账本文件绝对路径；缺省 <root>\\账本\\账本.json")
    return p


# ---------- P294：accept-commit（验收落账事件在项目锁内一次编排；编号由本脚本唯一分配并预留） ----------

def _accept_json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _accept_fingerprint(payload):
    return hashlib.sha256(_accept_json(payload).encode("utf-8")).hexdigest()


def _accept_print(value):
    print(json.dumps(value, ensure_ascii=False))


def _accept_want_status(verdict):
    return "已发" if verdict == "reject" else verdict


def _accept_capture(handler, ns):
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            rc = handler(ns)
    except LedgerError as error:
        text = (buf.getvalue().strip() + "\n" + str(error)).strip()
        return 1, text
    text = buf.getvalue().strip()
    if rc != 0 and text == "":
        text = "子命令退出码 %d" % rc
    return rc, text


def _accept_audience(value):
    out = []
    for item in value if isinstance(value, list) else []:
        if isinstance(item, str):
            text = item.strip()
            if text not in out:
                out.append(text)
    return out


def _accept_requirement_satisfied(op, planned_id):
    """与 flow.js 旧 requirementSatisfied 同口径：回读要求是否已按本次变更生效。"""
    items = load_requirements()
    action = str(op.get("action") or "").strip()
    if action == "add":
        hit = find_requirement(items, planned_id)
        if hit is None:
            return False
        if hit.get("要求") != str(op.get("要求") or "").strip():
            return False
        if hit.get("强度") != str(op.get("强度") or "").strip():
            return False
        if op.get("短规则") is not None and hit.get("短规则") != str(op.get("短规则") or "").strip():
            return False
        if op.get("受众") is not None and hit.get("受众", []) != _accept_audience(op.get("受众")):
            return False
        if op.get("适用类型") is not None and hit.get("适用类型") != str(op.get("适用类型") or "").strip():
            return False
        if op.get("补充说明") is not None:
            want = str(op.get("补充说明") or "").strip()
            if want == "":
                if "补充说明" in hit:
                    return False
            elif hit.get("补充说明") != want:
                return False
        for field in ("关联目标", "关联环节"):
            if op.get(field) is not None:
                want = list(op.get(field) or [])
                if want:
                    if hit.get(field) != want:
                        return False
                elif field in hit:
                    return False
        return True
    hit = find_requirement(items, str(op.get("id") or "").strip())
    if hit is None:
        return False
    if action == "set":
        if hit.get("状态") != str(op.get("状态") or "").strip():
            return False
        if op.get("被取代为") is not None and hit.get("被取代为") != str(op.get("被取代为") or "").strip():
            return False
        return True
    for key in ("要求", "强度", "状态", "短规则", "适用类型"):
        if op.get(key) is not None and hit.get(key) != str(op.get(key) or "").strip():
            return False
    if op.get("受众") is not None and hit.get("受众", []) != _accept_audience(op.get("受众")):
        return False
    if op.get("补充说明") is not None:
        want = str(op.get("补充说明") or "").strip()
        if want == "":
            if "补充说明" in hit:
                return False
        elif hit.get("补充说明") != want:
            return False
    for field in ("关联目标", "关联环节"):
        if op.get(field) is not None:
            want = list(op.get(field) or [])
            if want:
                if hit.get(field) != want:
                    return False
            elif field in hit:
                return False
    return True


def _accept_requirement_args(op, planned_id, by):
    action = str(op.get("action") or "").strip()
    ns = argparse.Namespace(by=by, no_backup=False)
    if action == "set":
        ns.id = str(op.get("id") or "").strip()
        ns.状态 = None if op.get("状态") is None else str(op.get("状态"))
        ns.强度 = None
        ns.代价 = None
        ns.短规则 = None
        ns.受众 = None
        ns.用在哪 = None
        ns.不适用 = None
        ns.范围 = None
        ns.到期 = None
        ns.来源 = None
        ns.取代了 = None
        ns.被取代为 = None if op.get("被取代为") is None else str(op.get("被取代为"))
        return cmd_set_requirement, ns
    ns.id = None if action == "add" else str(op.get("id") or "").strip()
    for key in ("要求", "强度", "状态", "补充说明", "适用类型", "短规则"):
        value = op.get(key)
        setattr(ns, key, None if value is None else str(value))
    for key in ("受众", "关联目标", "关联环节"):
        value = op.get(key)
        if value is None:
            setattr(ns, key, None)
        elif key == "受众":
            setattr(ns, key, [str(item) for item in value] if isinstance(value, list) else [str(value)])
        else:
            setattr(ns, key, [json.dumps(value, ensure_ascii=False)] if isinstance(value, list) else [str(value)])
    ns.预留编号 = planned_id if action == "add" else None
    return cmd_save_requirement, ns


def _accept_verify_debts(record):
    debts = load_debt()
    items = debts if isinstance(debts, list) else []
    by_id = {}
    for item in items:
        if isinstance(item, dict) and str(item.get("编号") or "").strip() != "":
            by_id.setdefault(str(item.get("编号")).strip(), item)
    for entry in record["计划"].get("新增挂账") or []:
        eid = entry.get("id")
        hit = by_id.get(eid)
        if hit is None or hit.get("状态") != "未清" \
                or str(hit.get("标题") or "") != str(entry.get("标题") or "") \
                or str(hit.get("类型") or "") != str(entry.get("类型") or "") \
                or str(hit.get("影响") or "") != str(entry.get("影响") or "") \
                or str(hit.get("下一步") or "") != str(entry.get("下一步") or ""):
            return ("debt_write_failed",
                    "验收同笔写待处理 %s 失败：写后回读不到或字段不一致；请人工核对。" % eid)
    for item in record["计划"].get("清偿") or []:
        cid = item.get("编号")
        hit = by_id.get(cid)
        if hit is None or hit.get("状态") != "已清" \
                or str(hit.get("清偿原因") or "") != str(item.get("原因") or "") \
                or str(hit.get("清偿结果") or "") != str(item.get("结果") or ""):
            return ("debt_clear_failed",
                    "验收同笔核销 %s 失败：写后回读 状态/清偿原因/清偿结果 与计划不一致；请人工核对。" % cid)
    return None


def _accept_new_plan(payload, record):
    """在项目锁内为本次验收分配并预留 D/G/R 号，返回计划记录。"""
    decisions = load_decision()
    debts = load_debt()
    reqs = load_requirements()
    reserved_d, reserved_g, reserved_r = reserved_number_sets()
    used_d = set()
    for item in decisions:
        did = str(item.get("id") or "") if isinstance(item, dict) else ""
        if re.match(r"^D[0-9]+$", did):
            used_d.add(int(did[1:]))
    for did in reserved_d:
        used_d.add(int(did[1:]))
    n = 1
    while n in used_d:
        n += 1
    decision_id = "D%d" % n

    used_g = set()
    for item in debts if isinstance(debts, list) else []:
        gid = str(item.get("编号") or "") if isinstance(item, dict) else ""
        if re.match(r"^G[0-9]+$", gid):
            used_g.add(int(gid[1:]))
    for gid in reserved_g:
        used_g.add(int(gid[1:]))
    next_g = (max(used_g) + 1) if used_g else 1
    adds = []
    if record["裁决"] != "reject":
        for raw in payload.get("addDebts") or []:
            if not isinstance(raw, dict):
                continue
            entry = {
                "id": "G%d" % next_g,
                "类型": str(raw.get("类型") or "").strip(),
                "标题": str(raw.get("标题") or "").strip(),
                "影响": str(raw.get("影响") or "").strip(),
                "下一步": str(raw.get("下一步") or "").strip(),
            }
            detail = str(raw.get("细节") or "").strip()
            if detail != "":
                entry["细节"] = detail
            used_g.add(next_g)
            next_g += 1
            adds.append(entry)
    clears = []
    for raw in payload.get("clearDebts") or []:
        if not isinstance(raw, dict):
            continue
        clears.append({"编号": str(raw.get("编号") or "").strip(),
                       "原因": str(raw.get("原因") or "").strip(),
                       "结果": str(raw.get("结果") or "").strip()})

    used_r = set()
    for item in reqs if isinstance(reqs, list) else []:
        rid = str(item.get("id") or "") if isinstance(item, dict) else ""
        if re.match(r"^R[0-9]+$", rid):
            used_r.add(int(rid[1:]))
    for rid in reserved_r:
        used_r.add(int(rid[1:]))
    next_r = (max(used_r) + 1) if used_r else 1
    plan_reqs = []
    for raw in payload.get("requirements") or []:
        if not isinstance(raw, dict):
            continue
        op = dict((key, raw.get(key)) for key in ACCEPT_REQ_OP_FIELDS if key in raw)
        action = str(op.get("action") or "").strip()
        if action == "add":
            planned = "R%d" % next_r
            used_r.add(next_r)
            next_r += 1
            op["plannedId"] = planned
        else:
            op["plannedId"] = str(op.get("id") or "").strip()
        plan_reqs.append(op)
    record["计划"] = {"决策": decision_id, "清偿": clears, "新增挂账": adds, "要求": plan_reqs}
    return record


def cmd_accept_commit(args):
    """P294：一次项目锁内完成验收落账序列（状态/决策/挂账/要求/凭据），编号只由本脚本分配并预留。"""
    raw = getattr(args, "payload", None)
    if not isinstance(raw, str) or raw.strip() == "":
        return refuse("拒绝：--payload 必填（验收落账计划 JSON）")
    try:
        payload = json.loads(raw)
    except ValueError as error:
        return refuse("拒绝：--payload 不是合法 JSON：%s" % one_line(error))
    if not isinstance(payload, dict):
        return refuse("拒绝：--payload 必须是对象")
    request_id = str(payload.get("requestId") or "").strip()
    stage_id = str(payload.get("stageId") or "").strip()
    verdict = str(payload.get("verdict") or "").strip()
    by = str(payload.get("by") or getattr(args, "by", None) or "").strip()
    if request_id == "" or re.match(r"^[A-Za-z0-9_.:-]{1,120}$", request_id) is None:
        _accept_print({"ok": False, "code": "invalid_payload", "message": "payload.requestId 必填且只能用字母数字与 _ . : -",
                       "retryable": False})
        return 2
    if verdict not in ("pass", "conditional", "reject"):
        _accept_print({"ok": False, "code": "invalid_payload", "message": "payload.verdict 只能是 pass / conditional / reject",
                       "retryable": False})
        return 2
    ledger = load_ledger()
    controller = one_line((ledger.get("总控") or {}).get("sessionId") or "")
    if by == "" or by != controller:
        _accept_print({"ok": False, "code": "not_orchestrator",
                       "message": "只有本项目总控会话可以提交验收落账（--by=%s，本项目总控=%s）" % (by or "未提供", controller or "未设置"),
                       "retryable": False})
        return 2
    guard_violation = requirement_guard_violation("requirement-write")
    if guard_violation is not None:
        _accept_print({"ok": False, "code": guard_violation["code"],
                       "message": guard_violation["message"],
                       "requestId": request_id, "retryable": False})
        return 2
    before = payload.get("before") if isinstance(payload.get("before"), dict) else {}
    fingerprint = _accept_fingerprint(payload)
    data = load_reservations()
    records = accept_plan_records(data)
    record = None
    for item in records:
        if str(item.get("requestId") or "").strip() == request_id:
            record = item
            break
    want = _accept_want_status(verdict)
    before_round = int(before.get("退回次数") or 0)
    want_round = before_round + (1 if verdict == "reject" else 0)
    if record is not None:
        if record.get("指纹") != fingerprint:
            _accept_print({"ok": False, "code": "request_conflict",
                           "message": "requestId %s 已提交过另一份验收内容；裁决/回执/变更不可改写。" % request_id,
                           "requestId": request_id, "retryable": False, "conflict": True})
            return 2
        if record.get("状态") == "done" and isinstance(record.get("结果"), dict):
            _accept_print(dict(record["结果"], ok=True, replayed=True))
            return 0
    else:
        stage = find_stage(ledger, stage_id)
        if stage is None:
            _accept_print({"ok": False, "code": "stage_missing", "message": "环节 %s 不存在" % stage_id,
                           "requestId": request_id, "stageId": stage_id, "retryable": False})
            return 2
        cur_status = str(stage.get("状态") or "")
        cur_round = int(stage.get("退回次数") or 0)
        if cur_status != str(before.get("状态") or "") or cur_round != before_round:
            _accept_print({"ok": False, "code": "stage_conflict",
                           "message": "环节 %s 当前状态为「%s」/退回 %d，与事件前状态不一致；停止落账，请人工核对。"
                                      % (stage_id, cur_status, cur_round),
                           "requestId": request_id, "stageId": stage_id, "verdict": verdict,
                           "retryable": False, "conflict": True})
            return 2
        record = {
            "requestId": request_id, "指纹": fingerprint, "环节": stage_id, "裁决": verdict,
            "证前": {"状态": str(before.get("状态") or ""), "退回次数": before_round},
            "决策": payload.get("decision") if isinstance(payload.get("decision"), dict) else {},
            "操作者": by, "at": now(),
            "计划": None,
            "步骤": dict((name, False) for name in ACCEPT_PLAN_STEPS),
            "状态": "pending", "错误": None, "结果": None,
        }
        _accept_new_plan(payload, record)
        records.append(record)
        write_json(P_RESERVATION, data, want_backup(args))

    steps = record["步骤"]

    def save_record():
        write_json(P_RESERVATION, data, want_backup(args))

    def fail(code, message, retryable=True, landed=None):
        record["状态"] = "partial"
        record["错误"] = message
        save_record()
        done = [name for name in ACCEPT_PLAN_STEPS if steps.get(name) is True]
        pending = [name for name in ACCEPT_PLAN_STEPS if steps.get(name) is not True]
        if landed is None:
            landed = any(steps.get(name) is True for name in ("状态已写", "决策已写", "挂账已写", "要求已写"))
        _accept_print({"ok": False, "code": code, "message": message, "requestId": request_id,
                       "stageId": stage_id, "verdict": verdict, "done": done, "pending": pending,
                       "retryable": retryable, "landed": landed, "steps": steps})
        return 2

    # ① 状态迁移（pass/conditional 连同新增/核销待处理同笔；reject 只走 reject 计数）
    if not steps["状态已写"]:
        ledger = load_ledger()
        stage = find_stage(ledger, stage_id)
        cur_status = str(stage.get("状态") or "") if stage else ""
        cur_round = int(stage.get("退回次数") or 0) if stage else 0
        if stage is not None and cur_status == want and cur_round == want_round:
            if verdict != "reject":
                problem = _accept_verify_debts(record)
                if problem is not None:
                    return fail(problem[0], problem[1], retryable=True)
                steps["挂账已写"] = True
            steps["状态已写"] = True
            save_record()
        else:
            if stage is None:
                return fail("stage_missing", "环节 %s 不存在" % stage_id, retryable=False)
            if cur_status != str(record["证前"].get("状态") or "") or cur_round != before_round:
                return fail("stage_conflict",
                            "环节 %s 当前状态为「%s」/退回 %d，与事件前状态不一致；停止续跑，请人工核对。"
                            % (stage_id, cur_status, cur_round), retryable=False)
            if verdict == "reject":
                ns = argparse.Namespace(id=stage_id, by=by, no_backup=False)
                rc, text = _accept_capture(cmd_reject, ns)
            else:
                debt_adds = []
                for entry in record["计划"].get("新增挂账") or []:
                    raw_entry = {"编号": entry["id"], "类型": entry.get("类型"), "标题": entry.get("标题"),
                                 "影响": entry.get("影响"), "下一步": entry.get("下一步")}
                    if "细节" in entry:
                        raw_entry["细节"] = entry["细节"]
                    debt_adds.append(raw_entry)
                ns = argparse.Namespace(
                    id=stage_id, to=verdict, by=by, no_backup=False,
                    新增待处理=json.dumps(debt_adds, ensure_ascii=False) if debt_adds else None,
                    清偿待处理=json.dumps(record["计划"].get("清偿") or [], ensure_ascii=False)
                    if record["计划"].get("清偿") else None,
                )
                rc, text = _accept_capture(cmd_set_state, ns)
            after = find_stage(load_ledger(), stage_id)
            ok_now = rc == 0 and after is not None \
                and str(after.get("状态") or "") == want \
                and int(after.get("退回次数") or 0) == want_round
            if not ok_now:
                message = text or "写后回读不一致"
                return fail("stage_failed",
                            "写环节状态失败：%s；账本未确认本次验收，同一 requestId 可续跑。" % message,
                            retryable=True)
            if verdict == "reject":
                steps["状态已写"] = True
                save_record()
            else:
                problem = _accept_verify_debts(record)
                if problem is not None:
                    steps["状态已写"] = True
                    save_record()
                    return fail(problem[0], problem[1], retryable=True)
                steps["状态已写"] = True
                steps["挂账已写"] = True
                save_record()

    # ② 决策 D（编号来自预留计划，回读已有就跳过）
    if not steps["决策已写"]:
        decision_id = record["计划"]["决策"]
        summary = record.get("决策") if isinstance(record.get("决策"), dict) else {}
        hit = None
        for item in load_decision():
            if isinstance(item, dict) and str(item.get("id") or "") == decision_id:
                hit = item
                break
        if hit is None:
            ns = argparse.Namespace(结论=str(summary.get("结论") or ""), 影响面=str(summary.get("影响面") or ""),
                                    日期=str(summary.get("日期") or ""), 放弃计划=None,
                                    预留编号=decision_id, by=by, no_backup=False)
            rc, text = _accept_capture(cmd_add_decision, ns)
            for item in load_decision():
                if isinstance(item, dict) and str(item.get("id") or "") == decision_id:
                    hit = item
                    break
            if rc != 0 or hit is None \
                    or str(hit.get("结论") or "") != str(summary.get("结论") or ""):
                return fail("decision_failed",
                            "写决策失败：%s；同一 requestId 可续跑。"
                            % (text or ("写后回读找不到 " + decision_id)), retryable=True)
        steps["决策已写"] = True
        save_record()

    # ③ 挂账：pass/conditional 已在 ① 随状态同笔提交；reject 的单独核销在这里逐条补
    if not steps["挂账已写"]:
        for item in record["计划"].get("清偿") or []:
            cid = str(item.get("编号") or "")
            reason = str(item.get("原因") or "")
            result = str(item.get("结果") or "")
            hit = None
            for entry in load_debt():
                if isinstance(entry, dict) and str(entry.get("编号") or "") == cid:
                    hit = entry
                    break
            if hit is not None and hit.get("状态") == "已清":
                if str(hit.get("清偿原因") or "") == reason and str(hit.get("清偿结果") or "") == result:
                    continue
                return fail("debt_clear_failed",
                            "核销 %s 已是已清状态，但清偿原因/清偿结果与本次计划不一致；请人工核对。" % cid,
                            retryable=False)
            ns = argparse.Namespace(编号=cid, 原因=reason, 结果=result, by=by, no_backup=False)
            rc, text = _accept_capture(cmd_clear_debt, ns)
            after = None
            for entry in load_debt():
                if isinstance(entry, dict) and str(entry.get("编号") or "") == cid:
                    after = entry
                    break
            if rc != 0 or after is None or after.get("状态") != "已清" \
                    or str(after.get("清偿原因") or "") != reason \
                    or str(after.get("清偿结果") or "") != result:
                return fail("debt_clear_failed",
                            "核销 %s 失败：%s；同一 requestId 可续跑（已清的不会重复清）。"
                            % (cid, text or "写后回读状态不是已清"), retryable=True)
        steps["挂账已写"] = True
        save_record()

    # ④ 要求变更（新增/编辑/状态机），按计划顺序；已生效的跳过
    if not steps["要求已写"]:
        for op in record["计划"].get("要求") or []:
            planned = str(op.get("plannedId") or "").strip()
            if _accept_requirement_satisfied(op, planned):
                continue
            handler, ns = _accept_requirement_args(op, planned, by)
            rc, text = _accept_capture(handler, ns)
            if rc != 0 or not _accept_requirement_satisfied(op, planned):
                return fail("requirement_failed",
                            "要求变更失败（%s%s）：%s；同一 requestId 可续跑，已生效的不重复写。"
                            % (op.get("action"), (" " + str(op.get("id"))) if op.get("id") else "",
                               text or "写后回读不一致"), retryable=True)
        steps["要求已写"] = True
        save_record()

    # ⑤ 验收凭据（pass/conditional 自动登记 验收判定/回执/发单；reject 不登记）
    if not steps["凭据已写"]:
        if verdict in ("pass", "conditional"):
            decision_id = record["计划"]["决策"]
            wanted = "决策:%s" % decision_id
            stage = find_stage(load_ledger(), stage_id)
            if not (stage is not None and stage.get("验收判定") == wanted
                    and str(stage.get("状态") or "") == want):
                ns = argparse.Namespace(id=stage_id, by=by, no_backup=False, 验收判定=wanted)
                receipt = str(payload.get("receipt") or "").strip()
                if receipt != "":
                    ns.回执 = receipt
                order = str(payload.get("order") or "").strip()
                if order != "":
                    ns.发单 = order
                rc, text = _accept_capture(cmd_set_evidence, ns)
                stage = find_stage(load_ledger(), stage_id)
                if rc != 0 or stage is None or stage.get("验收判定") != wanted:
                    return fail("evidence_failed",
                                "登记验收凭据失败：%s；账本状态已落，同一 requestId 可续跑。"
                                % (text or "写后回读不一致"), retryable=True)
        steps["凭据已写"] = True
        save_record()

    result = {
        "ok": True, "requestId": request_id, "stageId": stage_id, "verdict": verdict,
        "stageStatus": want, "round": want_round, "plan": record["计划"], "steps": steps,
        "changes": {
            "decisions": [record["计划"]["决策"]],
            "debtsCleared": [item.get("编号") for item in record["计划"].get("清偿") or []],
            "debtsAdded": [entry.get("id") for entry in record["计划"].get("新增挂账") or []],
            "requirements": [{"action": op.get("action"), "id": op.get("plannedId")}
                             for op in record["计划"].get("要求") or []],
        },
    }
    record["状态"] = "done"
    record["错误"] = None
    record["结果"] = dict(result)
    save_record()
    _accept_print(dict(result, replayed=False))
    return 0


HANDLERS = {
    "show": cmd_show,
    "set-state": cmd_set_state,
    "reject": cmd_reject,
    "set-orchestrator": cmd_set_orchestrator,
    "add-part": cmd_add_part,
    "add-stage": cmd_add_stage,
    "touch": cmd_touch,
    "set-window": cmd_set_window,
    "attach": cmd_attach,
    "reserve-stage": cmd_reserve_stage,
    "stage-status": cmd_stage_status,
    "stage-step": cmd_stage_step,
    "add-debt": cmd_add_debt,
    "clear-debt": cmd_clear_debt,
    "rewrite-debt": cmd_rewrite_debt,
    "add-decision": cmd_add_decision,
    "plan-add": cmd_plan_add,
    "plan-remove": cmd_plan_remove,
    "fill-decision-dates": cmd_fill_decision_dates,
    "reset-rounds": cmd_reset_rounds,
    "set-order": cmd_set_order,
    "set-evidence": cmd_set_evidence,
    "set-adapter": cmd_set_adapter,
    "show-adapter": cmd_show_adapter,
    "backfill-dirs": cmd_backfill_dirs,
    "backfill-events": cmd_backfill_events,
    "backfill-stage-scope": cmd_backfill_stage_scope,
    "init-project": cmd_init_project,
    "add-requirement": cmd_add_requirement,
    "set-requirement": cmd_set_requirement,
    "save-requirement": cmd_save_requirement,
    "restore-requirement": cmd_restore_requirement,
    "goal-event": cmd_goal_event,
    "retry-event": cmd_retry_event,
    "accept-commit": cmd_accept_commit,
    "link-stages": cmd_link_stages,
    "classify-requirement": cmd_classify_requirement,
    "list-requirements": cmd_list_requirements,
    "list": cmd_list_requirements,
    "checkpoint": cmd_checkpoint,
    "refresh-derived": cmd_refresh_derived,
    "readiness": cmd_readiness,
}


def main(argv):
    p = build_parser()
    args = p.parse_args(argv)
    if not args.cmd:
        return refuse("拒绝：缺子命令。可用：%s" % " ".join(HANDLERS.keys()))
    want_json = bool(getattr(args, "json", False)) and args.cmd not in (
        "show", "list-requirements", "list", "show-adapter", "stage-status",
        "refresh-derived", "readiness")
    capture = io.StringIO() if want_json else None
    rc = 0
    try:
        context = contextlib.redirect_stdout(capture) if capture is not None else contextlib.nullcontext()
        with context:
            rc = run_command(args)
    except LedgerError as e:
        sys.stderr.write("错误：%s\n" % one_line(e))
        rc = 4
    except Exception as e:
        # 兜底（P107）：结构坏的账本会抛 AttributeError / KeyError / TypeError，
        # 一律转成一行错误、退出码 4，不吐 traceback。KeyboardInterrupt 与 SystemExit
        # 不在 Exception 里，照常往上抛：被打断就是被打断，不改写成退出码 4。
        sys.stderr.write("错误：%s\n" % (one_line(e) or type(e).__name__))
        rc = 4
    if want_json:
        text = capture.getvalue().strip()
        if rc == 0:
            ids = []
            # P225：只有本次调用带计划参数（或 set-state --to pass 可能完成计划）时 ids 才收 N#；
            # 旧调用仍用原正则，输出逐字不变。
            plan_aware = bool(getattr(args, "计划步骤", None) or getattr(args, "计划", None)
                              or getattr(args, "放弃计划", None)
                              or args.cmd in ("plan-add", "plan-remove")
                              or (args.cmd == "set-state" and getattr(args, "to", None) == "pass"))
            id_pattern = (r"(?<![A-Za-z0-9])([PGDR]\d{1,4}|N[1-9][0-9]*)(?![0-9])"
                          if plan_aware else r"(?<![A-Za-z0-9])([PGDR]\d{1,4})(?![0-9])")
            for match in re.finditer(id_pattern, text):
                if match.group(1) not in ids:
                    ids.append(match.group(1))
            print(json.dumps({"ok": True, "command": args.cmd, "ids": ids, "summary": text},
                             ensure_ascii=False))
        else:
            print(json.dumps({"ok": False, "command": args.cmd, "code": rc,
                              "error": text or "命令失败，详见 stderr"}, ensure_ascii=False))
    return rc


def run_command(args):
    """执行一条已解析的子命令（main 的锁与 JSON 包装共用）。"""
    global _DEFER_DERIVED
    reset_derived_transaction()
    cmd = args.cmd
    if cmd in ("show", "list-requirements", "list", "show-adapter", "stage-status"):
        return HANDLERS[cmd](args)
    if cmd == "checkpoint":
        # P164：只读账本 + 只追加检查点文件；不取账本锁、不建锁文件、不备份、不记流水
        return HANDLERS[cmd](args)
    if cmd == "init-project":
        # 目标账本还没建，锁不了本目录的账本锁；它自己按目标账本目录取锁
        return HANDLERS[cmd](args)
    if cmd == "readiness":
        # 目标账本目录可能还不存在；就绪命令自己按目标账本目录取锁，输出结构化 JSON
        return HANDLERS[cmd](args)
    if cmd == "refresh-derived" and bool(getattr(args, "check", False)):
        # P291：--check 只读报告，不建锁文件（不写任何文件）
        return HANDLERS[cmd](args)
    _DEFER_DERIVED = bool(getattr(args, "defer_derived", False))
    if cmd == "attach" and bool(getattr(args, "no_brief", False)):
        _SUPPRESS_JOBS.add("简报")
    with FileLock():
        rc = HANDLERS[cmd](args)
        if rc != 0 or cmd == "refresh-derived":
            return rc
        # P291：handler 成功后、锁内统一刷新一次；派生失败只告警、不改业务写入与退出码。
        try:
            result = ensure_derived(reason=cmd)
        except Exception as e:
            try:
                sys.stderr.write("警告：派生刷新失败：%s\n" % one_line(e))
            except Exception:
                pass
            return rc
        if not result.get("ok"):
            pending = "、".join(result.get("pending") or []) or "派生文件"
            try:
                sys.stderr.write("警告：派生文件待刷新：%s\n" % pending)
            except Exception:
                pass
        return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
