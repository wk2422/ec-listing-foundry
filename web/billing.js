const summaryEl = document.querySelector('#billingSummary');
const listEl = document.querySelector('#billingList');
const noteEl = document.querySelector('#billingNote');
const unitEl = document.querySelector('#billingUnit');
const refreshBtn = document.querySelector('#refreshBilling');

const STATUS_LABEL = {
  succeeded: '完成',
  partial: '部分完成',
  failed: '失败',
  running: '生成中',
};

const PLAN_LABEL = {
  standard: '标准 API',
  coding: 'Coding Plan',
  agent: 'Agent Plan',
};

function planText(entry) {
  return PLAN_LABEL[entry.plan] ?? PLAN_LABEL.standard;
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cny(value) {
  const amount = Number(value) || 0;
  if (amount > 0 && amount < 0.0001) return '<¥0.0001';
  return `¥${amount.toFixed(4)}`;
}

function tokens(value) {
  return Number(value || 0).toLocaleString('zh-CN');
}

function dateTime(value) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(value));
  } catch {
    return '—';
  }
}

function providerText(entry) {
  if (entry.plan === 'agent' || entry.plan === 'coding') return entry.provider;
  if (entry.provider === 'task') return '65535.space';
  return entry.multiplier > 1
    ? `${entry.provider} · 保守价 ×${entry.multiplier}`
    : entry.provider;
}

function renderSummary(summary) {
  const stat = (label, value, className = '') => `<div class="billing-stat ${className}">
    <span>${label}</span><b>${value}</b>
  </div>`;
  const stats = [
    stat('任务数', `${summary.jobCount} 个`),
    stat('文本模型', cny(summary.textCny)),
    stat('图片模型', cny(summary.imageCny)),
    stat('总费用', cny(summary.totalCny), 'total'),
  ];
  if (Number(summary.estimatedCny) > 0) {
    stats.push(stat('含套餐参考', cny(summary.estimatedCny), 'muted'));
  }
  summaryEl.innerHTML = stats.join('');
}

function planBadge(entry) {
  const label = planText(entry);
  const cls = entry.plan && entry.plan !== 'standard' ? `plan-badge is-${esc(entry.plan)}` : 'plan-badge';
  return `<span class="${cls}">${esc(label)}</span>`;
}

