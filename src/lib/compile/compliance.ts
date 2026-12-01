/** 文案合规：绝对化用语 / 平台禁词 / 品类禁用声明，命中即改写并记录。 */

const ABSOLUTE_TERMS = [
  '第一', '最', '顶级', '顶尖', '极致', '全网', '唯一', '国家级', '国家级',
  '百分百', '100%', '根治', '永久', '零误差', '零风险', '零添加', '首选',
  '行业第一', '销量第一', '冠军',
];

export interface ModerationResult {
  flags: string[];
  cleaned: string[];
}

/** “第一张/第一屏/第一步”是序数，不是“行业第一”这类绝对化宣传。 */
function isOrdinalUse(term: string, index: number, text: string): boolean {
  const tail = text.slice(index);
  if (term === '第一') {
    return /^第[一1](?=[张屏步眼时层组位帧件套天次轮阶段幕页版批])/.test(tail);
  }
  if (term === '最') {
    return /^最(?=[左右上下前后内外侧边终])/.test(tail);
  }
  return false;
}

const NEGATED_TEXT = /(?:无|没有|不|避免|禁止|不要|不带|不含|去除|去掉|隐藏|遮挡|不出现|不生成|不加)(?:任何|具体|其他|额外)?\s*(?:文字|水印|logo|标签)(?:\s*[、,，或和及/]?\s*(?:文字|水印|logo|标签))*/gi;

/** 只判断是否要求画面出现文字/水印/logo；“无文字”“无任何文字、水印或logo”不算。
 *  瓶身/包装上的物理标签属于商品外观，不按“画面文字”拦截。
 */
export function mentionsTextToRender(text: string): boolean {
  return /文字|水印|logo|促销标签|文字标签|价格标签/i.test(text.replace(NEGATED_TEXT, ''));
}

/** 找出真正命中的禁用词，跳过序数/方位词造成的误报。 */
export function findBannedTerms(text: string, terms: string[]): string[] {
  const hits = new Set<string>();
  for (const raw of terms) {
    const term = raw.trim();
    if (!term) continue;
    let index = text.indexOf(term);
    while (index >= 0) {
      if (!isOrdinalUse(term, index, text)) {
        hits.add(term);
        break;
      }
      index = text.indexOf(term, index + term.length);
    }
  }
  return [...hits];
}

/** 对一组文案做合规校验：命中禁用词则移除并记录，返回改写后的文案。 */
export function moderateTexts(texts: string[], bannedWords: string[], bannedClaims: string[]): ModerationResult {
  const forbidden = new Map<string, string>();
  const terms = [...ABSOLUTE_TERMS, ...bannedWords, ...bannedClaims]
    .map((term) => term.trim())
    .filter(Boolean)
    .sort((a, b) => Array.from(b).length - Array.from(a).length);
  for (const term of terms) {
    if (!forbidden.has(term)) forbidden.set(term, `禁用词「${term}」`);
  }

  const flags: string[] = [];
  const cleaned = texts.map((text) => {
    let out = text;
    for (const term of forbidden.keys()) {
      if (out.includes(term)) {
        flags.push(forbidden.get(term)!);
        out = out.split(term).join('');
      }
    }
    return out.replace(/\s{2,}/g, ' ').trim();
  });

  return { flags: [...new Set(flags)], cleaned };
}

export function moderateText(text: string, bannedWords: string[], bannedClaims: string[]): string {
  return moderateTexts([text], bannedWords, bannedClaims).cleaned[0] ?? '';
}
