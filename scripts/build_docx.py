#!/usr/bin/env python3
"""Build a styled DOCX from the project markdown proposal."""
from __future__ import annotations

import argparse
import re
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

BODY_FONT_EA = "宋体"
HEAD_FONT_EA = "微软雅黑"
CODE_FONT = "Consolas"
ACCENT = RGBColor(0xEF, 0x44, 0x44)
DARK = RGBColor(0x11, 0x18, 0x27)
GRAY = RGBColor(0x6B, 0x72, 0x80)
LIGHT_GRAY = RGBColor(0x9C, 0xA3, 0xAF)


def set_run_font(run, name: str, size: float | None = None, bold: bool | None = None,
                 color: RGBColor | None = None, east_asia: str | None = None):
    run.font.name = name
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), name)
    rfonts.set(qn("w:hAnsi"), name)
    rfonts.set(qn("w:eastAsia"), east_asia or name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color is not None:
        run.font.color.rgb = color


def shade_run(run, fill: str):
    rpr = run._element.get_or_add_rPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    rpr.append(shd)


def shade_cell(cell, fill: str):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


def set_cell_margins(cell, top=40, bottom=40, left=80, right=80):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = OxmlElement("w:tcMar")
    for tag, val in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        node = OxmlElement(f"w:{tag}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tc_mar.append(node)
    tc_pr.append(tc_mar)


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)
    cant_split = OxmlElement("w:cantSplit")
    tr_pr.append(cant_split)


def set_row_cant_split(row):
    tr_pr = row._tr.get_or_add_trPr()
    tr_pr.append(OxmlElement("w:cantSplit"))


def set_table_width(table, pct: int = 5000):
    tbl_pr = table._tbl.tblPr
    tbl_w = OxmlElement("w:tblW")
    tbl_w.set(qn("w:type"), "pct")
    tbl_w.set(qn("w:w"), str(pct))
    tbl_pr.append(tbl_w)


def add_hyperlink(paragraph, url: str, text: str, size: float = 9):
    part = paragraph.part
    r_id = part.relate_to(
        url,
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
        is_external=True,
    )
    hyperlink = OxmlElement("w:hyperlink")
    hyperlink.set(qn("r:id"), r_id)
    new_run = OxmlElement("w:r")
    rpr = OxmlElement("w:rPr")
    color = OxmlElement("w:color")
    color.set(qn("w:val"), "2563EB")
    rpr.append(color)
    u = OxmlElement("w:u")
    u.set(qn("w:val"), "single")
    rpr.append(u)
    sz = OxmlElement("w:sz")
    sz.set(qn("w:val"), str(int(size * 2)))
    rpr.append(sz)
    new_run.append(rpr)
    t = OxmlElement("w:t")
    t.text = text
    t.set(qn("xml:space"), "preserve")
    new_run.append(t)
    hyperlink.append(new_run)
    paragraph._p.append(hyperlink)


INLINE_RE = re.compile(
    r"(\*\*.+?\*\*|`.+?`|\[[^\]]+\]\([^)]+\)|<https?://[^>]+>|\*[^*]+\*)"
)


def add_inline(paragraph, text: str, size: float = 10.5, bold: bool = False,
               color: RGBColor | None = None, east_asia: str = BODY_FONT_EA):
    """Add inline markdown (bold, code, link, italic) to a paragraph."""
    pos = 0
    for m in INLINE_RE.finditer(text):
        if m.start() > pos:
            run = paragraph.add_run(text[pos:m.start()])
            set_run_font(run, "Calibri", size, bold, color, east_asia)
        token = m.group(0)
        if token.startswith("**") and token.endswith("**"):
            run = paragraph.add_run(token[2:-2])
            set_run_font(run, "Calibri", size, True, color, east_asia)
        elif token.startswith("`") and token.endswith("`"):
            run = paragraph.add_run(token[1:-1])
            set_run_font(run, CODE_FONT, size - 1, bold, RGBColor(0x37, 0x41, 0x51), east_asia)
            shade_run(run, "F1F3F5")
        elif token.startswith("["):
            label, url = re.match(r"\[([^\]]+)\]\(([^)]+)\)", token).groups()
            add_hyperlink(paragraph, url, label, size)
        elif token.startswith("<http"):
            url = token[1:-1]
            add_hyperlink(paragraph, url, url, size)
        elif token.startswith("*") and token.endswith("*") and len(token) > 2:
            run = paragraph.add_run(token[1:-1])
            run.italic = True
            set_run_font(run, "Calibri", size, bold, color, east_asia)
        pos = m.end()
    if pos < len(text):
        run = paragraph.add_run(text[pos:])
        set_run_font(run, "Calibri", size, bold, color, east_asia)


def add_page_bottom_border(paragraph, color: str = "EF4444", size: int = 12):
    p_pr = paragraph._p.get_or_add_pPr()
    p_bdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(size))
    bottom.set(qn("w:space"), "4")
    bottom.set(qn("w:color"), color)
    p_bdr.append(bottom)
    p_pr.append(p_bdr)


