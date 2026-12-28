# -*- coding: utf-8 -*-
"""
polish_docx.py —— pandoc 产物的中文排版后处理

    python polish_docx.py 输入.docx [输出.docx]     # 省略输出则原地覆盖
    python polish_docx.py 输入.docx --check         # 只报告会改什么，不写文件

为什么必须有这一步（模板做不到的部分）
--------------------------------------------------------------------------
① **样式只有最小集**：模板（assets/cn-reference.docx）里只定义
   正文 Normal + 四级标题 Heading1–4 + 图表题注 Caption + 表内文字 TableText
   + Hyperlink + Table，共 10 个。而 pandoc 转 docx 时会**写死**一堆样式名
   （Title / Subtitle / Abstract / AbstractTitle / TOCHeading / BodyText /
   FirstParagraph / Compact / Bibliography / BlockText / DefinitionTerm /
   Definition / SourceCode / Figure / CaptionedFigure / FootnoteText / Heading5–9 …），
   模板里没有这些样式，引用就会悬空（Word 回退成默认，版式全乱）。
   本脚本把每个引用**重映射**：能落到上面几个样式上的就改 pStyle，
   落不上的就删掉 pStyle、改用"直接格式"补（直接格式优先级最高，效果一样，
   但不会往 Word 样式库里塞样式）。
   最后还有一道兜底：凡是引用到白名单外样式的 pStyle/rStyle 一律删除。

② pandoc 让「表格单元格段落」和「列表项段落」共用同一个 `Compact` 样式。
   这里按位置拆开：表内 → TableText（五号），表外（列表）→ 去掉样式，
   交给 numbering 的缩进，不与正文的首行缩进打架。

③ 正文的"首行缩进 2 字符"**不写进 Normal 样式**（写进去会把列表项顶歪），
   而是由本脚本直接写给"正文段落"（body 直属、无编号、不在表格/目录框里的段落）。

④ pandoc 给表格写的 `tblW` 不统一（同一篇里有的 auto、有的 pct 5000），
   列宽是"等分"的（4 列就 1980/1980/1980/1980），单元格 `tcPr` 是空的
   —— 宽度、列宽、框线、内边距、垂直居中全部由本脚本按参照件写死。

⑤ pandoc 会在转换时**自己注入** 31 个 Skylighting 代码高亮 Token 样式
   （KeywordTok / StringTok / CommentTok …，带 17 种颜色），即使文档里一个代码块
   都没有它们也会进 Word 样式库 —— 本脚本按白名单全部剪掉。

⑥ 页眉页脚：按用户要求本项目不出页眉页脚，这里连引用和零件一起清掉。

本脚本按"参照件排版规格"逐项写死，见 references/typography-spec.md。
设计成幂等：重复运行结果一致，也可以对旧文档批量重刷。
"""
import os
import re
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _docx as D  # noqa: E402
import xml.etree.ElementTree as ET  # noqa: E402

# ---------------------------------------------------------------- 规格常量
# 字号（半磅）：二号 44 / 小二 36 / 三号 32 / 四号 28 / 小四 24 / 五号 21 / 小五 18
SZ_ERHAO, SZ_XIAOER, SZ_SAN, SZ_SI, SZ_XIAOSI, SZ_WU, SZ_XIAOWU = 44, 36, 32, 28, 24, 21, 18
LINE_125 = 300
LINE_SINGLE = 240
CONTENT_W_DEFAULT = 8334   # A4 11906 - 左 1531 - 右 1531 - 装订线 510

# 三线表：上下线 1.5 磅（sz=12）、栏目线 1 磅（sz=8）、无竖线
BORDER_THICK = 'w:val="single" w:sz="12" w:space="0" w:color="000000"'
BORDER_THIN = 'w:val="single" w:sz="8" w:space="0" w:color="000000"'
BORDER_NONE = 'w:val="none" w:sz="0" w:space="0" w:color="auto"'
CELL_MAR = {"top": 60, "left": 110, "bottom": 60, "right": 110}
CELL_LINE = LINE_125       # 表内 1.25 倍行距
CELL_SZ = SZ_WU            # 五号 10.5pt
MIN_COL_W = 850
MAX_COL_FRAC = 0.34