function renderTextRows(job) {
  if (!job.text.entries.length) return '';
  const rows = job.text.entries
    .map(
      (entry) => `<tr>
        <td class="model"><b>${esc(entry.model)}</b><span>${esc(entry.provider)}${entry.afp ? ` · ${entry.afp.toFixed(2)} AFP` : ''}</span>${planBadge(entry)}</td>
        <td class="num">${tokens(entry.promptTokens)}</td>
        <td class="num">${tokens(entry.completionTokens)}</td>
        <td>${esc(entry.unitPrice)}${entry.note ? ` <span class="bill-warn">· ${esc(entry.note)}</span>` : ''}</td>
        <td class="num">${entry.priced ? cny(entry.costCny) : '—'}${entry.estimated ? ' <span class="bill-warn">参考</span>' : ''}</td>
      </tr>`,
    )
    .join('');
  return `<table class="bill-table">
    <thead><tr><th>模型 / 来源</th><th>输入 tokens</th><th>输出 tokens</th><th>单价</th><th>费用</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

const IMAGE_MODE_LABEL = {
  call: '按次',
  token: '按量',
  unit: '按张',
  afp: 'AFP',
};

function renderImageRows(job) {
  if (!job.images.entries.length) return '';
  const rows = job.images.entries
    .map(
      (entry) => `<tr>
        <td class="model"><b>${esc(entry.model)}</b><span>${esc(providerText(entry))}${entry.afp ? ` · ${entry.afp.toFixed(2)} AFP` : ''}</span>${planBadge(entry)}</td>
        <td class="num">${entry.count}</td>
        <td>${esc(IMAGE_MODE_LABEL[entry.mode] ?? '按次')}</td>
        <td>${esc(entry.unitPrice)}${entry.missingUsage ? ` <span class="bill-warn">· ${entry.missingUsage} 张未返回用量</span>` : ''}${entry.missingPixels ? ` <span class="bill-warn">· ${entry.missingPixels} 张缺少输出尺寸</span>` : ''}</td>
        <td class="num">${entry.priced ? cny(entry.costCny) : '—'}${entry.estimated ? ' <span class="bill-warn">参考</span>' : ''}</td>
      </tr>`,
    )
    .join('');
  return `<table class="bill-table">
    <thead><tr><th>模型 / 来源</th><th>张数</th><th>计费</th><th>单价</th><th>费用</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderJob(job) {
  const textRows = renderTextRows(job);
  const imageRows = renderImageRows(job);
  const textEmpty = job.billingId
    ? '本任务未记录到文本模型 token 用量。'
    : '旧任务未记录文本模型用量（账单功能上线前生成）。';
  return `<details class="bill-card">
    <summary>
      <span class="bill-time">${esc(dateTime(job.createdAt))}</span>
      <span class="bill-product">
        <b>${esc(job.productName || '未命名商品')}</b>
        <span>${esc(job.id.slice(0, 8))} · ${esc(job.provider)}${job.model ? ` · ${esc(job.model)}` : ''}</span>
      </span>
      <span class="bill-status is-${esc(job.status)}">${esc(STATUS_LABEL[job.status] ?? job.status)}</span>
      <span class="bill-cost">${cny(job.totalCny)}<small>文本 ${cny(job.text.totalCny)} · 图片 ${cny(job.images.totalCny)}</small></span>
      <span class="bill-chevron">▶</span>
    </summary>
    <div class="bill-body">
      <section class="bill-section">
        <div class="bill-section-head"><h4>文本模型</h4><span>${cny(job.text.totalCny)}</span></div>
        ${textRows || `<p class="bill-empty">${esc(textEmpty)}</p>`}
      </section>
      <section class="bill-section">
        <div class="bill-section-head"><h4>图片模型</h4><span>${cny(job.images.totalCny)}</span></div>
        ${imageRows || '<p class="bill-empty">本任务没有提交生图记录。</p>'}
      </section>
    </div>
  </details>`;
}

async function loadBilling() {
  refreshBtn.disabled = true;
  listEl.innerHTML = '<div class="billing-loading">正在读取账单…</div>';
  try {
    const response = await fetch('/api/billing', { headers: { accept: 'application/json' } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || `读取失败（${response.status}）`);
    renderSummary(data.summary ?? { jobCount: 0, textCny: 0, imageCny: 0, totalCny: 0 });
    if (unitEl) {
      const rate = Number(data.exchangeRate);
      const extras = [];
      if (data.exchangeRateDate) extras.push(`汇率日期 ${data.exchangeRateDate}`);
      if (data.exchangeRateSource && data.exchangeRateSource !== 'default') extras.push(data.exchangeRateSource);
      unitEl.textContent = `金额单位：人民币${rate ? `（USD → CNY 按 ${rate.toFixed(2)} 计算${extras.length ? `；${extras.join(' · ')}` : ''}）` : ''}`;
    }
    listEl.innerHTML = data.jobs?.length
      ? data.jobs.map(renderJob).join('')
      : '<div class="billing-empty billing-loading">还没有账单记录。生成一套图后，费用会出现在这里。</div>';
    noteEl.innerHTML = `<b>计费说明</b><br>${(data.notes ?? []).map(esc).join('<br>')}`;
  } catch (error) {
    listEl.innerHTML = `<div class="billing-error">账单读取失败：${esc(error.message)}</div>`;
    summaryEl.innerHTML = '';
    noteEl.textContent = '';
  } finally {
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener('click', () => void loadBilling());
void loadBilling();
