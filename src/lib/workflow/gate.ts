import type { GateIssue, GateResult, SelectedSellingPoint } from './schemas.js';

export interface GateInput {
  name: string;
  categoryKey: string;
  platformKey: string;
  templateId: string;
  imageCount: number;
  priceMode: 'none' | 'provided';
  priceText: string;
  selectedSellingPoints: Array<Pick<SelectedSellingPoint, 'text' | 'evidenceIds'>>;
}

function hard(code: string, message: string): GateIssue {
  return { code, message };
}

function soft(code: string, message: string): GateIssue {
  return { code, message };
}

/** 生成前的硬门槛与软提示；硬门槛不满足时不应创建任务。 */
export function checkReadiness(input: GateInput): GateResult {
  const hardIssues: GateIssue[] = [];
  const softIssues: GateIssue[] = [];

  if (!input.name.trim()) hardIssues.push(hard('NAME_REQUIRED', '商品名不能为空'));
  if (!input.categoryKey) hardIssues.push(hard('CATEGORY_REQUIRED', '请确认品类'));
  if (!input.platformKey) hardIssues.push(hard('PLATFORM_REQUIRED', '请选择平台'));
  if (!input.templateId) hardIssues.push(hard('TEMPLATE_REQUIRED', '模板版本未选定'));
  if (input.imageCount < 1) hardIssues.push(hard('IMAGE_REQUIRED', '至少上传 1 张商品图'));
  if (input.selectedSellingPoints.length < 1) {
    hardIssues.push(hard('SELLING_REQUIRED', '至少选择 1 条卖点'));
  }
  if (input.selectedSellingPoints.length > 6) {
    hardIssues.push(hard('SELLING_TOO_MANY', '最多选择 6 条卖点'));
  }
  if (input.priceMode === 'provided' && !input.priceText.trim()) {
    hardIssues.push(hard('PRICE_EMPTY', '已标记使用价格但未填写价格原文'));
  }

  const noEvidence = input.selectedSellingPoints.filter((point) => point.evidenceIds.length === 0).length;
  if (noEvidence > 0) {
    softIssues.push(soft('NO_EVIDENCE_SELLING', `${noEvidence} 条已选卖点没有商品图佐证，只会作为表达方向`));
  }
  if (input.imageCount < 3) {
    softIssues.push(soft('FEW_IMAGES', '商品图少于 3 张，细节与场景位将使用有限参考'));
  }
  if (input.priceMode === 'none') {
    softIssues.push(soft('NO_PRICE', '未使用价格，画面与文案不会出现价格或促销信息'));
  }

  return {
    ok: hardIssues.length === 0,
    hard: hardIssues,
    soft: softIssues,
  };
}
