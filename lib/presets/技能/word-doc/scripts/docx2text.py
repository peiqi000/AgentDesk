"""提取 docx 文字（免费、瞬间、零 token、自动省略图片）。用法:
    python docx2text.py <docx路径> [输出.txt]

特点:
    - 只输出正文文字，图片/形状忽略，省 token（文本框内文字也会提取）
    - 表格里的文字也会按段落提取
    - 纯 Python 标准库，无需安装任何包
    - 默认打印到标准输出；第二个参数可指定 UTF-8 输出文件，
      Windows 控制台是 GBK 编码时建议用它（避免特殊字符转码失败）
    - 仅支持 .docx（2007+ 格式），老式 .doc 不支持
"""
import sys, os, zipfile, re
import html

def _para_text(chunk):
    """从一段 <w:p> 原始 XML 里按顺序取出文字、制表符、换行，忽略图片。

    注意: 判断文字节点必须看 m.group(1) 是否非 None，而不是看 tag 前缀。
    `<w:tab/>` 同样以 `<w:t` 开头，若用前缀判断会把 tab 误判为文字，
    导致 html.unescape(None) 崩溃。
    """
    out = []
    # w:t   = 文字   w:tab = 制表符  w:br / w:cr = 换行
    pat = re.compile(
        r'<w:t(?:\s[^>]*)?>(.*?)</w:t>|'
        r'<w:t\s*/>|<w:tab\s*/>|<w:br\s*/>|<w:cr\s*/>',
        re.S
    )
    for m in pat.finditer(chunk):
        if m.group(1) is not None:            # 命中的是 <w:t>...</w:t>
            out.append(html.unescape(m.group(1)))
        else:
            tag = m.group(0)
            if tag.startswith('<w:tab'):
                out.append('\t')
            elif tag.startswith('<w:t'):      # 自闭合 <w:t/>，空文字，跳过
                pass
            else:                              # <w:br/> / <w:cr/>
                out.append('\n')
    return ''.join(out)

def docx2text(path):
    path = os.path.abspath(path)
    if not os.path.exists(path):
        print(f"ERROR: 文件不存在: {path}", file=sys.stderr)
        sys.exit(1)
    if not path.lower().endswith('.docx'):
        print("WARN: 文件不是 .docx 后缀，仍尝试解析", file=sys.stderr)
    try:
        z = zipfile.ZipFile(path)
        xml = z.read('word/document.xml').decode('utf-8')
        z.close()
    except (zipfile.BadZipFile, KeyError) as e:
        print("ERROR: 无法解析。这文件不是有效的 .docx（可能是老式 .doc 或损坏）:", e,
              file=sys.stderr)
        print("      老式 .doc 请先用 Word/WPS 另存为 .docx 再转换。", file=sys.stderr)
        sys.exit(1)

    # 按段落切分（表格单元格里的 <w:p> 也会被切出来，即表格文字也保留）
    paras = re.split(r'</w:p>', xml)
    lines = []
    for p in paras:
        text = _para_text(p)
        lines.append(text)

    # 合并空行，避免出现一堆空行
    out = []
    blank = False
    for line in lines:
        s = line.strip('\n').strip()
        if not s:
            if out and not blank:
                out.append('')
            blank = True
        else:
            out.append(line)
            blank = False
    return '\n'.join(out).strip()

def _setup_stdout():
    """让 print 用 UTF-8 输出，控制台 GBK 也不崩（errors='replace' 兜底）。"""
    if hasattr(sys.stdout, 'reconfigure'):
        try:
            sys.stdout.reconfigure(encoding='utf-8', errors='replace')
            sys.stderr.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass

if __name__ == '__main__':
    _setup_stdout()
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    text = docx2text(sys.argv[1])

    if len(sys.argv) >= 3:
        # 写入 UTF-8 文件，绕开控制台编码问题（推荐）
        out_path = os.path.abspath(sys.argv[2])
        out_dir = os.path.dirname(out_path)
        if out_dir and not os.path.isdir(out_dir):
            os.makedirs(out_dir, exist_ok=True)
        with open(out_path, 'w', encoding='utf-8') as f:
            f.write(text + '\n')
        print(f"[OK] 纯文字已写入: {out_path}（图片已省略）", file=sys.stderr)
    else:
        # 直接打印到标准输出
        print(text)
        print('\n[OK] 纯文字已提取，图片已省略。', file=sys.stderr)
