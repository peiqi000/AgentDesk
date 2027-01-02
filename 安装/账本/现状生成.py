#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""交接包 v2：一次读账本，生成完整留档的五块 交接包.md 和开工用的窄版 接班卡.md。

接班卡与详版共用同一批已读入的 账本/挂账/决策/要求/目标树/检查点数据，是确定性的 Markdown；
整份文本（含标题、说明、截断标记）硬上限 4,000 字符，超限时先截短低优先级文字并显式标记。
详版五块与可选 Git 状态保持原有行为，--out 只重定向详版，--card-out 只重定向接班卡。

用法：
  python 交接包生成.py [--registry <登记表>] [--root <工程根>] [--out <详版>] [--card-out <接班卡>]

默认按登记表里的「默认」工程生成，写到 <工程根>\\账本\\交接包.md 与 接班卡.md，并把两行路径打到 stdout。

五块（缺一块都不算完成）：
  一、做到哪        当前批次、在跑 / 待验收 / 有条件放行的环节、未清待处理归属、进行中目标与验收口径、
                    这些活跃环节的最新检查点
                    （P165：检查点来自同目录 进度检查点.jsonl——P164 的 记账.py checkpoint 只追加写；
                     每个活跃环节只认 id 相同、round=退回次数、window=当前员工窗口 的最后一行的
                     要点摘要/下一步/卡点；读不到不挡出包，块一写一行「检查点：读不到（原因）」）
  二、欠着什么      未清待处理按「卡什么」分四堆（要重启验 / 要样本或真机 / 要你拍板 / 其余）：
                    每堆一行堆名 + 笔数、最多 3 条一句人话（≤40 字，带编号）、再一行该堆全部编号
  三、最近定了什么  要求.json 的全量要求（按强度 必须→应当→可以、同强度按 R 编号）
                    在前，最近 10 条口径（D 条，新在前）在后
  四、员工窗现状    登记过员工窗口的环节：编号 + 名称 + 窗口 id + 状态
  五、规则与账本在哪 项目根、规则文件、账本三件套的绝对路径，外加一句「读到这里就够开工了」
    规则行按 ① <工程根>\\AGENTS.md ② <工程根>\\总控\\契约\\规则-总控与员工.md 的顺序取，
    两个都没有就写「工程根还没有规则文件」。只按相对工程根的固定位置找，不认项目名、不认历史成品。

可选 Git 状态（P184 G-3）：只消费 lib/git/summary.js 的只读摘要；关闭、无记录、坏记录、仓库缺失或
Git 不可用时整段不出现，原五块逐字不变。追加段任何异常都只省略本段，不影响退出码。只读探测不写仓库、
不写索引、不改配置；本脚本只写输出那一个文件。

确定性：只读三份账本 JSON，外加同目录可选的要求表 要求.json、只追加的检查点 进度检查点.jsonl
（缺失/空 = 可读空表；坏行跳过；全坏或读不了 = 读不到，只写一行原因不抛错）；拼文字不调模型、
不联网、不读时钟，所以同一份账本跑两次逐字节相同。

员工窗「已收工」与开工信号只读 `<DSH_HOME>\\logs\\收工事件.jsonl` 与 `开工事件.jsonl`
（与看板同源；DSH_HOME 运行期现算，`--idle-event-file` / `--running-event-file` 可显式覆盖，
开工文件缺省与收工文件同目录）；缺失、坏行、只读尾部 256KB 与看板同一容错口径，绝不改写日志。
只写两个输出文件（默认 <账本目录>\\交接包.md、接班卡.md），账本数据一个字节都不写。
详版生成失败只往 stderr 打一行「错误：…」，退出码 1，不打 traceback；详版已写、接班卡失败时
stdout 仍保留详版成功行并另打「接班卡失败：…」，退出码 1，调用方可用已写好的详版降级。

本脚本与 简报生成.py 同级；记账.py 的 init-project 会把它一并复制到新工程的 账本\\ 里，
新工程第一次交接就能生成交接包，不用等人手补。
"""

import argparse
from datetime import datetime, timezone
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

BASE = os.path.dirname(os.path.abspath(__file__))

# 登记表默认位置按 DSH_HOME 现算，不写死机器路径；自检可用 --registry 或环境变量指到副本。
REGISTRY_ENV = "DSH_PROJECT_REGISTRY"

# 账本.环节.状态 里算「在跑」的两个（与 简报生成.py 同一口径）。
RUNNING = ("已发", "进行中")

# 第三块最多列几条口径。
RECENT_DECISIONS = 10

# 第三块的要求清单：与 记账.py / 注入段同一口径（强度由强到弱）。
REQUIREMENTS_FILE = "要求.json"
REQ_STRENGTHS = ("必须", "应当", "可以")
REQ_OPTIONAL_FIELDS = ("代价", "用在哪", "不适用", "范围", "到期")

# 第二、三块每条人话的上限（字）。
HUMAN_LIMIT = 60

# P190：接班卡默认文件名、整份字符硬上限与低优先级文本的取样条数。
CARD_FILE = "接班卡.md"
CARD_LIMIT = 4000
CARD_RECENT_DECISIONS = 3
CARD_RECENT_REQUIREMENTS = 3
CARD_RECENT_WINDOWS = 3

ELLIPSIS = "…"

# 第二块按「卡什么」分四堆（P154）：按 内容 里的关键词机械判定，从上到下命中即止。
# 规则写死在这张表里，不调模型、不联网、不读别的工程；单测按这四条断言。
# 堆序固定：表里三堆 + 兜底「其余」。
DEBT_PILES = (
    ("要重启验", ("重启", "刷新", "重开", "宿主重启")),
    ("要样本或真机", ("样本", "真机", "出纸", "WPS", "稿件")),
    ("要你拍板", ("拍板", "你定", "用户确认")),
)
REST_PILE = "其余"

# 每堆最多列几条带一句话的样本。
PILE_SAMPLES = 3

# 样本里 内容 的截断长度（字）。
PILE_BRIEF = 40

# 第五块的规则行：① 工程根 AGENTS.md（宿主自动加载）② 工程根 总控\契约\规则-总控与员工.md ③ 都没有。
# 只拼相对工程根的固定子路径，脚本里不出现任何项目专属目录。
HOST_RULES = ("AGENTS.md",)
CONTRACT_RULES = ("总控", "契约", "规则-总控与员工.md")

# 两个都找不到时，第五块规则行就是这一句（原话，不给路径）。
NO_RULES = "工程根还没有规则文件（在这个目录点一次指挥开关接管会生成）"

# P165：进度检查点与账本同目录，只追加写；可选文件，缺失/空算可读空表，读不了或全坏不挡出包。
CHECKPOINT_FILE = "进度检查点.jsonl"

# P36：员工窗收工 / 开工事件日志（与看板同源）：<DSH_HOME>\logs\收工事件.jsonl、开工事件.jsonl。
# 只读；DSH_HOME 运行期现算；显式 --idle-event-file / --running-event-file 可覆盖（开工缺省同目录）。
IDLE_EVENT_FILE = "收工事件.jsonl"
RUNNING_EVENT_FILE = "开工事件.jsonl"
EVENT_TAIL_BYTES = 256 * 1024

# P184 G-3：Git 状态只来自 lib/git/summary.js 的只读摘要；缺失或失败时整段静默。
GIT_RECORD_FILE = "Git记录.json"
GIT_SUMMARY_ENV = "DSH_GIT_SUMMARY_JS"
GIT_NODE_ENV = "DSH_NODE"
GIT_SUMMARY_TIMEOUT = 10


BLOCK_TITLES = (
    "一、做到哪",
    "二、欠着什么",
    "三、最近定了什么",
    "四、员工窗现状",
    "五、规则与账本在哪",
)


class PackageError(Exception):
    """一行能看懂的生成错误；main 统一捕获后打印，退出码 1。"""


def env_home():
    """宿主数据目录：读 DSH_HOME，取不到回落 ~/.dsh-new。"""
    configured = os.environ.get("DSH_HOME")
    if configured:
        return configured
    return os.path.join(os.path.expanduser("~"), ".dsh-new")


DEFAULT_REGISTRY = os.path.join(env_home(), "storages", "指挥项目.json")


# ---------- 文本小工具 ----------

def one_line(value, limit=None):
    """折成一行：所有空白压成一个空格、去首尾；limit 给了就截断（不加省略号）。"""
    text = "" if value is None else str(value)
    text = " ".join(text.split())
    if limit is not None and len(text) > limit:
        text = text[:limit]
    return text


# ---------- P36：员工窗收工 / 开工事件（只读，与看板同源） ----------

def default_idle_event_file():
    """收工事件缺省落点：<DSH_HOME>\\logs\\收工事件.jsonl（与派活/看板同一个名字）。"""
    return os.path.join(env_home(), "logs", IDLE_EVENT_FILE)


def resolve_event_files(idle_override="", running_override=""):
    """解析收工 / 开工事件文件：显式覆盖优先，缺省按 DSH_HOME 现算，开工缺省与收工同目录。"""
    idle = one_line(idle_override)
    running = one_line(running_override)
    idle_file = idle if idle != "" else default_idle_event_file()
    if running != "":
        running_file = running
    else:
        running_file = os.path.join(os.path.dirname(idle_file), RUNNING_EVENT_FILE)
    return os.path.normpath(idle_file), os.path.normpath(running_file)


def _os_reason(error):
    """系统错误的一行短原因；不带路径。"""
    detail = getattr(error, "strerror", None) or getattr(error, "winerror", None) or type(error).__name__
    return one_line(detail, 120)


def read_event_log(path, name):
    """只读一份事件日志 → 与看板 recentIdleMap 相同的容错口径，绝不抛错、不改写文件。

    - 缺失 → read=missing、items=[]；读不了 → read=broken、items=[]；原因不带本机绝对路径；
    - 只读尾部 EVENT_TAIL_BYTES 字节，从中间切开的半行丢掉（与看板 readTailText 一致）；
    - 坏行（不是 JSON / 不是对象 / 没有 at）跳过并计数，其余照常返回；同一文件同一字节内容
      读出同样的 items，时间窗与「取最后一次」由消费方按看板口径判定。
    """
    state = {"read": "missing", "ok": False, "reason": "%s 不存在" % name, "items": [], "badLines": 0}
    if not os.path.exists(path):
        return state
    if os.path.isdir(path):
        state.update({"read": "broken", "reason": "%s 不是常规文件" % name})
        return state
    try:
        size = int(os.stat(path).st_size)
    except OSError as error:
        state.update({"read": "broken", "reason": "%s 读不了（%s）" % (name, _os_reason(error))})
        return state
    text = ""
    if size > 0:
        start = size - EVENT_TAIL_BYTES if size > EVENT_TAIL_BYTES else 0
        try:
            with io.open(path, "rb") as handle:
                if start:
                    handle.seek(start)
                raw = handle.read()
        except OSError as error:
            state.update({"read": "broken", "reason": "%s 读不了（%s）" % (name, _os_reason(error))})
            return state
        text = raw.decode("utf-8", errors="replace")
        if start > 0:
            cut = text.find("\n")
            text = "" if cut == -1 else text[cut + 1:]
    items = []
    bad = 0
    for line in text.split("\n"):
        entry = line.strip()
        if entry == "":
            continue
        try:
            value = json.loads(entry)
        except ValueError:
            bad += 1
            continue
        if not isinstance(value, dict) or one_line(value.get("at")) == "":
            bad += 1
            continue
        items.append(value)
    return {"read": "ok", "ok": True, "reason": "", "items": items, "badLines": bad}


def batch_text(batch):
    """内部批次号换成人话：B1 → 第 1 批；纯数字 2 或已写成「第3批」的也照「第 N 批」。没批次就空串。

    与 简报生成.py 的 batch_text 同口径；这里复制一份，避免交接包依赖简报脚本。
    """
    raw = "" if batch is None else str(batch).strip()
    if raw == "":
        return ""
    hit = re.match(r"^[Bb]\s*(\d+)$", raw)
    if hit is not None:
        number = hit.group(1)
    else:
        number = re.sub(r"^第\s*", "", raw)
        number = re.sub(r"\s*批$", "", number).strip()
    return "" if number == "" else "第 %s 批" % number


def human(value, limit=HUMAN_LIMIT):
    """一句人话：原文不超过 limit 就原样；超了先截到第一个句号/分号，再不行就硬截，末尾加「…」。

    只截不改写，原文一个字都不编。
    """
    text = one_line(value)
    if len(text) <= limit:
        return text
    cut = -1
    for mark in ("。", "；"):
        at = text.find(mark)
        if at != -1 and (cut == -1 or at < cut):
            cut = at
    if cut != -1:
        text = text[:cut]
    if len(text) >= limit:
        text = text[:limit - 1]
    return text + ELLIPSIS


def same_path(left, right):
    """两个路径是否指向同一个位置（大小写与末尾分隔符不敏感）。"""
    if not isinstance(left, str) or not isinstance(right, str):
        return False
    a = os.path.normcase(os.path.normpath(left.strip()))
    b = os.path.normcase(os.path.normpath(right.strip()))
    return a == b and a != ""


def read_json(path, what):
    """读一份 JSON；缺文件、坏 JSON、读不了都折成一行人话错误。"""
    if not os.path.exists(path):
        raise PackageError("%s 不存在：%s" % (what, path))
    try:
        with io.open(path, "r", encoding="utf-8-sig") as handle:
            return json.load(handle)
    except ValueError as error:
        raise PackageError("%s 不是合法 JSON：%s（%s）" % (what, path, one_line(error, 200)))
    except OSError as error:
        raise PackageError("%s 读不了：%s（%s）" % (what, path, one_line(error, 200)))


def read_requirements(ledger_dir):
    """读同目录 要求.json；缺失、坏 JSON、顶层不是数组、单条不是对象都折成空表，绝不抛。

    要求是交接包里「有就列、没有就写一行暂无」的可选数据源，不能因为它
    缺失或写坏而挡住宿主生成整份交接包（旧五块照常出）。
    """
    path = os.path.join(ledger_dir, REQUIREMENTS_FILE)
    if not os.path.isfile(path):
        return []
    try:
        with io.open(path, "r", encoding="utf-8-sig") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict)]


def strength_rank(value):
    """强度序号：必须 0、应当 1、可以 2；表外值排最后，不改三档相对顺序。"""
    text = one_line(value)
    return REQ_STRENGTHS.index(text) if text in REQ_STRENGTHS else len(REQ_STRENGTHS)


_UNSET = object()


def read_goal_tree(ledger_dir):
    """读同目录 目标树.json；缺失、坏 JSON、结构不对都返回 None，不抛。

    详版与接班卡在 main 里各调用一次读取，再把同一个结果传给两边，避免同一次生成读到两份。
    """
    path = os.path.join(ledger_dir, "目标树.json")
    if not os.path.isfile(path):
        return None
    try:
        with io.open(path, "r", encoding="utf-8-sig") as handle:
            tree = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return None
    return tree


def confirmed_goals(tree):
    """按 P186 原口径整理 confirmed 目标，并给出从根可达的 G 编号顺序。

    返回 (goals, ordered)：goals 保留文件顺序；ordered 是根可达、父子编号后的目标列表。
    目标完成状态只取已记录的目标事件；这里只做只读投影，不推断完成。
    """
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return [], []
    goals = []
    seen = set()
    for index, goal in enumerate(tree["goals"]):
        if not isinstance(goal, dict):
            continue
        gid = one_line(goal.get("id"))
        if gid == "" or gid in seen or one_line(goal.get("source")) != "confirmed":
            continue
        if one_line(goal.get("status")) not in ("active", "achieved", "abandoned", "adjusted"):
            continue
        if one_line(goal.get("title")) == "":
            continue
        seen.add(gid)
        parent = one_line(goal.get("parentId")) or None
        goals.append({"id": gid, "parent": parent, "title": one_line(goal.get("title")),
                      "status": one_line(goal.get("status")), "raw": goal, "index": index})
    # 父不存在或成环的节点不参与编号（与只读看板同一降级口径：只保留从根可达的树）。
    roots = [g for g in goals if g["parent"] is None]
    children = {}
    for g in goals:
        children.setdefault(g["parent"], []).append(g)
    for kids in children.values():
        kids.sort(key=lambda g: (one_line(g["raw"].get("createdAt")), g["index"]))
    ordered = []

    def walk(goal, prefix):
        goal["number"] = prefix
        ordered.append(goal)
        for pos, kid in enumerate(children.get(goal["id"], []), 1):
            walk(kid, "%s.%d" % (prefix, pos))

    for pos, root in enumerate(roots, 1):
        walk(root, "G%d" % pos)
    return goals, ordered


def goal_progress_lines(ledger_dir, stages, goals=_UNSET):
    """P186：从同目录 目标树.json 正式记录 + 账本环节只读投影生效目标进度。

    没有目标树、坏文件或没有进行中目标时返回空列表。
    goals 不传时现读；main 传入已读的同一份 tree 给详版和接班卡共用。
    目标完成状态只取已记录的目标事件；这里只列进度，不推断完成。
    """
    tree = read_goal_tree(ledger_dir) if goals is _UNSET else goals
    _all_goals, ordered = confirmed_goals(tree)
    active = [g for g in ordered if g["status"] == "active"]
    if not active:
        return []
    stage_by_id = {}
    for stage in stages:
        if isinstance(stage, dict) and one_line(stage.get("id")) != "":
            stage_by_id[one_line(stage.get("id"))] = stage
    lines = ["- 目标投影（只读，来自正式目标记录与账本）："]
    for goal in active:
        raw = goal["raw"]
        ids = [one_line(x) for x in raw.get("stageIds", []) if one_line(x)] if isinstance(raw.get("stageIds"), list) else []
        linked = [stage_by_id[sid] for sid in ids if sid in stage_by_id]
        passed = sum(1 for s in linked if one_line(s.get("状态")) == "pass")
        running = sum(1 for s in linked if one_line(s.get("状态")) in ("已发", "进行中"))
        waiting = sum(1 for s in linked if one_line(s.get("状态")) == "待验收")
        returned = sum(1 for s in linked if isinstance(s.get("退回次数"), (int, float)) and s.get("退回次数") > 0)
        acceptance = one_line(raw.get("验收口径")) or "未写"
        lines.append("  - %s %s（进行中；验收口径：%s）；直接环节 %d：通过 %d、在跑 %d、待验收 %d、有退回 %d"
                     % (goal["number"], goal["title"], acceptance, len(linked), passed, running, waiting, returned))
    lines.append("  - 进度到顶或任务全通过只表示出现可验收信号，不自动达成；完成以目标事件记录为准。")
    return lines


def requirement_number(value):
    """R# 的数字部分；不合 R# 形状的排最后。"""
    hit = re.match(r"^R(\d+)$", one_line(value), re.IGNORECASE)
    return int(hit.group(1)) if hit is not None else float("inf")