MONO = {"ascii": "Consolas", "hAnsi": "Consolas", "eastAsia": "宋体", "cs": "Consolas"}

# styles.xml 里允许存在的样式（模板 build_reference.py 的产物）
KEEP_STYLE_IDS = {"Normal", "Heading1", "Heading2", "Heading3", "Heading4",
                  "Caption", "TableText", "Hyperlink", "Table",
                  "DefaultParagraphFont", "NoList"}

# 需要"删 pStyle + 直接格式"的样式：kind 决定补什么格式
DIRECT_KIND = {
    "Title": "title", "Subtitle": "subtitle",
    "Author": "byline", "Date": "byline",
    "AbstractTitle": "abstract-title", "Abstract": "abstract",
    "TOCHeading": "toc-heading",
    "Bibliography": "bibliography",
    "BlockText": "block",
    "DefinitionTerm": "def-term", "Definition": "def-body",
    "SourceCode": "code",
    "Figure": "figure", "CaptionedFigure": "figure",
    "FootnoteText": "footnote",
}

CAPTION_STYLES = {"TableCaption", "ImageCaption", "Caption"}

# pandoc 会把书签（bookmarkStart/End）直接放在 body 里，找"表格后面那个段落"时要跳过
NON_BLOCK_TAGS = {"bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd",
                  "proofErr", "permStart", "permEnd", "ins", "del", "moveFrom", "moveTo",
                  "sdt", "sdtContent", "customXmlInsRangeStart", "customXmlInsRangeEnd"}

STYLE_REF_RE = re.compile(r'w:(?:rStyle|pStyle) w:val="([^"]+)"')

TC_MAR = (
    '<w:tcMar>'
    '<w:top w:w="%d" w:type="dxa"/><w:left w:w="%d" w:type="dxa"/>'
    '<w:bottom w:w="%d" w:type="dxa"/><w:right w:w="%d" w:type="dxa"/>'
    '</w:tcMar>' % (CELL_MAR["top"], CELL_MAR["left"], CELL_MAR["bottom"], CELL_MAR["right"])
)

SECTPR_ORDER = ["footnotePr", "endnotePr", "type", "pgSz", "pgMar", "paperSrc",
                "pgBorders", "lnNumType", "pgNumType", "cols", "formProt", "vAlign",
                "noEndnote", "titlePg", "textDirection", "bidi", "rtlGutter",
                "docGrid", "printerSettings"]
SETTINGS_TAIL = ("hdrShapeDefaults", "footnotePr", "endnotePr", "compat", "rsids",
                 "mathPr", "themeFontLang", "clrSchemeMapping")


# ---------------------------------------------------------------- 小工具
def display_width(s):
    """粗略字宽：全角/CJK 记 2，其余记 1。用来按内容分配列宽。"""
    u = 0
    for ch in s:
        if unicodedata.east_asian_width(ch) in ("W", "F"):
            u += 2
        else:
            u += 1
    return u


def cell_text(tc):
    return "".join(t.text or "" for t in tc.iter(D.q("t"))).strip()


def para_text(p):
    return "".join(t.text or "" for t in p.iter(D.q("t"))).strip()


def cell_span(tc):
    tcPr = tc.find(D.q("tcPr"))
    if tcPr is None:
        return 1
    gs = tcPr.find(D.q("gridSpan"))
    if gs is None:
        return 1
    try:
        return max(1, int(gs.get(D.q("val")) or 1))
    except ValueError:
        return 1


def para_jc(p):
    pPr = p.find(D.q("pPr"))
    if pPr is None:
        return None
    jc = pPr.find(D.q("jc"))
    return jc.get(D.q("val")) if jc is not None else None


def para_style(p):
    pPr = p.find(D.q("pPr"))
    if pPr is None:
        return None
    st = pPr.find(D.q("pStyle"))
    return st.get(D.q("val")) if st is not None else None


