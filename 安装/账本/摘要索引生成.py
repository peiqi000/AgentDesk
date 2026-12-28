#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""账本摘要索引生成器（P162 / P163）：先扫摘要、要细节再下钻的派生视图。

只读 账本.json / 挂账.json / 决策.json / 要求.json，以及各环节的回执
（先认 环节.目录\\回执.md，找不到再按环节编号在 员工资料\\ 下找候选目录兜底）；
只写本目录 索引\\ 下的 5 个 md：
  01_总览.md      L1 总览（≤4000 字：计数 + 导航 + 原文入口）
  02_口径索引.md  全部决策 D，一行一条
  03_待处理索引.md 挂账，未清在前、已清在后
  04_环节索引.md  全部环节 P，带回执结论一句
  05_要求索引.md  全部要求 R，按强度 必须→应当→可以、同强度按 R 数字

要求.json 缺失、为空、坏 JSON、顶层不是数组都按空表处理，写「暂无要求」不报错。
支持 --no-stamp：不写生成时间，同输入同输出（逐字节一致）。
"""

import json
import os
import re
import sys
import uuid
from datetime import datetime

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(BASE)
P_LEDGER = os.path.join(BASE, "账本.json")
P_DEBT = os.path.join(BASE, "挂账.json")
P_DECISION = os.path.join(BASE, "决策.json")
P_REQ = os.path.join(BASE, "要求.json")
INDEX_DIR = os.path.join(BASE, "索引")

STAGES = ("未发", "已发", "进行中", "待验收", "pass", "conditional", "reject", "作废")
RUNNING = ("已发", "进行中")
REQ_STRENGTHS = ("必须", "应当", "可以")
REQ_OPTIONAL_FIELDS = ("代价", "用在哪", "不适用", "范围", "到期", "来源", "被取代为", "取代了")
SUMMARY_LIMIT = 120
OVERVIEW_LIMIT = 4000
LIST_LIMIT = 12


def one_line(value):
    return " ".join(("" if value is None else str(value)).split())


def read_json(path, default):
    if not os.path.exists(path):
        return default
    with open(path, "r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def read_requirements(path):
    """要求.json 缺失 / 空 / 坏 / 顶层不是数组 / 条目不是对象，一律按空表。"""
    if not os.path.isfile(path):
        return []
    try:
        with open(path, "r", encoding="utf-8-sig") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict)]


def write_text(path, text):
    """原子写：临时文件名带 pid + 随机后缀，UTF-8 无 BOM、LF。"""
    folder = os.path.dirname(path) or "."
    os.makedirs(folder, exist_ok=True)
    tmp = "%s.%d-%s.tmp" % (path, os.getpid(), uuid.uuid4().hex[:8])
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def stamp_line(no_stamp):
    if no_stamp:
        return "生成：（--no-stamp，未写时间戳）"
    return "生成：%s" % datetime.now().astimezone().isoformat(timespec="seconds")


def header(title, no_stamp):
    return [
        "# %s" % title,
        "",
        "> 自动生成，别手改，由 摘要索引生成.py 写。",
        "> 原文：账本\\账本.json / 账本\\挂账.json / 账本\\决策.json / 账本\\要求.json / "
        "账本\\简报.md，以及各环节目录下的 回执.md。",
        "> %s" % stamp_line(no_stamp),
        "",
    ]


def summary(value, limit=SUMMARY_LIMIT):
    """从原文取首句，或截断到约 limit 字；只截不改写，绝不编造。"""
    text = one_line(value)
    if not text:
        return ""
    if len(text) <= limit:
        return text
    cut = None
    for mark in ("。", "！", "？"):
        at = text.find(mark)
        if at != -1 and (cut is None or at < cut):
            cut = at
    # 首句太短（例如「成了。」）时宁可截到约 120 字，摘要有用些；仍是原文前缀。
    if cut is not None and cut + 1 <= limit and cut + 1 >= 20:
        return text[:cut + 1]
    if limit <= 1:
        return text[:limit]
    return text[:limit - 1] + "…"


def batch_text(batch):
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


def id_list(items, limit=LIST_LIMIT):
    """概览里的清单只列前 limit 个，多的折成「等 N 个」，控制总览字数。"""
    labels = []
    for item in items[:limit]:
        label = one_line(item.get("id")) or "无编号"
        name = one_line(item.get("名称"))
        if name:
            label += " " + (name if len(name) <= 30 else name[:29] + "…")
        state = one_line(item.get("状态"))
        if state:
            label += "（%s）" % state
        labels.append(label)
    if not labels:
        return "无"
    text = "、".join(labels)
    if len(items) > limit:
        text += " 等 %d 个" % len(items)
    return text


def extract_conclusion(text):
    """取回执.md「结论」小节（支持 `## 一、结论` 与 `## 结论`）的正文首段。"""
    lines = text.splitlines()
    start = None
    for i, line in enumerate(lines):
        stripped = line.strip()
        if not stripped.startswith("#"):
            continue
        if not re.match(r"^#{2,3}\s", stripped):
            continue
        title = stripped.lstrip("#").strip()
        if title == "结论" or re.match(r"^[一二三四五六七八九十]+[、.．]\s*结论", title):
            start = i + 1
            break
    if start is None:
        return ""
    collected = []
    rest = lines[start:]
    index = 0
    while index < len(rest):
        line = rest[index]
        index += 1
        stripped = line.strip()
        if stripped.startswith("#"):
            break
        if not stripped:
            if collected:
                break
            continue
        collected.append(stripped)
        if (stripped.startswith("- ") or stripped.startswith("* ")
                or re.match(r"^\d+[.、]\s", stripped)):
            break
    joined = one_line(" ".join(collected))
    if joined.endswith(("：", ":")):
        # 首段以冒号收尾（后面跟编号清单）时，再接上清单第一条，避免摘要只剩一句引子
        for line in rest[index:]:
            stripped = line.strip()
            if stripped.startswith("#"):
                break
            if stripped:
                collected.append(stripped)
                break
    return one_line(" ".join(collected))


def find_receipt(stage):
    """返回 (回执路径, 来源)：来源 direct / backup / None。

    先认 环节.目录\\回执.md；找不到再按环节编号前缀 <id>_ 在 员工资料\\ 下找候选目录：
    候选目录根下的 回执.md 优先，其次递归找 回执*.md（取最浅层、再按相对路径升序第一个）；
    多候选时优先有根 回执.md 的，再按目录名升序取最后一个。全程不依赖 mtime / 随机顺序。
    """
    rel_dir = one_line(stage.get("目录"))
    if rel_dir:
        rel_os = rel_dir.replace("\\", os.sep).replace("/", os.sep)
        path = os.path.join(ROOT, rel_os, "回执.md")
        if os.path.isfile(path):
            return path, "direct"
    sid = one_line(stage.get("id"))
    if not sid:
        return None, None
    base = os.path.join(ROOT, "员工资料")
    try:
        names = sorted(name for name in os.listdir(base)
                       if name.startswith(sid + "_")
                       and os.path.isdir(os.path.join(base, name)))
    except OSError:
        names = []
    root_hits = []
    nested_hits = []
    for name in names:
        folder = os.path.join(base, name, "")
        root_file = os.path.join(folder, "回执.md")
        if os.path.isfile(root_file):
            root_hits.append(root_file)
            continue
        best = None
        for current, dirs, files in os.walk(folder):
            dirs.sort()
            if best is not None:
                depth_now = os.path.relpath(current, folder).count(os.sep)
                if depth_now > best[0][0]:
                    dirs[:] = []
                    continue
            for fname in files:
                if not (fname.startswith("回执") and fname.endswith(".md")):
                    continue
                full = os.path.join(current, fname)
                rel = os.path.relpath(full, folder).replace(os.sep, "/")
                key = (rel.count("/"), rel)
                if best is None or key < best[0]:
                    best = (key, full)
        if best is not None:
            nested_hits.append((name, best[1]))
    if root_hits:
        return root_hits[-1], "backup"
    if nested_hits:
        nested_hits.sort(key=lambda item: item[0])
        return nested_hits[-1][1], "backup"
    return None, None


def receipt_summary(stage):
    """返回 (结论摘要, 状态标记)：状态标记为 hit / fallback / no_file / no_section。"""
    path, source = find_receipt(stage)
    if not path:
        return "", "no_file"
    try:
        with open(path, "r", encoding="utf-8-sig") as handle:
            text = handle.read()
    except OSError:
        return "", "no_section"
    conclusion = extract_conclusion(text)
    if not conclusion:
        return "", "no_section"
    mark = "hit" if source == "direct" else "fallback"
    return (summary(conclusion) or conclusion[:SUMMARY_LIMIT]), mark


def build_decision_index(decisions, no_stamp):
    lines = header("口径索引（D）", no_stamp)
    lines.append("共 %d 条口径，一行一条；摘要取自该条 结论 首句或截断。" % len(decisions))
    lines.append("")
    for item in decisions:
        did = one_line(item.get("id")) or "无编号"
        date = one_line(item.get("日期")) or "-"
        text = summary(item.get("结论")) or "（空）"
        lines.append("%s · %s · %s" % (did, date, text))
    return "\n".join(lines).rstrip("\n") + "\n"


def build_debt_index(debts, no_stamp):
    open_debt = [d for d in debts if one_line(d.get("状态")) == "未清"]
    rest = [d for d in debts if one_line(d.get("状态")) != "未清"]
    lines = header("待处理索引（G）", no_stamp)
    lines.append("未清 %d 条 / 总计 %d 条；未清在前（内容完整），已清在后（一行一句）。"
                 % (len(open_debt), len(debts)))
    lines.append("")
    lines.append("## 未清（%d）" % len(open_debt))
    if not open_debt:
        lines.append("无未清挂账")
    for item in open_debt:
        code = one_line(item.get("编号")) or "无编号"
        status = one_line(item.get("状态")) or "-"
        batch = one_line(item.get("清偿批次")) or "-"
        text = one_line(item.get("内容")) or "（空）"
        lines.append("%s · %s · %s · %s" % (code, status, batch, text))
    lines.append("")
    lines.append("## 已清（%d）" % len(rest))
    if not rest:
        lines.append("无已清挂账")
    for item in rest:
        code = one_line(item.get("编号")) or "无编号"
        status = one_line(item.get("状态")) or "-"
        batch = one_line(item.get("清偿批次")) or "-"
        text = summary(item.get("内容")) or "（空）"
        lines.append("%s · %s · %s · %s" % (code, status, batch, text))
    return "\n".join(lines).rstrip("\n") + "\n"


def build_stage_index(stages, no_stamp):
    lines = header("环节索引（P）", no_stamp)
    hit = 0
    fallback = 0
    miss = 0
    sectionless = 0
    rows = []
    for stage in stages:
        sid = one_line(stage.get("id")) or "无编号"
        state = one_line(stage.get("状态")) or "-"
        name = one_line(stage.get("名称")) or "-"
        action = one_line(stage.get("最近动作"))
        date = action[:10] if len(action) >= 10 else (action or "-")
        conclusion, mark = receipt_summary(stage)
        if mark in ("hit", "fallback"):
            hit += 1
            if mark == "fallback":
                fallback += 1
        elif mark == "no_file":
            miss += 1
            conclusion = "无回执"
        else:
            sectionless += 1
            conclusion = "回执无结论"
        rows.append("%s · %s · %s · %s · %s" % (sid, state, name, date, conclusion))
    lines.append("共 %d 个环节；回执命中 %d / 缺回执 %d%s；其中按编号兜底 %d。一行一条。"
                 % (len(stages), hit, miss,
                    (" / 回执无结论 %d" % sectionless) if sectionless else "",
                    fallback))
    lines.append("")
    lines.extend(rows)
    return ("\n".join(lines).rstrip("\n") + "\n"), hit, miss, sectionless, fallback


def strength_rank(value):
    text = one_line(value)
    return REQ_STRENGTHS.index(text) if text in REQ_STRENGTHS else len(REQ_STRENGTHS)


def requirement_number(value):
    hit = re.match(r"^R(\d+)$", one_line(value), re.IGNORECASE)
    return int(hit.group(1)) if hit is not None else float("inf")


def build_requirement_index(requirements, no_stamp):
    lines = header("要求索引（R）", no_stamp)
    items = sorted(
        requirements,
        key=lambda item: (strength_rank(item.get("强度")),
                          requirement_number(item.get("id")),
                          one_line(item.get("id"))),
    )
    if not items:
        lines.append("暂无要求")
        return "\n".join(lines).rstrip("\n") + "\n"
    lines.append("共 %d 条要求，按强度 必须→应当→可以、同强度按 R 数字排序。"
                 % len(items))
    lines.append("")
    for item in items:
        rid = one_line(item.get("id")) or "无编号"
        state = one_line(item.get("状态")) or "状态没写"
        strength = one_line(item.get("强度")) or "强度没写"
        body = one_line(item.get("要求")) or "（空）"
        line = "%s · %s · %s · %s" % (rid, state, strength, body)
        for name in REQ_OPTIONAL_FIELDS:
            value = one_line(item.get(name))
            if value:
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
            if value:
                line += "｜%s：%s" % (name, value)
        lines.append(line)
    return "\n".join(lines).rstrip("\n") + "\n"


def build_overview(ledger, debts, decisions, requirements, no_stamp):
    stages = [s for s in (ledger.get("环节") or []) if isinstance(s, dict)]
    open_debt = [d for d in debts if one_line(d.get("状态")) == "未清"]
    running = [s for s in stages if one_line(s.get("状态")) in RUNNING]
    waiting = [s for s in stages if one_line(s.get("状态")) == "待验收"]

    counts = {}
    for state in STAGES:
        counts[state] = sum(1 for s in stages if one_line(s.get("状态")) == state)
    for s in stages:
        state = one_line(s.get("状态"))
        if state and state not in counts:
            counts[state] = counts.get(state, 0) + 1
    count_text = " · ".join("%s %d" % (state, counts.get(state, 0))
                            for state in list(STAGES) + [k for k in counts if k not in STAGES])

    project = one_line(ledger.get("工程")) or "工程"
    raw_batch = one_line(ledger.get("批次"))
    human_batch = batch_text(raw_batch)
    batch_line = raw_batch or "-"
    if human_batch and raw_batch and human_batch != raw_batch:
        batch_line = "%s（%s）" % (human_batch, raw_batch)
    elif human_batch:
        batch_line = human_batch
    zk = ledger.get("总控") if isinstance(ledger.get("总控"), dict) else {}
    rounds = one_line(zk.get("接手轮次")) or "-"

    index_path = os.path.join("账本", "索引")
    req_line = ("%d 条" % len(requirements)) if requirements else "暂无要求"

    lines = header("总览（L1）", no_stamp)
    lines.extend([
        "- 工程：%s" % project,
        "- 批次：%s" % batch_line,
        "- 接手轮次：%s" % rounds,
        "- 环节：共 %d 个（%s）" % (len(stages), count_text),
        "- 挂账：未清 %d / 总 %d" % (len(open_debt), len(debts)),
        "- 决策：%d 条" % len(decisions),
        "- 要求：%s" % req_line,
        "- 在跑：%s" % id_list(running),
        "- 待验收：%s" % id_list(waiting),
        "",
        "## 索引页（L0，先扫摘要再下钻）",
        "",
        "- %s：全部决策口径 D，一行一条。" % os.path.join(index_path, "02_口径索引.md"),
        "- %s：挂账，未清在前、已清在后。" % os.path.join(index_path, "03_待处理索引.md"),
        "- %s：全部环节 P 与回执结论一句。" % os.path.join(index_path, "04_环节索引.md"),
        "- %s：全部要求 R，按强度 必须→应当→可以 排序。" % os.path.join(index_path, "05_要求索引.md"),
        "",
        "## 原文入口（相对工程根）",
        "",
        "- 账本\\账本.json：工程 / 批次 / 部分 / 环节 / 总控。",
        "- 账本\\挂账.json：待处理挂账（编号 / 内容 / 清偿批次 / 状态）。",
        "- 账本\\决策.json：口径、裁定与方案改动（D）。",
        "- 账本\\要求.json：用户要求（R；文件缺失或为空时按空表）。",
        "- 账本\\简报.md：≤40 行简报。",
        "- 员工资料\\<环节目录>\\回执.md：各环节的结论与判据实测原文。",
    ])
    text = "\n".join(lines).rstrip("\n") + "\n"
    if len(text) > OVERVIEW_LIMIT:
        raise ValueError("01_总览.md 超过 %d 字（%d 字）" % (OVERVIEW_LIMIT, len(text)))
    return text


def generate(no_stamp=False):
    ledger = read_json(P_LEDGER, {})
    if not isinstance(ledger, dict):
        ledger = {}
    debt = read_json(P_DEBT, [])
    if not isinstance(debt, list):
        debt = []
    debt = [item for item in debt if isinstance(item, dict)]
    decision = read_json(P_DECISION, [])
    if not isinstance(decision, list):
        decision = []
    decision = [item for item in decision if isinstance(item, dict)]
    requirements = read_requirements(P_REQ)

    stage_text, hit, miss, sectionless, fallback = build_stage_index(
        [s for s in (ledger.get("环节") or []) if isinstance(s, dict)], no_stamp)
    texts = [
        ("01_总览.md", build_overview(ledger, debt, decision, requirements, no_stamp)),
        ("02_口径索引.md", build_decision_index(decision, no_stamp)),
        ("03_待处理索引.md", build_debt_index(debt, no_stamp)),
        ("04_环节索引.md", stage_text),
        ("05_要求索引.md", build_requirement_index(requirements, no_stamp)),
    ]
    for name, text in texts:
        write_text(os.path.join(INDEX_DIR, name), text)
    return hit, miss, sectionless, fallback


def main(argv):
    no_stamp = False
    for flag in argv:
        if flag == "--no-stamp":
            no_stamp = True
        else:
            print("[失败] 不认识的参数：%s（只支持 --no-stamp）" % flag)
            return 2
    try:
        hit, miss, sectionless, fallback = generate(no_stamp)
    except Exception as error:
        sys.stderr.write("错误：生成摘要索引失败：%s\n" % one_line(error))
        return 1
    print("摘要索引已写：5 个文件（%s；回执命中 %d / 缺回执 %d%s；其中按编号兜底 %d）"
          % (INDEX_DIR, hit, miss,
             (" / 回执无结论 %d" % sectionless) if sectionless else "",
             fallback))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
