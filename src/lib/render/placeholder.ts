import type { CompiledPrompt, GlobalVisual } from '../compile/types.js';

export interface PlaceholderInput {
  prompt: CompiledPrompt;
  visual: GlobalVisual;
  productName: string;
  referenceImages?: string[];
}

const GLYPHS: Record<string, string> = {
  packshot: '◻', angle45: '◪', detail: '◉', selling_point: '◇', scene: '◈',
  function: '▤', size: '▦', package: '◨', compare: '◫', steps: '◫', model: '◪',
  second_selling_point: '◇', parameters: '▥',
  hero: '◧', specs: '▤', benefits: '▣', structure: '◧', scenarios: '◨',
  guidance: '◫', service: '◪', trust: '◈', delivery: '▦', faq: '◇',
  brand: '◈', care: '◇', accessories: '▣',
};

function sizeFor(ratio: string): [number, number] {
  switch (ratio) {
    case '3:4': return [800, 1067];
    case '2:3': return [800, 1200];
    case '9:16': return [800, 1422];
    default: return [800, 800];
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** 生成一张占位 SVG：白底位纯白，其余用品类视觉背景 + 图位名。 */
export function renderPlaceholder(input: PlaceholderInput): string {
  const { prompt, visual, productName } = input;
  const [w, h] = sizeFor(prompt.ratio);
  const isPackshot = prompt.role === 'packshot';
  const background = isPackshot ? '#ffffff' : visual.backgroundHex;
  const accent = visual.palette.find((item) => item.role === 'accent')?.hex
    ?? visual.palette.find((item) => item.role === 'primary')?.hex
    ?? '#d1d5db';
  const secondary = visual.palette.find((item) => item.role === 'secondary')?.hex ?? '#e5e7eb';
  const radius = Math.min(w, h) * 0.16;
  const glyph = GLYPHS[prompt.role] ?? '▤';
  const reference = input.referenceImages?.[0];

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <rect width="${w}" height="${h}" fill="${background}"/>
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0.7" y2="1">
      <stop offset="0" stop-color="${accent}"/>
      <stop offset="1" stop-color="${secondary}"/>
    </linearGradient>
    <clipPath id="clip"><circle cx="${w / 2}" cy="${h * 0.40}" r="${radius}"/></clipPath>
  </defs>
  ${reference
    ? `<image href="${escapeXml(reference)}" x="${w / 2 - radius}" y="${h * 0.40 - radius}" width="${radius * 2}" height="${radius * 2}" preserveAspectRatio="xMidYMid slice" clip-path="url(#clip)"/>`
    : `<circle cx="${w / 2}" cy="${h * 0.40}" r="${radius}" fill="url(#g)"/>`}
  ${reference ? '' : `<text x="${w / 2}" y="${h * 0.40 + radius * 0.38}" text-anchor="middle" font-size="${Math.round(radius * 0.9)}" fill="#ffffff">${glyph}</text>`}
  <text x="${w / 2}" y="${h * 0.62}" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="700" fill="#111827">${escapeXml(prompt.name)}</text>
  <text x="${w / 2}" y="${h * 0.68}" text-anchor="middle" font-family="sans-serif" font-size="15" fill="#6b7280">${prompt.role} · ${prompt.ratio}</text>
  <text x="${w / 2}" y="${h * 0.74}" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#9ca3af">${escapeXml(productName)}</text>
</svg>`;
}