def requirement_lines(requirements):
    """第三块的要求清单：全量、一条一行，排序与注入段一致。

    行格式 `- R#（状态｜强度）正文`，非空的代价/用在哪等跟在后面；
    正文与字段都只压空白，不截断、不改写。空表写一行「（暂无要求）」。
    """
    items = sorted(
        requirements,
        key=lambda item: (strength_rank(item.get("强度")),
                          requirement_number(item.get("id")),
                          one_line(item.get("id"))),
    )
    if not items:
        return ["- （暂无要求）"]
    lines = []
    for item in items:
        rid = one_line(item.get("id")) or "无编号"
        state = one_line(item.get("状态")) or "状态没写"
        strength = one_line(item.get("强度")) or "强度没写"
        line = "- %s（%s｜%s）%s" % (rid, state, strength, one_line(item.get("要求")))
        for name in REQ_OPTIONAL_FIELDS:
            value = one_line(item.get(name))
            if value != "":
                line += "｜%s：%s" % (name, value)
        # P186：三类适用范围与生命周期（旧条没有新字段时输出与旧版逐字一致）。
        scope = one_line(item.get("适用类型"))
        targets = [one_line(x) for x in (item.get("关联目标") or []) if one_line(x)] if isinstance(item.get("关联目标"), list) else []
        tasks = [one_line(x) for x in (item.get("关联环节") or []) if one_line(x)] if isinstance(item.get("关联环节"), list) else []
        if scope == "" and (targets or tasks):
            scope = "目标" if targets else "任务"
        if scope != "":
            scope_text = "全局"
            if scope == "目标":
                scope_text = "目标：" + "、".join(targets)
            elif scope == "任务":
                scope_text = "任务：" + "、".join(tasks)
            line += "｜适用：%s" % scope_text
        for name in ("停用来源", "停用原因", "停用触发事件", "停用时间", "停用操作者",
                     "恢复原因", "恢复时间", "恢复操作者", "恢复用户指示", "恢复出处"):
            value = one_line(item.get(name))
            if value != "":
                line += "｜%s：%s" % (name, value)
        lines.append(line)
    return lines