def set_para_style(p, sid):
    """把段落的 pStyle 设成 sid；sid=None 表示删掉 pStyle（回落到 Normal）。"""
    pPr = D.get_or_make_pPr(p)
    old = pPr.find(D.q("pStyle"))
    if old is not None:
        pPr.remove(old)
    if sid:
        D.put_frag(pPr, '<w:pStyle w:val="%s"/>' % sid, D.PPR_ORDER)


def para_numpr(p):
    pPr = p.find(D.q("pPr"))
    return pPr.find(D.q("numPr")) if pPr is not None else None


def style_runs(p, fonts, size, bold=None):
    """统一段落内所有 run 的字体/字号；bold=None 表示不动加粗。"""
    n = 0
    for r in p.iter(D.q("r")):
        rPr = r.find(D.q("rPr"))
        if rPr is None:
            rPr = D.ensure_first(r, "rPr", D.RPR_ORDER)
        D.set_rfonts(rPr, fonts)
        if size:
            D.set_sz(rPr, size)
        if bold is True:
            D.set_bold(rPr, True)
        elif bold is False:
            D.set_bold(rPr, False)
        n += 1
    # 段落标记也跟上，否则行高按样式里的字号算，表格行会偏高
    mark = D.para_rpr(p)
    D.set_rfonts(mark, fonts)
    if size:
        D.set_sz(mark, size)
    return n


def inside(el, pool):
    """el 是否在 pool 里某个元素的子树中（保留给外部脚本使用）。"""
    for anc in pool:
        if anc is el:
            return True
        for sub in anc.iter():
            if sub is el:
                return True
    return False


# ---------------------------------------------------------------- 列宽分配
def content_width(sect):
    """版心宽度 = 纸张宽 - 左右页边距 - 装订线（从 sectPr 现算，不写死）"""
    if sect is None:
        return CONTENT_W_DEFAULT
    pgsz = sect.find(D.q("pgSz"))
    pgmar = sect.find(D.q("pgMar"))
    if pgsz is None or pgmar is None:
        return CONTENT_W_DEFAULT
    try:
        w = int(pgsz.get(D.q("w")))
        left = int(pgmar.get(D.q("left")) or 0)
        right = int(pgmar.get(D.q("right")) or 0)
        gutter = int(pgmar.get(D.q("gutter")) or 0)
    except (TypeError, ValueError):
        return CONTENT_W_DEFAULT
    v = w - left - right - gutter
    return v if v > 2000 else CONTENT_W_DEFAULT


