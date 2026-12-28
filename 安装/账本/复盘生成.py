#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""复盘生成：只产出「经验候选」，不列历史。

一份复盘只装能复用的话：什么情况下用（触发）、怎么做（做法）、凭什么（依据）。
脚本负责从流水 / 决策 / 待处理里把候选挖出来、把「触发」和「依据」填好；
「做法」留给总控写一句——补完就是定稿，没补的就是候选。

用法（在工程根或任意目录跑，脚本按自身位置推账本）：

    python 账本\\复盘生成.py                  # 写 总控\\成品\\复盘-<批次>.md
    python 账本\\复盘生成.py --out <路径>
    python 账本\\复盘生成.py --json           # 给看板按钮用：{ok, path, chars, candidates}
"""

import argparse
import io
import json
import os
import re
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
P_LEDGER = os.path.join(HERE, "账本.json")
P_DEBT = os.path.join(HERE, "挂账.json")
P_DECISION = os.path.join(HERE, "决策.json")
P_EVENT = os.path.join(HERE, "环节事件.jsonl")

CONCLUSION_LIMIT = 120
MAX_PER_GROUP = 8


def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def one_line(text, limit=CONCLUSION_LIMIT):
    value = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(value) > limit:
        value = value[:limit] + "…"
    return value


def load_json(path, default):
    if not os.path.isfile(path):
        return default
    try:
        with io.open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except Exception:
        return default


def load_events(path):
    rows = []
    if not os.path.isfile(path):
        return rows
    with io.open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except Exception:
                continue
    return rows


def batch_text(batch):
    return "第 %s 批" % str(batch).lstrip("Bb") if batch else ""


def default_out(batch):
    name = "复盘-%s-候选.md" % (str(batch) or "未命名")
    return os.path.join(ROOT, "总控", "成品", name)


def build(ledger, debt, decision, events):
    stages = [item for item in (ledger.get("环节") or []) if isinstance(item, dict)]
    total = len(stages)
    voided = sum(1 for item in stages if one_line(item.get("状态")) == "作废")
    passed = sum(1 for item in stages if one_line(item.get("状态")) == "pass")
    active = total - voided or 1
    back = [item for item in stages if int(item.get("退回次数") or 0) >= 1]
    back_total = sum(int(item.get("退回次数") or 0) for item in stages)
    open_debt = [item for item in debt if one_line(item.get("状态")) != "已清"]
    cleared = [item for item in debt if one_line(item.get("状态")) == "已清"]

    def note_of(stage_id):
        notes = [one_line(item.get("note"), 60) for item in events
                 if one_line(item.get("id")) == stage_id and one_line(item.get("note"))]
        return notes[-1] if notes else ""

    pits, rules, methods, calls = [], [], [], []

    event_ids = set(one_line(item.get("id")) for item in events)
    for item in back:
        sid = one_line(item.get("id"))
        if event_ids and sid not in event_ids:
            continue
        pits.append({
            "title": "%s 被打回 %d 次" % (sid, int(item.get("退回次数") or 1)),
            "trigger": "再做与 %s 同类的活" % one_line(item.get("名称")) if one_line(item.get("名称")) else "再做同类活",
            "basis": "账本退回次数=%d%s" % (int(item.get("退回次数") or 1),
                                            "；最后一条流水：%s" % note_of(sid) if note_of(sid) else ""),
        })

    for item in cleared[-12:]:
        methods.append({
            "title": one_line(item.get("标题") or item.get("内容") or "已清项", 40),
            "trigger": "同类问题再次出现时",
            "basis": "待处理 %s 已清：%s" % (one_line(item.get("编号")), one_line(item.get("内容") or item.get("标题"))),
        })

    for item in decision[-40:]:
        text = one_line(item.get("结论"))
        if not text:
            continue
        if re.search(r"口径|一律|必须|不要|只能|禁止|约定", text):
            calls.append({
                "title": text if len(text) <= 40 else text[:40] + "…",
                "trigger": "遇到两种做法都说得通时",
                "basis": "决策 %s（%s）：%s" % (one_line(item.get("编号")), one_line(item.get("日期")), text),
            })

    if open_debt:
        rules.append({
            "title": "还有 %d 条待处理没清" % len(open_debt),
            "trigger": "下次开工前",
            "basis": "见 账本\\挂账.json：" + "、".join(one_line(x.get("编号")) for x in open_debt[:5]),
        })

    return {
        "total": total, "passed": passed, "voided": voided,
        "pct": 100.0 * passed / active, "back": back_total,
        "groups": [("规则", rules), ("坑", pits), ("方法", methods), ("判断", calls)],
    }


def render(model, ledger, batch):
    lines = []
    lines.append("# 复盘 · %s · %s" % (one_line(ledger.get("工程")) or "工程",
                                       batch_text(batch) or "（没有批次）"))
    lines.append("")
    lines.append("> 只收经验，不列历史：每条写清什么时候用、怎么做、凭什么。"
                 "「做法」还空着的是候选，补一句话就算定稿。")
    lines.append("")

    letters = {"规则": "R", "坑": "P", "方法": "M", "判断": "J"}
    count = 0
    for name, items in model["groups"]:
        lines.append("## %s" % name)
        lines.append("")
        if not items:
            lines.append("（这次没有）")
            lines.append("")
            continue
        for index, item in enumerate(items[:MAX_PER_GROUP], start=1):
            count += 1
            lines.append("### %s%d %s" % (letters[name], index, item["title"]))
            lines.append("")
            lines.append("- 触发：%s" % item["trigger"])
            lines.append("- 做法：_待补一句_")
            lines.append("- 依据：%s" % item["basis"])
            lines.append("")

    lines.append("## 数据（只做核对，不算复盘内容）")
    lines.append("")
    lines.append("- 环节 %d 个（pass %d、作废 %d），通过率 %.1f%%；累计退回 %d 次"
                 % (model["total"], model["passed"], model["voided"], model["pct"], model["back"]))
    lines.append("- 生成：%s" % now_iso())
    lines.append("")
    return "\n".join(lines), count


def main(argv):
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--out", default="")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    if not os.path.isfile(P_LEDGER):
        message = "读不到账本：%s" % P_LEDGER
        if args.json:
            print(json.dumps({"ok": False, "error": message}, ensure_ascii=False))
        else:
            print("错误：%s" % message, file=sys.stderr)
        return 1

    ledger = load_json(P_LEDGER, {})
    debt = [item for item in load_json(P_DEBT, []) if isinstance(item, dict)]
    decision = [item for item in load_json(P_DECISION, []) if isinstance(item, dict)]
    events = load_events(P_EVENT)
    batch = one_line(ledger.get("批次"))

    model = build(ledger, debt, decision, events)
    text, count = render(model, ledger, batch)
    out = args.out or default_out(batch)
    folder = os.path.dirname(out)
    if folder and not os.path.isdir(folder):
        os.makedirs(folder)
    with io.open(out, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)

    if args.json:
        print(json.dumps({"ok": True, "path": out, "chars": len(text), "candidates": count},
                         ensure_ascii=False))
    else:
        print("复盘：%s" % out)
        print("字数：%d　候选：%d 条（补完做法即定稿）" % (len(text), count))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
