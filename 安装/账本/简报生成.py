#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""简报 v1：读 账本.json / 挂账.json（待处理）/ 决策.json / 目标树.json，出一页 ≤40 行的 简报.md。

只读四份 JSON，只写 简报.md。字段照工程根下的 总控\契约\账本-v1.md。
参数只有 --no-stamp：正文第二行不写生成时间，同输入同输出（P107，交接前后比对
简报是否最新时用得着）；缺省仍写时间。
首页只说人话：批次写「第 N 批」，接手轮次写「总控：第 N 任」，欠着的事写「待处理」。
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
P_GOAL = os.path.join(BASE, "目标树.json")
P_BRIEF = os.path.join(BASE, "简报.md")

MAX_LINES = 40
RUNNING = ("已发", "进行中")


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def read_json(path, default):
    if not os.path.exists(path):
        return default
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def write_text(path, text):
    """临时文件名带 pid + 随机后缀（P107）。

    固定 <path>.tmp 时两个进程同时重生成会抢同一个临时文件，一个报
    PermissionError、退出 1，而交接第②步是硬步骤（失败即中止）。
    """
    tmp = "%s.%d-%s.tmp" % (path, os.getpid(), uuid.uuid4().hex[:8])
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def stamp_line(no_stamp):
    """正文第二行：缺省写生成时间；--no-stamp 时一个字节都不随时间变。"""
    if no_stamp:
        return "生成：（--no-stamp，未写时间戳）　（只由 简报生成.py 写）"
    return "生成：%s　（只由 简报生成.py 写）" % now()


def short(s, n=60):
    s = "" if s is None else str(s)
    return s if len(s) <= n else s[:n] + "…"


def batch_text(batch):
    """内部批次号换成人话：B1 → 第 1 批；纯数字 2 或已写成「第3批」的也照「第 N 批」。没批次就空串。"""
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


def project_name(ledger):
    """工程名：账本.工程 优先，缺失时取工程根目录名；不写死任何工程名。"""
    name = ledger.get("工程")
    if isinstance(name, str) and name.strip():
        return name.strip()
    return os.path.basename(ROOT.rstrip("\\/")) or "工程"


def confirmed_ordered_goals(tree):
    """已确认目标的 G 编号顺序；树缺失、坏结构或不可达节点不列。"""
    if not isinstance(tree, dict) or not isinstance(tree.get("goals"), list):
        return []
    goals = []
    seen = set()
    for index, goal in enumerate(tree["goals"]):
        if not isinstance(goal, dict):
            continue
        gid = "" if goal.get("id") is None else str(goal.get("id")).strip()
        if gid == "" or gid in seen:
            continue
        if str(goal.get("source") or "").strip() != "confirmed":
            continue
        if str(goal.get("status") or "").strip() not in ("active", "achieved", "abandoned", "adjusted"):
            continue
        title = str(goal.get("title") or "").strip()
        if title == "":
            continue
        seen.add(gid)
        parent = str(goal.get("parentId") or "").strip() or None
        goals.append({"id": gid, "parent": parent, "title": title,
                      "status": str(goal.get("status") or "").strip(),
                      "raw": goal, "index": index})
    roots = [g for g in goals if g["parent"] is None]
    children = {}
    for g in goals:
        children.setdefault(g["parent"], []).append(g)
    for kids in children.values():
        kids.sort(key=lambda g: (str(g["raw"].get("createdAt") or ""), g["index"]))
    ordered = []

    def walk(goal, prefix):
        goal["number"] = prefix
        ordered.append(goal)
        for pos, kid in enumerate(children.get(goal["id"], []), 1):
            walk(kid, "%s.%d" % (prefix, pos))

    for pos, root in enumerate(roots, 1):
        walk(root, "G%d" % pos)
    return ordered


def goal_and_debt_text(goal_tree, open_debt):
    """返回 (进行中目标状态, 未清待处理归属状态)，只陈述事实、不推下一步。"""
    ordered = confirmed_ordered_goals(goal_tree)
    active = [g for g in ordered if g["status"] == "active"]
    if not active:
        goal_txt = "无"
    else:
        parts = []
        for goal in active:
            acceptance = str(goal["raw"].get("验收口径") or "").strip() or "未写"
            parts.append("%s %s（验收口径：%s）" % (
                goal["number"], short(goal["title"], 60), short(acceptance, 80)))
        goal_txt = "；".join(parts)
    if not open_debt:
        return goal_txt, "0 笔"
    labels = {g["id"]: "%s %s" % (g["number"], short(g["title"], 40)) for g in ordered}
    order = []
    groups = {}
    for item in open_debt:
        target = str(item.get("关联目标") or "").strip()
        key = target if target in labels else ""
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(item)
    parts = []
    for key in order:
        label = "未归属" if key == "" else labels[key]
        codes = [str(item.get("编号") or "").strip() or "无编号" for item in groups[key]]
        if len(codes) > 8:
            codes = codes[:8] + ["…等 %d 笔" % len(codes)]
        parts.append("%s：%s" % (label, "、".join(codes)))
    return goal_txt, "%d 笔（%s）" % (len(open_debt), "；".join(parts))


