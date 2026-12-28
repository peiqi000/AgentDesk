# -*- coding: utf-8 -*-
"""
check_docx.py —— 校验一份 docx 是否真的符合本 skill 的中文排版规格

    python check_docx.py 文件.docx

这是"排版有没有生效"的客观体检：把 references/typography-spec.md 里的每条规格
写成断言，逐条 ✓/✗。生成完文档后跑一次，比肉眼翻几页靠谱得多。
（结构与 XML 合法性另有校验：skills/docx/scripts/office/validate.py）

只查 XML，**不导 PDF、不启动 Word**。

退出码：全部通过 0，有失败 1。
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _docx as D  # noqa: E402
import xml.etree.ElementTree as ET  # noqa: E402

CONTENT_W = 8334           # A4 11906 - 左 1531 - 右 1531 - 装订线 510
LINE_125 = 300

# 样式白名单：模板只该有这些（build_reference.py 的产物）
KEEP_STYLE_IDS = {"Normal", "Heading1", "Heading2", "Heading3", "Heading4",
                  "Caption", "TableText", "Hyperlink", "Table",
                  "DefaultParagraphFont", "NoList"}

# styleId -> 期望规格（字号用半磅值；before/after/line/beforeLines 单位见 OOXML）
STYLE_SPEC = {
    "Normal": dict(font="Times New Roman/宋体", sz=24, line=LINE_125, jc="both",
                   before=0, after=0),
    "Heading1": dict(font="Arial/黑体", sz=36, bold=False, jc="center", color="000000",
                     beforeLines="100", keepNext=True, pageBreak=True),
    "Heading2": dict(font="Arial/黑体", sz=32, bold=False, color="000000",
                     before=240, after=240, line=LINE_125),
    "Heading3": dict(font="Times New Roman/宋体", sz=28, bold=True, color="000000",
                     before=120, after=120, line=LINE_125),
    "Heading4": dict(font="Times New Roman/宋体", sz=24, bold=False, color="000000",
                     before=120, after=120, line=LINE_125),
    "Caption": dict(font="Times New Roman/宋体", sz=21, jc="center",
                    before=120, after=0, line=LINE_125),
    "TableText": dict(font="Times New Roman/宋体", sz=21, before=0, after=0, line=LINE_125),
    "Hyperlink": dict(color="0563C1"),
}

OK = "\u2713"
BAD = "\u2717"
_fail = []
_pass = [0]


def check(ok, label, detail=""):
    if ok:
        _pass[0] += 1
        print("  %s %s" % (OK, label))
    else:
        _fail.append(label)
        print("  %s %s%s" % (BAD, label, ("   -> " + detail) if detail else ""))
    return ok


def aq(el, name):
    return el.get(D.q(name)) if el is not None else None


def style_map(styles_root):
    return {s.get(D.q("styleId")): s for s in styles_root.findall(D.q("style"))}


def run_font(rPr):
    rf = rPr.find(D.q("rFonts")) if rPr is not None else None
    if rf is None:
        return None
    return "%s/%s" % (aq(rf, "ascii"), aq(rf, "eastAsia"))


def spec_state(st):
    """把一个样式元素压成可比较的字典。"""
    pPr = st.find(D.q("pPr"))
    rPr = st.find(D.q("rPr"))
    sp = pPr.find(D.q("spacing")) if pPr is not None else None
    ind = pPr.find(D.q("ind")) if pPr is not None else None
    jc = pPr.find(D.q("jc")) if pPr is not None else None
    szel = rPr.find(D.q("sz")) if rPr is not None else None
    return {
        "font": run_font(rPr),
        "sz": int(aq(szel, "val") or 0) if szel is not None else None,
        "bold": rPr is not None and rPr.find(D.q("b")) is not None,
        "color": aq(rPr.find(D.q("color")), "val") if rPr is not None
        and rPr.find(D.q("color")) is not None else None,
        "jc": aq(jc, "val"),
        "before": aq(sp, "before"),
        "after": aq(sp, "after"),
        "line": aq(sp, "line"),
        "beforeLines": aq(sp, "beforeLines"),
        "firstLine": aq(ind, "firstLine"),
        "left": aq(ind, "left"),
        "right": aq(ind, "right"),
        "hanging": aq(ind, "hanging"),
        "keepNext": pPr is not None and pPr.find(D.q("keepNext")) is not None,
        "pageBreak": pPr is not None and pPr.find(D.q("pageBreakBefore")) is not None,
    }


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    path = sys.argv[1]
    names, parts = D.read_zip(path)
    print("校验 %s" % path)

    doc_xml = parts["word/document.xml"].decode("utf-8")
    doc = D.parse(parts["word/document.xml"])
    body = doc.find(D.q("body"))

    # ------------------------------------------------ A 结构
    print("\n[A] 结构与页眉页脚")
    hf = [n for n in names if n.startswith("word/header") or n.startswith("word/footer")]
    check(not hf, "无页眉页脚零件", "发现 %s" % hf)
    check("headerReference" not in doc_xml and "footerReference" not in doc_xml,
          "正文里没有 headerReference / footerReference")
    for need in ("word/styles.xml", "word/settings.xml"):
        check(need in parts, "存在 %s" % need)

    sect = body.findall(D.q("sectPr"))[-1]
    pg = sect.find(D.q("pgSz"))
    mar = sect.find(D.q("pgMar"))
    print("\n[A2] 页面（按参照件：上 3.4cm / 下 2.5cm / 左右 2.7cm / 装订线 0.9cm）")
    check(aq(pg, "w") == "11906" and aq(pg, "h") == "16838",
          "A4 纸张 11906x16838 twips", "实际 %s x %s" % (aq(pg, "w"), aq(pg, "h")))
    check(aq(mar, "top") == "1928", "上边距 1928 twips (3.4cm)", str(aq(mar, "top")))
    check(aq(mar, "bottom") == "1418", "下边距 1418 twips (2.5cm)", str(aq(mar, "bottom")))
    check((aq(mar, "left"), aq(mar, "right")) == ("1531", "1531"),
          "左右边距 1531 twips (2.7cm)", str((aq(mar, "left"), aq(mar, "right"))))
    check(aq(mar, "gutter") == "510", "装订线 510 twips (0.9cm)", str(aq(mar, "gutter")))

    # ------------------------------------------------ B 样式库
    print("\n[B] 样式库只留最小集")
    styles_root = D.parse(parts["word/styles.xml"])
    smap = style_map(styles_root)
    got_ids = set(smap)
    extra = sorted(got_ids - KEEP_STYLE_IDS)
    missing = sorted(KEEP_STYLE_IDS - got_ids - {"NoList"})
    check(not extra, "样式库里没有白名单外的样式", "多出 %s" % extra)
    check(not missing, "四级标题 / 题注 / 表内文字 / 正文样式齐全", "缺少 %s" % missing)
    st_text = parts["word/styles.xml"].decode("utf-8")
    themes = re.findall(r'w:(?:themeColor|asciiTheme|hAnsiTheme|eastAsiaTheme|cstheme)',
                        st_text)
    check(not themes, "样式里没有主题字体/主题色（不受 Word 主题影响）",
          "%d 处 %s" % (len(themes), sorted(set(themes))))
    plain_colors = set()
    for st in styles_root.findall(D.q("style")):
        for c in st.iter(D.q("color")):
            plain_colors.add(c.get(D.q("val")))
    check(plain_colors <= {"000000", "0563C1"},
          "样式里的颜色只有纯黑与超链接蓝", "实际 %s" % sorted(plain_colors))

    # 默认样式与样式继承链（模板剪过样式，这里防止剪断 basedOn/next/link）
    def defaults(typ):
        return [s.get(D.q("styleId")) for s in styles_root.findall(D.q("style"))
                if s.get(D.q("type")) == typ and s.get(D.q("default")) == "1"]
    check(defaults("paragraph") == ["Normal"], "默认段落样式唯一且是 Normal",
          str(defaults("paragraph")))
    check(len(defaults("table")) == 1, "默认表格样式唯一", str(defaults("table")))
    check(defaults("character") == ["DefaultParagraphFont"], "默认字符样式正确",
          str(defaults("character")))
    broken = []
    for st in styles_root.findall(D.q("style")):
        for tag in ("basedOn", "next", "link"):
            v = aq(st.find(D.q(tag)), "val")
            if v and v not in got_ids:
                broken.append("%s.%s->%s" % (st.get(D.q("styleId")), tag, v))
    check(not broken, "样式继承链没有断链（basedOn/next/link 都指向存在的样式）",
          str(broken))

    used = set()
    for n in ("word/document.xml", "word/footnotes.xml", "word/endnotes.xml",
              "word/comments.xml"):
        if n in parts:
            used |= set(re.findall(r'w:(?:rStyle|pStyle|tblStyle) w:val="([^"]+)"',
                                   parts[n].decode("utf-8")))
    dangling = sorted(used - got_ids)
    check(not dangling, "正文没有引用到不存在的样式（不悬空）", "悬空 %s" % dangling)

    # ------------------------------------------------ C 样式规格
    print("\n[C] 关键样式规格（参照件：四级标题 + 图表 + 正文）")
    for sid, want in STYLE_SPEC.items():
        st = smap.get(sid)
        if st is None:
            check(False, "样式 %s 存在" % sid)
            continue
        got = spec_state(st)
        bad = []
        for k, v in want.items():
            g = got.get(k)
            if k == "sz":
                if g != v:
                    bad.append("sz=%s(期望%s)" % (g, v))
            elif k in ("before", "after", "line", "firstLine", "left", "right", "hanging"):
                if g is not None and int(g) != int(v):
                    bad.append("%s=%s(期望%s)" % (k, g, v))
                elif g is None and int(v) != 0:
                    bad.append("%s缺(期望%s)" % (k, v))
            elif k in ("bold", "keepNext", "pageBreak"):
                if bool(g) != bool(v):
                    bad.append("%s=%s(期望%s)" % (k, g, v))
            else:
                if g != v:
                    bad.append("%s=%s(期望%s)" % (k, g, v))
        check(not bad, "样式 %s 符合规格" % sid, "; ".join(bad))

    tbl_style = smap.get("Table")
    borders = (tbl_style.find(D.q("tblPr")).find(D.q("tblBorders"))
               if tbl_style is not None and tbl_style.find(D.q("tblPr")) is not None
               else None)
    def bd(side):
        return aq(borders.find(D.q(side)), "val") if borders is not None else None
    check(bd("top") == "single" and bd("bottom") == "single"
          and bd("left") == "none" and bd("insideV") == "none",
          "Table 样式是三线表（上下线有、竖线无）",
          "top=%s bottom=%s left=%s insideV=%s" % (bd("top"), bd("bottom"),
                                                   bd("left"), bd("insideV")))

    # ------------------------------------------------ D 表格
    print("\n[D] 表格")
    tables = body.findall(D.q("tbl"))
    print("   （共 %d 张表）" % len(tables))
    if not tables:
        print("   （文档里没有表格，跳过）")
    for ti, tbl in enumerate(tables, 1):
        tblPr = tbl.find(D.q("tblPr"))
        w = tblPr.find(D.q("tblW"))
        check(aq(w, "type") == "dxa" and int(aq(w, "w")) == CONTENT_W,
              "表 %d 宽度 = 版心宽 %d twips" % (ti, CONTENT_W),
              "实际 %s/%s" % (aq(w, "type"), aq(w, "w")))
        lay = tblPr.find(D.q("tblLayout"))
        check(aq(lay, "type") == "fixed", "表 %d 固定布局（列宽不被内容撑变）" % ti)
        ind = tblPr.find(D.q("tblInd"))
        check(ind is not None and aq(ind, "w") == "110" and aq(ind, "type") == "dxa",
              "表 %d 左缩进 110 twips（表格边框与正文左边界齐平）" % ti,
              "实际 %s" % (aq(ind, "w") if ind is not None else None))
        tb = tblPr.find(D.q("tblBorders"))
        check(aq(tb.find(D.q("top")), "sz") == "12"
              and aq(tb.find(D.q("bottom")), "sz") == "12"
              and aq(tb.find(D.q("insideV")), "val") == "none"
              and aq(tb.find(D.q("insideH")), "val") == "none",
              "表 %d 三线表（上下线 1.5 磅、无内部框线）" % ti)
        grid = [int(aq(g, "w")) for g in tbl.find(D.q("tblGrid")).findall(D.q("gridCol"))]
        check(sum(grid) == CONTENT_W, "表 %d 列宽之和 = 版心宽" % ti, str(grid))

        rows = tbl.findall(D.q("tr"))
        trPr0 = rows[0].find(D.q("trPr"))
        check(trPr0 is not None and trPr0.find(D.q("tblHeader")) is not None,
              "表 %d 首行设为重复表头" % ti)
        ok_w = ok_sz = ok_line = ok_bar = ok_shd = ok_style = True
        for ri, row in enumerate(rows):
            s = 0
            for tc in row.findall(D.q("tc")):
                tcPr = tc.find(D.q("tcPr"))
                s += int(aq(tcPr.find(D.q("tcW")), "w") or 0)
                if tcPr.find(D.q("shd")) is not None:
                    ok_shd = False                     # 三线表没有底纹
                bar = tcPr.find(D.q("tcBorders"))
                if ri == 0:
                    if bar is None or aq(bar.find(D.q("bottom")), "sz") != "8":
                        ok_bar = False                 # 栏目线 1 磅
                elif bar is not None:
                    ok_bar = False
                for p in tc.findall(D.q("p")):
                    pPr = p.find(D.q("pPr"))
                    pst = aq(pPr.find(D.q("pStyle")) if pPr is not None else None, "val")
                    if pst != "TableText":
                        ok_style = False
                    sp = pPr.find(D.q("spacing")) if pPr is not None else None
                    if not (sp is not None and aq(sp, "line") == str(LINE_125)
                            and aq(sp, "before") == "0" and aq(sp, "after") == "0"):
                        ok_line = False
                    for r in p.iter(D.q("r")):
                        rPr = r.find(D.q("rPr"))
                        if rPr is None or aq(rPr.find(D.q("sz")), "val") != "21":
                            ok_sz = False
            if s != CONTENT_W:
                ok_w = False
        check(ok_w, "表 %d 每行单元格宽度之和 = 版心宽" % ti)
        check(ok_style, "表 %d 单元格段落用「表内文字」样式" % ti)
        check(ok_sz, "表 %d 单元格文字五号(21 半磅)" % ti)
        check(ok_line, "表 %d 单元格行距 1.25 倍 + 段前后 0" % ti)
        check(ok_bar, "表 %d 表头行有 1 磅栏目线" % ti)
        check(ok_shd, "表 %d 无底纹（三线表）" % ti)

        # 首列：短标签（序号/编号）自动居中；长文字不能被当成序号列居中。
        col0 = []
        jc0 = None
        for row in rows[1:]:
            tcs = row.findall(D.q("tc"))
            if not tcs:
                continue
            col0.append("".join(t.text or "" for t in tcs[0].iter(D.q("t"))).strip())
            if jc0 is None:
                p0 = tcs[0].find(D.q("p"))
                if p0 is not None:
                    ppr = p0.find(D.q("pPr"))
                    j = ppr.find(D.q("jc")) if ppr is not None else None
                    jc0 = aq(j, "val")
        if col0 and any(col0):
            if all(0 < len(t) <= 8 for t in col0):
                check(jc0 == "center", "表 %d 首列是短标签列 -> 居中" % ti,
                      "实际 %s" % jc0)
            else:
                print("   · 表 %d 首列是长文字列，对齐=%s（有对齐行时以作者为准）"
                      % (ti, jc0))

    # ------------------------------------------------ E 题注
    print("\n[E] 图表题注")
    caps = 0
    bad_cap = []
    for p in body.iter(D.q("p")):
        pPr = p.find(D.q("pPr"))
        st = aq(pPr.find(D.q("pStyle")) if pPr is not None else None, "val")
        if st != "Caption":
            continue
        caps += 1
        sp = pPr.find(D.q("spacing"))
        jc = aq(pPr.find(D.q("jc")), "val")
        if jc != "center":
            bad_cap.append("居中")
        if sp is None or aq(sp, "line") != str(LINE_125):
            bad_cap.append("行距")
        for r in p.iter(D.q("r")):
            rPr = r.find(D.q("rPr"))
            if rPr is None or aq(rPr.find(D.q("sz")), "val") != "21":
                bad_cap.append("五号")
    if caps:
        check(not bad_cap, "题注：Caption 样式 + 宋体五号居中 + 1.25 倍行距",
              ",".join(sorted(set(bad_cap))))
    else:
        print("   · 文档里没有题注（表题/图题），跳过")

    # ------------------------------------------------ F 正文缩进
    print("\n[F] 正文缩进与列表")
    n_body = n_bad_body = n_list_bad = n_list = n_ref = n_ref_bad = 0
    for p in body.findall(D.q("p")):
        pPr = p.find(D.q("pPr"))
        if pPr is None:
            continue
        if pPr.find(D.q("pStyle")) is not None:
            continue
        ind = pPr.find(D.q("ind"))
        fl = aq(ind, "firstLineChars") if ind is not None else None
        if pPr.find(D.q("numPr")) is not None:
            n_list += 1
            if fl is not None:
                n_list_bad += 1
            continue
        # 参考文献等悬挂缩进段落：五号 + 悬挂缩进，不吃正文首行缩进
        if aq(ind, "hanging") is not None:
            n_ref += 1
            szs = {aq(r.find(D.q("rPr")).find(D.q("sz")), "val")
                   for r in p.iter(D.q("r")) if r.find(D.q("rPr")) is not None}
            if szs - {"21"}:
                n_ref_bad += 1
            continue
        # 引用块（markdown > 引用）：polish 给左右缩进 480 且不套首行缩进，属有意排版
        if aq(ind, "left") is not None:
            continue
        # 标题类（居中）与「关键词：」行本来就不该缩进
        if aq(pPr.find(D.q("jc")), "val") == "center":
            continue
        txt = "".join(t.text or "" for t in p.iter(D.q("t"))).strip()
        if txt.startswith(("关键词", "Key words", "Key Words", "KEY WORDS")):
            continue
        n_body += 1
        if fl != "200":
            n_bad_body += 1
    check(n_body == 0 or n_bad_body == 0,
          "正文段落首行缩进 2 字符（%d 段）" % n_body, "有 %d 段不合规" % n_bad_body)
    check(n_list_bad == 0, "列表项不套正文缩进（%d 项，交给编号缩进）" % n_list,
          "有 %d 项被顶歪" % n_list_bad)
    if n_ref:
        check(n_ref_bad == 0, "参考文献段落五号 + 悬挂缩进（%d 条）" % n_ref,
              "有 %d 条字号不对" % n_ref_bad)

    # ------------------------------------------------ G 目录自动刷新
    print("\n[G] 目录域")
    check("updateFields" in parts["word/settings.xml"].decode("utf-8"),
          "settings.xml 设置 updateFields（Word 打开自动刷新目录）")

    print("\n================ 结果 ================")
    print("通过 %d 项，失败 %d 项" % (_pass[0], len(_fail)))
    for f in _fail:
        print("  %s %s" % (BAD, f))
    return 1 if _fail else 0


if __name__ == "__main__":
    sys.exit(main())
