# -*- coding: utf-8 -*-
"""
_docx.py —— word-doc skill 内部共用的 OOXML 小工具（不对外调用）。

做三件事：
  1. 命名空间注册：把每个 XML 零件根元素上声明的 xmlns:* 原样注册给 ElementTree，
     这样序列化回来不会出现 ns0:/ns1: 这种 Word 可能不认的前缀。
  2. 按 schema 顺序插入子元素：OOXML 是**有序 schema**，<w:spacing> 放到 <w:jc> 后面
     Word 会判定文件损坏（"需要修复"）。所以插入必须查顺序表，不能直接 append。
  3. 段落/字符格式的读写（spacing / ind / jc / rFonts / sz），统一走覆盖式写入，
     保证脚本可以反复重跑（幂等）。
"""
import re
import xml.etree.ElementTree as ET

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def q(tag, ns=W):
    """短名 -> Clark 记法：q('spacing') == '{...wordprocessingml...}spacing'"""
    return "{%s}%s" % (ns, tag)


def local(tag):
    return tag.rsplit("}", 1)[-1]


# ---------------------------------------------------------------- 命名空间

def register_namespaces(xml_text):
    """读根元素上的 xmlns:prefix 声明并注册，返回 {prefix: uri}。

    必须先跳过 XML 声明 `<?xml ...?>` 与注释 —— 它们的结尾也有 '>'，
    否则会以为"根元素"就是声明本身，一个前缀都读不到，序列化时全变成 ns0:。
    """
    text = xml_text.lstrip("\ufeff \t\r\n")
    for _ in range(50):
        if text.startswith("<?"):
            e = text.find("?>")
            if e < 0:
                break
            text = text[e + 2:].lstrip()
        elif text.startswith("<!--"):
            e = text.find("-->")
            if e < 0:
                break
            text = text[e + 3:].lstrip()
        elif text.startswith("<!"):
            e = text.find(">")
            if e < 0:
                break
            text = text[e + 1:].lstrip()
        else:
            break
    end = text.find(">")
    head = text[:end + 1] if end >= 0 else text
    found = {}
    for m in re.finditer(r'xmlns:([A-Za-z0-9_.\-]+)="([^"]+)"', head):
        found[m.group(1)] = m.group(2)
    for prefix, uri in found.items():
        try:
            ET.register_namespace(prefix, uri)
        except ValueError:
            pass
    return found


def parse(xml_bytes):
    text = xml_bytes.decode("utf-8") if isinstance(xml_bytes, bytes) else xml_bytes
    register_namespaces(text)
    return ET.fromstring(text)


# 注意：ET.register_namespace 只影响"序列化时的前缀"，解析时并不会帮你解析前缀。
# 所以手写的 XML 片段必须先套一层声明了命名空间的壳再解析，否则报 unbound prefix。
NS_DECL = (
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" '
    'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"'
)


def frag(xml, index=0):
    """解析一段手写 XML（自动补命名空间声明），返回游离的元素。"""
    holder = ET.fromstring("<holder %s>%s</holder>" % (NS_DECL, xml))
    el = holder[index]
    holder.remove(el)
    return el


def serialize(root, xml_declaration=True):
    body = ET.tostring(root, encoding="unicode")
    if xml_declaration:
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' + body).encode("utf-8")
    return body.encode("utf-8")


# ---------------------------------------------------------------- 顺序表
# 只列我们可能写入的元素（取自 ECMA-376 各 CT_* 的 sequence）。

PPR_ORDER = [
    "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl",
    "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens",
    "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN",
    "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing",
    "mirrorIndents", "suppressOverlap", "jc", "textDirection", "textAlignment",
    "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange",
]
RPR_ORDER = [
    "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike",
    "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish",
    "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight",
    "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang",
    "eastAsianLayout", "specVanish", "oMath",
]
TCPR_ORDER = [
    "cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap",
    "tcMar", "textDirection", "tcFitText", "vAlign", "hideMark", "headers",
]
TBLPR_ORDER = [
    "tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize",
    "tblStyleColBandSize", "tblW", "jc", "tblCellSpacing", "tblInd", "tblBorders",
    "shd", "tblLayout", "tblCellMar", "tblLook", "tblCaption", "tblDescription",
]
TRPR_ORDER = [
    "cnfStyle", "divId", "gridBefore", "gridAfter", "wBefore", "wAfter", "cantSplit",
    "trHeight", "tblHeader", "tblCellSpacing", "jc", "hidden",
]


def put(parent, tag, order, attrs=None):
    """取或建一个子元素，并按 schema 顺序摆到正确位置。"""
    el = parent.find(q(tag))
    if el is None:
        el = ET.Element(q(tag))
        pos = len(parent)
        if tag in order:
            want = order.index(tag)
            for i, child in enumerate(parent):
                ct = local(child.tag)
                if ct in order and order.index(ct) > want:
                    pos = i
                    break
        parent.insert(pos, el)
    if attrs:
        for k, v in attrs.items():
            el.set(k if k.startswith("{") else q(k), v)
    return el