def write_text(path, text, prefix=".交接包-", what="交接包"):
    """原子写：同目录临时文件 + os.replace；UTF-8 无 BOM，换行一律 \\n。"""
    folder = os.path.dirname(path) or "."
    try:
        os.makedirs(folder, exist_ok=True)
    except OSError as error:
        raise PackageError("输出目录建不出来：%s（%s）" % (folder, one_line(error, 200)))
    try:
        handle, tmp = tempfile.mkstemp(prefix=prefix, suffix=".tmp", dir=folder)
    except OSError as error:
        raise PackageError("输出目录不可写：%s（%s）" % (folder, one_line(error, 200)))
    try:
        with io.open(handle, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
        os.replace(tmp, path)
    except OSError as error:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise PackageError("%s写不进去：%s（%s）" % (what, path, one_line(error, 200)))


# ---------- 找工程 ----------

def resolve_target(args):
    """定下：工程根、账本.json 的绝对路径、用的哪份登记表。"""
    explicit_registry = bool(args.registry) or bool(os.environ.get(REGISTRY_ENV))
    registry_path = os.path.normpath(
        args.registry or os.environ.get(REGISTRY_ENV) or DEFAULT_REGISTRY)

    registry = None
    if os.path.exists(registry_path):
        registry = read_json(registry_path, "登记表")
        if not isinstance(registry, dict) or not isinstance(registry.get("项目"), list):
            raise PackageError("登记表结构不对：顶层要是对象、「项目」要是数组（%s）" % registry_path)
    elif explicit_registry:
        raise PackageError("登记表不存在：%s" % registry_path)

    root = (args.root or "").strip()
    if root == "":
        if registry is None:
            raise PackageError("找不到登记表（%s），也没给 --root，不知道该给哪个工程生成交接包"
                               % registry_path)
        root = registry.get("默认")
        if not isinstance(root, str) or root.strip() == "":
            raise PackageError("登记表没写「默认」工程，请用 --root 指定（%s）" % registry_path)
        root = root.strip()
    root = os.path.normpath(root)

    ledger = None
    if registry is not None:
        for item in registry.get("项目") or []:
            if isinstance(item, dict) and same_path(item.get("根"), root):
                candidate = item.get("账本")
                if isinstance(candidate, str) and candidate.strip() != "":
                    ledger = os.path.normpath(candidate.strip())
                break
    if ledger is None:
        ledger = os.path.join(root, "账本", "账本.json")
    return {"root": root, "ledger": ledger, "registry": registry_path}


# ---------- 五块 ----------

def stage_label(stage, with_state=False):
    ident = one_line(stage.get("id")) or "无编号"
    name = one_line(stage.get("名称"))
    label = ident if name == "" else "%s %s" % (ident, name)
    if with_state:
        label = "%s · %s" % (label, one_line(stage.get("状态")) or "状态没写")
    return label


def join_stages(stages, with_state=False):
    return "、".join(stage_label(stage, with_state) for stage in stages)


def _confirmed_ordered_goals(goals):
    """已确认目标及 G 编号顺序；目标树缺失/坏文件返回空表。"""
    if not isinstance(goals, dict) or not isinstance(goals.get("goals"), list):
        return []
    _all, ordered = confirmed_goals(goals)
    return ordered


def active_goal_status_text(goals, title_cap=None, accept_cap=None, compact=False, max_goals=None):
    """进行中目标状态：无，或逐个列目标与验收口径（不推任何动作）。"""
    active = [goal for goal in _confirmed_ordered_goals(goals) if goal["status"] == "active"]
    if not active:
        return "无"
    if compact:
        return "进行中目标 %d 个（列表因超限已截短）" % len(active)
    shown = active if max_goals is None else active[:max(0, max_goals)]
    parts = []
    for goal in shown:
        raw = goal["raw"]
        title = goal["title"] if title_cap is None else clip_marked(goal["title"], title_cap)[0]
        acceptance = one_line(raw.get("验收口径")) or "未写"
        if accept_cap is not None:
            acceptance = clip_marked(acceptance, accept_cap)[0]
        parts.append("%s %s（验收口径：%s）" % (goal["number"], title, acceptance))
    text = "；".join(parts)
    if len(shown) < len(active):
        text += "；…等共 %d 个（已截短）" % len(active)
    return text


def open_debt_status_text(open_debt, goals, owner_cap=None, code_limit=None):
    """未清待处理状态：N 笔，逐组挂在所属目标下；旧条目与未命中目标的写未归属。"""
    if not open_debt:
        return "0 笔"
    labels = {}
    for goal in _confirmed_ordered_goals(goals):
        labels[goal["id"]] = "%s %s" % (goal["number"], goal["title"])
    order = []
    groups = {}
    for item in open_debt:
        target = one_line(item.get("关联目标"))
        key = target if target in labels else ""
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(item)
    parts = []
    for key in order:
        items = groups[key]
        if key == "":
            label = "未归属"
        else:
            label = labels[key]
            if owner_cap is not None:
                label = clip_marked(label, owner_cap)[0]
        codes = [one_line(item.get("编号")) or "无编号" for item in items]
        if code_limit is not None and len(codes) > code_limit:
            limit = max(0, code_limit)
            codes = codes[:limit] + ["…等 %d 笔" % len(codes)]
        parts.append("%s：%s" % (label, "、".join(codes)))
    return "%d 笔（%s）" % (len(open_debt), "；".join(parts))


def project_name(ledger, root):
    """工程名：账本.工程 优先，缺失时取工程根目录名；不写死任何工程名。"""
    name = ledger.get("工程")
    if isinstance(name, str) and name.strip() != "":
        return name.strip()
    return os.path.basename(root.rstrip("\\/")) or "工程"


def rules_line(root):
    """第五块的规则行正文：① <根>\\AGENTS.md ② <根>\\总控\\契约\\规则-总控与员工.md ③ 都没有。

    ①在就写它并注明宿主会自动加载；②在就写它；两个都没有就写 NO_RULES 那句原话。
    只看工程根下的固定位置，跟哪个工程、叫什么名字无关。
    """
    host_rules = os.path.join(root, *HOST_RULES)
    if os.path.isfile(host_rules):
        return "%s（宿主会自动加载这份，先看它）" % host_rules
    contract_rules = os.path.join(root, *CONTRACT_RULES)
    if os.path.isfile(contract_rules):
        return contract_rules
    return NO_RULES


def read_checkpoints(ledger_dir):
    """读同目录 进度检查点.jsonl（P165）；读态口径与看板一致，绝不因它缺失/坏了抛错。

    - 文件不存在或 0 行（老工程）→ {ok: True, rows: [], badLines: 0}，是可读空表；
    - 读不了（例如同名路径是目录）→ {ok: False, reason: 一行原因}；
    - 逐行解析，坏行（不是 JSON / 不是对象 / 是数组）跳过并计数；至少一行合法 → ok True 保留合法行；
    - 没有一行合法且坏行 > 0 → ok False，原因写明「没有一行能解析」，不当成「还没有检查点」。
    rows 保持文件顺序，每条是原样的 dict；字段怎么取由 latest_checkpoint / checkpoint_line 负责。
    """
    path = os.path.join(ledger_dir, CHECKPOINT_FILE)
    if not os.path.exists(path):
        return {"ok": True, "reason": "", "rows": [], "badLines": 0}
    try:
        with io.open(path, "r", encoding="utf-8-sig") as handle:
            text = handle.read()
    except (OSError, UnicodeError) as error:
        return {"ok": False, "reason": "读不了：%s（%s）" % (path, one_line(error, 200)),
                "rows": [], "badLines": 0}
    rows = []
    bad_lines = 0
    for line in re.split(r"\r?\n", text):
        raw = line.strip()
        if raw == "":
            continue
        try:
            item = json.loads(raw)
        except ValueError:
            bad_lines += 1
            continue
        if not isinstance(item, dict):
            bad_lines += 1
            continue
        rows.append(item)
    if not rows and bad_lines > 0:
        return {"ok": False, "reason": "%s 里没有一行能解析（%d 行坏行）" % (path, bad_lines),
                "rows": [], "badLines": bad_lines}
    return {"ok": True, "reason": "", "rows": rows, "badLines": bad_lines}


def _checkpoint_number(value):
    """尽量按 JS Number() 的口径把 round 归一成数；认不出返回 None（不相等，不匹配）。"""
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if value is None:
        return 0.0
    if isinstance(value, str):
        text = value.strip()
        if text == "":
            return 0.0
        try:
            return float(text)
        except ValueError:
            return None
    return None


def checkpoint_matches(row, stage):
    """P165：检查点是不是这个环节的本轮当前窗口的——id 相同、round 等于 退回次数、window 等于 员工窗口。"""
    if not isinstance(row, dict) or not isinstance(stage, dict):
        return False
    if "round" not in row or "id" not in row or "id" not in stage:
        return False
    if isinstance(row.get("id"), bool) != isinstance(stage.get("id"), bool):
        return False
    if row.get("id") != stage.get("id"):
        return False
    row_round = _checkpoint_number(row.get("round"))
    stage_round = _checkpoint_number(stage.get("退回次数", 0))
    if row_round is None or stage_round is None or row_round != stage_round:
        return False
    window = stage.get("员工窗口")
    window = window.strip() if isinstance(window, str) else ""
    row_window = row.get("window")
    return isinstance(row_window, str) and row_window == window


def latest_checkpoint(stage, rows):
    """取文件顺序里最后一条匹配的检查点行；旧 round、旧 window、别的环节都不认，没有返回 None。"""
    found = None
    for row in rows or []:
        if checkpoint_matches(row, stage):
            found = row
    return found


def checkpoint_line(stage, row):
    """块一的一条检查点行：`- 检查点 <id> <名称>：<at> · <summary>`，非空 next/blocker 缀在后面。"""
    line = "- 检查点 %s：%s · %s" % (
        stage_label(stage),
        one_line(row.get("at")),
        one_line(row.get("summary")),
    )
    nxt = one_line(row.get("next"))
    if nxt != "":
        line += "；下一步：%s" % nxt
    blocker = one_line(row.get("blocker"))
    if blocker != "":
        line += "；卡点：%s" % blocker
    return line


def checkpoint_state(ledger_dir, checkpoints):
    """render 的检查点来源：None 时现读同目录文件；显式给了列表/结果字典就按给的用（测试方便）。"""
    if checkpoints is None:
        return read_checkpoints(ledger_dir)
    if isinstance(checkpoints, dict):
        rows = [item for item in (checkpoints.get("rows") or []) if isinstance(item, dict)]
        return {
            "ok": checkpoints.get("ok", True) is True,
            "reason": one_line(checkpoints.get("reason")),
            "rows": rows,
            "badLines": int(checkpoints.get("badLines") or 0),
        }
    rows = [item for item in (checkpoints or []) if isinstance(item, dict)]
    return {"ok": True, "reason": "", "rows": rows, "badLines": 0}


def find_git_summary_script(root):
    """找唯一的只读摘要入口 lib/git/summary.js；不写死机器路径，找不到就静默无 Git 段。"""
    override = os.environ.get(GIT_SUMMARY_ENV)
    if override is not None and override.strip() != "":
        candidate = os.path.abspath(override.strip())
        return candidate if os.path.isfile(candidate) else None
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = []
    current = here
    for _ in range(8):
        candidates.append(os.path.join(current, "lib", "git", "summary.js"))
        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    candidates.append(os.path.join(os.path.abspath(root), "成品", "dsh-command-deck", "lib", "git", "summary.js"))
    candidates.append(os.path.join(env_home(), "plugins", "dsh-command-deck", "lib", "git", "summary.js"))
    for candidate in candidates:
        if os.path.isfile(candidate):
            return candidate
    return None


def git_node_executable():
    """Node 解释器：测试/部署可用 DSH_NODE 指定，否则从 PATH 找；找不到就静默无 Git 段。"""
    configured = os.environ.get(GIT_NODE_ENV)
    if configured is not None and configured.strip() != "":
        candidate = configured.strip()
        return candidate if os.path.isfile(candidate) else None
    return shutil.which("node")


def read_git_summary(target):
    """调用 lib/git/summary.js CLI 取只读摘要；不可用、超时、异常、坏输出一律返回 None。"""
    root = os.path.abspath(target["root"])
    record_file = os.path.abspath(os.path.join(os.path.dirname(target["ledger"]), GIT_RECORD_FILE))
    helper = find_git_summary_script(root)
    node = git_node_executable()
    if helper is None or node is None:
        return None
    env = dict(os.environ)
    env["GIT_OPTIONAL_LOCKS"] = "0"
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        completed = subprocess.run(
            [node, helper, "--root", root, "--record", record_file],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=GIT_SUMMARY_TIMEOUT,
            shell=False,
            env=env,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if completed.returncode != 0:
        return None
    try:
        text = completed.stdout.decode("utf-8", errors="replace").strip()
        summary = json.loads(text) if text != "" else None
    except (UnicodeError, ValueError, TypeError):
        return None
    if not isinstance(summary, dict) or summary.get("ok") is not True or summary.get("available") is not True:
        return None
    return summary


def git_status_lines(summary):
    """把统一只读摘要排成简短 Git 状态段；任何缺字段都只省略该项，不抛错。"""
    if not isinstance(summary, dict) or summary.get("ok") is not True or summary.get("available") is not True:
        return []
    repo_root = one_line(summary.get("repoRoot"), 500)
    repo_name = one_line(summary.get("repoName"), 160)
    if repo_name == "":
        repo_name = os.path.basename(repo_root.rstrip("\\/")) or "仓库"
    branch = one_line(summary.get("branch"), 200) or "未知"
    head = one_line(summary.get("headShort"), 64) or "未知"
    recent = []
    for item in summary.get("recent") or []:
        if not isinstance(item, dict):
            continue
        stage_id = one_line(item.get("stageId"), 80)
        short = one_line(item.get("short"), 16)
        if stage_id == "" or short == "":
            continue
        recent.append("%s %s" % (stage_id, short))
        if len(recent) >= 3:
            break
    pending = []
    for item in summary.get("pendingBaseline") or []:
        if not isinstance(item, dict):
            continue
        stage_id = one_line(item.get("stageId"), 80)
        if stage_id != "":
            pending.append(stage_id)
    dirty = summary.get("dirty")
    dirty_text = "干净" if dirty is False else ("有未提交改动" if dirty is True else "未知")
    repo_text = "%s（%s）" % (repo_name, repo_root) if repo_root != "" else repo_name
    return [
        "## Git 状态（只读）",
        "",
        "- 仓库：%s" % repo_text,
        "- 分支：%s" % branch,
        "- 当前 HEAD：%s" % head,
        "- 最近验收提交：%s" % ("；".join(recent) if recent else "无"),
        "- 有基线未验收：%s" % ("、".join(pending) if pending else "无"),
        "- 工作区：%s" % dirty_text,
    ]


def debt_pile_of(item):
    """一笔未清账落在哪一堆：按 DEBT_PILES 顺序找关键词，命中即止；都不中就是「其余」。"""
    text = one_line(item.get("内容")) or one_line(item.get("标题"))
    for name, words in DEBT_PILES:
        for word in words:
            if word in text:
                return name
    return REST_PILE


def debt_piles(open_debt):
    """把未清账分成四堆：[(堆名, [条目…]), …]，空堆也返回（打印时跳过）。

    堆序固定（DEBT_PILES 的顺序，最后是兜底「其余」），同堆内保持账本原顺序。
    """
    piles = [(name, []) for name, _ in DEBT_PILES]
    piles.append((REST_PILE, []))
    for item in open_debt:
        name = debt_pile_of(item)
        for pile_name, items in piles:
            if pile_name == name:
                items.append(item)
                break
    return piles


def debt_brief(value, limit=PILE_BRIEF):
    """样本里的一句话：原文不超过 limit 就原样，超了硬截到 limit 字再加「…」。"""
    text = one_line(value)
    if len(text) <= limit:
        return text
    return text[:limit] + ELLIPSIS


def debt_block(open_debt):
    """第二块的正文：每堆一行堆名 + 笔数、最多 3 条样本、再一行该堆全部编号。

    空堆不打印；编号用空格分隔写成一行，所以块高最多 1 + 4 × (1 + 3 + 1) = 21 行，
    与未清笔数无关。压的是版面，不是信息：全部编号一个不少。
    """
    lines = []
    for name, items in debt_piles(open_debt):
        if not items:
            continue
        codes = [one_line(item.get("编号")) or "无编号" for item in items]
        lines.append("- %s（%d 笔）" % (name, len(items)))
        for item, code in zip(items[:PILE_SAMPLES], codes[:PILE_SAMPLES]):
            lines.append("  · %s %s" % (code, debt_brief(item.get("内容") or item.get("标题"))))
        lines.append("  全部编号：%s" % " ".join(codes))
    return lines


def render(ledger, debt, decision, target, requirements=None, checkpoints=None, goals=_UNSET):
    """把三份 JSON 加要求表拼成五块正文。

    requirements 为 None 时现读同目录 要求.json（缺失/坏文件当空表）；
    给了就用给的列表。同样的入参出同样的字符串。
    checkpoints 为 None 时现读同目录 进度检查点.jsonl（P165；缺失/空当空表，读不了/全坏只在块一写
    一行「读不到」不抛错）；给了就用给的检查点列表或 {ok, reason, rows} 字典。
    goals 不传时由 goal_progress_lines 现读目标树；main 传入本次已读的同一份数据。
    块一按「在跑 → 待验收 → 有条件放行」的环节各给一行本轮最新检查点或「暂无检查点」；
    没有活跃环节不添检查点行（读失败时仍如实写那一行原因）。其余四块与检查点无关。
    """
    root = target["root"]
    ledger_dir = os.path.dirname(target["ledger"])
    stages = [item for item in (ledger.get("环节") or []) if isinstance(item, dict)]
    debts = [item for item in (debt or []) if isinstance(item, dict)]
    decisions = [item for item in (decision or []) if isinstance(item, dict)]
    if requirements is None:
        requirements = read_requirements(ledger_dir)
    requirements = [item for item in (requirements or []) if isinstance(item, dict)]

    # 一、做到哪
    running = [item for item in stages if item.get("状态") in RUNNING]
    waiting = [item for item in stages if item.get("状态") == "待验收"]
    conditional = [item for item in stages if item.get("状态") == "conditional"]
    open_debt = [item for item in debts if item.get("状态") == "未清"]
    batch = batch_text(ledger.get("批次")) or "账本没写批次"

    block1 = [
        "- 批次：%s" % batch,
        "- 在跑：%s" % (join_stages(running, with_state=True) or "无"),
        "- 待验收：%s" % (join_stages(waiting) or "无"),
    ]
    if conditional:
        block1.append("- 有条件放行：%s" % join_stages(conditional))
    block1.append("- 未清待处理：%s" % open_debt_status_text(open_debt, goals))
    block1.append("- 进行中目标：%s" % active_goal_status_text(goals))
    # P165：活跃环节的最新检查点；读失败只写一行原因，其余照常。
    checkpoints_state = checkpoint_state(ledger_dir, checkpoints)
    if checkpoints_state["ok"] is not True:
        block1.append("- 检查点：读不到（%s）" % one_line(
            checkpoints_state["reason"] or "没有读到检查点", 300))
    else:
        for stage in running + waiting + conditional:
            row = latest_checkpoint(stage, checkpoints_state["rows"])
            if row is None:
                block1.append("- 检查点 %s：暂无检查点" % stage_label(stage))
            else:
                block1.append(checkpoint_line(stage, row))
    block1.extend(goal_progress_lines(ledger_dir, stages, goals))

    # 二、欠着什么（P154）：按「卡什么」分四堆，每堆一堆名 + 最多 3 条样本 + 一行全编号。
    if not debts:
        block2 = ["待处理一笔都没有。"]
    elif not open_debt:
        block2 = ["一共 %d 笔，没有未清的。" % len(debts)]
    else:
        block2 = ["一共 %d 笔，未清 %d 笔：" % (len(debts), len(open_debt))]
        block2.extend(debt_block(open_debt))

    # 三、最近定了什么：要求全量在前，最近 10 条口径在后（P161）。
    recent = list(reversed(decisions[-RECENT_DECISIONS:]))
    block3 = ["要求（%d 条，按强度 必须→应当→可以、同强度按编号）：" % len(requirements)]
    block3.extend(requirement_lines(requirements))
    block3.append("")
    if not decisions:
        block3.append("决策.json 里还没有口径。")
    else:
        block3.append("口径（共 %d 条，这里是最新的 %d 条，新的在前）："
                      % (len(decisions), len(recent)))
        for item in recent:
            block3.append("- %s（%s）" % (human(item.get("结论")),
                                         one_line(item.get("id")) or "无编号"))

    # 四、员工窗现状
    with_window = [item for item in stages if one_line(item.get("员工窗口")) != ""]
    if not with_window:
        block4 = ["账本里还没有登记过员工窗口的环节。"]
    else:
        block4 = ["登记过员工窗口的环节 %d 个：" % len(with_window)]
        for item in with_window:
            block4.append("- %s %s · %s · %s" % (
                one_line(item.get("id")) or "无编号",
                one_line(item.get("名称")) or "没写名称",
                one_line(item.get("员工窗口")),
                one_line(item.get("状态")) or "状态没写"))

    # 五、规则与账本在哪
    block5 = [
        "- 项目根：%s" % root,
        "- 规则：%s" % rules_line(root),
        "- 账本：%s" % os.path.join(ledger_dir, "账本.json"),
        "- 待处理：%s" % os.path.join(ledger_dir, "挂账.json"),
        "- 口径：%s" % os.path.join(ledger_dir, "决策.json"),
        "- 简报（自动生成的窄版，细看再翻）：%s" % os.path.join(ledger_dir, "简报.md"),
        "- 索引总览（先扫摘要，要细节再下钻）：%s" % os.path.join(ledger_dir, "索引", "01_总览.md"),
        "- 索引其余四页（02_口径 / 03_待处理 / 04_环节 / 05_要求）都在 %s"
        % os.path.join(ledger_dir, "索引"),
    ]
    block5.append("读到这里就够开工了，细节再按需翻。")

    lines = [
        "# 交接包 · %s" % project_name(ledger, root),
        "",
        "（机器拼的，不调模型、不联网。）",
        "",
        "## 零、汇报与发单的硬格式（每轮都照这个，别凭印象）",
        "",
        "汇报固定五段，五项标题加粗、各占一段，五项之间空一行（或写成列表项），不用表格外壳：",
        "",
        "- **① 结论：** 一句话说清成了 / 没成 / 进行中 / 部分完成，以及最关键的结果或影响；不写过程，不只报进度。",
        "- **② 做了什么：** 已经发生的变化，2–4 条，写「现在是什么样」；数字与证据放括号或省略，不贴代码。",
        "- **③ 下一步：** 接下来做什么、在等谁或等什么、什么时候会有下一个结果；真有挡路的事才在段末加一句「卡点：……」，没有就不写；等待回执属于正常的下一步，不写成「卡」。",
        "- **④ 要你定：** 方向选择：只写需要用户二选一的事，最多 2 条，每条两个选项加建议；总控已经自己定的事不写进这一栏；没有写「无」。",
        "- **⑤ 谁在跑：** 环节名 + 窗口编号；有多条时每条独占一行，每行行首加项目符号「- 」，不并成一段、不用分号并写；没有写「无」。",
        "",
    ]
    for title, body in zip(BLOCK_TITLES, (block1, block2, block3, block4, block5)):
        lines.append("")
        lines.append("## %s" % title)
        lines.extend(body)
    # P184 G-3：可选只读 Git 状态追加在五块之后；任何异常只省略本段，绝不让交接包生成失败。
    try:
        git_lines = git_status_lines(read_git_summary(target))
    except Exception:
        git_lines = []
    if git_lines:
        lines.append("")
        lines.extend(git_lines)
    return "\n".join(lines) + "\n"


# ---------- P190：接班卡（纯确定性、与详版共用已读数据、硬上限 4,000 字符） ----------

def clip_marked(value, limit):
    """按字符上限截短并显式标记；未超限原样返回。返回 (文本, 是否截短)。"""
    text = one_line(value)
    if limit is None or len(text) <= limit:
        return text, False
    if limit <= 0:
        return "〔已截短〕", True
    return text[:limit] + ELLIPSIS + "（已截短）", True


def parse_moment(value):
    """把 ISO 时间折成可比较的时间戳；缺失、非字符串或解析不了返回 None。"""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text == "":
        return None
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        moment = datetime.fromisoformat(text)
    except (ValueError, TypeError):
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    try:
        return moment.timestamp()
    except (OverflowError, OSError, ValueError):
        return None


def group_open_debts(open_debt):
    """未清挂账按 清偿批次 归类；空类归「其他」。组顺序按首次出现，组内保持账本顺序。"""
    groups = {}
    order = []
    for item in open_debt:
        name = one_line(item.get("清偿批次")) or "其他"
        if name not in groups:
            groups[name] = []
            order.append(name)
        groups[name].append(item)
    return [(name, groups[name]) for name in order]


def debt_range_label(items):
    """重启类的编号范围概览：单笔给编号，多笔给首尾；不展开内容。"""
    codes = [one_line(item.get("编号")) or "无编号" for item in items]
    if not codes:
        return "无"
    if len(codes) == 1:
        return codes[0]
    if codes[0] == codes[-1]:
        return "%s 等 %d 笔" % (codes[0], len(codes))
    return "%s–%s" % (codes[0], codes[-1])


def stage_display_status(stage):
    """接班卡里给人看的状态：账本内部 conditional 写成「有条件放行」，其余保留原词。"""
    text = one_line(stage.get("状态")) or "状态没写"
    return "有条件放行" if text == "conditional" else text


def active_goal_brief(ordered, title_cap, compact):
    active = [goal for goal in ordered if goal["status"] == "active"]
    if not active:
        return "暂无进行中目标"
    if compact:
        return "进行中目标 %d 个（列表因超限已截短）" % len(active)
    parts = []
    for goal in active:
        title = clip_marked(goal["title"], title_cap)[0]
        parts.append("%s %s" % (goal["number"], title))
    return "进行中：" + "；".join(parts)


def main_goal_text(tree, title_cap=None, compact=False):
    """主线目标只取 confirmed 目标；没有 currentGoalId 时如实写未标记，并短暂列出进行中目标。"""
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return "未标记（目标树读不到或没有有效记录）"
    _all_goals, ordered = confirmed_goals(tree)
    current = one_line(tree.get("currentGoalId"))
    if current != "":
        hit = None
        for goal in ordered:
            if goal["id"] == current:
                hit = goal
                break
        if hit is not None:
            title = clip_marked(hit["title"], title_cap)[0]
            return "%s（%s）%s（%s）" % (hit["number"], hit["id"], title, hit["status"])
        return "currentGoalId=%s 未命中 confirmed 目标（按未标记处理）；%s" % (
            clip_marked(current, 80)[0], active_goal_brief(ordered, title_cap, compact))
    return "未标记（目标树没有 currentGoalId）；%s" % active_goal_brief(ordered, title_cap, compact)


def join_stages_limited(stages, with_state, limit):
    """在极端超限的后续兜底里限制单行条目数；截短时在行内显式标记。"""
    if limit is None or len(stages) <= limit:
        return join_stages(stages, with_state)
    if limit <= 0:
        return "…等共 %d 单（已截短）" % len(stages)
    lead = "、".join(stage_label(stage, with_state) for stage in stages[:limit])
    return "%s …等共 %d 单（已截短）" % (lead, len(stages))


def recent_window_candidates(stages):
    """有员工窗口的非活跃环节，按最近动向倒序；没时间时按账本顺序靠后优先。"""
    active_states = set(RUNNING) | {"待验收", "conditional"}
    rows = []
    for index, stage in enumerate(stages):
        if stage.get("状态") in active_states:
            continue
        if one_line(stage.get("员工窗口")) == "":
            continue
        moment = parse_moment(stage.get("最近动作"))
        if moment is None:
            moment = parse_moment(stage.get("开窗时间"))
        key = (moment is not None, moment if moment is not None else 0.0, index)
        rows.append((key, stage))
    rows.sort(key=lambda pair: pair[0], reverse=True)
    return [stage for _key, stage in rows]


def window_line(stage, name_cap):
    ident = one_line(stage.get("id")) or "无编号"
    name = clip_marked(one_line(stage.get("名称")) or "没写名称", name_cap)[0]
    status = stage_display_status(stage)
    window = one_line(stage.get("员工窗口"))
    if window == "":
        window = "未登记"
    return "- %s %s · %s · 员工窗口：%s" % (ident, name, status, window)


def decision_line(item, limit):
    did = one_line(item.get("id")) or "无编号"
    raw = one_line(item.get("结论"))
    placeholder = raw if raw != "" else "（空）"
    if limit >= HUMAN_LIMIT:
        text = human(placeholder, HUMAN_LIMIT)
    else:
        text = clip_marked(placeholder, limit)[0]
    return "- %s：%s" % (did, text)


def requirement_brief(item, limit):
    """接班卡里的最近新增要求：正文全文；仅超限兜底时按 limit 截短并标记。"""
    rid = one_line(item.get("id")) or "无编号"
    raw = one_line(item.get("要求"))
    placeholder = raw if raw != "" else "（正文为空）"
    text = placeholder if limit is None else clip_marked(placeholder, limit)[0]
    return "  - %s：%s" % (rid, text)


def _render_card_once(ledger, debt, decision, target, requirements, goals, detail_path, limits):
    root = os.path.abspath(target["root"])
    ledger_dir = os.path.abspath(os.path.dirname(target["ledger"]))
    stages = [item for item in (ledger.get("环节") or []) if isinstance(item, dict)]
    debts = [item for item in (debt or []) if isinstance(item, dict)]
    decisions = [item for item in (decision or []) if isinstance(item, dict)]
    reqs = [item for item in (requirements or []) if isinstance(item, dict)]

    req_cap = limits.get("req_cap")
    decision_cap = limits.get("decision_cap", HUMAN_LIMIT)
    name_cap = limits.get("name_cap")
    debt_cap = limits.get("debt_cap", PILE_BRIEF)
    compact_goals = limits.get("compact_goals", False)
    goal_title_cap = limits.get("goal_title_cap")
    max_running = limits.get("max_running")
    max_waiting = limits.get("max_waiting")
    max_conditional = limits.get("max_conditional")
    max_active_people = limits.get("max_active_people")
    max_nonrestart = limits.get("max_nonrestart")
    max_index = limits.get("max_index")
    max_inactive = limits.get("max_inactive", CARD_RECENT_WINDOWS)
    goal_accept_cap = limits.get("goal_accept_cap", 120)
    debt_owner_cap = limits.get("debt_owner_cap", 60)
    max_debt_codes = limits.get("max_debt_codes")
    max_goals = limits.get("max_goals")

    running = [item for item in stages if item.get("状态") in RUNNING]
    waiting = [item for item in stages if item.get("状态") == "待验收"]
    conditional = [item for item in stages if item.get("状态") == "conditional"]
    open_debt = [item for item in debts if item.get("状态") == "未清"]
    batch = batch_text(ledger.get("批次")) or "账本没写批次"

    lines = [
        "# 接班卡 · %s" % project_name(ledger, root),
        "",
        "（机器生成，不调模型、不联网；账本与正式要求为权威。）",
        "",
        "## 一、开工看板",
        "- 批次：%s" % batch,
        "- 在跑：%s" % (join_stages_limited(running, True, max_running) or "无"),
        "- 待验收：%s" % (join_stages_limited(waiting, False, max_waiting) or "无"),
        "- 有条件放行：%s" % (join_stages_limited(conditional, False, max_conditional) or "无"),
        "- 未清待处理：%s" % open_debt_status_text(open_debt, goals, debt_owner_cap, max_debt_codes),
        "- 进行中目标：%s" % active_goal_status_text(
            goals, goal_title_cap, goal_accept_cap, compact_goals, max_goals),
        "- 主线目标：%s" % main_goal_text(goals, goal_title_cap, compact_goals),
    ]

    # 未清挂账：重启类只计数与首尾编号；其它类逐条编号+短内容；已清不列。
    lines.extend(["", "## 二、未清挂账"])
    if not open_debt:
        lines.append("- 无未清挂账。")
    else:
        lines.append("- 共 %d 笔，按清偿批次归类；重启类只列数量与编号范围。" % len(open_debt))
        nonrestart_shown = 0
        nonrestart_omitted = 0
        for group, items in group_open_debts(open_debt):
            if "重启" in group:
                lines.append("- %s（%d 笔；编号范围：%s）" % (
                    group, len(items), debt_range_label(items)))
                continue
            lines.append("- %s（%d 笔）" % (group, len(items)))
            for item in items:
                if max_nonrestart is not None and nonrestart_shown >= max_nonrestart:
                    nonrestart_omitted += 1
                    continue
                code = one_line(item.get("编号")) or "无编号"
                content = one_line(item.get("内容")) or one_line(item.get("标题"))
                if debt_cap < PILE_BRIEF:
                    short = clip_marked(content, debt_cap)[0]
                else:
                    short = debt_brief(content, PILE_BRIEF)
                lines.append("  - %s %s" % (code, short))
                nonrestart_shown += 1
        if nonrestart_omitted > 0:
            lines.append("- …另有 %d 笔非重启明细因超限已截短未列。" % nonrestart_omitted)

    # 员工窗：全部活跃（即使没登记窗口也列出）；非活跃只取最近至多 3 个有窗口的。
    lines.extend(["", "## 三、员工窗"])
    active_states = set(RUNNING) | {"待验收", "conditional"}
    active_with_pos = [(index, item) for index, item in enumerate(stages)
                       if item.get("状态") in active_states]
    if not active_with_pos:
        lines.append("- 活跃：无。")
    else:
        lines.append("- 活跃 %d 个（全部活跃；在跑 / 待验收 / 有条件放行）：" % len(active_with_pos))
        active_shown = active_with_pos
        if max_active_people is not None and len(active_shown) > max_active_people:
            active_shown = active_shown[:max_active_people]
        for _index, stage in active_shown:
            lines.append(window_line(stage, name_cap))
        active_omitted = len(active_with_pos) - len(active_shown)
        if active_omitted > 0:
            lines.append("- …另有 %d 个活跃环节因超限已截短未列。" % active_omitted)
    candidates = recent_window_candidates(stages)
    if not candidates:
        lines.append("- 最近非活跃：无。")
    elif max_inactive <= 0:
        lines.append("- 最近非活跃：因超限已截短，%d 个有员工窗的非活跃环节未列。" % len(candidates))
    else:
        shown = candidates[:max_inactive]
        lines.append("- 最近非活跃（共 %d 个有员工窗，只列最近 %d 个）：" % (len(candidates), len(shown)))
        for stage in shown:
            lines.append(window_line(stage, name_cap))
        if max_inactive < CARD_RECENT_WINDOWS and len(candidates) > len(shown):
            lines.append("- …其余 %d 个非活跃员工窗因超限已截短未列。" % (len(candidates) - len(shown)))

    # 最近口径：列表末尾向上取，最多 3 条，短结论。
    lines.extend(["", "## 四、最近口径"])
    recent_decisions = list(reversed(decisions[-CARD_RECENT_DECISIONS:]))
    if not recent_decisions:
        lines.append("- 暂无口径。")
    else:
        for item in recent_decisions:
            lines.append(decision_line(item, decision_cap))

    # 生效要求：全部编号（可带强度）做索引；只取编号最大的 3 条列正文全文。
    lines.extend(["", "## 五、生效要求"])
    effective = [(index, item) for index, item in enumerate(reqs)
                 if one_line(item.get("状态")) == "生效"]
    ordered_reqs = sorted(
        effective,
        key=lambda pair: (requirement_number(pair[1].get("id")),
                          one_line(pair[1].get("id")), pair[0]),
    )
    if not ordered_reqs:
        lines.append("- 生效要求索引：无。")
    else:
        indexed = ordered_reqs if max_index is None else ordered_reqs[:max(0, max_index)]
        parts = []
        for _index, item in indexed:
            rid = one_line(item.get("id")) or "无编号"
            strength = one_line(item.get("强度"))
            parts.append(rid if strength == "" else "%s〔%s〕" % (rid, strength))
        index_text = " ".join(parts)
        if len(indexed) < len(ordered_reqs):
            index_text += " …等共 %d 条（已截短）" % len(ordered_reqs)
        lines.append("- 生效要求索引（共 %d 条）：%s" % (len(ordered_reqs), index_text))
        recent_reqs = sorted(
            effective,
            key=lambda pair: (requirement_number(pair[1].get("id")),
                              one_line(pair[1].get("id")), pair[0]),
            reverse=True,
        )[:CARD_RECENT_REQUIREMENTS]
        lines.append("- 最近新增的 %d 条（编号最大的生效要求，列正文）：" % len(recent_reqs))
        for _index, item in recent_reqs:
            lines.append(requirement_brief(item, req_cap))
    inactive_count = len(reqs) - len(effective)
    if inactive_count > 0:
        lines.append("- 未生效或已被取代的 %d 条不列入索引，不抄正文。" % inactive_count)

    # 查询入口：全是绝对路径，照着重跑或打开即可。
    lines.extend(["", "## 六、账本查询入口"])
    entries = [
        ("工程根", root),
        ("账本", os.path.join(ledger_dir, "账本.json")),
        ("挂账", os.path.join(ledger_dir, "挂账.json")),
        ("决策", os.path.join(ledger_dir, "决策.json")),
        ("要求", os.path.join(ledger_dir, "要求.json")),
        ("目标树", os.path.join(ledger_dir, "目标树.json")),
        ("简报", os.path.join(ledger_dir, "简报.md")),
        ("索引总览", os.path.join(ledger_dir, "索引", "01_总览.md")),
        ("详版交接包（按需查）", os.path.abspath(detail_path)),
    ]
    for label, value in entries:
        lines.append("- %s：%s" % (label, value))
    return "\n".join(lines) + "\n"


# 超限时先折低优先级文字（e/f、再 d），仍超出才压缩受保护条目的兜底展示；每档都带「已截短」。
_CARD_LIMIT_SCHEDULE = (
    {},
    {"req_cap": 180},
    {"req_cap": 120},
    {"req_cap": 80},
    {"req_cap": 60, "decision_cap": 48},
    {"req_cap": 48, "decision_cap": 36, "name_cap": 32},
    {"req_cap": 32, "decision_cap": 24, "name_cap": 20},
    {"req_cap": 20, "decision_cap": 16, "name_cap": 12, "max_inactive": 1},
    {"req_cap": 12, "decision_cap": 8, "name_cap": 8, "max_inactive": 0},
    {"req_cap": 0, "decision_cap": 0, "name_cap": 4, "max_inactive": 0},
    # 先只压 d（可选目标短列表、员工窗与名字），a/b/c 非重启明细/f 索引仍全保留。
    {"compact_goals": True, "goal_title_cap": 40, "goal_accept_cap": 80,
     "debt_owner_cap": 30, "max_debt_codes": 8, "max_goals": 6, "req_cap": 0, "decision_cap": 0,
     "name_cap": 6, "max_inactive": 0, "max_active_people": 12},
    {"compact_goals": True, "goal_title_cap": 32, "goal_accept_cap": 60,
     "debt_owner_cap": 24, "max_debt_codes": 6, "max_goals": 5, "req_cap": 0, "decision_cap": 0,
     "name_cap": 4, "max_inactive": 0, "max_active_people": 6},
    {"compact_goals": True, "goal_title_cap": 24, "goal_accept_cap": 40,
     "debt_owner_cap": 20, "max_debt_codes": 4, "max_goals": 4, "req_cap": 0, "decision_cap": 0,
     "name_cap": 4, "max_inactive": 0, "max_active_people": 3},
    # 极端压力下才收窄受保护条目的展示条数；每处都带「已截短」，最终还有 4,000 字符硬闸。
    {"compact_goals": True, "goal_title_cap": 32, "goal_accept_cap": 60,
     "debt_owner_cap": 24, "max_debt_codes": 6, "max_goals": 4, "req_cap": 0, "decision_cap": 0,
     "name_cap": 4, "max_inactive": 0, "max_active_people": 3, "max_running": 12,
     "max_waiting": 12, "max_conditional": 12, "max_nonrestart": 24,
     "max_index": 48, "debt_cap": 24},
    {"compact_goals": True, "goal_title_cap": 24, "goal_accept_cap": 48,
     "debt_owner_cap": 20, "max_debt_codes": 4, "max_goals": 3, "req_cap": 0, "decision_cap": 0,
     "name_cap": 4, "max_inactive": 0, "max_active_people": 3, "max_running": 6,
     "max_waiting": 6, "max_conditional": 6, "max_nonrestart": 12,
     "max_index": 32, "debt_cap": 16},
    {"compact_goals": True, "goal_title_cap": 12, "goal_accept_cap": 32,
     "debt_owner_cap": 16, "max_debt_codes": 3, "max_goals": 2, "req_cap": 0, "decision_cap": 0,
     "name_cap": 4, "max_inactive": 0, "max_active_people": 3, "max_running": 3,
     "max_waiting": 3, "max_conditional": 3, "max_nonrestart": 6,
     "max_index": 20, "debt_cap": 8},
    {"compact_goals": True, "goal_title_cap": 12, "goal_accept_cap": 24,
     "debt_owner_cap": 12, "max_debt_codes": 2, "max_goals": 1, "req_cap": 0, "decision_cap": 0,
     "name_cap": 4, "max_inactive": 0, "max_active_people": 3, "max_running": 3,
     "max_waiting": 3, "max_conditional": 3, "max_nonrestart": 3,
     "max_index": 12, "debt_cap": 8},
)


def render_card(ledger, debt, decision, target, requirements=None, checkpoints=None,
                goals=_UNSET, detail_path=None, limits=None):
    """生成接班卡。正文（含标题、说明、截断标记）Python len ≤ CARD_LIMIT，跨平台换行均 \\n。

    requirements/goals 为 None 或未传时按同目录只读加载；main 会把同一批已读数据传给详版和本函数。
    checkpoints 不进入接班卡，保留参数是为了让调用方明确展示两份材料共用同一次读取批次。
    """
    ledger_dir = os.path.dirname(target["ledger"])
    if requirements is None:
        requirements = read_requirements(ledger_dir)
    if goals is _UNSET:
        goals = read_goal_tree(ledger_dir)
    if detail_path is None:
        detail_path = os.path.join(os.path.abspath(ledger_dir), "交接包.md")
    schedule = (limits,) if isinstance(limits, dict) else _CARD_LIMIT_SCHEDULE
    tried = ""
    for item in schedule:
        tried = _render_card_once(
            ledger, debt, decision, target, requirements, goals, detail_path, item)
        if len(tried) <= CARD_LIMIT:
            return tried
    # 最终硬闸：极端输入（例如异常长的路径或固定标题）也不能越过上限；明示已截短。
    marker = "\n\n〔已截短：其余内容从略。〕\n"
    if len(marker) >= CARD_LIMIT:
        fallback = "已截短"
        return fallback[:CARD_LIMIT]
    keep = CARD_LIMIT - len(marker)
    return tried[:keep].rstrip() + marker


# ---------- P300：唯一结构化现状 state 生成器 ----------

STATE_FILE = "现状.json"
STATE_SCHEMA_VERSION = 1
STATE_GENERATOR_VERSION = "现状生成.py/1"
STATE_INPUT_FILES = (
    "账本.json", "挂账.json", "决策.json", "要求.json",
    "目标树.json", "进度检查点.jsonl", "环节事件.jsonl", "收工事件.jsonl",
)
REQUIREMENT_AUDIENCES = ("总控", "员工", "商讨窗")
REQUIREMENT_SHORT_RULE_MAX = 40
DECISION_WORDS = ("拍板", "你定", "用户确认")
EVIDENCE_FIELDS = ("发单", "回执", "验收判定")
ACCEPTED_LABELS = {"pass": "通过", "conditional": "有条件放行", "reject": "打回"}


def sha256_hex(data):
    return hashlib.sha256(data).hexdigest()


def root_key_value(root):
    """工程根归一：绝对路径 + normcase + 去末尾分隔符；与 JS project-state.js 同一口径。"""
    return os.path.normcase(os.path.normpath(os.path.abspath(root))).rstrip("\\/")


def root_hash_of(root):
    return sha256_hex(root_key_value(root).encode("utf-8"))


def state_input_digest(files):
    """8 类输入的内容摘要：按文件名排序的 [名, 读取状态, sha256] 规范 JSON 的 sha256。"""
    payload = [[name, files[name]["read"], files[name]["sha256"]] for name in sorted(files)]
    return sha256_hex(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def _parse_jsonl_input(text):
    rows = []
    bad = 0
    for line in re.split(r"\r?\n", text):
        raw = line.strip()
        if raw == "":
            continue
        try:
            item = json.loads(raw)
        except ValueError:
            bad += 1
            continue
        if not isinstance(item, dict):
            bad += 1
            continue
        rows.append(item)
    return rows, bad


def read_state_inputs(ledger_dir, idle_event_file="", running_event_file=""):
    """一次读齐 8 类账本输入 + 收工/开工事件日志：原始字节（算 sha256）+ 解析值 + 读取状态。

    收工/开工事件只读 <DSH_HOME>\\logs\\ 下的日志（或显式覆盖），与看板同源；只读、不写盘、
    不调模型、不联网。事件日志不进 inputs.files 哈希（它们是跨项目的全局日志，只作当次快照）。
    """
    files = {}
    parsed = {}
    errors = {}
    missing = []
    for name in STATE_INPUT_FILES:
        path = os.path.join(ledger_dir, name)
        entry = {"sha256": "", "size": 0, "read": "missing"}
        info = {"value": None, "error": "", "badLines": 0}
        if os.path.exists(path):
            try:
                with io.open(path, "rb") as handle:
                    raw = handle.read()
            except OSError as error:
                entry["read"] = "broken"
                info["error"] = "%s 读不了：%s（%s）" % (name, path, one_line(error, 200))
            else:
                entry["sha256"] = sha256_hex(raw)
                entry["size"] = len(raw)
                try:
                    text = raw.decode("utf-8-sig")
                except UnicodeDecodeError as error:
                    entry["read"] = "broken"
                    info["error"] = "%s 不是合法 UTF-8：%s" % (name, one_line(error, 200))
                else:
                    if name.endswith(".jsonl"):
                        rows, bad = _parse_jsonl_input(text)
                        info["value"] = rows
                        info["badLines"] = bad
                        if not rows and bad > 0:
                            entry["read"] = "broken"
                            info["error"] = "%s 里没有一行能解析（%d 行坏行）" % (path, bad)
                        else:
                            entry["read"] = "ok"
                    else:
                        try:
                            value = json.loads(text)
                        except ValueError as error:
                            entry["read"] = "broken"
                            info["error"] = "%s 不是合法 JSON：%s（%s）" % (name, path, one_line(error, 200))
                        else:
                            if name == "账本.json":
                                ok_shape = isinstance(value, dict)
                                expected = "顶层要是对象：%s" % path
                            elif name in ("挂账.json", "决策.json", "要求.json"):
                                ok_shape = isinstance(value, list)
                                expected = "顶层要是数组：%s" % path
                            elif name == "目标树.json":
                                ok_shape = isinstance(value, dict) and isinstance(value.get("goals"), list)
                                expected = "顶层要是对象且 goals 要是数组：%s" % path
                            else:
                                ok_shape = True
                                expected = ""
                            if not ok_shape:
                                entry["read"] = "broken"
                                info["error"] = "%s %s" % (name, expected)
                            else:
                                info["value"] = value
                                entry["read"] = "ok"
        if entry["read"] != "ok":
            reason = info["error"]
            if entry["read"] == "missing":
                reason = "%s 不存在：%s" % (name, path)
            missing.append({"source": name, "read": entry["read"], "reason": reason})
            errors[name] = reason
        files[name] = {"sha256": entry["sha256"], "size": entry["size"], "read": entry["read"]}
        parsed[name] = info

    ledger = parsed["账本.json"]["value"] if files["账本.json"]["read"] == "ok" else None
    debts = parsed["挂账.json"]["value"] if files["挂账.json"]["read"] == "ok" else []
    decisions = parsed["决策.json"]["value"] if files["决策.json"]["read"] == "ok" else []
    requirements = parsed["要求.json"]["value"] if files["要求.json"]["read"] == "ok" else []
    goal_tree = parsed["目标树.json"]["value"] if files["目标树.json"]["read"] == "ok" else None

    cp_info = parsed["进度检查点.jsonl"]
    checkpoints = {
        "read": files["进度检查点.jsonl"]["read"],
        "ok": files["进度检查点.jsonl"]["read"] != "broken",
        "reason": cp_info["error"],
        "rows": cp_info["value"] if isinstance(cp_info["value"], list) else [],
        "badLines": cp_info["badLines"],
    }

    def events_state(name):
        info = parsed[name]
        return {
            "read": files[name]["read"],
            "ok": files[name]["read"] == "ok",
            "reason": info["error"],
            "items": info["value"] if isinstance(info["value"], list) else [],
            "badLines": info["badLines"],
        }

    idle_path, running_path = resolve_event_files(idle_event_file, running_event_file)

    return {
        "files": files,
        "inputHash": state_input_digest(files),
        "ledger": ledger,
        "debts": [item for item in debts if isinstance(item, dict)],
        "decisions": [item for item in decisions if isinstance(item, dict)],
        "requirements": [item for item in requirements if isinstance(item, dict)],
        "goalTree": goal_tree,
        "checkpoints": checkpoints,
        "stageEvents": events_state("环节事件.jsonl"),
        "idleEvents": read_event_log(idle_path, IDLE_EVENT_FILE),
        "runningEvents": read_event_log(running_path, RUNNING_EVENT_FILE),
        "missing": missing,
        "errors": errors,
    }


def _goal_projection_of(raw_goal, goal_status, stages):
    """目标 → 直接环节只读投影：pass/作废算已结束；有退回只看 退回次数>0。"""
    status_by_id = {}
    stage_by_id = {}
    for stage in stages:
        if not isinstance(stage, dict):
            continue
        sid = one_line(stage.get("id"))
        if sid == "" or sid in status_by_id:
            continue
        status_by_id[sid] = one_line(stage.get("状态"))
        stage_by_id[sid] = stage
    projection = {
        "total": 0, "passed": 0, "running": 0, "pendingAcceptance": 0,
        "returned": 0, "closed": 0, "allEnded": False,
        "awaitingCompletionRecord": False,
    }
    counted = set()
    ids = raw_goal.get("stageIds") if isinstance(raw_goal, dict) and isinstance(raw_goal.get("stageIds"), list) else []
    for raw_id in ids:
        sid = one_line(raw_id)
        if sid == "" or sid in counted or sid not in status_by_id:
            continue
        counted.add(sid)
        status = status_by_id[sid]
        projection["total"] += 1
        if status == "pass":
            projection["passed"] += 1
        if status in RUNNING:
            projection["running"] += 1
        if status == "待验收":
            projection["pendingAcceptance"] += 1
        if status in ("pass", "作废"):
            projection["closed"] += 1
        returns = stage_by_id[sid].get("退回次数")
        if isinstance(returns, (int, float)) and not isinstance(returns, bool) and returns > 0:
            projection["returned"] += 1
    projection["allEnded"] = projection["total"] > 0 and projection["closed"] == projection["total"]
    projection["awaitingCompletionRecord"] = goal_status == "active" and projection["allEnded"]
    return projection


def _requirement_short_rule(item):
    value = item.get("短规则")
    return value.strip() if isinstance(value, str) else ""


def _requirement_audience(item):
    value = item.get("受众")
    out = []
    if isinstance(value, list):
        for entry in value:
            if not isinstance(entry, str):
                continue
            text = entry.strip()
            if text == "" or text not in REQUIREMENT_AUDIENCES or text in out:
                continue
            out.append(text)
    return out


def _confirmed_goal_map(tree):
    """confirmed 目标（id 唯一，先出现优先）→ 原始目标对象；口径与 confirmed_goals 一致。"""
    out = {}
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return out
    for goal in tree["goals"]:
        if not isinstance(goal, dict):
            continue
        gid = one_line(goal.get("id"))
        if gid == "" or gid in out or one_line(goal.get("source")) != "confirmed":
            continue
        if one_line(goal.get("status")) not in ("active", "achieved", "abandoned", "adjusted"):
            continue
        if one_line(goal.get("title")) == "":
            continue
        out[gid] = goal
    return out


def build_state(inputs, target):
    """纯函数：把一次读齐的 8 类账本输入与收工/开工事件整理成唯一结构化现状 state（不读盘、不联网、不调模型）。

    inputs 来自 read_state_inputs；target 至少含 root。返回 state 契约字段：
    schemaVersion/generatorVersion/inputs.hash/inputs.files/batch/meta/goals/stages/debts/
    requirements/decisions/userDecisions/evidence/acceptance/missing/views。
    """
    root = os.path.abspath(target["root"])
    ledger = inputs.get("ledger") if isinstance(inputs.get("ledger"), dict) else {}
    tree = inputs.get("goalTree") if isinstance(inputs.get("goalTree"), dict) else None
    stages = [dict(item) for item in (ledger.get("环节") or []) if isinstance(item, dict)]
    debts_in = [item for item in (inputs.get("debts") or []) if isinstance(item, dict)]
    decisions_in = [item for item in (inputs.get("decisions") or []) if isinstance(item, dict)]
    requirements_in = [dict(item) for item in (inputs.get("requirements") or []) if isinstance(item, dict)]

    # ---------- goals ----------
    _all_goals, ordered = confirmed_goals(tree)
    goal_items = []
    for goal in ordered:
        raw = goal["raw"]
        stage_ids = [one_line(x) for x in raw.get("stageIds", []) if one_line(x)] if isinstance(raw.get("stageIds"), list) else []
        goal_items.append({
            "id": goal["id"],
            "number": goal["number"],
            "parent": goal["parent"],
            "parentId": one_line(raw.get("parentId")) or None,
            "title": goal["title"],
            "status": goal["status"],
            "acceptance": one_line(raw.get("验收口径")),
            "stageIds": stage_ids,
            "projection": _goal_projection_of(raw, goal["status"], stages),
        })
    active_ids = [goal["id"] for goal in goal_items if goal["status"] == "active"]
    achievable_ids = [goal["id"] for goal in goal_items if goal["projection"]["awaitingCompletionRecord"]]
    current_raw = one_line(tree.get("currentGoalId")) if isinstance(tree, dict) else ""
    current_goal = next((goal for goal in goal_items if goal["id"] == current_raw), None) if current_raw != "" else None
    goals_state = {
        "read": inputs["files"]["目标树.json"]["read"],
        "ordered": goal_items,
        "active": active_ids,
        "achievable": achievable_ids,
        "currentGoalId": current_raw or None,
        "current": current_goal,
    }

    # ---------- stages ----------
    statuses = [one_line(stage.get("状态")) for stage in stages]
    explicit_idle = []
    for stage in stages:
        status = one_line(stage.get("状态"))
        if (status in ("已收工待验收", "已收工") or stage.get("待验收") is True
                or stage.get("已收工") is True or stage.get("已收工待验收") is True
                or one_line(stage.get("idleSince")) != "" or one_line(stage.get("收工时间")) != ""):
            explicit_idle.append(one_line(stage.get("id")) or "无编号")
    stages_state = {
        "items": stages,
        "counts": {
            "total": len(stages),
            "passed": statuses.count("pass"),
            "voided": statuses.count("作废"),
            "awaiting": statuses.count("待验收"),
            "rejected": statuses.count("reject"),
            "conditional": statuses.count("conditional"),
            "running": sum(1 for status in statuses if status in RUNNING),
            "explicitIdle": len(explicit_idle),
        },
        "running": [one_line(s.get("id")) or "无编号" for s in stages if one_line(s.get("状态")) in RUNNING],
        "waitingAcceptance": [one_line(s.get("id")) or "无编号" for s in stages if one_line(s.get("状态")) == "待验收"],
        "conditional": [one_line(s.get("id")) or "无编号" for s in stages if one_line(s.get("状态")) == "conditional"],
        "runningIndexes": [index for index, status in enumerate(statuses) if status in RUNNING],
        "waitingIndexes": [index for index, status in enumerate(statuses) if status == "待验收"],
        "conditionalIndexes": [index for index, status in enumerate(statuses) if status == "conditional"],
        "explicitIdle": explicit_idle,
        "recentInactive": [one_line(s.get("id")) or "无编号" for s in recent_window_candidates(stages)],
    }

    # ---------- evidence ----------
    evidence_entries = []
    evidence_refs = []
    for stage in stages:
        sid = one_line(stage.get("id")) or "无编号"
        refs = {}
        for field in EVIDENCE_FIELDS:
            raw_ref = stage.get(field)
            if isinstance(raw_ref, str) and raw_ref.strip() != "":
                evidence_entries.append({"stageId": sid, "field": field, "raw": raw_ref})
                refs[field] = raw_ref
        if refs:
            evidence_refs.append({"id": sid, **refs})
    evidence_state = {
        "entries": evidence_entries,
        "refs": evidence_refs,
        "paths": {
            "账本": "账本.json", "挂账": "挂账.json", "决策": "决策.json",
            "要求": "要求.json", "目标树": "目标树.json", "简报": "简报.md",
            "交接包": "交接包.md", "接班卡": CARD_FILE, "索引总览": "索引/01_总览.md",
            "现状": STATE_FILE,
        },
    }

    # ---------- acceptance（最近验收结果，源自环节事件；无事件时按环节状态兜底） ----------
    stage_events = inputs.get("stageEvents") if isinstance(inputs.get("stageEvents"), dict) else {}
    event_items = stage_events.get("items") if isinstance(stage_events.get("items"), list) else []
    name_by_id = {}
    for stage in stages:
        sid = one_line(stage.get("id"))
        if sid != "" and sid not in name_by_id:
            name_by_id[sid] = one_line(stage.get("名称")) or "没写名称"
    acceptance = []
    accepted_events = [
        event for event in event_items
        if isinstance(event, dict) and one_line(event.get("to")) in ACCEPTED_LABELS
        and one_line(event.get("from")) == "待验收"
    ]
    if accepted_events:
        for event in reversed(accepted_events[-3:]):
            eid = one_line(event.get("id")) or "无编号"
            to = one_line(event.get("to"))
            acceptance.append({
                "at": one_line(event.get("at")), "id": eid,
                "name": name_by_id.get(eid, "名称未在账本"),
                "from": "待验收", "to": to, "label": ACCEPTED_LABELS[to], "fromEvent": True,
            })
    else:
        rows = []
        for index, stage in enumerate(stages):
            status = one_line(stage.get("状态"))
            if status not in ACCEPTED_LABELS:
                continue
            moment = parse_moment(stage.get("最近动作"))
            rows.append(((moment is not None, moment if moment is not None else float("-inf"), index), stage, status))
        rows.sort(key=lambda row: row[0], reverse=True)
        for _key, stage, status in rows[:3]:
            acceptance.append({
                "at": one_line(stage.get("最近动作")) or "时间未写",
                "id": one_line(stage.get("id")) or "无编号",
                "name": one_line(stage.get("名称")) or "没写名称",
                "from": "", "to": status, "label": ACCEPTED_LABELS[status], "fromEvent": False,
            })

    # ---------- debts（未清统一谓词 状态==='未清'；关联目标只认 confirmed 正式目标） ----------
    confirmed_map = _confirmed_goal_map(tree)
    debt_items = []
    anomalies = []
    open_items = []
    for raw in debts_in:
        item = dict(raw)
        status = one_line(item.get("状态"))
        target_id = one_line(item.get("关联目标"))
        category = ""
        blockers = []
        if status == "未清":
            open_items.append(item)
            if target_id == "":
                category = "关联待核"
                blockers = ["关联目标缺失"]
            elif target_id in confirmed_map:
                goal_status = one_line(confirmed_map[target_id].get("status"))
                category = "在途候选" if goal_status == "active" else "历史留存"
                if goal_status != "active":
                    blockers = ["关联目标已结束"]
            else:
                category = "关联待核"
                blockers = ["关联目标不存在或未确认"]
                anomalies.append({"编号": one_line(item.get("编号")) or "无编号", "关联目标": target_id,
                                  "reason": "关联目标不存在或未确认"})
        item["分类"] = category
        item["可办"] = False
        item["blockers"] = blockers
        item["isOpen"] = status == "未清"
        item["pile"] = debt_pile_of(item) if status == "未清" else ""
        debt_items.append(item)
    debt_counts = {
        "total": len(debt_items),
        "open": len(open_items),
        "closed": sum(1 for item in debt_items if one_line(item.get("状态")) == "已清"),
        "other": len(debt_items) - len(open_items) - sum(1 for item in debt_items if one_line(item.get("状态")) == "已清"),
        "candidate": sum(1 for item in open_items if item["分类"] == "在途候选"),
        "historical": sum(1 for item in open_items if item["分类"] == "历史留存"),
        "unverified": sum(1 for item in open_items if item["分类"] == "关联待核"),
        "actionable": sum(1 for item in open_items if item["可办"] is True),
    }
    debt_groups = []
    group_index = {}
    for item in open_items:
        name = one_line(item.get("清偿批次")) or "其他"
        if name not in group_index:
            group_index[name] = len(debt_groups)
            debt_groups.append({"name": name, "items": [], "ids": []})
        group = debt_groups[group_index[name]]
        group["items"].append(item)
        group["ids"].append(one_line(item.get("编号")) or "无编号")
    for group in debt_groups:
        group["count"] = len(group["items"])
        group["restart"] = "重启" in group["name"]
        group["range"] = debt_range_label(group["items"])
    pile_counts = {}
    for item in open_items:
        pile_counts[item["pile"]] = pile_counts.get(item["pile"], 0) + 1
    debts_state = {
        "items": debt_items,
        "counts": debt_counts,
        "groups": debt_groups,
        "piles": pile_counts,
        "reconciled": len(anomalies) == 0,
        "anomalies": anomalies,
    }

    # ---------- requirements ----------
    ordered_reqs = sorted(
        enumerate(requirements_in),
        key=lambda pair: (strength_rank(pair[1].get("强度")),
                          requirement_number(pair[1].get("id")), one_line(pair[1].get("id")), pair[0]),
    )
    effective_pairs = [(i, item) for i, item in enumerate(requirements_in) if one_line(item.get("状态")) == "生效"]
    effective_sorted = sorted(
        effective_pairs,
        key=lambda pair: (requirement_number(pair[1].get("id")), one_line(pair[1].get("id")), pair[0]),
    )
    recent_reqs = sorted(
        effective_pairs,
        key=lambda pair: (requirement_number(pair[1].get("id")), one_line(pair[1].get("id")), pair[0]),
        reverse=True,
    )[:CARD_RECENT_REQUIREMENTS]

    def requirement_entry(item):
        short_rule = _requirement_short_rule(item)
        audience = _requirement_audience(item)
        declared_links = [one_line(x) for x in item.get("关联目标", []) if one_line(x)] if isinstance(item.get("关联目标"), list) else []
        declared_tasks = [one_line(x) for x in item.get("关联环节", []) if one_line(x)] if isinstance(item.get("关联环节"), list) else []
        scope_type = one_line(item.get("适用类型")) or ("目标" if declared_links else ("任务" if declared_tasks else "全局"))
        entry = dict(item)
        entry.update({
            "shortRule": short_rule,
            "shortRuleChars": len(short_rule),
            "audience": audience,
            "scopeType": scope_type,
            "scopeRefs": declared_links if scope_type == "目标" else (declared_tasks if scope_type == "任务" else []),
        })
        return entry

    effective_entries = [requirement_entry(item) for _i, item in effective_sorted]
    recent_entries = [requirement_entry(item) for _i, item in recent_reqs]
    req_totals = {
        "total": len(requirements_in),
        "activeCount": len(effective_entries),
        "shortRuleTotal": sum(len(_requirement_short_rule(item)) for item in requirements_in),
        "shortRuleActiveTotal": sum(entry["shortRuleChars"] for entry in effective_entries),
        "missingShortRule": sum(1 for entry in effective_entries
                                if entry["shortRuleChars"] == 0 or entry["shortRuleChars"] > REQUIREMENT_SHORT_RULE_MAX),
        "missingAudience": sum(1 for entry in effective_entries if len(entry["audience"]) == 0),
    }
    requirements_state = {
        "read": inputs["files"]["要求.json"]["read"],
        "items": requirements_in,
        "ordered": [item for _i, item in ordered_reqs],
        "effective": effective_entries,
        "recentAdded": recent_entries,
        "inactiveCount": len(requirements_in) - len(effective_entries),
        "totals": req_totals,
    }

    # ---------- decisions ----------
    recent_decisions = [
        {"id": one_line(item.get("id")), "结论": one_line(item.get("结论")),
         "日期": one_line(item.get("日期")), "影响面": one_line(item.get("影响面"))}
        for item in reversed(decisions_in[-RECENT_DECISIONS:])
    ]
    decisions_state = {
        "read": inputs["files"]["决策.json"]["read"],
        "items": decisions_in,
        "recent": recent_decisions,
        "recent3": [
            {"id": one_line(item.get("id")), "结论": one_line(item.get("结论"))}
            for item in reversed(decisions_in[-CARD_RECENT_DECISIONS:])
        ],
        "count": len(decisions_in),
    }

    # ---------- userDecisions（关键词规则原样：拍板/你定/用户确认；只在生成器实现一次） ----------
    user_decisions = []
    if isinstance(tree, dict) and isinstance(tree.get("goals"), list):
        for goal in tree["goals"]:
            if not isinstance(goal, dict):
                continue
            if one_line(goal.get("source")) == "candidate" and one_line(goal.get("title")) != "":
                user_decisions.append({
                    "kind": "goal-candidate",
                    "ref": one_line(goal.get("id")),
                    "text": one_line(goal.get("title")),
                    "basis": "目标候选待用户确认",
                })
    for item in open_items:
        joined = one_line(" ".join(one_line(item.get(key)) for key in ("标题", "内容", "影响", "下一步", "细节", "清偿批次")))
        hit = next((word for word in DECISION_WORDS if word in joined), "")
        if hit == "":
            continue
        user_decisions.append({
            "kind": "debt-user-decision",
            "ref": one_line(item.get("编号")) or "无编号",
            "text": one_line(item.get("标题")) or one_line(item.get("内容")) or "（未写）",
            "basis": hit,
        })

    controller = ledger.get("总控") if isinstance(ledger.get("总控"), dict) else {}
    meta = {
        "project": {"name": project_name(ledger, root), "rootHash": root_hash_of(root)},
        "batch": one_line(ledger.get("批次")),
        "batchText": batch_text(ledger.get("批次")),
        "round": controller.get("接手轮次"),
        "controller": controller,
        "ledgerFile": "账本.json",
    }

    state = {
        "schemaVersion": STATE_SCHEMA_VERSION,
        "generatorVersion": STATE_GENERATOR_VERSION,
        "inputs": {"hash": inputs["inputHash"], "files": inputs["files"]},
        "inputHash": inputs["inputHash"],
        "batch": one_line(ledger.get("批次")),
        "meta": meta,
        "ledger": ledger,
        "goalTree": tree,
        "goals": goals_state,
        "stages": stages_state,
        "debts": debts_state,
        "requirements": requirements_state,
        "decisions": decisions_state,
        "userDecisions": user_decisions,
        "evidence": evidence_state,
        "acceptance": acceptance,
        "checkpoints": inputs["checkpoints"],
        "stageEvents": inputs["stageEvents"],
        "idleEvents": inputs["idleEvents"],
        "runningEvents": inputs["runningEvents"],
        "missing": inputs["missing"],
    }
    state["views"] = {"discuss": _discuss_view_of(state)}
    return state


def _discuss_core_once(state, limits):
    """商讨卡核心六节：只从 state 字段裁剪渲染（不解析任何 Markdown）。返回 (text, flags)。"""
    stages = state["stages"]["items"]
    debts = state["debts"]["items"]
    reqs = state["requirements"]["items"]
    goals = state["goalTree"]
    req_cap = limits.get("req_cap")
    decision_cap = limits.get("decision_cap", HUMAN_LIMIT)
    name_cap = limits.get("name_cap")
    debt_cap = limits.get("debt_cap", PILE_BRIEF)
    compact_goals = limits.get("compact_goals", False)
    goal_title_cap = limits.get("goal_title_cap")
    max_running = limits.get("max_running")
    max_waiting = limits.get("max_waiting")
    max_conditional = limits.get("max_conditional")
    max_active_people = limits.get("max_active_people")
    max_nonrestart = limits.get("max_nonrestart")
    max_index = limits.get("max_index")
    max_inactive = limits.get("max_inactive", CARD_RECENT_WINDOWS)
    goal_accept_cap = limits.get("goal_accept_cap", 120)
    debt_owner_cap = limits.get("debt_owner_cap", 60)
    max_debt_codes = limits.get("max_debt_codes")
    max_goals = limits.get("max_goals")

    running = [item for item in stages if item.get("状态") in RUNNING]
    waiting = [item for item in stages if item.get("状态") == "待验收"]
    conditional = [item for item in stages if item.get("状态") == "conditional"]
    open_debt = [item for item in debts if one_line(item.get("状态")) == "未清"]
    batch = state["meta"].get("batchText") or "账本没写批次"

    lines = [
        "## 一、开工看板",
        "- 批次：%s" % batch,
        "- 在跑：%s" % (join_stages_limited(running, True, max_running) or "无"),
        "- 待验收：%s" % (join_stages_limited(waiting, False, max_waiting) or "无"),
        "- 有条件放行：%s" % (join_stages_limited(conditional, False, max_conditional) or "无"),
        "- 未清待处理：%s" % open_debt_status_text(open_debt, goals, debt_owner_cap, max_debt_codes),
        "- 进行中目标：%s" % active_goal_status_text(
            goals, goal_title_cap, goal_accept_cap, compact_goals, max_goals),
        "- 主线目标：%s" % main_goal_text(goals, goal_title_cap, compact_goals),
    ]
    lines.extend(["", "## 二、未清挂账"])
    if not open_debt:
        lines.append("- 无未清挂账。")
    else:
        lines.append("- 共 %d 笔，按清偿批次归类；重启类只列数量与编号范围。" % len(open_debt))
        nonrestart_shown = 0
        nonrestart_omitted = 0
        for group, items in group_open_debts(open_debt):
            if "重启" in group:
                lines.append("- %s（%d 笔；编号范围：%s）" % (
                    group, len(items), debt_range_label(items)))
                continue
            lines.append("- %s（%d 笔）" % (group, len(items)))
            for item in items:
                if max_nonrestart is not None and nonrestart_shown >= max_nonrestart:
                    nonrestart_omitted += 1
                    continue
                code = one_line(item.get("编号")) or "无编号"
                content = one_line(item.get("内容")) or one_line(item.get("标题"))
                short = clip_marked(content, debt_cap)[0] if debt_cap < PILE_BRIEF else debt_brief(content, PILE_BRIEF)
                lines.append("  - %s %s" % (code, short))
                nonrestart_shown += 1
        if nonrestart_omitted > 0:
            lines.append("- …另有 %d 笔非重启明细因超限已截短未列。" % nonrestart_omitted)

    lines.extend(["", "## 三、员工窗"])
    active_states = set(RUNNING) | {"待验收", "conditional"}
    active_with_pos = [(index, item) for index, item in enumerate(stages) if item.get("状态") in active_states]
    if not active_with_pos:
        lines.append("- 活跃：无。")
    else:
        lines.append("- 活跃 %d 个（全部活跃；在跑 / 待验收 / 有条件放行）：" % len(active_with_pos))
        active_shown = active_with_pos
        if max_active_people is not None and len(active_shown) > max_active_people:
            active_shown = active_shown[:max_active_people]
        for _index, stage in active_shown:
            lines.append(window_line(stage, name_cap))
        active_omitted = len(active_with_pos) - len(active_shown)
        if active_omitted > 0:
            lines.append("- …另有 %d 个活跃环节因超限已截短未列。" % active_omitted)
    candidates = recent_window_candidates(stages)
    if not candidates:
        lines.append("- 最近非活跃：无。")
    elif max_inactive <= 0:
        lines.append("- 最近非活跃：因超限已截短，%d 个有员工窗的非活跃环节未列。" % len(candidates))
    else:
        shown = candidates[:max_inactive]
        lines.append("- 最近非活跃（共 %d 个有员工窗，只列最近 %d 个）：" % (len(candidates), len(shown)))
        for stage in shown:
            lines.append(window_line(stage, name_cap))
        if max_inactive < CARD_RECENT_WINDOWS and len(candidates) > len(shown):
            lines.append("- …其余 %d 个非活跃员工窗因超限已截短未列。" % (len(candidates) - len(shown)))

    lines.extend(["", "## 四、最近口径"])
    recent_decisions = list(reversed(
        [item for item in state["decisions"]["items"] if isinstance(item, dict)][-CARD_RECENT_DECISIONS:]
    ))
    if not recent_decisions:
        lines.append("- 暂无口径。")
    else:
        for item in recent_decisions:
            lines.append(decision_line(item, decision_cap))

    lines.extend(["", "## 五、生效要求"])
    effective = [(index, item) for index, item in enumerate(reqs) if one_line(item.get("状态")) == "生效"]
    ordered_reqs = sorted(
        effective,
        key=lambda pair: (requirement_number(pair[1].get("id")), one_line(pair[1].get("id")), pair[0]),
    )
    if not ordered_reqs:
        lines.append("- 生效要求索引：无。")
    else:
        indexed = ordered_reqs if max_index is None else ordered_reqs[:max(0, max_index)]
        parts = []
        for _index, item in indexed:
            rid = one_line(item.get("id")) or "无编号"
            strength = one_line(item.get("强度"))
            parts.append(rid if strength == "" else "%s〔%s〕" % (rid, strength))
        index_text = " ".join(parts)
        if len(indexed) < len(ordered_reqs):
            index_text += " …等共 %d 条（已截短）" % len(ordered_reqs)
        lines.append("- 生效要求索引（共 %d 条）：%s" % (len(ordered_reqs), index_text))
        recent_reqs = sorted(
            effective,
            key=lambda pair: (requirement_number(pair[1].get("id")), one_line(pair[1].get("id")), pair[0]),
            reverse=True,
        )[:CARD_RECENT_REQUIREMENTS]
        lines.append("- 最近新增的 %d 条（编号最大的生效要求，列正文）：" % len(recent_reqs))
        for _index, item in recent_reqs:
            lines.append(requirement_brief(item, req_cap))
    inactive_count = len(reqs) - len(effective)
    if inactive_count > 0:
        lines.append("- 未生效或已被取代的 %d 条不列入索引，不抄正文。" % inactive_count)

    lines.extend(["", "## 六、账本查询入口"])
    entries = [
        ("工程根", "@@ROOT@@"),
        ("账本", "@@LEDGER@@"),
        ("挂账", "@@DEBTS@@"),
        ("决策", "@@DECISIONS@@"),
        ("要求", "@@REQUIREMENTS@@"),
        ("目标树", "@@GOALS@@"),
        ("简报", "@@BRIEF@@"),
        ("索引总览", "@@INDEX@@"),
        ("详版交接包（按需查）", "@@DETAIL@@"),
    ]
    for label, value in entries:
        lines.append("- %s：%s" % (label, value))

    # 与旧 JS readableBullets 同口径：本段是否有未标「已截短」的可读行
    def readable(heading, pattern):
        section = ""
        body = []
        for line in lines:
            if line.startswith("## "):
                section = heading if line == heading else ""
                continue
            if section != heading:
                continue
            hit = re.match(pattern, line)
            if hit is not None and "已截短" not in hit.group(2) and hit.group(2).strip() != "":
                body.append(hit)
        return len(body) > 0

    flags = {
        "decisionsReadable": readable("## 四、最近口径", r"^- ([^：\s]+)：(.+)$"),
        "requirementsReadable": readable("## 五、生效要求", r"^\s+- (R\d+)：(.+)$"),
    }
    return "\n".join(lines) + "\n", flags


def _discuss_view_of(state):
    """商讨卡核心视图（由 state 字段驱动，独立于接班卡模板；路径用占位符，不含本机绝对路径）。"""
    tried = ""
    flags = {"decisionsReadable": False, "requirementsReadable": False}
    chosen = None
    for item in _CARD_LIMIT_SCHEDULE:
        tried, flags = _discuss_core_once(state, item)
        if len(tried) <= CARD_LIMIT:
            chosen = tried
            break
    truncated = False
    if chosen is None:
        marker = "\n\n〔已截短：其余内容从略。〕\n"
        if len(marker) >= CARD_LIMIT:
            chosen = "已截短"[:CARD_LIMIT]
        else:
            chosen = tried[:CARD_LIMIT - len(marker)].rstrip() + marker
        truncated = True
    return {
        "coreLines": chosen.rstrip("\n").split("\n"),
        "decisionsReadable": flags["decisionsReadable"],
        "requirementsReadable": flags["requirementsReadable"],
        "truncated": truncated or ("已截短" in chosen),
    }


def state_json_text(state):
    return json.dumps(state, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="现状生成.py",
        description="唯一结构化现状生成器：一次读齐输入产出 state，并渲染 交接包.md/接班卡.md/现状.json（确定性、不调模型、不联网）")
    parser.add_argument("--registry", default=None,
                        help="项目登记表；省略时读环境变量 %s，再省略按 DSH_HOME 现算" % REGISTRY_ENV)
    parser.add_argument("--root", default=None,
                        help="工程根；省略时用登记表里的「默认」工程")
    parser.add_argument("--out", default=None,
                        help="详版输出文件；省略时写 <账本目录>\\交接包.md，只重定向详版")
    parser.add_argument("--card-out", default=None,
                        help="接班卡输出文件；省略时写 <账本目录>\\接班卡.md")
    parser.add_argument("--json", action="store_true",
                        help="只向 stdout 打结构化 state JSON（不写详情/接班卡/现状.json）")
    parser.add_argument("--state-out", default=None,
                        help="把 state JSON 原子写到该路径（不写真实账本数据）")
    parser.add_argument("--idle-event-file", default=None,
                        help="收工事件文件；省略时按 DSH_HOME 现算 <DSH_HOME>\\logs\\收工事件.jsonl（与看板同源）")
    parser.add_argument("--running-event-file", default=None,
                        help="开工事件文件；省略时与收工事件文件同目录的 开工事件.jsonl")
    args = parser.parse_args(argv)

    try:
        target = resolve_target(args)
        ledger_dir = os.path.dirname(target["ledger"])
        inputs = read_state_inputs(ledger_dir, args.idle_event_file or "", args.running_event_file or "")
        for name in ("账本.json", "挂账.json", "决策.json"):
            read = inputs["files"].get(name, {}).get("read")
            if read != "ok":
                raise PackageError(inputs["errors"].get(name) or ("%s 读不了：%s" % (name, os.path.join(ledger_dir, name))))
        state = build_state(inputs, target)
        state_text = state_json_text(state)
        state_out_path = (os.path.abspath(os.path.normpath(args.state_out)) if args.state_out else "")
        if state_out_path != "":
            write_text(state_out_path, state_text, prefix=".现状-", what="现状")
        if args.json:
            # 二进制写 UTF-8：Windows 文本模式不会把 \n 翻成 \r\n，stdout 与 --state-out 逐字节一致。
            sys.stdout.buffer.write(state_text.encode("utf-8"))
            sys.stdout.buffer.flush()
            return 0
        if state_out_path != "" and not args.out and not args.card_out:
            print("现状已写：%s（%d 字）" % (state_out_path, len(state_text)))
            return 0
        text = render(
            state["ledger"], state["debts"]["items"], state["decisions"]["items"], target,
            requirements=state["requirements"]["items"], checkpoints=state["checkpoints"],
            goals=state["goalTree"],
        )
        out = (os.path.abspath(os.path.normpath(args.out)) if args.out
               else os.path.abspath(os.path.join(ledger_dir, "交接包.md")))
        card_out = (os.path.abspath(os.path.normpath(args.card_out)) if args.card_out
                    else os.path.abspath(os.path.join(ledger_dir, CARD_FILE)))
        card_text = None
        card_error = ""
        try:
            card_text = render_card(
                state["ledger"], state["debts"]["items"], state["decisions"]["items"], target,
                requirements=state["requirements"]["items"], checkpoints=state["checkpoints"],
                goals=state["goalTree"], detail_path=out,
            )
        except Exception as error:  # 接班卡失败不挡详版落盘，下面仍先写详版再明确报失败
            card_error = "生成接班卡时出了意外（%s：%s）" % (
                type(error).__name__, one_line(error, 300))
        write_text(out, text)
        write_text(os.path.join(ledger_dir, STATE_FILE), state_text, prefix=".现状-", what="现状")
    except PackageError as error:
        sys.stderr.write("错误：%s\n" % one_line(error, 400))
        return 1
    except Exception as error:  # 兜底：任何意外都只打一行，不打 traceback
        sys.stderr.write("错误：生成交接包时出了意外（%s：%s）\n"
                         % (type(error).__name__, one_line(error, 300)))
        return 1

    print("交接包已写：%s（%d 行）" % (out, text.count("\n")))
    if card_text is None:
        print("接班卡失败：%s" % one_line(card_error or "没有生成接班卡", 300))
        return 1
    try:
        write_text(card_out, card_text, prefix=".接班卡-", what="接班卡")
    except PackageError as error:
        print("接班卡失败：%s" % one_line(error, 400))
        return 1
    except Exception as error:
        print("接班卡失败：写盘时出了意外（%s：%s）" % (
            type(error).__name__, one_line(error, 300)))
        return 1
    print("接班卡已写：%s（%d 字）" % (card_out, len(card_text)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
