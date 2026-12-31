#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""简报 v2：只消费 现状生成.py 的统一现状 state，出一页 ≤40 行的 简报.md。

状态口径的唯一实现在同目录 现状生成.py（read_state_inputs/build_state，与 交接包.md、接班卡.md、
现状.json 同一份 state）；本脚本不直接读四份账本 JSON，不重算批次、目标、待处理文本，
只保留 ≤40 行排版与必要的显示字段裁剪。只写 简报.md。
参数只有 --no-stamp：正文第二行不写生成时间，同输入同输出（P107，交接前后比对
简报是否最新时用得着）；缺省仍写时间。
首页只说人话：批次写「第 N 批」，接手轮次写「总控：第 N 任」，欠着的事写「待处理」。
同目录缺 现状生成.py 时打一行清晰的升级错误，退出码 1，不写 简报.md。
"""

import importlib.util
import os
import sys
import uuid
from datetime import datetime

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(BASE)
P_BRIEF = os.path.join(BASE, "简报.md")
STATE_SCRIPT = os.path.join(BASE, "现状生成.py")

MAX_LINES = 40
MANDATORY_INPUTS = ("账本.json", "挂账.json", "决策.json")


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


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


def load_state(ledger_dir):
    """导入同目录 现状生成.py，用它的 read_state_inputs/build_state 取统一 state。"""
    if not os.path.isfile(STATE_SCRIPT):
        raise RuntimeError(
            "缺少 现状生成.py（%s）。简报生成.py 已改为只消费统一现状，不再内置重算；"
            "请先升级：把安装包 安装\\账本\\现状生成.py 复制到本目录，"
            "或运行 python 成品\\升级.py --only <项目名> --yes（升级会先放 现状生成.py 再放 简报生成.py）。"
            % STATE_SCRIPT)
    try:
        spec = importlib.util.spec_from_file_location("_agentdesk_xianzhuang_shengcheng", STATE_SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    except Exception as error:
        raise RuntimeError("加载 现状生成.py 失败（%s：%s）：%s"
                           % (type(error).__name__, error, STATE_SCRIPT))
    inputs = module.read_state_inputs(ledger_dir)
    for name in MANDATORY_INPUTS:
        entry = inputs["files"].get(name) or {}
        if entry.get("read") not in ("ok", "missing"):
            raise RuntimeError(inputs["errors"].get(name)
                               or ("%s 读不了：%s" % (name, os.path.join(ledger_dir, name))))
    return module.build_state(inputs, {"root": ROOT})


def goal_and_debt_text(ordered, open_debt):
    """返回 (进行中目标状态, 未清待处理归属状态)，只排版 state 字段、不推下一步。"""
    active = [goal for goal in ordered if goal.get("status") == "active"]
    if not active:
        goal_txt = "无"
    else:
        parts = []
        for goal in active:
            acceptance = str(goal.get("acceptance") or "").strip() or "未写"
            parts.append("%s %s（验收口径：%s）" % (
                goal.get("number"), short(goal.get("title"), 60), short(acceptance, 80)))
        goal_txt = "；".join(parts)
    if not open_debt:
        return goal_txt, "0 笔"
    labels = {goal.get("id"): "%s %s" % (goal.get("number"), short(goal.get("title"), 40))
              for goal in ordered}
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
    try:
        state = load_state(BASE)
    except Exception as error:
        sys.stderr.write("错误：%s\n" % error)
        return 1

    stages = state["stages"]["items"]
    stage_view = state["stages"]
    meta = state["meta"]

    def running_label(stage):
        return "%s %s（%s）" % (stage.get("id"), stage.get("名称"), stage.get("状态"))

    def waiting_label(stage):
        return "%s %s" % (stage.get("id"), stage.get("名称"))

    running_txt = "、".join(running_label(stages[index]) for index in stage_view["runningIndexes"]) or "无"
    waiting_txt = "、".join(waiting_label(stages[index]) for index in stage_view["waitingIndexes"]) or "无"

    debt_view = state["debts"]
    open_debt = [item for item in debt_view["items"] if item.get("isOpen") is True]
    goal_txt, debt_owner_txt = goal_and_debt_text(state["goals"]["ordered"], open_debt)
    debt_txt = "%s（总共记过 %d 笔）" % (debt_owner_txt, debt_view["counts"]["total"])

    # 上一动作：最近一次 最近动作
    last = None
    for stage in stages:
        moment = stage.get("最近动作")
        if not moment:
            continue
        if last is None or str(moment) > str(last.get("最近动作")):
            last = stage
    if last is not None:
        last_txt = "%s %s · %s · %s" % (last.get("id"), last.get("名称"),
                                       last.get("状态"), last.get("最近动作"))
    else:
        last_txt = "无（账本里还没有环节）"

    head = [
        "# 简报 · %s" % meta["project"]["name"],
        stamp_line(no_stamp),
        "",
        "- 批次：%s" % (meta.get("batchText") or "第 1 批"),
        "- 总控：第 %s 任" % (meta.get("round") or 1),
        "- 在跑：%s" % running_txt,
        "- 待验收：%s" % waiting_txt,
        "- 未清待处理：%s" % debt_txt,
        "- 进行中目标：%s" % goal_txt,
        "- 上一动作：%s" % last_txt,
        "",
    ]

    detail = []
    detail.append("## 环节（%d）" % stage_view["counts"]["total"])
    detail.append("id | 名称 | 状态 | 退回 | 员工窗口 | 最近动作")
    for stage in stages:
        detail.append("%s | %s | %s | %s | %s | %s"
                      % (stage.get("id"), stage.get("名称"), stage.get("状态"),
                         stage.get("退回次数"), stage.get("员工窗口") or "-",
                         stage.get("最近动作")))
    if debt_view["counts"]["total"]:
        detail.append("")
        detail.append("## 待处理（未清 %d / 共 %d）" % (debt_view["counts"]["open"], debt_view["counts"]["total"]))
        detail.append("编号 | 内容 | 清偿批次 | 状态")
        for item in debt_view["items"]:
            detail.append("%s | %s | %s | %s"
                          % (item.get("编号"), short(item.get("内容") or item.get("标题"), 40),
                             item.get("清偿批次"), item.get("状态")))
    decisions = state["decisions"]
    if decisions["count"]:
        detail.append("")
        detail.append("## 决策（%d）" % decisions["count"])
        detail.append("id | 结论 | 影响面 | 批次")
        for item in decisions["items"]:
            detail.append("%s | %s | %s | %s"
                          % (item.get("id"), short(item.get("结论"), 40),
                             short(item.get("影响面"), 20), item.get("批次")))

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
