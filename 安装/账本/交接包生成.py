#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""交接包生成.py：兼容入口，无条件把整份工作委托给同目录 现状生成.py。

状态与文档的唯一实现是 账本\\现状生成.py；本脚本不再内置旧实现，只负责转发：
参数（--registry/--root/--out/--card-out/--json/--state-out）、stdout 文本、
输出文件落点（交接包.md、接班卡.md、现状.json）与退出码全部由 现状生成.py 决定。

同目录缺 现状生成.py 时打一行清晰错误（提示先升级/补齐文件），退出码 1，不写任何输出文件。
升级办法：把安装包 安装\账本\现状生成.py 复制到本目录，或运行
python 成品\升级.py --only <项目名> --yes（升级会先放 现状生成.py，再放 交接包生成.py 与 简报生成.py 等）。
"""

import os
import runpy
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
STATE_SCRIPT = os.path.join(BASE, "现状生成.py")


def main():
    if not os.path.isfile(STATE_SCRIPT):
        sys.stderr.write(
            "错误：缺少 现状生成.py（%s）。交接包生成.py 已改为委托 现状生成.py，不再内置旧实现；"
            "请先升级：把安装包 安装\\账本\\现状生成.py 复制到本目录，或运行 python 成品\\升级.py --only <项目名> --yes"
            "（升级会先放 现状生成.py 再放 交接包生成.py）。\n" % STATE_SCRIPT)
        return 1
    runpy.run_path(STATE_SCRIPT, run_name="__main__")
    return 0


if __name__ == "__main__":
    sys.exit(main())