def add_left_border(paragraph, color: str = "D1D5DB"):
    p_pr = paragraph._p.get_or_add_pPr()
    p_bdr = OxmlElement("w:pBdr")
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), "18")
    left.set(qn("w:space"), "8")
    left.set(qn("w:color"), color)
    p_bdr.append(left)
    p_pr.append(p_bdr)


def add_para_shading(paragraph, fill: str):
    p_pr = paragraph._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    p_pr.append(shd)


def add_code_border(paragraph, color: str = "E5E7EB"):
    p_pr = paragraph._p.get_or_add_pPr()
    p_bdr = OxmlElement("w:pBdr")
    for edge in ("top", "left", "bottom", "right"):
        node = OxmlElement(f"w:{edge}")
        node.set(qn("w:val"), "single")
        node.set(qn("w:sz"), "4")
        node.set(qn("w:space"), "4")
        node.set(qn("w:color"), color)
        p_bdr.append(node)
    p_pr.append(p_bdr)


def add_field(paragraph, instr: str, placeholder: str = ""):
    run = paragraph.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr_el = OxmlElement("w:instrText")
    instr_el.set(qn("xml:space"), "preserve")
    instr_el.text = instr
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    t = OxmlElement("w:t")
    t.text = placeholder
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_begin)
    run._r.append(instr_el)
    run._r.append(fld_sep)
    run._r.append(t)
    run._r.append(fld_end)
    return run


def setup_styles(doc: Document):
    normal = doc.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = DARK
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT_EA)
    pf = normal.paragraph_format
    pf.line_spacing = 1.5
    pf.space_after = Pt(5)
    pf.space_before = Pt(0)

    for name, size, color, before, after in (
        ("Heading 1", 20, DARK, 18, 10),
        ("Heading 2", 14.5, DARK, 14, 6),
        ("Heading 3", 12, RGBColor(0x1F, 0x29, 0x37), 10, 4),
    ):
        style = doc.styles[name]
        style.font.name = HEAD_FONT_EA
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = color
        style._element.rPr.rFonts.set(qn("w:eastAsia"), HEAD_FONT_EA)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True
        style.paragraph_format.line_spacing = 1.25


def setup_page(doc: Document):
    section = doc.sections[0]
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.2)
    section.bottom_margin = Cm(2.0)
    section.left_margin = Cm(2.2)
    section.right_margin = Cm(2.2)
    section.different_first_page_header_footer = True

    header = section.header
    hp = header.paragraphs[0]
    hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = hp.add_run("ecom-suite · 产品与技术方案  v0.1")
    set_run_font(run, "Calibri", 8, False, LIGHT_GRAY, HEAD_FONT_EA)
    add_page_bottom_border(hp, "E5E7EB", 4)

    footer = section.footer
    fp = footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r1 = fp.add_run("第 ")
    set_run_font(r1, "Calibri", 8, False, LIGHT_GRAY, HEAD_FONT_EA)
    add_field(fp, "PAGE", "1")
    r2 = fp.add_run(" 页")
    set_run_font(r2, "Calibri", 8, False, LIGHT_GRAY, HEAD_FONT_EA)