def put_frag(parent, xml, order):
    """用一段手写 XML 替换（或插入）同名子元素，并按 schema 顺序摆位。"""
    el = frag(xml)
    tag = local(el.tag)
    old = parent.find(el.tag)
    if old is not None:
        parent.remove(old)
    pos = len(parent)
    if tag in order:
        want = order.index(tag)
        for i, child in enumerate(parent):
            ct = local(child.tag)
            if ct in order and order.index(ct) > want:
                pos = i
                break
    parent.insert(pos, el)
    return el


def ensure_first(parent, tag, order):
    """tcPr / pPr 之类必须排在兄弟节点最前的元素。"""
    el = parent.find(q(tag))
    if el is None:
        el = ET.Element(q(tag))
        parent.insert(0, el)
    return el


def drop(parent, tag):
    el = parent.find(q(tag))
    if el is not None:
        parent.remove(el)
    return el


# ---------------------------------------------------------------- 格式写入

def set_spacing(pPr, before=None, after=None, line=None, lineRule=None,
                beforeLines=None, afterLines=None):
    sp = pPr.find(q("spacing"))
    if sp is None:
        sp = put(pPr, "spacing", PPR_ORDER)
    for k in ("before", "after", "line", "lineRule", "beforeLines", "afterLines"):
        sp.attrib.pop(q(k), None)
    for k, v in (("before", before), ("after", after), ("line", line),
                 ("lineRule", lineRule), ("beforeLines", beforeLines),
                 ("afterLines", afterLines)):
        if v is not None:
            sp.set(q(k), str(v))
    if not sp.attrib:
        pPr.remove(sp)
    return sp


def set_jc(pPr, val):
    return put(pPr, "jc", PPR_ORDER, {"val": val})


def set_ind(pPr, left=None, right=None, firstLine=None, hanging=None,
            firstLineChars=None, leftChars=None):
    ind = pPr.find(q("ind"))
    if ind is None:
        ind = put(pPr, "ind", PPR_ORDER)
    for k in ("left", "right", "firstLine", "hanging", "firstLineChars", "leftChars"):
        ind.attrib.pop(q(k), None)
    for k, v in (("left", left), ("right", right), ("firstLine", firstLine),
                 ("hanging", hanging), ("firstLineChars", firstLineChars),
                 ("leftChars", leftChars)):
        if v is not None:
            ind.set(q(k), str(v))
    if not ind.attrib:
        pPr.remove(ind)
    return ind


FONT_SONG = {"ascii": "Times New Roman", "hAnsi": "Times New Roman", "eastAsia": "宋体"}
FONT_HEI = {"ascii": "Arial", "hAnsi": "Arial", "eastAsia": "黑体"}
FONT_KAI = {"ascii": "Times New Roman", "hAnsi": "Times New Roman", "eastAsia": "楷体"}


def set_rfonts(rPr, fonts=None, hint=None):
    """覆盖式设置 rFonts。传 fonts=None 表示只清主题字体、保留显式字体。"""
    rf = rPr.find(q("rFonts"))
    if rf is None:
        rf = put(rPr, "rFonts", RPR_ORDER)
    if fonts:
        for k, v in fonts.items():
            rf.set(q(k), v)
        rf.set(q("cs"), fonts.get("ascii", "Times New Roman"))
    for a in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
        rf.attrib.pop(q(a), None)
    if hint is not None:
        rf.set(q("hint"), hint)
    return rf


def set_sz(rPr, half_points):
    rpr_sz = put(rPr, "sz", RPR_ORDER, {"val": str(half_points)})
    put(rPr, "szCs", RPR_ORDER, {"val": str(half_points)})
    return rpr_sz


def set_bold(rPr, on=True):
    if on:
        put(rPr, "b", RPR_ORDER)
        put(rPr, "bCs", RPR_ORDER)
    else:
        drop(rPr, "b")
        drop(rPr, "bCs")


def set_italic(rPr, on=True):
    if on:
        put(rPr, "i", RPR_ORDER)
        put(rPr, "iCs", RPR_ORDER)
    else:
        drop(rPr, "i")
        drop(rPr, "iCs")


def set_color(rPr, val="000000"):
    c = put(rPr, "color", RPR_ORDER)
    for a in ("themeColor", "themeTint", "themeShade"):
        c.attrib.pop(q(a), None)
    c.set(q("val"), val)
    return c


def para_rpr(p):
    """取段落的 run 属性容器 <w:pPr><w:rPr>（段落标记字符格式）。"""
    pPr = p.find(q("pPr"))
    if pPr is None:
        pPr = ensure_first(p, "pPr", PPR_ORDER)
    return put(pPr, "rPr", PPR_ORDER)


def get_or_make_pPr(p):
    pPr = p.find(q("pPr"))
    if pPr is None:
        pPr = ensure_first(p, "pPr", PPR_ORDER)
    return pPr


# ---------------------------------------------------------------- zip 读写

def read_zip(path):
    import zipfile
    z = zipfile.ZipFile(path)
    names = z.namelist()
    parts = {n: z.read(n) for n in names}
    z.close()
    return names, parts


def write_zip(path, names, parts, extra_drop=()):
    import os
    import zipfile
    keep = [n for n in names if n not in extra_drop]
    tmp = path + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as out:
        for n in keep:
            out.writestr(n, parts[n])
    os.replace(tmp, path)
