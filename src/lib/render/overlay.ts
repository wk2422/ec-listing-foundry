import type { CompiledCopy, GlobalVisual } from '../compile/types.js';
import type { ComposeBlock, ComposeLayout } from '../workflow/schemas.js';

export interface OverlayInput {
  imageDataUrl: string;
  copy: CompiledCopy;
  visual: GlobalVisual;
  /** 画布比例，决定输出尺寸；不传时按 1:1。 */
  ratio?: string;
  /** 可编辑排版层；不传时使用旧的固定底部文案带。 */
  layout?: ComposeLayout;
}

function sizeFor(ratio: string): [number, number] {
  switch (ratio) {
    case '3:4': return [1000, 1333];
    case '2:3': return [1000, 1500];
    case '9:16': return [1000, 1778];
    case '4:3': return [1000, 750];
    default: return [1000, 1000];
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function clip(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/** 按字符数估算文本宽度并折行，保证中文/英文都能落在安全区内。 */
function wrap(value: string, maxChars: number, maxLines: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const char of Array.from(value)) {
    const next = current + char;
    if (Array.from(next).length > maxChars && current) {
      lines.push(current);
      current = char;
      if (lines.length >= maxLines) break;
    } else {
      current = next;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && Array.from(value).length > maxChars * maxLines) {
    lines[maxLines - 1] = `${clip(lines[maxLines - 1] ?? '', Math.max(1, maxChars - 1))}…`;
  }
  return lines;
}

const FONT_STACKS: Record<string, string> = {
  sans: '"PingFang SC","Microsoft YaHei",sans-serif',
  serif: '"Songti SC",SimSun,serif',
  kai: '"Kaiti SC",KaiTi,serif',
  rounded: '"Yuanti SC","YouYuan",sans-serif',
  mono: 'ui-monospace,SFMono-Regular,Consolas,monospace',
  display: '"DIN Alternate","Arial Black",sans-serif',
};

function fontStack(id: string): string {
  return FONT_STACKS[id] ?? FONT_STACKS.sans!;
}

function isWideChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

/** 估算单字符宽度（相对字号），用于不依赖字体度量的折行与截断。 */
function charWidth(char: string, fontSize: number): number {
  if (char === '\t') return fontSize * 2;
  if (char === ' ') return fontSize * 0.3;
  if (isWideChar(char)) return fontSize;
  if (/[iIl.,:;!|'`]/.test(char)) return fontSize * 0.32;
  if (/[A-Z]/.test(char)) return fontSize * 0.64;
  return fontSize * 0.54;
}

function textWidth(value: string, fontSize: number): number {
  let total = 0;
  for (const char of Array.from(value)) total += charWidth(char, fontSize);
  return total;
}

function wrapWidth(value: string, maxWidth: number, fontSize: number): string[] {
  const lines: string[] = [];
  for (const raw of value.split('\n')) {
    if (!raw) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const char of Array.from(raw)) {
      if (current && textWidth(current + char, fontSize) > maxWidth) {
        lines.push(current);
        current = char;
      } else {
        current += char;
      }
    }
    lines.push(current);
  }
  return lines.length ? lines : [''];
}

function clipWidth(value: string, maxWidth: number, fontSize: number): string {
  if (textWidth(value, fontSize) <= maxWidth) return value;
  let output = '';
  for (const char of Array.from(value)) {
    if (textWidth(`${output}${char}…`, fontSize) > maxWidth) break;
    output += char;
  }
  return `${output}…`;
}

function renderTextBlock(block: Extract<ComposeBlock, { type: 'text' }>, w: number, h: number): string {
  if (!block.text.trim()) return '';
  const scale = w / 1000;
  const fontSize = block.fontSize * scale;
  const maxWidth = block.width * w;
  const lines = wrapWidth(block.text, maxWidth, fontSize);
  const lineHeight = fontSize * block.lineHeight;
  const anchor = block.align === 'center' ? 'middle' : block.align === 'right' ? 'end' : 'start';
  const x = block.x * w + (block.align === 'center' ? maxWidth / 2 : block.align === 'right' ? maxWidth : 0);
  const startY = block.y * h + fontSize;
  return lines
    .map(
      (line, index) =>
        `<text x="${x.toFixed(2)}" y="${(startY + index * lineHeight).toFixed(2)}" text-anchor="${anchor}" font-family="${escapeXml(fontStack(block.fontFamily))}" font-size="${fontSize.toFixed(2)}" font-weight="${block.fontWeight}" fill="${block.color}">${escapeXml(line)}</text>`,
    )
    .join('\n  ');
}

function renderRectBlock(block: Extract<ComposeBlock, { type: 'rect' }>, w: number, h: number): string {
  const scale = w / 1000;
  return `<rect x="${(block.x * w).toFixed(2)}" y="${(block.y * h).toFixed(2)}" width="${(block.width * w).toFixed(2)}" height="${(block.height * h).toFixed(2)}" fill="${block.fill}" opacity="${block.opacity}" rx="${(block.radius * scale).toFixed(2)}"/>`;
}

function renderTableBlock(block: Extract<ComposeBlock, { type: 'table' }>, w: number, h: number): string {
  const rows = block.rows.length ? block.rows : [['']];
  const cols = Math.max(1, ...rows.map((row) => row.length));
  const scale = w / 1000;
  const fontSize = block.fontSize * scale;
  const rowHeight = fontSize * 2.05;
  const tableWidth = block.width * w;
  const tableHeight = rowHeight * rows.length;
  const x = block.x * w;
  const y = block.y * h;
  const colWidth = tableWidth / cols;
  const stroke = Math.max(1, scale * 1.2);
  const padX = colWidth * 0.06;
  const parts: string[] = [
    `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${tableWidth.toFixed(2)}" height="${tableHeight.toFixed(2)}" fill="${block.fill}" opacity="${block.opacity}"/>`,
  ];

  if (block.header && rows.length > 1) {
    parts.push(
      `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${tableWidth.toFixed(2)}" height="${rowHeight.toFixed(2)}" fill="${block.borderColor}" opacity="0.16"/>`,
    );
  }

  for (let row = 0; row <= rows.length; row += 1) {
    const lineY = y + row * rowHeight;
    parts.push(
      `<line x1="${x.toFixed(2)}" y1="${lineY.toFixed(2)}" x2="${(x + tableWidth).toFixed(2)}" y2="${lineY.toFixed(2)}" stroke="${block.borderColor}" stroke-width="${stroke.toFixed(2)}"/>`,
    );
  }
  for (let col = 0; col <= cols; col += 1) {
    const lineX = x + col * colWidth;
    parts.push(
      `<line x1="${lineX.toFixed(2)}" y1="${y.toFixed(2)}" x2="${lineX.toFixed(2)}" y2="${(y + tableHeight).toFixed(2)}" stroke="${block.borderColor}" stroke-width="${stroke.toFixed(2)}"/>`,
    );
  }

  rows.forEach((row, rowIndex) => {
    row.forEach((cell, colIndex) => {
      if (!cell.trim()) return;
      const cellX = x + colIndex * colWidth + padX;
      const cellY = y + (rowIndex + 1) * rowHeight - rowHeight * 0.34;
      const cellMax = colWidth - padX * 2;
      const weight = block.header && rowIndex === 0 ? 700 : 500;
      parts.push(
        `<text x="${cellX.toFixed(2)}" y="${cellY.toFixed(2)}" font-family="${escapeXml(fontStack('sans'))}" font-size="${fontSize.toFixed(2)}" font-weight="${weight}" fill="${block.color}">${escapeXml(clipWidth(cell, cellMax, fontSize))}</text>`,
      );
    });
  });

  return parts.join('\n  ');
}

function renderLayoutBlocks(blocks: ComposeBlock[], w: number, h: number): string {
  return blocks
    .map((block) => {
      if (block.type === 'text') return renderTextBlock(block, w, h);
      if (block.type === 'rect') return renderRectBlock(block, w, h);
      return renderTableBlock(block, w, h);
    })
    .filter(Boolean)
    .join('\n  ');
}

/** 旧版固定底部文案带：没有排版数据时的兼容渲染。 */
function renderLegacyCopy(copy: CompiledCopy, visual: GlobalVisual, w: number, h: number): string {
  const safe = Math.round(Math.min(w, h) * 0.06);
  const titleFont = visual.typography?.title ?? 'serif';
  const bodyFont = visual.typography?.body ?? 'sans-serif';
  const titleColor = visual.palette.find((item) => item.role === 'primary')?.hex ?? '#1f2937';
  const bodyColor = '#374151';
  const headline = wrap(copy.headline || '', 14, 2);
  const subhead = wrap(copy.subhead || '', 18, 2);
  const bullets = copy.bullets.filter(Boolean).slice(0, 4).map((item) => clip(item, 16));
  const showCopy = headline.length > 0 || subhead.length > 0 || bullets.length > 0;

  const textBlocks: string[] = [];
  if (showCopy) {
    let y = h - safe - 34;
    for (let i = bullets.length - 1; i >= 0; i -= 1) {
      textBlocks.push(`<text x="${safe}" y="${y}" font-family="${escapeXml(bodyFont)}" font-size="26" fill="${bodyColor}">• ${escapeXml(bullets[i]!)}</text>`);
      y -= 42;
    }
    if (copy.price) {
      textBlocks.push(`<text x="${safe}" y="${y}" font-family="${escapeXml(bodyFont)}" font-size="30" font-weight="700" fill="${titleColor}">${escapeXml(copy.price)}</text>`);
      y -= 46;
    }
    for (let i = subhead.length - 1; i >= 0; i -= 1) {
      textBlocks.push(`<text x="${safe}" y="${y}" font-family="${escapeXml(bodyFont)}" font-size="30" fill="${bodyColor}">${escapeXml(subhead[i]!)}</text>`);
      y -= 44;
    }
    for (let i = headline.length - 1; i >= 0; i -= 1) {
      textBlocks.push(`<text x="${safe}" y="${y}" font-family="${escapeXml(titleFont)}" font-size="52" font-weight="700" fill="${titleColor}">${escapeXml(headline[i]!)}</text>`);
      y -= 66;
    }
  }

  return `${showCopy ? `<rect x="0" y="${h - 420}" width="${w}" height="420" fill="#ffffff" opacity="0.86"/>` : ''}
  ${textBlocks.join('\n  ')}`;
}

/**
 * 图文分离合成：底图由生图模型提供（无文字），文案层用 SVG 文本/表格/遮罩叠加。
 * 传入 layout 时按用户排版渲染；不传时保留旧的底部文案带。输出 SVG，不依赖 sharp/Playwright。
 */
export function renderOverlaySvg(input: OverlayInput): string {
  const ratio = input.ratio ?? input.layout?.ratio ?? '1:1';
  const [w, h] = sizeFor(ratio);
  const body = input.layout
    ? renderLayoutBlocks(input.layout.blocks, w, h)
    : renderLegacyCopy(input.copy, input.visual, w, h);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <image href="${escapeXml(input.imageDataUrl)}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/>
  ${body}
</svg>`;
}
