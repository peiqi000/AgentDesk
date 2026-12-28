---
name: word-doc
description: 生成与读取 Word（.docx）文档。当用户要求「生成/写/制作/导出/创建 Word 文档」「把 markdown/md 转成 docx/word」「把内容做成 word 文件」「读取/看一份 word 文件」时使用。生成走 pandoc + 中文模板（样式只留四级标题 + 图表题注/表内文字 + 正文，宋体正文/黑体标题/三线表/纯黑无杂色），再跑一次后处理把 pandoc 写死的样式名重映射到这套最小样式上；读取走 docx2text.py（纯文字、省略图片、省 token）。管线无需 python-docx、无需 LaTeX、不含页眉页脚。
---

# word-doc — Word 文档生成与读取

两个方向：**md → docx（生成，带中文排版）** 和 **docx → 文字（读取，省 token）**。

本 skill 是**自包含**的，所有脚本和模板都在 skill 目录里：

```
SKILL = <本 skill 目录>        # 例如 <DSH_HOME>\plugins\dsh-command-deck\lib\presets\技能\word-doc
PY    = python                  # PATH 里任一 Python 3.8+（下面统一写 $PY）
```

| 文件 | 作用 |
|---|---|
| `assets\cn-reference.docx` | 中文排版模板（pandoc `--reference-doc` 用）；样式表只有 10 个样式 |
| `assets\example.md` | **可运行的范例源文件**（含 YAML 元数据、表格题注、参考文献），想快速验证管线时直接拿它跑 |
| `scripts\polish_docx.py` | **必需的第 2 步**：样式名重映射 + 表格/题注/页面/样式库剪裁 |
| `scripts\check_docx.py` | 规格体检：把排版规格逐条断言，输出 ✓/✗（只查 XML） |
| `scripts\build_reference.py` | 从公式重建模板（模板改坏了才需要） |
| `scripts\docx2text.py` | docx → 纯文字 |
| `scripts\_docx.py` | 上面几个脚本共用的 OOXML 工具 |
| `references\typography-spec.md` | **排版规格全文**：字号/间距/字体/表格每一条的出处（参照件＝《毕业论文格式模板》） |

---

## 一、生成 Word 文档（md → docx）

### 标准管线（三步，第 2 步不能省）

```powershell
$SKILL="<本 skill 目录>"
$PY="python"
$SRC="内容.md"; $OUT="产物.docx"

# 1) pandoc 转换（pandoc 已在 PATH）
& pandoc $SRC -o $OUT --reference-doc="$SKILL\assets\cn-reference.docx" --toc --toc-depth=3
#    有本地图片时加 --resource-path="图片所在目录"，否则图片会被替换成文字描述

# 2) 后处理（模板做不到的部分，见下）
& $PY -X utf8 "$SKILL\scripts\polish_docx.py" $OUT

# 3) 体检：规格 + XML 合法性（只查 XML，不导 PDF、不开 Word）
& $PY -X utf8 "$SKILL\scripts\check_docx.py" $OUT
# 可选：另装了 docx 技能时，再用它的 validate.py 验一遍 XML（路径换成你那份 docx 技能的目录）
& $PY -X utf8 "<docx 技能目录>\scripts\office\validate.py" $OUT
```

`polish_docx.py` 支持 `--check` 只报告不写文件；不写输出路径时**原地覆盖**。

### 为什么第 2 步是必需的

模板只能决定 `styles.xml` 里的样式定义，但下面这些事 **pandoc 在转换时才会做**，
模板无从干预，只能事后修（细节见 `references\typography-spec.md` 第五、六节）：

- **pandoc 会写死一批样式名**（Title / Subtitle / Abstract / AbstractTitle /
  TOCHeading / BodyText / FirstParagraph / Compact / Bibliography / BlockText /
  DefinitionTerm / Definition / SourceCode / Figure / CaptionedFigure / FootnoteText /
  Heading5–9 …）。模板里**故意不定义**这些样式（就是为了样式库干净），
  于是引用会悬空 → `polish_docx.py` 把每个引用重映射：能落到四级标题/题注/表内文字/正文
  上的就改 `pStyle`，落不上的就删 `pStyle` 改用**直接格式**补齐，
  最后再兜底删除所有悬空引用。
- **首行缩进不能写进 `Normal`**（会被列表项继承、把编号顶歪）→ 由脚本直接写给正文段落。
- **表格单元格与列表项共用 `Compact` 样式** → 脚本按位置拆开：表内给 `TableText`，
  表外（列表）删样式、交给 numbering 的缩进。
- **表格是"全框线 + 底纹"而不是三线表**，宽度不统一（同篇里 `auto` 与 `pct 5000` 混用），
  列宽是等分的 → 统一成三线表 + 按内容重算列宽。