def add_cover(doc: Document, title: str, subtitle: str, meta_rows: list[list[str]]):
    for _ in range(4):
        doc.add_paragraph()

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run(title)
    set_run_font(run, HEAD_FONT_EA, 30, True, DARK, HEAD_FONT_EA)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run(subtitle)
    set_run_font(run, HEAD_FONT_EA, 16, False, GRAY, HEAD_FONT_EA)
    add_page_bottom_border(p, "EF4444", 18)

    doc.add_paragraph()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("从商品图片到一套可落地的电商视觉方案")
    set_run_font(run, HEAD_FONT_EA, 11, False, GRAY, HEAD_FONT_EA)

    for _ in range(3):
        doc.add_paragraph()

    if meta_rows:
        table = doc.add_table(rows=len(meta_rows), cols=2)
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        table.style = "Table Grid"
        set_table_width(table, 4200)
        for r_idx, row in enumerate(meta_rows):
            for c_idx in range(2):
                cell = table.cell(r_idx, c_idx)
                cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
                set_cell_margins(cell, 60, 60, 100, 100)
                para = cell.paragraphs[0]
                para.paragraph_format.space_after = Pt(0)
                para.paragraph_format.line_spacing = 1.15
                text = row[c_idx] if c_idx < len(row) else ""
                add_inline(para, text, 9.5, bold=(c_idx == 0), color=DARK, east_asia=HEAD_FONT_EA)
                if c_idx == 0:
                    shade_cell(cell, "F3F4F6")
        set_repeat_table_header(table.rows[0])

    doc.add_paragraph()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("内部评审稿 · 2026-11-29")
    set_run_font(run, HEAD_FONT_EA, 9, False, LIGHT_GRAY, HEAD_FONT_EA)

    doc.add_page_break()


def add_toc(doc: Document):
    p = doc.add_paragraph()
    run = p.add_run("目录")
    set_run_font(run, HEAD_FONT_EA, 20, True, DARK, HEAD_FONT_EA)
    add_page_bottom_border(p, "EF4444", 12)
    p.paragraph_format.space_after = Pt(14)

    p = doc.add_paragraph()
    add_field(p, r'TOC \o "1-3" \h \z \u', "右键单击此处 → 更新域，生成目录")
    for r in p.runs:
        set_run_font(r, "Calibri", 10.5, False, GRAY, BODY_FONT_EA)

    p = doc.add_paragraph()
    run = p.add_run("提示：目录为 Word 域，首次打开请右键目录 →「更新域」→「更新整个目录」。")
    set_run_font(run, HEAD_FONT_EA, 8.5, False, LIGHT_GRAY, HEAD_FONT_EA)
    p.paragraph_format.space_before = Pt(6)

    doc.add_page_break()


def add_horizontal_rule(doc: Document):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(8)
    add_page_bottom_border(p, "E5E7EB", 6)


def add_code_block(doc: Document, lines: list[str], lang: str):
    if lang == "mermaid":
        p = doc.add_paragraph()
        run = p.add_run("（本图为 Mermaid 源码，渲染效果请查看 Markdown 版对应章节）")
        set_run_font(run, HEAD_FONT_EA, 8.5, False, LIGHT_GRAY, HEAD_FONT_EA)
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(8)
        return

    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.15)
    p.paragraph_format.right_indent = Cm(0.15)
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(8)
    p.paragraph_format.line_spacing = 1.0
    add_para_shading(p, "F6F8FA")
    add_code_border(p)
    for idx, line in enumerate(lines):
        run = p.add_run(line if line else " ")
        set_run_font(run, CODE_FONT, 7.8, False, RGBColor(0x1F, 0x29, 0x37), HEAD_FONT_EA)
        if idx < len(lines) - 1:
            run.add_break(WD_BREAK.LINE)