def allocate(weights, total, min_w=MIN_COL_W, max_frac=MAX_COL_FRAC):
    """按内容权重把 total twips 分配给各列。

    先按权重算理想宽度，再用 [min_w, max_frac*total] 夹一次（不让某一列吃掉大半张表，
    也不让"序号"列窄到放不下两个字），夹完若总和变了就等比缩放回来，
    最后整数化并做 ±1 微调，保证 **每列之和精确等于 total**。
    """
    n = len(weights)
    if n == 0:
        return []
    max_w = max(min_w, total * max_frac)
    w = [max(float(x), 3.0) for x in weights]
    s = sum(w)
    ideal = [total * x / s for x in w]
    c = [min(max(v, min_w), max_w) for v in ideal]
    cs = sum(c)
    if cs <= 0:
        return [total // n] * n
    if abs(cs - total) > 0.5:
        c = [v * total / cs for v in c]
    out = [max(1, int(round(v))) for v in c]
    guard = 0
    while sum(out) != total and guard < 20000:
        d = total - sum(out)
        if d > 0:
            out[out.index(min(out))] += 1
        else:
            i = out.index(max(out))
            if out[i] <= 1:
                break
            out[i] -= 1
        guard += 1
    return out


def column_weights(tbl, ncols):
    """每列权重：以表头字宽打底，再吸收内容宽度，但被 2.2×表头+8 封顶。"""
    head = [0.0] * ncols
    body_max = [0.0] * ncols
    for ri, row in enumerate(tbl.findall(D.q("tr"))):
        col = 0
        for tc in row.findall(D.q("tc")):
            span = cell_span(tc)
            if span == 1 and col < ncols:
                u = display_width(cell_text(tc))
                if ri == 0:
                    head[col] = max(head[col], u)
                else:
                    body_max[col] = max(body_max[col], u)
            col += span
    out = []
    for i in range(ncols):
        h, c = head[i], body_max[i]
        if h <= 0:
            w = c + 2
        else:
            w = max(h + 2, min(c, 2.2 * h + 8) + 2)
        out.append(w)
    return out


# ---------------------------------------------------------------- 表格
def style_table(tbl, total_w):
    """把一张 pandoc 表格整成三线表：按内容分列宽 + 上下粗线 + 栏目线 + 五号字。"""
    tblPr = tbl.find(D.q("tblPr"))
    if tblPr is None:
        tblPr = D.ensure_first(tbl, "tblPr", D.TBLPR_ORDER)
    D.put(tblPr, "tblW", D.TBLPR_ORDER, {"type": "dxa", "w": str(total_w)})
    D.put(tblPr, "tblLayout", D.TBLPR_ORDER, {"type": "fixed"})
    # Word 的 tblInd 是量到"单元格文字左边界"而不是表格边框：tblInd=0 时
    # 表格边框会往左边距外探出正好一个单元格内边距（实测 5.2pt）。
    # 因此补一个等于左内边距的 tblInd，让表格边框与正文左右边界齐平。
    D.put(tblPr, "tblInd", D.TBLPR_ORDER,
          {"w": str(CELL_MAR["left"]), "type": "dxa"})
    D.put_frag(tblPr,
               '<w:tblBorders>'
               '<w:top %s/><w:left %s/><w:bottom %s/><w:right %s/>'
               '<w:insideH %s/><w:insideV %s/>'
               '</w:tblBorders>' % (BORDER_THICK, BORDER_NONE, BORDER_THICK,
                                    BORDER_NONE, BORDER_NONE, BORDER_NONE),
               D.TBLPR_ORDER)

    grid_el = tbl.find(D.q("tblGrid"))
    ncols = 0
    if grid_el is not None:
        ncols = len(grid_el.findall(D.q("gridCol")))
    if ncols == 0:
        rows0 = tbl.findall(D.q("tr"))
        ncols = sum(cell_span(tc) for tc in rows0[0].findall(D.q("tc"))) if rows0 else 0

    widths = []
    if ncols:
        widths = allocate(column_weights(tbl, ncols), total_w)
        if grid_el is None:
            grid_el = ET.Element(D.q("tblGrid"))
            tbl.insert(list(tbl).index(tblPr) + 1, grid_el)
        gcs = grid_el.findall(D.q("gridCol"))
        for i, w in enumerate(widths):
            if i < len(gcs):
                gcs[i].set(D.q("w"), str(w))
            else:
                gc = ET.SubElement(grid_el, D.q("gridCol"))
                gc.set(D.q("w"), str(w))

    rows = tbl.findall(D.q("tr"))
    if not rows:
        return 0, ""

    # 首列是否"短标签列"（序号/编号/A1…）：够短就整列居中。
    col0_short = False
    if len(rows) > 1:
        first_cells = rows[1].findall(D.q("tc"))
        if first_cells and cell_text(first_cells[0]):
            col0_short = True
            for ri in range(1, len(rows)):
                cells = rows[ri].findall(D.q("tc"))
                if not cells or not cell_text(cells[0]) or len(cell_text(cells[0])) > 8:
                    col0_short = False
                    break

    n_cells = 0
    for ri, row in enumerate(rows):
        header = (ri == 0)
        trPr = row.find(D.q("trPr"))
        if trPr is None:
            trPr = D.ensure_first(row, "trPr", D.TRPR_ORDER)
        D.put(trPr, "cantSplit", D.TRPR_ORDER)
        if header:
            D.put(trPr, "tblHeader", D.TRPR_ORDER).attrib.pop(D.q("val"), None)
        else:
            D.drop(trPr, "tblHeader")

        col = 0
        for tc in row.findall(D.q("tc")):
            span = cell_span(tc)
            tcPr = tc.find(D.q("tcPr"))
            if tcPr is None:
                tcPr = D.ensure_first(tc, "tcPr", D.TCPR_ORDER)
            if widths and col < len(widths):
                w = sum(widths[col:col + span])
                D.put(tcPr, "tcW", D.TCPR_ORDER, {"type": "dxa", "w": str(w)})
            D.drop(tcPr, "shd")                     # 三线表没有底纹
            D.put_frag(tcPr, TC_MAR, D.TCPR_ORDER)
            D.put(tcPr, "vAlign", D.TCPR_ORDER, {"val": "center"})
            if header:                              # 栏目线：表头行下边线 1 磅
                D.put_frag(tcPr,
                           '<w:tcBorders><w:bottom %s/></w:tcBorders>' % BORDER_THIN,
                           D.TCPR_ORDER)
            else:
                D.drop(tcPr, "tcBorders")
            n_cells += 1

            for p in tc.findall(D.q("p")):
                set_para_style(p, "TableText")
                pPr = D.get_or_make_pPr(p)
                D.set_spacing(pPr, before=0, after=0, line=CELL_LINE, lineRule="auto")
                D.set_ind(pPr)
                # 对齐优先级：① 作者在 markdown 对齐行里写明的（pandoc 会写 w:jc）→ 不动；
                #             ② 没写明时 → 首列是短标签（序号/编号/A1）居中，其余左对齐。
                if header:
                    D.set_jc(pPr, "center")
                    # 表头行与紧随其后的第一行数据绑在一起，避免页底出现"空表头"
                    D.put(pPr, "keepNext", D.PPR_ORDER)
                elif para_jc(p) is None:
                    D.set_jc(pPr, "center" if (col == 0 and col0_short) else "left")
                style_runs(p, D.FONT_SONG, CELL_SZ)
            col += span
    return n_cells, ",".join(str(w) for w in widths)


# ---------------------------------------------------------------- 题注
def caption_spacing(p):
    """表题段前 6 磅段后 0；中文图题段前后 0；英文图题段后 6 磅（附件规格）。"""
    txt = para_text(p)
    english = bool(txt) and txt[0].isascii() and txt[0].isalpha()
    if para_style(p) == "TableCaption":
        return dict(before=120, after=0, keep=True)
    if english:
        return dict(before=0, after=120, keep=False)
    return dict(before=0, after=0, keep=False)


def style_captions(body):
    n = 0
    for p in body.iter(D.q("p")):
        if para_style(p) not in CAPTION_STYLES:
            continue
        sp = caption_spacing(p)
        set_para_style(p, "Caption")
        pPr = D.get_or_make_pPr(p)
        D.set_spacing(pPr, before=sp["before"], after=sp["after"],
                      line=LINE_125, lineRule="auto")
        if sp["keep"]:
            D.put(pPr, "keepNext", D.PPR_ORDER)
        else:
            D.drop(pPr, "keepNext")
        D.drop(pPr, "ind")
        D.set_jc(pPr, "center")
        style_runs(p, D.FONT_SONG, CELL_SZ)
        n += 1
    return n


def space_after_tables(body):
    """表后正文补 6 磅段前（紧接标题时不用补 —— 标题自带段前距，补了反而挤）。"""
    blocks = list(body)
    n = skip = 0
    for i, el in enumerate(blocks):
        if D.local(el.tag) != "tbl":
            continue
        j = i + 1
        while j < len(blocks) and D.local(blocks[j].tag) in NON_BLOCK_TAGS:
            j += 1
        if j >= len(blocks):
            continue
        nxt = blocks[j]
        if D.local(nxt.tag) != "p":
            continue
        if para_style(nxt) not in (None, "Normal"):
            skip += 1
            continue
        D.set_spacing(D.get_or_make_pPr(nxt), before=120)
        n += 1
    return n, skip


# ---------------------------------------------------------------- 样式引用重映射
def normalize_paragraphs(doc):
    """把 pandoc 写死的样式名落到最小样式集上，落不上的补直接格式。"""
    body = doc.find(D.q("body"))
    if body is None:
        return {}
    tally = {}

    def bump(k):
        tally[k] = tally.get(k, 0) + 1

    # 收集表格 / 目录框里的段落，用来区分"表内文字""列表项""正文"
    in_tbl = set()
    for tbl in body.iter(D.q("tbl")):
        for p in tbl.iter(D.q("p")):
            in_tbl.add(p)
    in_sdt = set()
    for sdt in body.iter(D.q("sdt")):
        for p in sdt.iter(D.q("p")):
            in_sdt.add(p)

    for p in body.iter(D.q("p")):
        sid = para_style(p)

        # ---- 题注（含表题）单独处理
        if sid in CAPTION_STYLES:
            continue

        # ---- 表内段落：统一 TableText（style_table 里已设），这里只兜底
        if p in in_tbl:
            continue

        # ---- 标题 5–9 收到标题 4
        if sid in ("Heading5", "Heading6", "Heading7", "Heading8", "Heading9"):
            set_para_style(p, "Heading4")
            bump("Heading5-9→Heading4")
            continue

        # ---- 明确要补直接格式的样式
        if sid in DIRECT_KIND:
            apply_direct(p, DIRECT_KIND[sid])
            bump(sid + "→直接格式")
            continue

        # ---- pandoc 的"正文类"样式：统一回落到 Normal
        if sid in ("BodyText", "FirstParagraph") or sid == "Compact":
            set_para_style(p, None)
            if sid == "Compact":
                bump("Compact→正文/列表")
            if para_numpr(p) is not None or p in in_sdt:
                continue        # 列表项由 numbering 管缩进；目录条目不缩进
            apply_body_indent(p)
            continue

        # ---- 没写样式：就是正文段落（pandoc 的段落有时不带 pStyle）
        if sid is None:
            if para_numpr(p) is not None or p in in_sdt:
                continue
            apply_body_indent(p)

    # ---- 兜底：任何仍指向白名单外样式的引用一律删掉
    #      （表内段落留给 style_table 设 TableText；题注留给 style_captions 设 Caption）
    for p in doc.iter(D.q("p")):
        sid = para_style(p)
        if sid is None or sid in KEEP_STYLE_IDS:
            continue
        if p in in_tbl or sid in CAPTION_STYLES:
            continue
        set_para_style(p, None)
        bump("兜底删除悬空样式 " + sid)
    for r in doc.iter(D.q("r")):
        rPr = r.find(D.q("rPr"))
        if rPr is None:
            continue
        for rs in rPr.findall(D.q("rStyle")):
            if rs.get(D.q("val")) not in KEEP_STYLE_IDS:
                rPr.remove(rs)
                bump("兜底删除悬空字符样式")
    return tally


def apply_body_indent(p):
    """正文段落：首行缩进 2 字符（不写进样式，避免顶歪列表项）。"""
    pPr = D.get_or_make_pPr(p)
    D.set_ind(pPr, firstLineChars=200, firstLine=480)


def apply_direct(p, kind):
    """删掉 pStyle，改用直接格式补齐一个样式名对应的版式。"""
    set_para_style(p, None)
    pPr = D.get_or_make_pPr(p)
    D.drop(pPr, "ind")

    if kind == "title":
        D.put(pPr, "keepNext", D.PPR_ORDER)
        D.put(pPr, "keepLines", D.PPR_ORDER)
        D.set_spacing(pPr, before=240, after=120, line=LINE_125, lineRule="auto")
        D.set_jc(pPr, "center")
        style_runs(p, D.FONT_HEI, SZ_ERHAO, bold=True)
    elif kind == "subtitle":
        D.put(pPr, "keepNext", D.PPR_ORDER)
        D.set_spacing(pPr, before=0, after=240, line=LINE_125, lineRule="auto")
        D.set_jc(pPr, "center")
        style_runs(p, D.FONT_KAI, SZ_SI)
    elif kind == "byline":
        D.set_spacing(pPr, before=0, after=120, line=LINE_125, lineRule="auto")
        D.set_jc(pPr, "center")
        style_runs(p, D.FONT_KAI, SZ_XIAOSI)
    elif kind == "abstract-title":
        D.put(pPr, "keepNext", D.PPR_ORDER)
        D.put(pPr, "keepLines", D.PPR_ORDER)
        D.set_spacing(pPr, before=360, after=360, line=LINE_125, lineRule="auto",
                      beforeLines=100, afterLines=100)
        D.set_jc(pPr, "center")
        style_runs(p, D.FONT_HEI, SZ_XIAOER)
    elif kind == "abstract":
        D.set_spacing(pPr, before=0, after=0, line=LINE_125, lineRule="auto")
        D.set_jc(pPr, "both")
        if not para_text(p).startswith("关键词"):
            apply_body_indent(p)
        style_runs(p, D.FONT_SONG, SZ_XIAOSI)
    elif kind == "toc-heading":
        D.put(pPr, "keepNext", D.PPR_ORDER)
        D.put(pPr, "keepLines", D.PPR_ORDER)
        D.set_spacing(pPr, before=360, after=360, line=LINE_125, lineRule="auto",
                      beforeLines=100, afterLines=100)
        D.set_jc(pPr, "center")
        style_runs(p, D.FONT_HEI, SZ_XIAOER)
    elif kind == "bibliography":
        D.set_spacing(pPr, before=0, after=0, line=LINE_125, lineRule="auto")
        D.set_ind(pPr, left=480, hanging=480)
        D.set_jc(pPr, "both")
        style_runs(p, D.FONT_SONG, SZ_WU)
    elif kind == "block":
        D.set_spacing(pPr, before=120, after=120, line=LINE_125, lineRule="auto")
        D.set_ind(pPr, left=480, right=480)
        D.set_jc(pPr, "both")
        style_runs(p, D.FONT_KAI, SZ_XIAOSI)
    elif kind == "def-term":
        D.set_spacing(pPr, before=0, after=0, line=LINE_125, lineRule="auto")
        style_runs(p, D.FONT_SONG, SZ_XIAOSI, bold=True)
    elif kind == "def-body":
        D.set_spacing(pPr, before=0, after=120, line=LINE_125, lineRule="auto")
        D.set_ind(pPr, left=480)
        style_runs(p, D.FONT_SONG, SZ_XIAOSI)
    elif kind == "code":
        D.set_spacing(pPr, before=60, after=60, line=LINE_125, lineRule="auto")
        D.set_ind(pPr, left=480, right=480)
        style_runs(p, MONO, SZ_WU)
    elif kind == "figure":
        D.set_spacing(pPr, before=120, after=60, line=LINE_SINGLE, lineRule="auto")
        D.set_jc(pPr, "center")
    elif kind == "footnote":
        D.set_spacing(pPr, before=0, after=0, line=LINE_SINGLE, lineRule="auto")
        style_runs(p, D.FONT_SONG, SZ_XIAOWU)


def normalize_footnotes(parts):
    """脚注文字：宋体小五、单倍行距（附件规格），不留样式名。"""
    if "word/footnotes.xml" not in parts:
        return 0
    root = D.parse(parts["word/footnotes.xml"])
    n = 0
    for p in root.iter(D.q("p")):
        sid = para_style(p)
        if sid is not None and sid not in KEEP_STYLE_IDS:
            set_para_style(p, None)
        apply_direct(p, "footnote")
        n += 1
    parts["word/footnotes.xml"] = D.serialize(root)
    return n


# ---------------------------------------------------------------- 样式库剪裁
def prune_styles(parts):
    """styles.xml 只留白名单里的样式（pandoc 注入的代码高亮 Token 一并删掉）。"""
    if "word/styles.xml" not in parts:
        return 0
    root = D.parse(parts["word/styles.xml"])
    removed = []
    for st in list(root.findall(D.q("style"))):
        sid = st.get(D.q("styleId"))
        if sid not in KEEP_STYLE_IDS:
            root.remove(st)
            removed.append(sid)
    parts["word/styles.xml"] = D.serialize(root)
    return removed


# ---------------------------------------------------------------- 页面 / 页眉页脚
def normalize_section(doc):
    body = doc.find(D.q("body"))
    if body is None:
        return 0, None
    sects = body.findall(D.q("sectPr"))
    if not sects:
        sect = ET.Element(D.q("sectPr"))
        body.append(sect)
        sects = [sect]
    for sect in sects:
        for tag in ("headerReference", "footerReference"):
            for ref in sect.findall(D.q(tag)):
                sect.remove(ref)
        D.put(sect, "pgSz", SECTPR_ORDER,
              {"w": "11906", "h": "16838", "orient": "portrait"})
        D.put(sect, "pgMar", SECTPR_ORDER,
              {"top": "1928", "right": "1531", "bottom": "1418", "left": "1531",
               "header": "1417", "footer": "1247", "gutter": "510"})
        D.put(sect, "docGrid", SECTPR_ORDER, {"linePitch": "312"})
    return len(sects), sects[-1]


def normalize_settings(parts):
    if "word/settings.xml" not in parts:
        return
    root = D.parse(parts["word/settings.xml"])
    node = root.find(D.q("updateFields"))
    if node is None:
        node = D.frag('<w:updateFields w:val="true"/>')
        pos = len(root)
        for i, ch in enumerate(root):
            if D.local(ch.tag) in SETTINGS_TAIL:
                pos = i
                break
        root.insert(pos, node)
    else:
        node.set(D.q("val"), "true")
    parts["word/settings.xml"] = D.serialize(root)


# ---------------------------------------------------------------- 主流程
def polish(src, dst=None, check=False):
    dst = dst or src
    names, parts = D.read_zip(src)
    if "word/document.xml" not in parts:
        raise SystemExit("[FAIL] %s 不是有效的 docx（缺 word/document.xml）" % src)

    doc = D.parse(parts["word/document.xml"])
    n_sect, last_sect = normalize_section(doc)
    total_w = content_width(last_sect)

    body = doc.find(D.q("body"))
    tally = normalize_paragraphs(doc)

    tables = body.findall(D.q("tbl"))
    cells = 0
    grid_report = []
    for tbl in tables:
        c, w = style_table(tbl, total_w)
        cells += c
        grid_report.append(w)

    n_cap = style_captions(body)
    n_gap, n_skip = space_after_tables(body)

    parts["word/document.xml"] = D.serialize(doc)
    n_fn = normalize_footnotes(parts)
    normalize_settings(parts)
    removed = prune_styles(parts)

    drop = [n for n in names if n.startswith("word/header") or n.startswith("word/footer")]
    if not check:
        D.write_zip(dst, names, parts, extra_drop=drop)

    print("[polish] 样式引用重映射：%s"
          % ("；".join("%s×%d" % (k, v) for k, v in sorted(tally.items())) or "无需处理"))
    print("[polish] 表格 %d 张 / 单元格 %d 个：三线表（上下线 1.5 磅、栏目线 1 磅、无竖线），"
          "宽度统一 %d twips（= 版心宽），表内宋体五号 + 1.25 倍行距"
          % (len(tables), cells, total_w))
    for i, g in enumerate(grid_report, 1):
        if g:
            print("[polish]   表 %d 列宽(twips)：%s" % (i, g))
    print("[polish] 题注 %d 个：Caption 样式（宋体五号居中，表题在表格上方 + keepNext）" % n_cap)
    if n_gap or n_skip:
        print("[polish] 表后正文段前留白 %d 处（%d 处表后紧跟标题，交给标题自带段前距）"
              % (n_gap, n_skip))
    if n_fn:
        print("[polish] 脚注 %d 段：宋体小五、单倍行距" % n_fn)
    print("[polish] 页面 %d 节：A4 + 上 3.4cm / 下 2.5cm / 左右 2.7cm / 装订线 0.9cm；"
          "已清掉页眉页脚引用%s" % (n_sect, ("，并移除零件 " + ", ".join(drop)) if drop else ""))
    print("[polish] 样式库剪裁：删除白名单外的样式 %d 个：%s"
          % (len(removed), " ".join(sorted(x for x in removed if x)) or "无"))
    print("[polish] 已设置 updateFields，Word 打开时会自动刷新目录域")
    print("[polish] %s" % ("[dry-run] 未写入" if check else ("输出 " + dst)))
    return 0


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    check = "--check" in sys.argv
    if not args:
        print(__doc__)
        return 2
    return polish(args[0], args[1] if len(args) > 1 else None, check)


if __name__ == "__main__":
    sys.exit(main())