- **单元格 `tcPr` 是空的** → 补内边距/垂直居中/栏目线。
- **注入 31 个代码高亮 Token 样式**（带 17 种颜色，即使没有代码块）→ 按白名单全剪。
- **目录域没有 `updateFields`** → 注入，否则打开 Word 目录是空的。

### 样式表（只有这 10 个，Word 样式库里就这些）

| 样式 | 用途 | 规格 |
|---|---|---|
| 正文 `Normal` | 所有正文 | 宋体/TNR 小四、1.25 倍行距、两端对齐、段前后 0 |
| 标题 1 `Heading1` | 章标题 | 黑体/Arial 小二、居中、上下各空一行、**另起页**、不加粗 |
| 标题 2 `Heading2` | 节标题（1.1） | 黑体/Arial 三号、居左、段前后各 12 磅 |
| 标题 3 `Heading3` | 二级标题（1.1.1） | 宋体/TNR 四号、**加粗**、居左、段前后各 6 磅 |
| 标题 4 `Heading4` | 三级标题（1.1.1.1） | 宋体/TNR 小四、不加粗、居左、段前后各 6 磅 |
| 题注 `Caption` | 图题、表题 | 宋体五号、居中、1.25 倍 |
| 表内文字 `TableText` | 表格单元格 | 宋体五号、1.25 倍、段前后 0 |
| `Hyperlink` | 链接（字符样式） | 纯蓝 `0563C1` + 下划线 |
| `Table` | 表格样式 | 三线表（上下 1.5 磅、栏目线 1 磅、无竖线无底纹） |
| `DefaultParagraphFont` | OOXML 必需的默认字符样式 | — |

> 文档大标题（YAML `title:`）、副标题、摘要、目录标题、参考文献都**不占样式**，
> 由 `polish_docx.py` 用直接格式补。

### markdown 写法 → Word 结果

| 写法 | 结果 |
|---|---|
| YAML `title:` | 居中大字标题（黑体 二号 22pt 加粗） |
| YAML `subtitle:` | 副标题（楷体 四号，不加粗，居中） |
| YAML `abstract:` + `abstract-title:` | 居中「摘　要」（黑体小二）+ 宋体小四摘要，**排在目录前** |
| YAML `toc-title:` | 目录标题（黑体小二居中） |
| `#` / `##` / `###` / `####` | 标题 1 / 2 / 3 / 4（`#####` 及更深自动收到标题 4） |
| 普通段落 | 宋体小四、首行缩进 2 字符、两端对齐、1.25 倍行距 |
| `- ` / `1. ` 列表 | 项目符号 / 编号（宋体小四，缩进由编号定义控制） |
| 表格 + `: 表 1 …` | 三线表 + 居中宋体五号表题（**自动排在表格上方**） |
| `![图](a.png)` + `: 图 1 …` | 居中图片 + 居中宋体五号图题 |
| `> 引用` | 楷体小四、左右各缩进 |
| `:::{#refs}` 包住的参考文献 | 宋体五号 + 悬挂缩进（`[1]` 顶格、续行缩进） |
| ` ```python ` 代码块 | Consolas 五号（**不做语法高亮**） |

### 必需的 YAML 元数据

```yaml
---
title: 文档标题
subtitle: —— 副标题              # 可选
toc-title: 目　录                # 不写则目录标题是英文 "Table of Contents"
abstract-title: 摘　要           # 不写则摘要标题是英文 "Abstract"
abstract: |
  摘要正文段落。

  关键词：甲；乙；丙
---
```

> **摘要正文里不要再写一遍「摘　要：」** —— `abstract-title` 已经生成了居中的
> 「摘　要」标题，重复写会出现两遍。

> **文档大标题必须用 YAML `title:`**，不要用 `#`。`#` 是标题 1（左对齐/居中章标题），不是居中大标题。

### 表格：对齐行与题注

对齐行必须写，且**写作时按"序号列居中、文字列左对齐"的习惯写**：

```markdown
| 序号 | 材料名称 | 技术指标 | 实测值 |
|:--:|---|---|---|
| 1 | P·O 42.5 普通硅酸盐水泥 | 28 d 抗压强度 / MPa | 48.6 |

: 表 1  原材料主要技术指标
```

- 作者写明的对齐**一定优先**（`:--:` 居中、`:--` 左、`--:` 右）。
- 不写对齐行时，脚本自动判断：首列全是短标签（≤8 字，如序号/编号/A1）→ 居中；
  首列是长文字 → 左对齐。所以**长文字的表格不要写 `:--:`**，否则整列会居中。
