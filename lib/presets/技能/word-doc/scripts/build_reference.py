# -*- coding: utf-8 -*-
"""
build_reference.py —— 幂等重建 pandoc 中文模板 assets/cn-reference.docx

    python build_reference.py                # 用 assets/cn-reference.base.docx 重建
    python build_reference.py --refresh-base # 先从 pandoc 取回官方 reference.docx 当底稿

底稿 base = pandoc 官方 reference.docx（pandoc --print-default-data-file reference.docx）。
pandoc 转 docx 时**只**从模板取这几样东西：
    ① styles.xml（全部段落/字符/表格样式）
    ② document.xml 里 body 末尾的 sectPr（纸张与页边距）
    ③ settings.xml
    ④ numbering.xml / fontTable.xml / theme
正文内容一律由 pandoc 自己重写，模板 body 里的示例文字不会进入产物。

本脚本对底稿做两件事：

【一】样式表只留"最小集"—— 四级标题 + 图表题注/表内文字 + 正文
      模板改自《河北工业大学本科毕业论文格式模板》（用户指定的参照件）：
        · 正文     宋体小四 / 1.25 倍行距 / 两端对齐 / 段前后 0
                   （首行缩进 2 字符不写进样式，由 polish_docx.py 直接格式加，
                     这样列表项不会被样式里的缩进顶歪）
        · 标题 1   章标题：黑体小二、居中、上下各空一行、每章另起页
        · 标题 2   节标题：黑体三号、居左、段前后各 12 磅
        · 标题 3         宋体四号、加粗、居左、1.25 倍、段前后各 6 磅
        · 标题 4         宋体小四、不加粗、居左、1.25 倍、段前后各 6 磅
        · 题注     宋体五号、居中、1.25 倍（图题/表题共用一个 Caption）
        · 表内文字 宋体五号、1.25 倍、段前后 0
      其余 pandoc 会引用到的样式名（Title / Subtitle / Abstract / AbstractTitle /
      Bibliography / TOCHeading / BodyText / FirstParagraph / Compact / BlockText /
      DefinitionTerm / Definition / SourceCode / Figure / CaptionedFigure /
      FootnoteText / Heading5–9 …）**一律不在模板里定义**，
      由 polish_docx.py 把引用重映射掉，再按参照件用"直接格式"补齐。
      这样 Word 样式库里不会出现几十个用不上的样式。

【二】把 docDefaults 与残留样式里的"主题字体/主题色"全部换成显式值
      Word 的主题字体（theme1.xml 里是 Aptos / 等线）会决定所有"没写明字体"的文字，
      中文可能被渲染成等线，跟模板声称的宋体不一致 —— 这是文本样式跑偏的根因。
      改成本脚本后 styles.xml 里不会再出现 themeColor / *Theme 属性。

模板改坏了重跑本脚本即可；产物与 base 无关地可复现。
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _docx as D  # noqa: E402
import xml.etree.ElementTree as ET  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.normpath(os.path.join(HERE, "..", "assets"))
BASE = os.path.join(ASSETS, "cn-reference.base.docx")
OUT = os.path.join(ASSETS, "cn-reference.docx")

# --------------------------------------------------------------- 字体与字号
SONG = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>'
HEI = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="黑体" w:cs="Arial"/>'
BLACK = '<w:color w:val="000000"/>'
BOLD = '<w:b/><w:bCs/>'

# 字号（半磅）：小二 36 / 三号 32 / 四号 28 / 小四 24 / 五号 21
SZ_XIAOER, SZ_SAN, SZ_SI, SZ_XIAOSI, SZ_WU = 36, 32, 28, 24, 21

LINE_125 = 300          # 1.25 倍行距（240 = 单倍）
SP_12PT, SP_6PT = 240, 120


def SZ(n):
    return '<w:sz w:val="%d"/><w:szCs w:val="%d"/>' % (n, n)


# --------------------------------------------------------------- 段落格式片段
DOC_DEFAULTS = (
    '<w:docDefaults>'
    '<w:rPrDefault><w:rPr>%s%s%s'
    '<w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>'
    '<w:pPrDefault><w:pPr><w:widowControl/>'
    '<w:spacing w:before="0" w:after="0" w:line="%d" w:lineRule="auto"/>'
    '</w:pPr></w:pPrDefault>'
    '</w:docDefaults>' % (SONG, BLACK, SZ(SZ_XIAOSI), LINE_125)
)

# 正文：两端对齐 + 1.25 倍行距 + 段前后 0。首行缩进 2 字符**不写在这里**
# （写了会把列表项顶歪），改由 polish_docx.py 直接写给正文段落。
BODY_PPR = ('<w:widowControl/>'
            '<w:spacing w:before="0" w:after="0" w:line="%d" w:lineRule="auto"/>'
            '<w:jc w:val="both"/>' % LINE_125)

CENTER = '<w:jc w:val="center"/>'

# 三线表：上下线 1.5 磅（sz=12）、无竖线、无内部横线；
# 栏目线（表头行下边线 1 磅）由 polish_docx.py 写到表头单元格的 tcBorders 上。
TABLE_STYLE = (
    '<w:style w:type="table" w:default="1" w:styleId="Table">'
    '<w:name w:val="Table"/><w:uiPriority w:val="59"/><w:qFormat/>'
    '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/>'
    '<w:tblBorders>'
    '<w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
    '<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
    '<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
    '<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
    '<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
    '<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
    '</w:tblBorders>'
    '<w:tblLayout w:type="fixed"/>'
    '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="110" w:type="dxa"/>'
    '<w:bottom w:w="60" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tblCellMar>'
    '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0"'
    ' w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'
    '</w:tblPr>'
    '</w:style>'
)


def pstyle(sid, name, ppr="", rpr="", based="Normal", nxt=None, link=None,
           custom=False, qformat=True, default=False):
    a = ' w:customStyle="1"' if custom else ''
    d = ' w:default="1"' if default else ''
    s = '<w:style w:type="paragraph"%s%s w:styleId="%s"><w:name w:val="%s"/>' % (a, d, sid, name)
    if based:
        s += '<w:basedOn w:val="%s"/>' % based
    if nxt:
        s += '<w:next w:val="%s"/>' % nxt
    if link:
        s += '<w:link w:val="%s"/>' % link
    if qformat:
        s += '<w:qFormat/>'
    if ppr:
        s += '<w:pPr>%s</w:pPr>' % ppr
    if rpr:
        s += '<w:rPr>%s</w:rPr>' % rpr
    return s + '</w:style>'


def cstyle(sid, name, rpr, based="DefaultParagraphFont"):
    s = '<w:style w:type="character" w:styleId="%s"><w:name w:val="%s"/>' % (sid, name)
    if based:
        s += '<w:basedOn w:val="%s"/>' % based
    if rpr:
        s += '<w:rPr>%s</w:rPr>' % rpr
    return s + '</w:style>'


def heading(n):
    """四级标题，字号/字体/间距按参照件（附件《毕业论文格式模板》）。"""
    spec = {
        1: dict(sz=SZ_XIAOER, font=HEI, bold=False, jc=CENTER,
                before=360, after=360, lines=100, extra='<w:pageBreakBefore/>'),
        2: dict(sz=SZ_SAN, font=HEI, bold=False, jc="",
                before=SP_12PT, after=SP_12PT, lines=None, extra=''),
        3: dict(sz=SZ_SI, font=SONG, bold=True, jc="",
                before=SP_6PT, after=SP_6PT, lines=None, extra=''),
        4: dict(sz=SZ_XIAOSI, font=SONG, bold=False, jc="",
                before=SP_6PT, after=SP_6PT, lines=None, extra=''),
    }[n]
    ppr = ('<w:keepNext/><w:keepLines/>%s'
           '<w:spacing%s w:before="%d" w:after="%d" w:line="%d" w:lineRule="auto"/>'
           '%s<w:outlineLvl w:val="%d"/>'
           % (spec["extra"],
              ' w:beforeLines="100" w:afterLines="100"' if spec["lines"] else '',
              spec["before"], spec["after"], LINE_125, spec["jc"], n - 1))
    rpr = '%s%s%s%s' % (spec["font"], BOLD if spec["bold"] else '', BLACK, SZ(spec["sz"]))
    return pstyle("Heading%d" % n, "heading %d" % n, ppr, rpr, nxt="Normal")


STYLES = {
    # ---------------- 正文
    "Normal": pstyle("Normal", "Normal", BODY_PPR, SONG + BLACK + SZ(SZ_XIAOSI),
                     based=None, default=True),

    # ---------------- 四级标题
    "Heading1": heading(1),
    "Heading2": heading(2),
    "Heading3": heading(3),
    "Heading4": heading(4),

    # ---------------- 图表：题注 + 表内文字
    "Caption": pstyle("Caption", "Caption",
                      '<w:keepLines/>'
                      '<w:spacing w:before="%d" w:after="0" w:line="%d" w:lineRule="auto"/>'
                      '%s' % (SP_6PT, LINE_125, CENTER),
                      SONG + BLACK + SZ(SZ_WU), nxt="Normal"),
    "TableText": pstyle("TableText", "表内文字",
                        '<w:widowControl/>'
                        '<w:spacing w:before="0" w:after="0" w:line="%d" w:lineRule="auto"/>'
                        % LINE_125,
                        SONG + BLACK + SZ(SZ_WU), custom=True, nxt="Normal"),

    # ---------------- 链接（字符样式）
    "Hyperlink": cstyle("Hyperlink", "Hyperlink",
                        '<w:color w:val="0563C1"/><w:u w:val="single"/>'),

    # ---------------- 表格样式
    "Table": TABLE_STYLE,
}

# styles.xml 里只允许出现这些样式（其余一律剪掉；仍被引用的由 polish_docx.py 重映射）
KEEP_STYLE_IDS = set(STYLES) | {"DefaultParagraphFont", "NoList"}

SECT_PR = (
    '<w:sectPr>'
    '<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>'
    '<w:pgMar w:top="1928" w:right="1531" w:bottom="1418" w:left="1531" '
    'w:header="1417" w:footer="1247" w:gutter="510"/>'
    '<w:docGrid w:linePitch="312"/>'
    '</w:sectPr>'
)

SETTINGS_EXTRA = '<w:updateFields w:val="true"/>'


# --------------------------------------------------------------- 处理步骤
def sanitize_style(el):
    """清掉残留样式里的主题字体与主题色 —— 主题色是"样式花里胡哨"的根因。"""
    hits = 0
    for rpr in el.iter(D.q("rPr")):
        rf = rpr.find(D.q("rFonts"))
        if rf is not None:
            if rf.get(D.q("asciiTheme")) is not None or rf.get(D.q("hAnsiTheme")) is not None:
                rf.set(D.q("ascii"), "Times New Roman")
                rf.set(D.q("hAnsi"), "Times New Roman")
                hits += 1
            if rf.get(D.q("eastAsiaTheme")) is not None:
                rf.set(D.q("eastAsia"), "宋体")
                hits += 1
            for a in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
                rf.attrib.pop(D.q(a), None)
        for c in rpr.findall(D.q("color")):
            if c.get(D.q("themeColor")) is not None:
                c.set(D.q("val"), "000000")
                hits += 1
            for a in ("themeColor", "themeTint", "themeShade"):
                c.attrib.pop(D.q(a), None)
    return hits


def build():
    if not os.path.exists(BASE):
        print("[底稿] 本地无 base，向 pandoc 取回官方 reference.docx")
        fetch_base()

    names, parts = D.read_zip(BASE)
    for need in ("word/styles.xml", "word/document.xml", "word/settings.xml"):
        if need not in parts:
            raise SystemExit("[FAIL] 底稿缺少 %s" % need)

    # ---------- styles.xml：换成本 skill 的样式 + 其余全部剪掉 ----------
    root = D.parse(parts["word/styles.xml"])
    specs = {sid: D.frag(xml) for sid, xml in STYLES.items()}

    kept, dropped, scrubbed = [], [], 0
    for ch in list(root):
        tag = D.local(ch.tag)
        if tag == "style":
            sid = ch.get(D.q("styleId"))
            if sid in specs:
                kept.append(specs[sid])
            elif sid in KEEP_STYLE_IDS:      # DefaultParagraphFont / NoList 等必需的
                scrubbed += sanitize_style(ch)
                kept.append(ch)
            else:
                dropped.append(sid)
        elif tag == "docDefaults":
            kept.append(D.frag(DOC_DEFAULTS))
        else:
            kept.append(ch)
    added = [sid for sid in STYLES if sid not in {s.get(D.q("styleId")) for s in kept}]
    for sid in added:
        kept.append(specs[sid])

    # 顺序保持：docDefaults / latentStyles 在前，style 在后（schema 要求）
    def rank(ch):
        return {"docDefaults": 0, "latentStyles": 1}.get(D.local(ch.tag), 2)

    head = [c for c in kept if rank(c) < 2]
    body = [c for c in kept if rank(c) == 2]
    head.sort(key=rank)
    root[:] = head + body
    parts["word/styles.xml"] = D.serialize(root)

    # ---------- document.xml：只换 body 末尾的 sectPr ----------
    doc = D.parse(parts["word/document.xml"])
    wbody = doc.find(D.q("body"))
    if wbody is None:
        raise SystemExit("[FAIL] 底稿 document.xml 没有 w:body")
    for s in wbody.findall(D.q("sectPr")):
        wbody.remove(s)
    wbody.append(D.frag(SECT_PR))
    parts["word/document.xml"] = D.serialize(doc)

    # ---------- settings.xml：让 Word 打开时自动更新目录域 ----------
    st_root = D.parse(parts["word/settings.xml"])
    if st_root.find(D.q("updateFields")) is None:
        node = D.frag(SETTINGS_EXTRA)
        pos = len(st_root)
        for i, ch in enumerate(st_root):
            if D.local(ch.tag) in ("hdrShapeDefaults", "footnotePr", "endnotePr",
                                   "compat", "rsids", "mathPr", "themeFontLang",
                                   "clrSchemeMapping", "doNotIncludeSubdocsInStats",
                                   "doNotAutoCompressPictures", "forceUpgrade",
                                   "captions", "readModeInkLockDown", "smartTagType"):
                pos = i
                break
        st_root.insert(pos, node)
    parts["word/settings.xml"] = D.serialize(st_root)

    # ---------- 去掉任何页眉页脚零件（本模板按用户要求不设页眉页脚）----------
    drop_hf = [n for n in names if n.startswith("word/header") or n.startswith("word/footer")]
    if drop_hf:
        rels = D.parse(parts["word/_rels/document.xml.rels"])
        for rel in list(rels):
            if rel.get("Target", "").startswith(("header", "footer")):
                rels.remove(rel)
        parts["word/_rels/document.xml.rels"] = D.serialize(rels)
        ct = D.parse(parts["[Content_Types].xml"])
        for ov in list(ct):
            pn = ov.get("PartName", "")
            if "/word/header" in pn or "/word/footer" in pn:
                ct.remove(ov)
        parts["[Content_Types].xml"] = D.serialize(ct)

    D.write_zip(OUT, names, parts, extra_drop=drop_hf)
    return len(STYLES), added, scrubbed, dropped, drop_hf


def fetch_base():
    os.makedirs(ASSETS, exist_ok=True)
    data = subprocess.run(["pandoc", "--print-default-data-file", "reference.docx"],
                          capture_output=True, check=True).stdout
    with open(BASE, "wb") as f:
        f.write(data)
    print("[底稿] 已写入 %s（%d 字节）" % (BASE, len(data)))


def main():
    if "--refresh-base" in sys.argv:
        fetch_base()
    n_spec, added, scrubbed, dropped, drop_hf = build()
    print("[模板] 已生成 %s" % OUT)
    print("       写入样式 %d 个（底稿缺失、新增 %d 个）" % (n_spec, len(added)))
    if dropped:
        print("       剪掉底稿自带的多余样式 %d 个：%s"
              % (len(dropped), " ".join(sorted(x for x in dropped if x))))
    if scrubbed:
        print("       兜底清理保留样式的主题字体/主题色 %d 处" % scrubbed)
    if drop_hf:
        print("       移除页眉页脚零件：%s" % ", ".join(drop_hf))

    # 自检
    names, parts = D.read_zip(OUT)
    st_root = D.parse(parts["word/styles.xml"])
    got = sorted(s.get(D.q("styleId")) for s in st_root.findall(D.q("style")))
    st = parts["word/styles.xml"].decode("utf-8")
    bad = [k for k in ("themeColor", "asciiTheme", "eastAsiaTheme", "hAnsiTheme")
           if k in st]
    print("[自检] styles.xml 样式清单（%d 个）：%s" % (len(got), ", ".join(got)))
    print("[自检] styles.xml 残留主题属性：%s" % (bad or "无 ✓"))


if __name__ == "__main__":
    main()