def main(argv):
    no_stamp = "--no-stamp" in argv
    for flag in argv:
        if flag != "--no-stamp":
            print("[失败] 不认识的参数：%s（只支持 --no-stamp）" % flag)
            return 2
    ledger = read_json(P_LEDGER, {})
    debt = read_json(P_DEBT, [])
    decision = read_json(P_DECISION, [])
    stages = ledger.get("环节") or []
    zk = ledger.get("总控") or {}

    batch = ledger.get("批次") or "B1"
    rounds = zk.get("接手轮次") or 1

    running = [s for s in stages if s.get("状态") in RUNNING]
    waiting = [s for s in stages if s.get("状态") == "待验收"]
    cond = [s for s in stages if s.get("状态") == "conditional"]
    open_debt = [d for d in debt if d.get("状态") == "未清"]

    def label(s):
        return "%s %s（%s）" % (s.get("id"), s.get("名称"), s.get("状态"))

    running_txt = "、".join(label(s) for s in running) if running else "无"
    waiting_txt = "、".join("%s %s" % (s.get("id"), s.get("名称"))
                           for s in waiting) if waiting else "无"
    # 待处理只算未清的；总条数（含已清）另写一笔，免得「待处理 127」读成「127 件还没办完」。
    try:
        goal_tree = read_json(P_GOAL, None)
    except Exception:
        goal_tree = None
    goal_txt, debt_owner_txt = goal_and_debt_text(goal_tree, open_debt)
    debt_txt = "%s（总共记过 %d 笔）" % (debt_owner_txt, len(debt))

    # 上一动作：最近一次 最近动作
    last = None
    for s in stages:
        t = s.get("最近动作")
        if not t:
            continue
        if last is None or str(t) > str(last.get("最近动作")):
            last = s
    if last is not None:
        last_txt = "%s %s · %s · %s" % (last.get("id"), last.get("名称"),
                                       last.get("状态"), last.get("最近动作"))

    else:
        last_txt = "无（账本里还没有环节）"

    head = [
        "# 简报 · %s" % project_name(ledger),
        stamp_line(no_stamp),
        "",
        "- 批次：%s" % (batch_text(batch) or batch),
        "- 总控：第 %s 任" % rounds,
        "- 在跑：%s" % running_txt,
        "- 待验收：%s" % waiting_txt,
        "- 未清待处理：%s" % debt_txt,
        "- 进行中目标：%s" % goal_txt,
        "- 上一动作：%s" % last_txt,
        "",
    ]

    detail = []
    detail.append("## 环节（%d）" % len(stages))
    detail.append("id | 名称 | 状态 | 退回 | 员工窗口 | 最近动作")
    for s in stages:
        detail.append("%s | %s | %s | %s | %s | %s"
                      % (s.get("id"), s.get("名称"), s.get("状态"),
                         s.get("退回次数"), s.get("员工窗口") or "-",
                         s.get("最近动作")))
    if debt:
        detail.append("")
        detail.append("## 待处理（未清 %d / 共 %d）" % (len(open_debt), len(debt)))
        detail.append("编号 | 内容 | 清偿批次 | 状态")
        for d in debt:
            detail.append("%s | %s | %s | %s"
                          % (d.get("编号"), short(d.get("内容") or d.get("标题"), 40),
                             d.get("清偿批次"), d.get("状态")))
    if decision:
        detail.append("")
        detail.append("## 决策（%d）" % len(decision))
        detail.append("id | 结论 | 影响面 | 批次")
        for d in decision:
            detail.append("%s | %s | %s | %s"
                          % (d.get("id"), short(d.get("结论"), 40),
                             short(d.get("影响面"), 20), d.get("批次")))

    room = MAX_LINES - len(head) - 1  # 留一行给“省略”
    kept = []
    dropped = 0
    for line in detail:
        if len(kept) < room:
            kept.append(line)
        else:
            dropped += 1
    if dropped:
        kept.append("（还有 %d 行没放进这一页，看 账本\\ 下的 JSON）" % dropped)

    lines = head + kept
    if len(lines) > MAX_LINES:
        lines = lines[:MAX_LINES]
    text = "\n".join(lines) + "\n"
    write_text(P_BRIEF, text)
    print("简报已写：%s（%d 行）" % (P_BRIEF, len(lines)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