- 题注必须用 `: 表 1 …` 语法才会套 `Caption` 样式；写成普通段落不会套。
- 表格按**三线表**排（上下线 1.5 磅、栏目线 1 磅、无竖线、无底纹），表头跨页重复。

### 参考文献

只有包在 `::: {#refs}` 里，pandoc 才会套参考文献版式（五号 + 悬挂缩进）：

```markdown
# 参考文献

::: {#refs}
[1] 住房和城乡建设部. 泡沫混凝土: JG/T 266—2011[S]. 北京: 中国标准出版社, 2011.

[2] 张伟, 李明. 泡沫混凝土力学性能与孔结构关系研究[J]. 建筑材料学报, 2023, 26(4): 512-519.
:::
```

### 本管线**不含页眉页脚，因此没有页码**

这是用户明确要求。**不要**为了让文档"有页码"而自行添加 footer 部件 ——
需要页码时先问用户，再单独做。

### 排版规格（要点）

完整规格见 `references\typography-spec.md`，这里只列最常被问到的：

- 纸张 A4；上 3.4cm / 下 2.5cm / 左右 2.7cm / 装订线 0.9cm，版心宽 8334 twips。
- 字号体系：小四（正文/标题 4）、四号（标题 3）、三号（标题 2）、小二（标题 1）；
  题注与表内文字五号。
- 字体只有 4 组：**宋体**（正文/题注/表格）、**黑体**（标题 1–2）、**楷体**（副标题/署名/引用）、
  Consolas（代码）。**全部写死，不用主题字体** —— 否则同一份文档在不同机器上字体不一样。
- 颜色只有 2 个：**`000000` 纯黑**（所有文字）和 `0563C1`（超链接）。
- 三级标题以后的 markdown 标题会收到第四级，不再往下细分。

### 模板要重建时

```powershell
# 幂等重建（从 assets\cn-reference.base.docx 抄一份再按规格改）
& $PY -X utf8 "$SKILL\scripts\build_reference.py"
# 连基础模板一起重新取（pandoc 自带的 reference.docx）
& $PY -X utf8 "$SKILL\scripts\build_reference.py" --refresh-base
```

改完模板后**必须重跑一遍生成管线**，并用 `check_docx.py` 确认没改坏。

---

## 二、读取 Word 文档（docx → 文字，省 token）

无法直接读 .docx（二进制 zip），先转纯文字；**图片自动省略**，只留文字。

```powershell
& $PY -X utf8 "$SKILL\scripts\docx2text.py" 文件.docx 输出.txt
```

- 第二个参数（可选）输出到 UTF-8 文件，**Windows 控制台 GBK 时优先用它**，
  避免零宽字符等特殊字符转码失败；输出目录不存在会自动创建。
- 不加第二参数则直接打印到标准输出，末尾标 `[OK]`。
- 表格里的文字也会提取；老式 `.doc` 需先请用户另存为 `.docx`（或用 Word COM 另存）。
- 文字长时基于 `输出.txt` 分段读，别一次全灌进上下文。

---

## 三、常见问题

| 现象 | 原因 / 处理 |
|---|---|
| 打开 Word 目录是空的 | 未跑 `polish_docx.py`（它注入 `updateFields`）；或在 Word 里按 `F9` 手动刷新 |
| 表格宽度不一致 / 序号列特别宽 | 未跑 `polish_docx.py` |
| 表格还是"全框线 + 蓝底纹" | 用了旧模板：重跑 `build_reference.py` 重建模板后**重新生成**文档 |
| 样式库里多出 Title / Abstract / TOC1 之类 | 未跑 `polish_docx.py`（它按白名单剪裁）；「目录 1–3」是 Word 刷新目录域时自己加的内置样式，删不掉 |
| 段落没有任何样式名、却在 Word 里显示成正文 | 正常：脚本对落不到最小样式上的段落用**直接格式**，不占样式 |
| 章节标题另起一页 | 标题 1 带 `pageBreakBefore`（参照件要求"每一章应另起页"）；不想要时改 `build_reference.py` 里 `heading(1)` 的 `extra` |
| 标题/正文变成等线、宋体变成其他字体 | 模板里的主题字体没被清掉，或系统缺 宋体/黑体/楷体 |
| 目录标题显示 `Table of Contents` | YAML 少 `toc-title:` |
| 摘要标题显示 `Abstract` | YAML 少 `abstract-title:` |
| 图片位置显示一段文字描述 | pandoc 没找到图片，加 `--resource-path="图片目录"`，或改用绝对路径 |
| 文档里的中文是方框/乱码 | 控制台回显问题，不等于文件坏了；用 read 工具或 `-X utf8` 复核 |