def add_blockquote(doc: Document, lines: list[str]):
    text = " ".join(l.lstrip("> ").strip() for l in lines)
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.5)
    p.paragraph_format.right_indent = Cm(0.2)
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.line_spacing = 1.3
    add_left_border(p, "D1D5DB")
    add_para_shading(p, "FAFAFA")
    add_inline(p, text, 9.5, color=RGBColor(0x4B, 0x55, 0x63))


def add_list_item(doc: Document, text: str, level: int, ordered: bool, number: int | None = None):
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.55 + level * 0.55)
    p.paragraph_format.first_line_indent = Cm(-0.4)
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.line_spacing = 1.4
    if text.startswith("[ ] "):
        marker = "☐ "
        text = text[4:]
    elif text.startswith("[x] ") or text.startswith("[X] "):
        marker = "☑ "
        text = text[4:]
    elif ordered:
        marker = f"{number}. "
    else:
        marker = "• "
    run = p.add_run(marker)
    set_run_font(run, "Calibri", 10.5, False, ACCENT if not ordered else GRAY, BODY_FONT_EA)
    add_inline(p, text, 10.5)


def add_table(doc: Document, rows: list[list[str]]):
    if not rows:
        return
    n_cols = max(len(r) for r in rows)
    table = doc.add_table(rows=len(rows), cols=n_cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    set_table_width(table)
    font_size = 8.8 if n_cols <= 4 else (8.2 if n_cols <= 7 else 7.8)

    for r_idx, row in enumerate(rows):
        for c_idx in range(n_cols):
            cell = table.cell(r_idx, c_idx)
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            set_cell_margins(cell, 30, 30, 70, 70)
            para = cell.paragraphs[0]
            para.paragraph_format.space_after = Pt(0)
            para.paragraph_format.space_before = Pt(0)
            para.paragraph_format.line_spacing = 1.15
            text = row[c_idx] if c_idx < len(row) else ""
            add_inline(
                para,
                text,
                font_size,
                bold=(r_idx == 0),
                color=DARK,
                east_asia=HEAD_FONT_EA if r_idx == 0 else BODY_FONT_EA,
            )
            if r_idx == 0:
                shade_cell(cell, "EEF2F7")
            elif r_idx % 2 == 0:
                shade_cell(cell, "FAFAFA")
        if r_idx == 0:
            set_repeat_table_header(table.rows[r_idx])
        else:
            set_row_cant_split(table.rows[r_idx])

    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.space_before = Pt(0)


def parse_table_block(lines: list[str]) -> list[list[str]]:
    rows = []
    for line in lines:
        s = line.strip()
        if not s.startswith("|"):
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        if all(re.fullmatch(r":?-{3,}:?", c) for c in cells if c):
            continue
        rows.append(cells)
    return rows


def build(input_path: Path, output_path: Path):
    raw = input_path.read_text(encoding="utf-8")
    lines = raw.splitlines()

    title = "ecom-suite · 电商套图生成工具"
    subtitle = "产品与技术方案（v0.2 评审稿）"
    body_start = 0
    if lines and lines[0].startswith("# "):
        title = lines[0][2:].strip()
        body_start = 1
    if body_start < len(lines) and lines[body_start].startswith("## "):
        subtitle = lines[body_start][3:].strip()
        body_start += 1

    doc = Document()
    setup_styles(doc)
    setup_page(doc)

    # Extract leading metadata table for the cover
    meta_rows: list[list[str]] = []
    i = body_start
    while i < len(lines) and not lines[i].strip():
        i += 1
    if i < len(lines) and lines[i].lstrip().startswith("|"):
        table_lines = []
        while i < len(lines) and lines[i].lstrip().startswith("|"):
            table_lines.append(lines[i])
            i += 1
        meta_rows = parse_table_block(table_lines)
        if meta_rows and meta_rows[0][0] in ("项目", "项目 "):
            meta_rows = meta_rows[1:]
        body_start = i

    add_cover(doc, title, subtitle, meta_rows)
    add_toc(doc)

    # Skip the leading horizontal rule after metadata
    while body_start < len(lines) and (not lines[body_start].strip() or lines[body_start].strip() == "---"):
        body_start += 1

    i = body_start
    first_h1 = True
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        # Code fence
        if stripped.startswith("```"):
            lang = stripped[3:].strip().lower()
            i += 1
            code_lines = []
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            i += 1
            add_code_block(doc, code_lines, lang)
            continue

        # Heading
        m = re.match(r"^(#{1,4})\s+(.*)$", stripped)
        if m:
            level = len(m.group(1))
            text = m.group(2).strip()
            if level == 2:
                p = doc.add_paragraph(style="Heading 1")
                if not first_h1:
                    p.paragraph_format.page_break_before = True
                first_h1 = False
                add_inline(p, text, 20, True, DARK, HEAD_FONT_EA)
                for run in p.runs:
                    set_run_font(run, HEAD_FONT_EA, 20, True, DARK, HEAD_FONT_EA)
                add_page_bottom_border(p, "EF4444", 12)
            elif level == 3:
                p = doc.add_paragraph(style="Heading 2")
                add_inline(p, text, 14.5, True, DARK, HEAD_FONT_EA)
                for run in p.runs:
                    set_run_font(run, HEAD_FONT_EA, 14.5, True, DARK, HEAD_FONT_EA)
            else:
                p = doc.add_paragraph(style="Heading 3")
                add_inline(p, text, 12, True, RGBColor(0x1F, 0x29, 0x37), HEAD_FONT_EA)
                for run in p.runs:
                    set_run_font(run, HEAD_FONT_EA, 12, True, RGBColor(0x1F, 0x29, 0x37), HEAD_FONT_EA)
            i += 1
            continue

        # Horizontal rule
        if stripped == "---":
            add_horizontal_rule(doc)
            i += 1
            continue

        # Table
        if stripped.startswith("|"):
            table_lines = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                table_lines.append(lines[i])
                i += 1
            add_table(doc, parse_table_block(table_lines))
            continue

        # Blockquote
        if stripped.startswith(">"):
            quote_lines = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                quote_lines.append(lines[i].strip())
                i += 1
            add_blockquote(doc, quote_lines)
            continue

        # Unordered list
        m = re.match(r"^(\s*)[-*]\s+(.*)$", line)
        if m:
            indent = len(m.group(1).replace("\t", "  "))
            level = min(indent // 2, 3)
            add_list_item(doc, m.group(2).strip(), level, False)
            i += 1
            continue

        # Ordered list
        m = re.match(r"^(\s*)(\d+)\.\s+(.*)$", line)
        if m:
            indent = len(m.group(1).replace("\t", "  "))
            level = min(indent // 2, 3)
            add_list_item(doc, m.group(3).strip(), level, True, int(m.group(2)))
            i += 1
            continue

        # Paragraph: collect consecutive non-empty, non-special lines
        para_lines = [stripped]
        i += 1
        while i < len(lines):
            nxt = lines[i]
            ns = nxt.strip()
            if not ns or ns.startswith(("#", "```", "|", ">")) or ns == "---":
                break
            if re.match(r"^(\s*)[-*]\s+", nxt) or re.match(r"^(\s*)\d+\.\s+", nxt):
                break
            para_lines.append(ns)
            i += 1
        p = doc.add_paragraph()
        add_inline(p, "".join(para_lines) if len(para_lines) == 1 else " ".join(para_lines), 10.5)
        p.paragraph_format.line_spacing = 1.55

    # Document properties
    cp = doc.core_properties
    cp.title = title
    cp.subject = subtitle
    cp.author = "ecom-suite 项目组"
    cp.comments = "产品与技术方案 v0.2 评审稿"
    cp.keywords = "电商, 主图, 详情页, AIGC, Next.js, 提示词工程"

    doc.save(output_path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    build(Path(args.input), Path(args.output))


if __name__ == "__main__":
    main()
