const stage = document.querySelector('#stage');
const stepsEl = document.querySelector('#steps');
const stepNoEl = document.querySelector('#stepNo');
const toastEl = document.querySelector('#toast');
const toastTxtEl = document.querySelector('#toastTxt');
const progressEl = document.querySelector('#globalProgress');
const progressTxtEl = document.querySelector('#globalProgressText');
const overlay = document.querySelector('#overlay');
const drawer = document.querySelector('#drawer');
const dwTitle = document.querySelector('#dwTitle');
const dwSub = document.querySelector('#dwSub');
const dwBody = document.querySelector('#dwBody');
const promptOverlay = document.querySelector('#promptOverlay');
const pmTitle = document.querySelector('#pmTitle');
const pmSub = document.querySelector('#pmSub');
const pmBody = document.querySelector('#pmBody');
const regenOverlay = document.querySelector('#regenOverlay');
const regenTitle = document.querySelector('#regenTitle');
const regenSub = document.querySelector('#regenSub');
const regenBody = document.querySelector('#regenBody');
const regenSubmit = document.querySelector('#regenSubmit');
const paletteOverlay = document.querySelector('#paletteOverlay');
const paletteBody = document.querySelector('#paletteBody');
const settingsOverlay = document.querySelector('#settingsOverlay');
const settingsBody = document.querySelector('#settingsBody');
const imageLightbox = document.querySelector('#imageLightbox');
const lightboxImage = document.querySelector('#lightboxImage');
const lightboxActions = document.querySelector('#lightboxActions');
let lightboxContext = null;
let regenTarget = null;
const composeOverlay = document.querySelector('#composeOverlay');
const composeTitle = document.querySelector('#composeTitle');
const composeSub = document.querySelector('#composeSub');
const composeBody = document.querySelector('#composeBody');
const confirmOverlay = document.querySelector('#confirmOverlay');
const confirmIcon = document.querySelector('#confirmIcon');
const confirmTitle = document.querySelector('#confirmTitle');
const confirmSub = document.querySelector('#confirmSub');
const confirmBody = document.querySelector('#confirmBody');
const confirmFoot = document.querySelector('#confirmFoot');
const restartDock = document.querySelector('#restartDock');

const state = {
  catalog: null,
  step: 1,
  maxStep: 1,
  tab: 'main',
  busy: false,
  pendingAction: null,
  progressText: '',
  brief: {
    description: '',
    stylePreference: '',
  },
  descriptionSource: null,
  product: {
    name: '',
    categoryKey: '',
    platformKey: '',
    priceText: '',
    promoText: '',
    usePrice: false,
    usePromo: false,
  },
  images: [],
  selling: null,
  sellingVariation: 0,
  sellingDraft: '',
  planResult: null,
  strategyDraft: null,
  strategyLoading: false,
  strategyStartedAt: null,
  /** 倒计时总秒数：按「平台 + 文本模型」的历史成功耗时均值 + 15%~30% 余量；90 只是无样本时的兜底。 */
  strategyEstimateSec: 90,
  /** 估计来源：platform-model / platform / model / default，仅用于调试与提示。 */
  strategyEstimateSource: 'default',
  strategyEstimateSamples: 0,
  promptsLoading: false,
  promptContents: [],
  /** 提示词生成失败或只完成一部分时的常驻提示（不随 toast 消失）。 */
  promptError: null,
  strategyError: null,
  sellingError: null,
  ruleDraft: false,
  promptSelection: {},
  unitParticipation: {},
  unitBatchMode: false,
  /** 文案是否参与生图流程：开启后提示词写入中文文案、价格与合规话术。 */
  textInImage: false,
  /** 图位确认页「是否输出高清图片」：仅在生图分辨率选「自动」时生效，按自动档位 ×2 出图。 */
  hdImages: false,
  compiledStale: false,
  composeLayouts: {},
  composeEditor: {
    open: false,
    unitKey: null,
    kind: null,
    ratio: '1:1',
    blocks: [],
    selectedId: null,
    baseImage: null,
    saving: false,
    dirty: false,
  },
  generationScope: null,
  generated: {},
  composed: {},
  jobItems: {},
  jobActive: false,
  activeJobId: null,
  history: [],
  modelConfig: null,
  modelConfigLoading: false,
  modelConfigSaving: false,
  modelConfigError: null,
  modelConfigNotice: null,
  modelTesting: false,
  modelTestResult: null,
  systemInfo: null,
  systemInfoLoading: false,
  systemInfoError: null,
  networkConfig: null,
  networkDraftEnabled: null,
  networkConfigLoading: false,
  networkConfigSaving: false,
  networkConfigError: null,
  networkTest: null,
  networkTesting: false,
  backupBusy: false,
  restoreBusy: false,
};

const SETTINGS_KEY = 'listingfoundry-settings-v1';
const LEGACY_SETTINGS_KEYS = ['suitecraft-settings-v1', 'tuxu-settings-v1', 'ecom-suite-settings-v1'];
const ALL_UNITS_LIMIT = 100;

const DEFAULT_SETTINGS = {
  theme: 'auto',
  defaultCategory: '',
  defaultPlatform: '',
  mainScope: 'limit',
  maxMain: 3,
  detailScope: 'limit',
  maxDetail: 3,
  bodyFontSize: 13,
  titleFontSize: 20,
};

function clampSettingNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(ALL_UNITS_LIMIT, Math.floor(parsed)) : fallback;
}

function clampFontSize(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function loadSettings() {
  try {
    const raw = [SETTINGS_KEY, ...LEGACY_SETTINGS_KEYS]
      .map((key) => localStorage.getItem(key))
      .find((value) => Boolean(value));
    const saved = JSON.parse(raw || '{}');
    return {
      theme: ['auto', 'light', 'dark'].includes(saved.theme) ? saved.theme : DEFAULT_SETTINGS.theme,
      defaultCategory: typeof saved.defaultCategory === 'string' ? saved.defaultCategory : '',
      defaultPlatform: typeof saved.defaultPlatform === 'string' ? saved.defaultPlatform : '',
      mainScope: saved.mainScope === 'all' ? 'all' : 'limit',
      maxMain: clampSettingNumber(saved.maxMain, DEFAULT_SETTINGS.maxMain),
      detailScope: saved.detailScope === 'all' ? 'all' : 'limit',
      maxDetail: clampSettingNumber(saved.maxDetail, DEFAULT_SETTINGS.maxDetail),
      bodyFontSize: clampFontSize(saved.bodyFontSize, DEFAULT_SETTINGS.bodyFontSize, 12, 20),
      titleFontSize: clampFontSize(saved.titleFontSize, DEFAULT_SETTINGS.titleFontSize, 16, 36),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function hasStoredScopeSettings() {
  for (const key of [SETTINGS_KEY, ...LEGACY_SETTINGS_KEYS]) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      const saved = JSON.parse(raw);
      if (saved && (saved.mainScope || saved.detailScope)) return true;
    } catch {
      // 忽略损坏的旧设置
    }
  }
  return false;
}

function applyProductionDefaults() {
  // 只在生产环境首次启动、用户尚未保存过生图范围时给全量默认值；
  // 用户之后选择的“部分”必须保留并在生成时生效。
  if (!isProductionMode() || hasStoredScopeSettings()) return;
  appSettings = { ...appSettings, mainScope: 'all', detailScope: 'all' };
  saveSettings();
}

let appSettings = loadSettings();
let settingsOpenedAt = 0;

/** 当前工作流的账单号；文本模型调用会按这个号归集到 job 账单。 */
function createBillingId() {
  const suffix = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return `bill_${suffix}`;
}
let billingId = createBillingId();

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(appSettings));
  } catch {
    // 本地存储不可用时仅在当前页面生效
  }
}

const ROLE_LABELS = {
  front: '正面',
  angle45: '45°',
  detail: '细节',
  scene: '场景',
  gallery: '其他',
};

const GLYPHS = {
  packshot: '◻', angle45: '◪', detail: '◉', selling_point: '◇', scene: '◈',
  function: '▤', size: '▦', package: '◨', compare: '◫', steps: '◫', model: '◪',
  second_selling_point: '◇', parameters: '▥',
  hero: '◧', specs: '▤', benefits: '▣', structure: '◧', scenarios: '◨',
  guidance: '◫', service: '◪', trust: '◈', delivery: '▦', faq: '◇',
  brand: '◈', care: '◇', accessories: '▣',
};

const COMPOSE_FONT_STACKS = {
  sans: '"PingFang SC","Microsoft YaHei",sans-serif',
  serif: '"Songti SC",SimSun,serif',
  kai: '"Kaiti SC",KaiTi,serif',
  rounded: '"Yuanti SC","YouYuan",sans-serif',
  mono: 'ui-monospace,SFMono-Regular,Consolas,monospace',
  display: '"DIN Alternate","Arial Black",sans-serif',
};

const COMPOSE_FONT_OPTIONS = [
  ['sans', '黑体 / 无衬线'],
  ['serif', '宋体 / 衬线'],
  ['kai', '楷体'],
  ['rounded', '圆体'],
  ['display', '标题黑'],
  ['mono', '等宽'],
];

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function pct(value) {
  return `${Math.round(Number(value || 0) * 100)}%`;
}

function glyph(role) {
  return GLYPHS[role] ?? '▤';
}

function shanghaiClock() {
  const now = new Date();
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(now),
  );
  const text = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  return { hour, text };
}

/** auto：19:00–07:00 为夜间，其余为浅色；始终按 Asia/Shanghai 计算。 */
function formatShanghaiDateTime(value) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value));
}

/** 顶栏时钟：年月日 时:分:秒（Asia/Shanghai）。 */
function formatTopClock(value = new Date()) {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(value));
  const pick = (type) => parts.find((item) => item.type === type)?.value ?? '';
  return `${pick('year')}年${pick('month')}月${pick('day')}日 ${pick('hour')}:${pick('minute')}:${pick('second')}`;
}

function updateTopClock() {
  const el = document.querySelector('#topClock');
  if (el) el.textContent = formatTopClock();
}

function resolvedTheme() {
  if (appSettings.theme === 'light' || appSettings.theme === 'dark') return appSettings.theme;
  const { hour } = shanghaiClock();
  return hour < 7 || hour >= 19 ? 'dark' : 'light';
}

const THEME_ICON_SUN = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const THEME_ICON_MOON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

function syncThemeToggle() {
  const button = document.querySelector('[data-action="toggle-theme"]');
  if (!button) return;
  const dark = resolvedTheme() === 'dark';
  button.innerHTML = dark ? THEME_ICON_SUN : THEME_ICON_MOON;
  const label = dark ? '切换到浅色主题' : '切换到夜间主题';
  button.title = label;
  button.setAttribute('aria-label', label);
}

function applyTheme() {
  const theme = resolvedTheme();
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themePreference = appSettings.theme;
  const status = document.querySelector('#settingsThemeState');
  if (status) {
    status.textContent = `当前主题：${theme === 'dark' ? '夜间' : '浅色'}`;
  }
  syncThemeToggle();
}

/** 字号设置通过 CSS 变量缩放主功能区正文与标题；不影响图片比例和布局结构。 */
function applyFontSize() {
  const root = document.documentElement;
  const body = clampFontSize(appSettings.bodyFontSize, DEFAULT_SETTINGS.bodyFontSize, 12, 20);
  const title = clampFontSize(appSettings.titleFontSize, DEFAULT_SETTINGS.titleFontSize, 16, 36);
  root.style.setProperty('--ui-body-scale', (body / DEFAULT_SETTINGS.bodyFontSize).toFixed(3));
  root.style.setProperty('--ui-title-scale', (title / DEFAULT_SETTINGS.titleFontSize).toFixed(3));
  const stateEl = document.querySelector('#settingsFontState');
  if (stateEl) stateEl.textContent = `正文 ${body}px · 标题 ${title}px`;
}

function defaultCategoryKey() {
  const categories = state.catalog?.categories ?? [];
  if (categories.some((item) => item.key === appSettings.defaultCategory)) return appSettings.defaultCategory;
  if (categories.some((item) => item.key === 'home')) return 'home';
  return categories[0]?.key ?? '';
}

function defaultPlatformKey() {
  const platforms = state.catalog?.platforms ?? [];
  if (platforms.some((item) => item.key === appSettings.defaultPlatform)) return appSettings.defaultPlatform;
  if (platforms.some((item) => item.key === 'taobao')) return 'taobao';
  return platforms[0]?.key ?? '';
}

function applyDefaultsIfPristine() {
  if (state.step !== 1 || state.product.name.trim() || state.images.length) return;
  state.product.categoryKey = defaultCategoryKey();
  state.product.platformKey = defaultPlatformKey();
  render();
}

const TEXT_MODEL_PROVIDERS = [
  ['deepseek', 'DeepSeek（深度求索）'],
  ['ark', '火山引擎'],
  ['sensenova', '商汤 SenseNova'],
  ['openai', 'OpenAI'],
  ['none', '不使用文本模型'],
];
const IMAGE_MODEL_PROVIDERS = [
  ['ark', '火山引擎'],
  ['sensenova', '商汤 SenseNova'],
  ['task', '第三方中转站'],
  ['openai', 'OpenAI'],
  ['none', '不使用图片模型'],
];
const LEGACY_PROVIDER_LABELS = {
  proxy: 'OpenAI 兼容中转站（旧配置）',
};
const ARK_PLAN_OPTIONS = [
  ['standard', '标准 API（按量付费）'],
  ['coding', 'Coding Plan（编程套餐）'],
  ['agent', 'Agent Plan（智能体套餐）'],
];
const IMAGE_ARK_PLAN_OPTIONS = ARK_PLAN_OPTIONS.filter(([value]) => value !== 'coding');
const IMAGE_RESOLUTION_OPTIONS = {
  ark: [
    ['', '自动（按每张图比例）'],
    ['1K', '1K'],
    ['1.5K', '1.5K'],
    ['2K', '2K'],
    ['4K', '4K（仅部分模型支持）'],
  ],
  task: [
    ['', '默认（2k）'],
    ['1k', '1k'],
    ['2k', '2k'],
    ['4k', '4k'],
  ],
};
const ARK_PLAN_PRESETS = {
  standard: {
    base: 'https://ark.cn-beijing.volces.com/api/v3',
    textModel: 'doubao-pro-32k',
    imageModel: 'doubao-seedream-5-5-261028',
  },
  coding: {
    base: 'https://ark.cn-beijing.volces.com/api/coding/v3',
    textModel: 'ark-code-latest',
    imageModel: '',
  },
  agent: {
    base: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    textModel: 'ark-code-latest',
    imageModel: 'doubao-seedream-5.0-pro',
  },
};
function arkPlanFromBase(base) {
  if (String(base || '').includes('/api/coding/v3')) return 'coding';
  if (String(base || '').includes('/api/plan/v3')) return 'agent';
  return 'standard';
}
const ARK_KNOWN_MODELS = new Set(
  Object.values(ARK_PLAN_PRESETS).flatMap((preset) => [preset.textModel, preset.imageModel]).filter(Boolean),
);
function applyArkPreset(kind, plan) {
  const preset = ARK_PLAN_PRESETS[plan] ?? ARK_PLAN_PRESETS.standard;
  const baseInput = document.querySelector(`[data-model-${kind}-base]`);
  const modelInput = document.querySelector(`[data-model-${kind}-model]`);
  if (baseInput) {
    baseInput.value = preset.base;
    baseInput.placeholder = preset.base;
  }
  if (modelInput) {
    const model = kind === 'text' ? preset.textModel : preset.imageModel;
    const current = modelInput.value.trim();
    // 自定义模型 ID 优先保留，避免供应商更新 ID 后被预设覆盖。
    if (!current || ARK_KNOWN_MODELS.has(current)) modelInput.value = model;
    modelInput.placeholder = model || 'doubao-seedream-5.5';
  }
}

/** 推理强度按各家官方支持的档位给出；DeepSeek 支持 none/low/high/max（medium 等价 high）。 */
const REASONING_OPTIONS = {
  deepseek: [
    ['', '跟随模型默认（思考开启，high）'],
    ['none', 'none（关闭思考）'],
    ['low', 'low'],
    ['high', 'high'],
    ['max', 'max'],
  ],
  ark: [
    ['', '跟随模型默认'],
    ['none', 'none（关闭思考）'],
    ['minimal', 'minimal'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
  ],
  sensenova: [
    ['none', 'none（关闭思考）'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
  ],
  openai: [
    ['', '跟随模型默认'],
    ['none', 'none'],
    ['minimal', 'minimal'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
  ],
  proxy: [['none', 'none（最快）'], ['low', 'low'], ['medium', 'medium'], ['high', 'high']],
};

function reasoningOptions(provider, selected) {
  const list = [...(REASONING_OPTIONS[provider] ?? [['', '跟随模型默认']])];
  if (selected && !list.some(([value]) => value === selected)) list.push([selected, selected]);
  return list;
}

function settingOptions(items, selected) {
  const list = [...items];
  if (selected && !list.some(([value]) => value === selected)) {
    list.push([selected, LEGACY_PROVIDER_LABELS[selected] ?? selected]);
  }
  return list
    .map(([value, label]) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`)
    .join('');
}

const MODEL_SOURCE_LABEL = {
  database: '数据库',
  local: '本地加密文件',
  env: '.env 环境变量',
  none: '未配置',
};

const TEXT_MODEL_PRESETS = {
  deepseek: { model: 'deepseek-flash', base: 'https://api.deepseek.com' },
  ark: { model: 'doubao-pro-32k', base: 'https://ark.cn-beijing.volces.com/api/v3' },
  sensenova: { model: 'sensenova-6.8-flash-lite', base: 'https://token.sensenova.cn/v1' },
  openai: { model: 'gpt-4o-mini', base: 'https://api.openai.com/v1' },
  proxy: { model: 'gpt-4o-mini', base: '' },
};

function modelSourceText(group) {
  if (group.provider === 'none') return '不使用（未配置）';
  const label = MODEL_SOURCE_LABEL[group.source] ?? '未配置';
  if (group.source === 'none') return '未配置';
  return group.hasKey ? label : `${label}（缺少 API Key）`;
}

function modelKeyNote(group) {
  if (group.provider === 'none') return '不使用该模型，不需要 API Key';
  if (!group.hasKey) return '未配置 API Key';
  const source = group.keySource === 'saved'
    ? '已保存'
    : group.keySource === 'env' ? '来自 .env' : '';
  return `已配置 ${group.keyHint || ''}${source ? ` · ${source}` : ''}`;
}

function modelProviderProfile(kind, provider) {
  const group = kind === 'text' ? state.modelConfig?.text : state.modelConfig?.image;
  return group?.profiles?.find((profile) => profile.provider === provider) ?? null;
}

function setModelProviderInputsDisabled(kind, disabled) {
  const selectors = [
    `[data-model-${kind}-model]`,
    `[data-model-${kind}-base]`,
    `[data-model-${kind}-key]`,
    `[data-model-${kind}-reasoning]`,
    `[data-model-${kind}-resolution]`,
  ];
  for (const selector of selectors) {
    const input = document.querySelector(selector);
    if (input) input.disabled = disabled;
  }
}

function setModelKeyPlaceholder(kind, provider, profile) {
  const input = document.querySelector(`[data-model-${kind}-key]`);
  if (!input) return;
  if (provider === 'none') {
    input.disabled = true;
    input.placeholder = kind === 'text' ? '不使用文本模型，不需要 API Key' : '不使用图片模型，不需要 API Key';
    const noneNote = document.querySelector(`[data-model-key-state="${kind}"]`);
    if (noneNote) {
      noneNote.className = 'key-state';
      noneNote.textContent = '不使用该模型，不需要 API Key';
    }
    return;
  }
  input.disabled = false;
  input.placeholder = profile?.hasKey
    ? '已保存，可直接使用（留空保持）'
    : '该提供方未配置，请输入 API Key 后保存';
  const note = document.querySelector(`[data-model-key-state="${kind}"]`);
  if (note) {
    note.className = `key-state ${profile?.hasKey ? 'ok' : ''}`;
    note.textContent = profile?.hasKey
      ? `已配置 · ${profile.keySource === 'env' ? '来自 .env' : '已保存'}`
      : '未配置 API Key';
  }
}

function applyProviderProfile(kind, provider, profile) {
  const baseInput = document.querySelector(`[data-model-${kind}-base]`);
  const modelInput = document.querySelector(`[data-model-${kind}-model]`);
  if (profile) {
    if (baseInput) {
      baseInput.value = profile.baseUrl;
      baseInput.placeholder = profile.baseUrl;
    }
    if (modelInput) {
      modelInput.value = profile.model;
      modelInput.placeholder = profile.model;
    }
  }
  setModelKeyPlaceholder(kind, provider, profile);
}

function renderModelTestResult() {
  const result = state.modelTestResult;
  if (!result) return '';
  const row = (label, item) => {
    if (item.skipped) return '';
    const detail = [item.provider, item.model].filter(Boolean).join(' · ');
    const extra = [item.latencyMs ? `${item.latencyMs} ms` : '', item.message].filter(Boolean).join(' · ');
    return `<div class="model-test-item ${item.ok ? 'ok' : 'bad'}"><b>${label}</b><span>${esc(detail)}</span><span class="model-test-msg">${esc(extra)}</span></div>`;
  };
  const html = `${row('文本模型', result.text)}${row('生图模型', result.image)}`;
  return html ? `<div class="model-test-result">${html}</div>` : '';
}

function renderModelSettings() {
  const config = state.modelConfig;
  if (state.modelConfigLoading && !config) {
    return '<p class="settings-note">正在读取模型配置…</p>';
  }
  if (state.modelConfigError && !config) {
    return `<p class="settings-note">读取失败：${esc(state.modelConfigError)}</p>
      <button class="btn btn-sm" data-action="reload-model-settings">重试</button>`;
  }
  if (!config) return '<p class="settings-note">暂无模型配置。</p>';
  const missing = [];
  if (config.text.provider !== 'none' && !config.text.hasKey) missing.push('文本模型');
  if (config.image.provider !== 'none' && !config.image.hasKey) missing.push('生图模型');
  const bothDisabled = config.text.provider === 'none' && config.image.provider === 'none';
  const textDisabled = config.text.provider === 'none';
  const imageDisabled = config.image.provider === 'none';
  const anyDisabled = textDisabled || imageDisabled;
  const disabledNames = [textDisabled ? '文本模型' : '', imageDisabled ? '生图模型' : ''].filter(Boolean);
  const textPreset = TEXT_MODEL_PRESETS[config.text.provider] ?? { model: 'gpt-4o-mini', base: '' };
  const textArkPlan = config.text.arkPlan || arkPlanFromBase(config.text.baseUrl);
  const imageArkPlan = config.image.arkPlan || arkPlanFromBase(config.image.baseUrl);
  return `
    ${bothDisabled
      ? `<div class="model-missing"><b>当前未启用模型</b><span>文本模型和生图模型都设置为「不使用」。请先配置或从备份导入模型与密钥后再使用；生成页也会持续提示。</span></div>`
      : missing.length
        ? `<div class="model-missing"><b>请配置模型与密钥</b><span>${missing.join('、')}还没有可用配置：数据库和 .env 环境变量都没有找到。填写下方 API Key 并保存后即可使用。</span></div>`
        : anyDisabled
          ? `<div class="model-missing"><b>${disabledNames.join('、')}当前为「不使用」</b><span>相关步骤会提示先配置或导入；如需继续使用，请选择提供方、填写 API Key 并保存。</span></div>`
          : ''}
    <div class="model-source-row">
      <span>文本模型来源：<b>${esc(modelSourceText(config.text))}</b></span>
      <span>生图模型来源：<b>${esc(modelSourceText(config.image))}</b></span>
    </div>
    <div class="model-block">
      <div class="model-block-head"><b>文本模型</b><span>信息补全、卖点、图内文案与营销文案</span></div>
      <div class="settings-grid">
        <label class="settings-field"><span>提供方</span>
          <select class="inp" data-model-text-provider data-previous-provider="${esc(config.text.provider)}">${settingOptions(TEXT_MODEL_PROVIDERS, config.text.provider)}</select>
        </label>
        <label class="settings-field" data-ark-plan-field="text" ${config.text.provider === 'ark' ? '' : 'hidden'}><span>火山引擎接入方式</span>
          <select class="inp" data-model-text-ark-plan>${settingOptions(ARK_PLAN_OPTIONS, textArkPlan)}</select>
        </label>
        <label class="settings-field"><span>模型 ID</span>
          <input class="inp" data-model-text-model value="${esc(config.text.model)}" placeholder="${esc(textPreset.model)}" ${textDisabled ? 'disabled' : ''}>
        </label>
        <label class="settings-field wide"><span>Base URL</span>
          <input class="inp" data-model-text-base value="${esc(config.text.baseUrl)}" placeholder="${esc(textPreset.base)}" ${textDisabled ? 'disabled' : ''}>
        </label>
        <label class="settings-field"><span>推理强度</span>
          <select class="inp" data-model-text-reasoning ${textDisabled ? 'disabled' : ''}>
            ${settingOptions(reasoningOptions(config.text.provider, config.text.reasoningEffort), config.text.reasoningEffort)}
          </select>
        </label>
        <label class="settings-field"><span>API Key</span>
          <input class="inp" type="password" data-model-text-key autocomplete="new-password" placeholder="${config.text.hasKey ? '留空保持不变' : '输入 API Key'}" ${textDisabled ? 'disabled' : ''}>
        </label>
      </div>
      <p class="key-state ${config.text.hasKey ? 'ok' : ''}" data-model-key-state="text">${esc(modelKeyNote(config.text))}</p>
      ${textDisabled ? '<p class="settings-note">当前选择「不使用文本模型」：识图、卖点、视觉策略和提示词生成都会提示先配置。若要恢复，请选择提供方、填写 Key 并保存。</p>' : ''}
      <p class="settings-note" data-ark-plan-note="text" ${config.text.provider === 'ark' ? '' : 'hidden'}>Coding Plan 用专属 Key + <code>/api/coding/v3</code>，Agent Plan 用专属 Key + <code>/api/plan/v3</code>，标准 API 用普通方舟 Key + <code>/api/v3</code>；套餐 Key 不可混用，否则会鉴权失败或产生额外费用。</p>
      <div class="model-save-row">
        <button class="btn" data-action="save-model-settings" data-model-scope="text" ${state.modelConfigSaving ? 'disabled' : ''}>${state.modelConfigSaving ? '保存中…' : '保存文本模型'}</button>
        <button class="btn" data-action="test-model-connectivity" data-model-scope="text" ${state.modelConfigSaving || state.modelTesting ? 'disabled' : ''}>测试文本模型</button>
      </div>
    </div>
    <div class="model-block">
      <div class="model-block-head"><b>生图模型</b><span>提示词生成后的图片任务</span></div>
      <div class="settings-grid">
        <label class="settings-field"><span>提供方</span>
          <select class="inp" data-model-image-provider>${settingOptions(IMAGE_MODEL_PROVIDERS, config.image.provider)}</select>
        </label>
        <label class="settings-field" data-ark-plan-field="image" ${config.image.provider === 'ark' ? '' : 'hidden'}><span>火山引擎接入方式</span>
          <select class="inp" data-model-image-ark-plan>${settingOptions(IMAGE_ARK_PLAN_OPTIONS, imageArkPlan)}</select>
        </label>
        <label class="settings-field"><span>模型 ID</span>
          <input class="inp" data-model-image-model value="${esc(config.image.model)}" placeholder="gpt-image-2" ${imageDisabled ? 'disabled' : ''}>
        </label>
        <label class="settings-field wide"><span>Base URL</span>
          <input class="inp" data-model-image-base value="${esc(config.image.baseUrl)}" placeholder="https://task.65536.space/v1" ${imageDisabled ? 'disabled' : ''}>
        </label>
        <label class="settings-field" data-image-resolution-field ${IMAGE_RESOLUTION_OPTIONS[config.image.provider] ? '' : 'hidden'}><span>生图分辨率</span>
          <select class="inp" data-model-image-resolution ${imageDisabled ? 'disabled' : ''}>${settingOptions(IMAGE_RESOLUTION_OPTIONS[config.image.provider] ?? [['', '自动（由模型决定）']], config.image.resolution)}</select>
        </label>
        <label class="settings-field"><span>API Key</span>
          <input class="inp" type="password" data-model-image-key autocomplete="new-password" placeholder="${config.image.hasKey ? '留空保持不变' : '输入 API Key'}" ${imageDisabled ? 'disabled' : ''}>
        </label>
      </div>
      <p class="key-state ${config.image.hasKey ? 'ok' : ''}" data-model-key-state="image">${esc(modelKeyNote(config.image))}</p>
      ${imageDisabled ? '<p class="settings-note">当前选择「不使用图片模型」：提示词可以生成，但「生成本套」会提示先配置/导入生图模型。若要恢复，请选择提供方、填写 Key 并保存。</p>' : ''}
      <p class="settings-note" data-ark-plan-note="image" ${config.image.provider === 'ark' ? '' : 'hidden'}>Agent Plan 生图用专属 Key + <code>/api/plan/v3</code>，可选 <code>doubao-seedream-5.5</code>、<code>5.0-pro</code>、<code>5.0-flash</code>；Coding Plan 不提供生图，请选标准 API 或 Agent Plan。</p>
      <p class="settings-note">“自动”表示不指定固定像素档位，由 Seedream 按每个图位的 1:1 / 3:4 / 9:16 等比例选择推荐尺寸；选 1K / 1.5K / 2K 则统一使用该档位。</p>
      <div class="model-save-row">
        <button class="btn" data-action="save-model-settings" data-model-scope="image" ${state.modelConfigSaving ? 'disabled' : ''}>${state.modelConfigSaving ? '保存中…' : '保存生图模型'}</button>
        <button class="btn" data-action="test-model-connectivity" data-model-scope="image" ${state.modelConfigSaving || state.modelTesting ? 'disabled' : ''}>测试生图模型</button>
      </div>
    </div>
    ${state.modelConfigNotice ? `<p class="settings-note"><b>${state.modelConfigNotice.error ? '操作失败：' : state.modelConfigNotice.label ? `${esc(state.modelConfigNotice.label)}：` : '保存成功：'}</b>${esc(state.modelConfigNotice.text)}</p>` : ''}
    <div class="model-save-row">
      <button class="btn btn-primary" data-action="save-model-settings" data-model-scope="all" ${state.modelConfigSaving ? 'disabled' : ''}>${state.modelConfigSaving ? '保存中…' : '保存全部配置'}</button>
      <button class="btn" data-action="test-model-connectivity" data-model-scope="all" ${state.modelConfigSaving || state.modelTesting ? 'disabled' : ''}>${state.modelTesting ? '测试中…' : '测试已配置模型'}</button>
    </div>
    ${renderModelTestResult()}
    <p class="settings-note">可分别保存文本模型或生图模型，也可一次保存全部；保存一侧时另一侧保持原配置。模型 ID 可直接编辑；供应商更新模型 ID 后改这里即可，切换接入方式不会覆盖自定义 ID。保存时优先写入数据库；数据库不可用时才落本地加密文件。API Key 只在保存时提交，读取时仅返回是否已配置（AES-256-GCM 加密）。留空保存会保留已有密钥或继续使用 .env。</p>
    <p class="settings-note">「测试连通性」只测当前已保存的配置：文本模型发一次极简对话，生图模型只请求 <code>/models</code> 验证端点和 API Key，不会实际生图。配置了哪一侧就测哪一侧；表单修改请先保存再测试。模型与密钥会随「备份与迁移」的整库备份一起加密导出；公共环境交还前可在设置页的「重置模型与密钥」卡片清除应用内配置（.env 文件不受影响）。</p>`;
}

async function loadModelConfig(force = false) {
  if (state.modelConfigLoading) return;
  if (state.modelConfig && !force) return;
  state.modelConfigLoading = true;
  state.modelConfigError = null;
  if (document.querySelector('#settingsOverlay')?.classList.contains('show')) renderSettings();
  try {
    state.modelConfig = await api('/api/settings/models');
    state.modelConfigNotice = null;
  } catch (error) {
    state.modelConfigError = error.message || '读取模型配置失败';
  } finally {
    state.modelConfigLoading = false;
    if (document.querySelector('#settingsOverlay')?.classList.contains('show')) renderSettings();
  }
}

async function saveModelSettingsFromForm(scope = 'all') {
  if (state.modelConfigSaving) return;
  const value = (selector) => document.querySelector(selector)?.value?.trim() ?? '';
  const textProvider = value('[data-model-text-provider]');
  const imageProvider = value('[data-model-image-provider]');
  const textKey = value('[data-model-text-key]');
  const imageKey = value('[data-model-image-key]');
  const textLabel = TEXT_MODEL_PROVIDERS.find(([provider]) => provider === textProvider)?.[1] ?? textProvider;
  const imageLabel = IMAGE_MODEL_PROVIDERS.find(([provider]) => provider === imageProvider)?.[1] ?? imageProvider;
  if (scope !== 'image' && textProvider !== 'none' && !textKey && !modelProviderProfile('text', textProvider)?.hasKey) {
    state.modelConfigNotice = { error: true, text: `${textLabel}还没有配置 API Key，请填写后再保存。` };
    renderSettings();
    showToast(state.modelConfigNotice.text, true);
    return;
  }
  if (scope !== 'text' && imageProvider !== 'none' && !imageKey && !modelProviderProfile('image', imageProvider)?.hasKey) {
    state.modelConfigNotice = { error: true, text: `${imageLabel}还没有配置 API Key，请填写后再保存。` };
    renderSettings();
    showToast(state.modelConfigNotice.text, true);
    return;
  }
  const payload = {
    scope,
    text: {
      provider: textProvider,
      arkPlan: value('[data-model-text-ark-plan]') || 'standard',
      baseUrl: value('[data-model-text-base]'),
      model: value('[data-model-text-model]'),
      apiKey: textKey,
      reasoningEffort: value('[data-model-text-reasoning]'),
    },
    image: {
      provider: imageProvider,
      arkPlan: value('[data-model-image-ark-plan]') || 'standard',
      baseUrl: value('[data-model-image-base]'),
      model: value('[data-model-image-model]'),
      apiKey: imageKey,
      resolution: value('[data-model-image-resolution]'),
    },
  };
  state.modelConfigSaving = true;
  const button = document.querySelector(`[data-action="save-model-settings"][data-model-scope="${scope}"]`);
  if (button) {
    button.disabled = true;
    button.textContent = '保存中…';
  }
  try {
    const config = await api('/api/settings/models', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.modelConfig = config;
    state.modelConfigError = null;
    state.modelTestResult = null;
    const where = config.storage === 'database'
      ? '数据库'
      : config.storage === 'local' ? '本地加密文件' : '当前配置';
    const label = scope === 'text' ? '文本模型已保存' : scope === 'image' ? '生图模型已保存' : '全部配置已保存';
    state.modelConfigNotice = { error: false, label, text: `已保存到${where}。` };
    showToast(`${label}（${where}）`);
  } catch (error) {
    state.modelConfigError = error.message || '保存模型配置失败';
    state.modelConfigNotice = { error: true, text: state.modelConfigError };
    showToast(state.modelConfigError, true);
  } finally {
    // 必须在这里结束“保存中”并重绘，否则成功保存后按钮会一直停在禁用态。
    state.modelConfigSaving = false;
    renderSettings();
    // 生图分辨率决定图位确认页是否显示「是否输出高清图片」，保存后同步重绘当前步骤。
    if (state.step === 4) render();
  }
}

async function resetModelSettings() {
  if (state.modelConfigSaving) return;
  if (!window.confirm('确定重置模型与密钥吗？\n\n重置后：文本模型 = 不使用文本模型，图片模型 = 不使用图片模型，所有 API Key 清空。需要重新配置或从备份导入后才能使用，操作不可撤销。')) {
    return;
  }
  state.modelConfigSaving = true;
  renderSettings();
  try {
    const config = await api('/api/settings/models/reset', { method: 'POST' });
    state.modelConfig = config;
    state.modelConfigError = null;
    state.modelTestResult = null;
    state.modelConfigNotice = {
      error: false,
      label: '重置完成',
      text: '文本模型已设为「不使用文本模型」，图片模型已设为「不使用图片模型」。请重新配置模型与密钥，或从「备份与迁移」导入后再使用。',
    };
    showToast('已重置为不使用模型，请配置或导入后再使用', true);
  } catch (error) {
    state.modelConfigNotice = { error: true, text: error.message || '重置模型配置失败' };
    showToast(state.modelConfigNotice.text, true);
  } finally {
    state.modelConfigSaving = false;
    renderSettings();
    render();
  }
}

async function testModelConnectivity(scope = 'all') {
  if (state.modelTesting || state.modelConfigSaving) return;
  state.modelTesting = true;
  state.modelTestResult = null;
  state.modelConfigNotice = null;
  renderSettings();
  try {
    const result = await api('/api/settings/models/test', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    });
    state.modelTestResult = result;
    const tested = [result?.text, result?.image].filter((item) => item && !item.skipped);
    if (!tested.length) {
      showToast('没有可测试的已配置模型', true);
      return;
    }
    const okCount = tested.filter((item) => item.ok).length;
    showToast(
      okCount === tested.length ? '连通性测试通过' : `连通性测试完成：${okCount}/${tested.length} 可用`,
      okCount !== tested.length,
    );
  } catch (error) {
    state.modelConfigNotice = { error: true, text: error.message || '模型连通性测试失败' };
    showToast(state.modelConfigNotice.text, true);
  } finally {
    state.modelTesting = false;
    renderSettings();
  }
}

const NETWORK_SOURCE_LABEL = {
  database: '数据库',
  local: '本地加密文件',
  env: '旧环境变量',
  default: '未配置（直连）',
};

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes <= 0) return '未知';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function renderDataDirSettings() {
  if (state.systemInfoLoading && !state.systemInfo) {
    return '<p class="settings-note">正在读取数据目录…</p>';
  }
  if (state.systemInfoError) {
    const desktopOnly = state.systemInfoError.code === 'DESKTOP_UNAVAILABLE';
    return `<p class="settings-note">${esc(state.systemInfoError.message)}</p>
      ${desktopOnly ? '<p class="settings-note">数据目录迁移只在 Electron 桌面版可用；当前是 CLI 开发模式。请运行 <code>pnpm dev:desktop</code> 后再设置。</p>' : '<button class="btn btn-sm" data-action="reload-system-info">重试</button>'}`;
  }
  if (!state.systemInfo) return '<p class="settings-note">暂无数据目录信息。</p>';
  const info = state.systemInfo;
  return `
    <div class="model-source-row">
      <span>当前目录：<b>${esc(info.path)}</b></span>
      <span>${info.isCustom ? '自定义位置' : '默认位置'} · 剩余 ${esc(formatBytes(info.freeBytes))}</span>
    </div>
    <p class="settings-note">数据库、上传图、任务、账单、配置与日志都保存在这个目录。更改位置会先写入迁移标记，重启后在服务启动前复制并校验；旧目录改名保留，不会直接删除。迁移完成后应用会自动重启；如果没有自动重新打开，请从开始菜单再次启动。</p>
    <div class="model-save-row">
      <button class="btn btn-sm" data-action="open-data-dir">打开目录</button>
      <button class="btn btn-sm" data-action="change-data-dir">更改位置…</button>
      <button class="btn btn-sm" data-action="reset-data-dir">恢复默认位置</button>
      <button class="btn btn-sm" data-action="reload-system-info">刷新</button>
    </div>`;
}

function renderBackupSettings() {
  const busy = state.backupBusy || state.restoreBusy;
  return `
    <p class="settings-note">整库备份为一个 <code>.lfbak</code> 文件，包含数据库、任务、账单、上传图、耗时统计、模型与网络配置；文件使用 AES-256-GCM 加密并带系统签名。恢复前会先验签，确认是套图工坊导出的文件后才解密导入；验签或解密失败不会修改现有数据。</p>
    <p class="settings-note">备份内含 API Key 与代理密码，请妥善保管。恢复会覆盖当前数据库、任务、上传图与配置，并自动重启应用；恢复到新机器即可完成换机迁移。</p>
    <div class="model-save-row">
      <button class="btn btn-sm" data-action="export-backup" ${busy ? 'disabled' : ''}>${state.backupBusy ? '导出中…' : '导出数据备份…'}</button>
      <button class="btn btn-sm" data-action="restore-backup" ${busy ? 'disabled' : ''}>${state.restoreBusy ? '恢复中…' : '从数据备份恢复…'}</button>
    </div>`;
}

function renderNetworkSettings() {
  if (state.networkConfigLoading && !state.networkConfig) {
    return '<p class="settings-note">正在读取网络代理…</p>';
  }
  if (state.networkConfigError) {
    return `<p class="settings-note">${esc(state.networkConfigError.message)}</p>
      <button class="btn btn-sm" data-action="reload-network-settings">重试</button>`;
  }
  if (!state.networkConfig) return '<p class="settings-note">暂无网络代理配置。</p>';
  const config = state.networkConfig;
  const enabled = state.networkDraftEnabled === null ? Boolean(config.enabled) : state.networkDraftEnabled;
  const source = NETWORK_SOURCE_LABEL[config.source] ?? config.source;
  const toggle = `
    <label class="check-line switch-line"><span>启用网络代理</span>
      <span class="switch"><input type="checkbox" data-network-enabled ${enabled ? 'checked' : ''}><span class="switch-slider"></span></span>
    </label>`;
  if (!enabled) {
    return `${toggle}
      <p class="settings-note">当前未启用代理，文本、生图和汇率请求均直连。打开开关后再填写代理信息；关闭时不会配置代理，也不会向模型适配器注入代理环境变量。</p>
      <div class="model-save-row"><button class="btn btn-sm" data-action="reload-network-settings">刷新</button></div>`;
  }
  const test = state.networkTest;
  const testText = test
    ? test.results.map((item) => `${item.reachable ? '✓' : '✗'} ${esc(item.target)}${item.error ? `（${esc(item.error)}）` : ''}`).join('　')
    : '';
  return `
    ${toggle}
    <div class="model-source-row">
      <span>配置来源：<b>${esc(source)}</b></span>
      <span>手动 HTTP(S) 代理</span>
    </div>
    <div class="settings-grid">
      <label class="settings-field"><span>主机</span>
        <input class="inp" data-network-host value="${esc(config.host)}" placeholder="127.0.0.1">
      </label>
      <label class="settings-field"><span>端口</span>
        <input class="inp" type="number" min="1" max="65535" data-network-port value="${config.port ?? ''}" placeholder="7890">
      </label>
      <label class="settings-field"><span>用户名</span>
        <input class="inp" data-network-username value="${esc(config.username)}" autocomplete="off">
      </label>
      <label class="settings-field"><span>密码</span>
        <input class="inp" type="password" data-network-password autocomplete="new-password" placeholder="${config.hasPassword ? '留空保持不变' : '可选'}">
      </label>
    </div>
    <p class="settings-note">只支持 HTTP/HTTPS 代理，不支持 SOCKS5/PAC。代理同时作用于文本、生图和汇率请求；代理不可用时 AI 会明确报错，不会静默直连。关闭开关会清除旧环境变量。</p>
    <div class="model-save-row">
      <button class="btn btn-primary" data-action="save-network-settings" ${state.networkConfigSaving ? 'disabled' : ''}>${state.networkConfigSaving ? '保存中…' : '保存代理配置'}</button>
      <button class="btn btn-sm" data-action="test-network" ${state.networkTesting ? 'disabled' : ''}>${state.networkTesting ? '测试中…' : '测试连接'}</button>
      <button class="btn btn-sm" data-action="reload-network-settings">刷新</button>
    </div>
    ${testText ? `<p class="settings-note">${testText}</p>` : ''}`;
}

async function loadSystemInfo(force = false) {
  if (state.systemInfoLoading) return;
  if (state.systemInfo && !force) return;
  state.systemInfoLoading = true;
  state.systemInfoError = null;
  if (document.querySelector('#settingsOverlay')?.classList.contains('show')) renderSettings();
  try {
    state.systemInfo = await api('/api/system/data-dir');
  } catch (error) {
    state.systemInfoError = { message: error.message || '读取数据目录失败', code: error.body?.code };
  } finally {
    state.systemInfoLoading = false;
    if (document.querySelector('#settingsOverlay')?.classList.contains('show')) renderSettings();
  }
}

async function loadNetworkConfig(force = false) {
  if (state.networkConfigLoading) return;
  if (state.networkConfig && !force) return;
  state.networkConfigLoading = true;
  state.networkConfigError = null;
  if (document.querySelector('#settingsOverlay')?.classList.contains('show')) renderSettings();
  try {
    state.networkConfig = await api('/api/settings/network');
    state.networkDraftEnabled = null;
  } catch (error) {
    state.networkConfigError = { message: error.message || '读取网络代理配置失败' };
  } finally {
    state.networkConfigLoading = false;
    if (document.querySelector('#settingsOverlay')?.classList.contains('show')) renderSettings();
  }
}

function collectNetworkForm() {
  const value = (selector) => document.querySelector(selector)?.value?.trim() ?? '';
  return {
    enabled: true,
    host: value('[data-network-host]'),
    port: value('[data-network-port]'),
    username: value('[data-network-username]'),
    password: value('[data-network-password]'),
  };
}

async function setNetworkEnabled(enabled) {
  if (enabled) {
    state.networkDraftEnabled = true;
    renderSettings();
    return;
  }
  try {
    state.networkConfig = await api('/api/settings/network', {
      method: 'POST',
      body: JSON.stringify({ enabled: false }),
    });
    state.networkDraftEnabled = null;
    state.networkTest = null;
    state.networkConfigError = null;
    showToast('已关闭网络代理，当前使用直连');
  } catch (error) {
    showToast(error.message || '关闭网络代理失败', true);
  }
  renderSettings();
}

async function saveNetworkSettingsFromForm() {
  if (state.networkConfigSaving) return;
  state.networkConfigSaving = true;
  renderSettings();
  try {
    state.networkConfig = await api('/api/settings/network', {
      method: 'POST',
      body: JSON.stringify(collectNetworkForm()),
    });
    state.networkConfigError = null;
    state.networkTest = null;
    state.networkDraftEnabled = null;
    showToast('已保存并启用 HTTP(S) 代理');
  } catch (error) {
    showToast(error.message || '保存网络代理失败', true);
  } finally {
    state.networkConfigSaving = false;
    renderSettings();
  }
}

async function testNetworkSettings() {
  if (state.networkTesting) return;
  state.networkTesting = true;
  renderSettings();
  try {
    state.networkTest = await api('/api/settings/network/test', {
      method: 'POST',
      body: JSON.stringify(collectNetworkForm()),
    });
  } catch (error) {
    showToast(error.message || '测试连接失败', true);
    state.networkTest = null;
  } finally {
    state.networkTesting = false;
    renderSettings();
  }
}

async function exportBackupFromSettings() {
  if (state.backupBusy) return;
  state.backupBusy = true;
  renderSettings();
  try {
    const result = await api('/api/system/backup/export', { method: 'POST' });
    if (!result?.canceled && result?.file) showToast(`数据备份已导出：${result.file}`);
  } catch (error) {
    showToast(error.message || '导出备份失败', true);
  } finally {
    state.backupBusy = false;
    renderSettings();
  }
}

async function restoreBackupFromSettings() {
  if (state.restoreBusy) return;
  state.restoreBusy = true;
  renderSettings();
  try {
    const result = await api('/api/system/backup/restore', { method: 'POST' });
    if (!result?.canceled) showToast('已提交恢复请求，请按弹窗提示确认…');
  } catch (error) {
    showToast(error.message || '从备份恢复失败', true);
  } finally {
    state.restoreBusy = false;
    renderSettings();
  }
}

function renderSettings() {
  const categories = state.catalog?.categories ?? [];
  const platforms = state.catalog?.platforms ?? [];
  const production = isProductionMode();
  const theme = appSettings.theme;
  const current = resolvedTheme();
  const themeOption = (value, label, desc) => `
    <button type="button" class="theme-option ${theme === value ? 'active' : ''}" data-theme-choice="${value}">
      <b>${label}</b><span>${desc}</span>
    </button>`;
  settingsBody.innerHTML = `
    <section class="settings-section">
      <div class="settings-head">
        <h3>外观主题</h3>
        <span class="settings-current" id="settingsThemeState">当前主题：${current === 'dark' ? '夜间' : '浅色'}</span>
      </div>
      <div class="theme-options">
        ${themeOption('auto', '跟随时间', '19:00–07:00 夜间，其余浅色')}
        ${themeOption('light', '浅色', '始终使用浅色界面')}
        ${themeOption('dark', '夜间', '始终使用深色界面')}
      </div>
      <p class="settings-note">自动模式按 Asia/Shanghai 时区判断，不受浏览器本地时区影响。</p>
    </section>
    <section class="settings-section">
      <div class="settings-head">
        <h3>字号</h3>
        <span class="settings-current" id="settingsFontState">正文 ${appSettings.bodyFontSize}px · 标题 ${appSettings.titleFontSize}px</span>
      </div>
      <div class="settings-grid">
        <label class="settings-field"><span>正文（12–20px）</span>
          <input class="inp" type="number" min="12" max="20" step="1" value="${appSettings.bodyFontSize}" data-setting-body-font>
        </label>
        <label class="settings-field"><span>标题（16–36px）</span>
          <input class="inp" type="number" min="16" max="36" step="1" value="${appSettings.titleFontSize}" data-setting-title-font>
        </label>
      </div>
      <p class="settings-note">只调整主功能区的正文与标题字号，图片比例、卡片布局和系统设置面板不受影响。修改后立即生效并保存在本机。</p>
    </section>
    <section class="settings-section">
      <h3>默认选项</h3>
      <div class="settings-grid">
        <label class="settings-field"><span>默认品类</span>
          <select class="inp" data-setting-default-category>
            <option value="">自动</option>
            ${categories.map((item) => `<option value="${esc(item.key)}" ${appSettings.defaultCategory === item.key ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}
          </select>
        </label>
        <label class="settings-field"><span>默认平台</span>
          <select class="inp" data-setting-default-platform>
            <option value="">自动</option>
            ${platforms.map((item) => `<option value="${esc(item.key)}" ${appSettings.defaultPlatform === item.key ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}
          </select>
        </label>
      </div>
      <p class="settings-note">用于「重置」和新建任务；不会覆盖当前已填写的商品信息。</p>
    </section>
    <section class="settings-section">
      <h3>生图范围</h3>
      <div class="scope-rows">
        <div class="scope-row">
          <div class="scope-row-head">
            <b>主图</b>
            <span>${appSettings.mainScope === 'all' ? '全部图位参与生成' : `前 ${appSettings.maxMain} 张参与生成`}</span>
          </div>
          <div class="scope-control">
            <span class="scope-seg">
              <button type="button" class="${appSettings.mainScope === 'all' ? 'on' : ''}" data-action="set-main-scope" data-scope="all">全量</button>
              <button type="button" class="${appSettings.mainScope === 'limit' ? 'on' : ''}" data-action="set-main-scope" data-scope="limit">部分</button>
            </span>
            <input class="inp scope-num" type="number" min="1" max="${ALL_UNITS_LIMIT}" step="1" value="${appSettings.maxMain}" data-setting-max-main ${appSettings.mainScope === 'limit' ? '' : 'disabled'}>
            <span class="scope-unit">张</span>
          </div>
        </div>
        <div class="scope-row">
          <div class="scope-row-head">
            <b>详情</b>
            <span>${appSettings.detailScope === 'all' ? '全部详情屏参与生成' : `前 ${appSettings.maxDetail} 屏参与生成`}</span>
          </div>
          <div class="scope-control">
            <span class="scope-seg">
              <button type="button" class="${appSettings.detailScope === 'all' ? 'on' : ''}" data-action="set-detail-scope" data-scope="all">全量</button>
              <button type="button" class="${appSettings.detailScope === 'limit' ? 'on' : ''}" data-action="set-detail-scope" data-scope="limit">部分</button>
            </span>
            <input class="inp scope-num" type="number" min="1" max="${ALL_UNITS_LIMIT}" step="1" value="${appSettings.maxDetail}" data-setting-max-detail ${appSettings.detailScope === 'limit' ? '' : 'disabled'}>
            <span class="scope-unit">屏</span>
          </div>
        </div>
      </div>
      <p class="settings-note">${production ? '生产环境首次启动默认全量；你可以按需切换为「部分」并设置张数。' : '全量 = 所有参与提示词生成的图位都出图；部分 = 只出前 N 张。'}</p>
    </section>
    <section class="settings-section">
      <h3>模型与密钥</h3>
      ${renderModelSettings()}
    </section>
    <section class="settings-section">
      <h3>重置模型与密钥</h3>
      <div class="danger-card">
        <p class="settings-note">清除应用内保存的全部模型配置与 API Key（数据库记录和本地加密文件都会删除）。不会修改 <code>.env</code> 环境变量；适合公共环境交还前清理，操作不可撤销。</p>
        <button class="btn btn-danger" data-action="reset-model-settings" ${state.modelConfigSaving || state.modelTesting ? 'disabled' : ''}>重置模型与密钥</button>
      </div>
    </section>
    <section class="settings-section">
      <h3>数据目录</h3>
      ${renderDataDirSettings()}
    </section>
    <section class="settings-section">
      <h3>备份与迁移</h3>
      ${renderBackupSettings()}
    </section>
    <section class="settings-section">
      <h3>网络代理</h3>
      ${renderNetworkSettings()}
    </section>
    <section class="settings-section">
      <h3>本地设置</h3>
      <p class="settings-note">主题、默认品类/平台和生图范围保存在本机浏览器。</p>
      <button class="btn btn-sm" data-action="reset-settings">恢复界面默认设置</button>
    </section>`;
}

function openSettings() {
  renderSettings();
  settingsOpenedAt = Date.now();
  document.querySelector('#settingsOverlay')?.classList.add('show');
  void loadModelConfig(true);
  void loadSystemInfo(true);
  void loadNetworkConfig(true);
}

function closeSettings() {
  document.querySelector('#settingsOverlay')?.classList.remove('show');
}

function setThemeMode(mode) {
  if (!['auto', 'light', 'dark'].includes(mode)) return;
  appSettings.theme = mode;
  saveSettings();
  applyTheme();
  renderSettings();
}

function resetSettings() {
  appSettings = {
    ...DEFAULT_SETTINGS,
    ...(isProductionMode() ? { mainScope: 'all', detailScope: 'all' } : {}),
  };
  saveSettings();
  resetPromptSelectionAfterScopeChange();
  applyTheme();
  applyFontSize();
  applyDefaultsIfPristine();
  renderSettings();
  render();
  showToast('已恢复默认设置');
}

function apiErrorMessage(body, status) {
  const details = Array.isArray(body?.details)
    ? body.details
    : Array.isArray(body?.issues) ? body.issues : [];
  const message = body?.message || `请求失败（${status}）`;
  return details.length ? `${message}：${details.join('；')}` : message;
}

async function apiRaw(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
      'x-billing-id': billingId,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(apiErrorMessage(body, response.status));
    error.body = body;
    error.status = response.status;
    throw error;
  }
  return { data: body, headers: response.headers };
}

async function api(path, options = {}) {
  return (await apiRaw(path, options)).data;
}

async function streamNdjson(path, payload, onEvent) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-billing-id': billingId,
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(apiErrorMessage(body, response.status));
    error.body = body;
    error.status = response.status;
    throw error;
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('当前浏览器不支持流式响应');
  const decoder = new TextDecoder();
  let buffer = '';
  const handleLine = (line) => {
    const text = line.trim();
    if (!text) return;
    let event;
    try {
      event = JSON.parse(text);
    } catch {
      return;
    }
    if (event.type === 'error') {
      const issues = Array.isArray(event.issues) && event.issues.length ? `：${event.issues.join('；')}` : '';
      const error = new Error(`${event.message || '生成失败'}${issues}`);
      error.body = event;
      throw error;
    }
    onEvent(event);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) handleLine(line);
  }
  if (buffer.trim()) handleLine(buffer);
}

async function streamSelling(payload, onPoint) {
  await streamNdjson('/api/selling/stream', payload, (event) => {
    if (event.type === 'point' && event.point) onPoint(event.point);
    if (event.type === 'warn') console.warn('[selling]', event.message);
  });
}

async function apiBlob(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.message || `请求失败（${response.status}）`);
    error.body = body;
    error.status = response.status;
    throw error;
  }
  return response.blob();
}

let toastTimer;
function showToast(message, isError = false) {
  clearTimeout(toastTimer);
  toastTxtEl.textContent = message;
  toastEl.className = `toast show${isError ? ' error' : ''}`;
  toastTimer = setTimeout(() => {
    toastEl.className = 'toast';
  }, 3200);
}

let confirmAction = null;
let restarting = false;

/** 通用确认弹窗：新建商品、导出后的下一步引导都复用。 */
function openConfirm({
  title,
  sub = '',
  body = '',
  confirmLabel = '确定',
  cancelLabel = '取消',
  tone = 'default',
  extraActions = '',
  onConfirm = null,
}) {
  confirmIcon.textContent = tone === 'danger' ? '!' : 'i';
  confirmTitle.textContent = title;
  confirmSub.textContent = sub;
  confirmBody.innerHTML = body;
  confirmFoot.innerHTML = `
    <button class="btn btn-sm" data-action="close-confirm">${esc(cancelLabel)}</button>
    ${extraActions}
    ${onConfirm ? `<button class="btn btn-sm ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}" data-action="confirm-action">${esc(confirmLabel)}</button>` : ''}
  `;
  confirmAction = onConfirm;
  confirmOverlay.classList.add('show');
}

function closeConfirm() {
  confirmOverlay.classList.remove('show');
  confirmAction = null;
}

async function runConfirmAction() {
  const action = confirmAction;
  closeConfirm();
  if (action) await action();
}

function openNewProductConfirm() {
  openConfirm({
    title: '新建商品',
    sub: '会清空当前流程，回到第一步',
    body: `<div class="confirm-list">
      <p>当前商品信息、卖点、视觉策略、提示词和已生成图片都会清空。</p>
      <p class="confirm-warn">已导出的压缩包和「历史记录」里的内容不会删除。</p>
      <p>清空后从「商品信息」重新开始生成流程。</p>
    </div>`,
    confirmLabel: '清空并重新开始',
    cancelLabel: '取消',
    tone: 'danger',
    onConfirm: () => {
      resetAll();
      showToast('已清空当前流程，可以开始新商品');
    },
  });
}

function openRestartConfirm() {
  openConfirm({
    title: '重启系统',
    sub: '会重启本地服务并刷新页面',
    body: `<div class="confirm-list">
      <p>正在生成的图片任务会被中断；页面刷新后当前流程需要重新开始。</p>
      <p class="confirm-warn">已导出的文件、历史记录和本机设置都会保留。</p>
    </div>`,
    confirmLabel: '立即重启',
    cancelLabel: '取消',
    tone: 'danger',
    onConfirm: () => restartProject(),
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function restartProject() {
  if (restarting) return;
  restarting = true;
  state.progressText = '正在重启服务…';
  updateProgress();
  progressEl.classList.add('show');

  let before = null;
  try {
    before = await api('/api/health');
  } catch {
    // 旧服务可能没有健康检查，继续走重启
  }
  try {
    await api('/api/restart', { method: 'POST' });
  } catch {
    // 服务可能先断开连接，继续轮询
  }

  const deadline = Date.now() + 45000;
  let back = false;
  while (Date.now() < deadline) {
    await sleep(700);
    try {
      const health = await api('/api/health');
      if (health?.ok && (!before || health.startedAt !== before.startedAt)) {
        back = true;
        break;
      }
    } catch {
      // 服务还没起来
    }
  }

  if (back) {
    location.reload();
    return;
  }

  restarting = false;
  state.progressText = '';
  progressEl.classList.remove('show');
  updateProgress();
  showToast('重启超时，请查看 data/logs/server.log 后手动重启', true);
}

function openExportGuide(count) {
  openConfirm({
    title: '整套已导出',
    sub: `已打包 ${count} 张成图 + 营销文案.md`,
    body: `<div class="confirm-list">
      <p><b>想再做一套？</b>点「新建商品」，当前流程会清空并回到第一步；已导出的文件和历史记录都会保留。</p>
      <p><b>想查看之前生成的内容？</b>点「查看历史记录」，可以打开之前落盘的套图。</p>
    </div>`,
    confirmLabel: '新建商品',
    cancelLabel: '留在本页',
    extraActions: '<button class="btn btn-sm" data-action="history">查看历史记录</button>',
    onConfirm: () => openNewProductConfirm(),
  });
}

function getCategory() {
  return state.catalog?.categories.find((item) => item.key === state.product.categoryKey) ?? null;
}

function getPlatform() {
  return state.catalog?.platforms.find((item) => item.key === state.product.platformKey) ?? null;
}

function selectedPoints() {
  return (state.selling ?? [])
    .filter((point) => point.selected)
    .sort((a, b) => a.sort - b.sort);
}

function canDescribeProduct() {
  return Boolean(state.product.name.trim() && state.images.length > 0);
}

function canEnterInfo() {
  return Boolean(
    state.product.name.trim() &&
      state.product.categoryKey &&
      state.product.platformKey &&
      state.images.length >= 1,
  );
}

function makeImageId() {
  return globalThis.crypto?.randomUUID?.() ?? `img_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}

async function addFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  // 用户上传真实商品图后，移除示例占位图，避免它继续当参考图/识图对象
  const hadDemo = state.images.some((image) => image.demo);
  if (hadDemo) state.images = state.images.filter((image) => !image.demo);
  const room = 8 - state.images.length;
  if (room <= 0) {
    showToast('最多上传 8 张商品图', true);
    return;
  }
  let added = 0;
  for (const file of files.slice(0, room)) {
    if (!file.type.startsWith('image/')) continue;
    if (file.size > 8 * 1024 * 1024) {
      showToast(`${file.name} 超过 8MB，已跳过`, true);
      continue;
    }
    try {
      const dataUrl = await readAsDataUrl(file);
      let url = dataUrl;
      try {
        const uploaded = await api('/api/images', { method: 'POST', body: JSON.stringify({ name: file.name, dataUrl }) });
        url = uploaded.url;
      } catch {
        // 上传失败回退为本地 data URL，便于在预览中继续展示
      }
      state.images.push({ id: makeImageId(), name: file.name, role: 'front', url, previewUrl: dataUrl });
      added += 1;
    } catch {
      showToast(`读取 ${file.name} 失败，已跳过`, true);
    }
  }
  if (added) {
    invalidateFromImages();
    render();
    showToast(hadDemo ? `已加入 ${added} 张商品图，示例图已移除` : `已加入 ${added} 张商品图`);
  } else {
    showToast('没有可用的图片文件', true);
  }
}

/** 商品图变化后，识图描述、卖点、策略与成图都需要重算。 */
function invalidateFromImages() {
  state.brief.description = '';
  state.descriptionSource = null;
  invalidateDownstream();
  state.maxStep = 1;
}

/** 只清掉下游结果，保留已经写好的商品描述。 */
function invalidateDownstream() {
  state.selling = null;
  state.sellingVariation = 0;
  state.sellingDraft = '';
  state.planResult = null;
  state.strategyDraft = null;
  state.promptContents = [];
  state.promptError = null;
  state.strategyError = null;
  state.sellingError = null;
  state.ruleDraft = false;
  state.promptSelection = {};
  state.unitParticipation = {};
  state.unitBatchMode = false;
  state.compiledStale = false;
  state.composeLayouts = {};
  state.generationScope = null;
  state.generated = {};
  state.composed = {};
  state.jobItems = {};
  closeComposeEditor();
  state.maxStep = Math.max(1, Math.min(state.maxStep, state.step));
}

/** 卖点改动后，旧策略和旧提示词全部作废，必须重新生成策略。 */
function invalidatePlanAfterSellingChange() {
  state.planResult = null;
  state.strategyDraft = null;
  state.promptContents = [];
  state.promptError = null;
  state.strategyError = null;
  state.sellingError = null;
  state.ruleDraft = false;
  state.promptSelection = {};
  state.unitParticipation = {};
  state.unitBatchMode = false;
  state.compiledStale = false;
  state.composeLayouts = {};
  state.generationScope = null;
  state.generated = {};
  state.composed = {};
  state.jobItems = {};
  closeComposeEditor();
  state.maxStep = Math.min(state.maxStep, 2);
}

function removeImage(id) {
  const image = state.images.find((item) => item.id === id);
  if (image?.objectUrl) URL.revokeObjectURL(image.url);
  state.images = state.images.filter((item) => item.id !== id);
  invalidateFromImages();
  render();
}

function buildBrief() {
  return {
    name: state.product.name,
    categoryKey: state.product.categoryKey,
    platformKey: state.product.platformKey,
    priceMode: state.product.usePrice ? 'provided' : 'none',
    priceText: state.product.priceText,
    promoText: state.product.usePromo ? state.product.promoText : '',
    description: state.brief.description,
    stylePreference: state.brief.stylePreference,
    imageCount: state.images.length,
    images: state.images.map(({ id, name, role }) => ({ id, name, role })),
  };
}

async function describeProductImages({ silent = false } = {}) {
  if (!ensureTextModelReady()) throw new Error('请先配置文本模型');
  if (!canDescribeProduct()) throw new Error('AI 识图需要先填写商品名并上传至少 1 张商品图');
  if (!silent) beginAction('describe-product', 'AI 正在识图写商品描述…');
  try {
    const data = await api('/api/describe', {
      method: 'POST',
      body: JSON.stringify({
        product: {
          name: state.product.name,
          categoryKey: state.product.categoryKey,
          platformKey: state.product.platformKey,
        },
        images: state.images.slice(0, 3).map((image) => ({
          id: image.id,
          name: image.name,
          role: image.role,
          dataUrl: image.previewUrl ?? image.url,
        })),
      }),
    });
    state.brief.description = data.description;
    state.descriptionSource = data.provider ?? 'ai';
    invalidateDownstream();
    render();
    if (!silent) showToast('已生成商品描述，你可以直接修改');
    return data.description;
  } catch (error) {
    state.strategyError = error.message;
    if (!silent) showToast(error.message || 'AI 识图失败，可以手动填写描述', true);
    throw error;
  } finally {
    if (!silent) endAction();
  }
}

async function ensureDescription() {
  if (state.brief.description.trim()) return true;
  try {
    await describeProductImages({ silent: true });
    return Boolean(state.brief.description.trim());
  } catch {
    return false;
  }
}

function normalizeSellingText(text) {
  return String(text ?? '').replace(/\s+/g, '').toLowerCase();
}

function mergeSellingCandidates(previous, candidates, regenerate) {
  if (!regenerate) {
    return candidates.map((candidate) => {
      const old = previous.find((item) => item.dimensionKey === candidate.dimensionKey);
      return old
        ? { ...candidate, text: old.text, selected: old.selected, sort: old.sort }
        : candidate;
    });
  }

  const custom = previous.filter((item) => item.source === 'custom');
  const customKeys = new Set(custom.map((item) => normalizeSellingText(item.text)));
  const selectedKeys = new Set(
    previous.filter((item) => item.selected).map((item) => normalizeSellingText(item.text)),
  );
  const fresh = candidates
    .filter((candidate) => !customKeys.has(normalizeSellingText(candidate.text)))
    .map((candidate) => ({
      ...candidate,
      selected: selectedKeys.has(normalizeSellingText(candidate.text)),
    }));
  return [...fresh, ...custom].map((point, index) => ({ ...point, sort: index }));
}

async function loadSelling({ regenerate = false } = {}) {
  if (!ensureTextModelReady()) throw new Error('请先配置文本模型');
  const hasDescription = await ensureDescription();
  if (!hasDescription) {
    state.selling = state.selling ?? [];
    throw new Error('还没有商品描述；可以点「AI 识图生成」或手动填写，也可以直接手动添加卖点');
  }
  const previous = state.selling ?? [];
  state.sellingError = null;
  const variation = regenerate ? state.sellingVariation + 1 : state.sellingVariation;
  if (regenerate) state.sellingVariation = variation;
  const candidates = [];
  try {
    await streamSelling(
      {
        brief: buildBrief(),
        variation,
        excludeTexts: regenerate
          ? previous.filter((item) => item.source !== 'custom').map((item) => item.text)
          : [],
      },
      (point) => {
        candidates.push(point);
        state.selling = mergeSellingCandidates(previous, candidates, regenerate);
        render();
      },
    );
  } catch (error) {
    state.selling = state.selling ?? [];
    state.sellingError = error.message;
    throw error;
  }
  if (candidates.length === 0) {
    state.selling = state.selling ?? [];
    throw new Error('LLM 未返回可用的卖点候选');
  }
}

async function refreshSelling() {
  await loadSelling();
}

async function regenerateSelling() {
  beginAction('regenerate-selling', '正在换一批卖点…');
  try {
    await loadSelling({ regenerate: true });
    render();
    showToast('已换一批卖点，可以重新挑选');
  } catch (error) {
    showToast(error.message || '重新生成卖点失败', true);
    render();
  } finally {
    endAction();
  }
}

async function ensureStepData(step) {
  if (step >= 2 && !state.brief.description.trim()) await ensureDescription();
  if (step >= 2 && !state.selling) await refreshSelling();
}

async function goStep(step) {
  if (step < 1 || step > 6) return;
  if (step === 2 && !canEnterInfo()) {
    showToast('先填写品名、品类、平台并上传至少 1 张图', true);
    return;
  }
  if (step >= 4 && !state.planResult) {
    showToast('先生成视觉风格，再查看图位确认', true);
    return;
  }
  if (step === 5 && !state.planResult?.compiled) {
    showToast('先生成提示词，再确认每张图', true);
    return;
  }
  state.busy = true;
  state.progressText = step === 2 ? 'AI 正在生成卖点候选…' : step === 3 ? '正在准备策略…' : '正在加载…';
  state.step = step;
  state.maxStep = Math.max(state.maxStep, step);
  render();
  try {
    await ensureStepData(step);
    render();
  } catch (error) {
    showToast(error.message || '步骤切换失败', true);
    render();
  } finally {
    state.busy = false;
    state.progressText = '';
    render();
  }
}

function renderSteps() {
  const labels = [
    ['商品信息', '识图描述 · 图片'],
    ['确认卖点', '最多 6 条并排序'],
    ['视觉风格确认', '全局视觉基调'],
    ['图位确认', '主图 · 详情分开'],
    ['提示词确认', '逐张确认参与生成'],
    ['生成结果', '成图 · 下载'],
  ];
  stepsEl.innerHTML = labels
    .map(([name, desc], index) => {
      const step = index + 1;
      const active = state.step === step;
      const done = step < state.maxStep;
      const locked = step > state.maxStep;
      return `<button class="step-item${active ? ' active' : ''}${done ? ' done' : ''}" data-step="${step}" ${locked ? 'disabled' : ''}>
        <span class="step-num">${done ? '✓' : step}</span>
        <span><span class="step-name">${name}</span><span class="step-desc">${desc}</span></span>
      </button>`;
    })
    .join('');
}

function renderProductStep() {
  return `
    <p class="step-eyebrow">01 / 商品信息</p>
    <h1 class="step-title">填写商品信息</h1>
    <p class="step-lede">品名、品类、平台和商品图；上传后 AI 会先看图写一段商品描述，你可以直接改。后面的卖点、视觉策略和提示词都以这段描述为依据。</p>
    <div class="two-col">
      <section class="panel">
        <div class="section-head"><h2 class="section-title">基础信息</h2><span class="section-note"><i class="req" aria-hidden="true">*</i> 为必填</span></div>
        <div class="field"><label for="f-name"><span>商品名称<i class="req" aria-hidden="true">*</i></span></label><input class="inp" id="f-name" data-field="name" value="${esc(state.product.name)}" placeholder="陶瓷手冲滤杯"></div>
        <div class="field"><label for="f-category"><span>品类<i class="req" aria-hidden="true">*</i></span></label><select class="inp" id="f-category" data-field="categoryKey">
          ${(state.catalog?.categories ?? []).map((item) => `<option value="${esc(item.key)}" ${item.key === state.product.categoryKey ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}
        </select><span class="field-hint">品类提供购买决策路径、卖点维度和合规红线。</span></div>
        <div class="field"><label for="f-platform"><span>目标平台<i class="req" aria-hidden="true">*</i></span></label><select class="inp" id="f-platform" data-field="platformKey">
          ${(state.catalog?.platforms ?? []).map((item) => `<option value="${esc(item.key)}" ${item.key === state.product.platformKey ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}
        </select><span class="field-hint">平台只覆盖顺序、数量、比例与文案上限，不改变图位角色。</span></div>
        <div class="field">
          ${state.product.usePromo
            ? `<div class="price-row">
                <div class="price-col"><label class="price-sub" for="f-price">促销价格</label><input class="inp" id="f-price" data-field="priceText" value="${esc(state.product.priceText)}" placeholder="如 ¥129"></div>
                <div class="price-col"><label class="price-sub" for="f-promo">原价</label><input class="inp" id="f-promo" data-field="promoText" value="${esc(state.product.promoText)}" placeholder="如 ¥199"></div>
              </div>`
            : `<label for="f-price">价格</label><input class="inp" id="f-price" data-field="priceText" value="${esc(state.product.priceText)}" placeholder="如：¥129"><span class="field-hint">留空表示不使用价格。</span>`}
        </div>
        <label class="check-line switch-line"><span>开启促销（含原价）</span>
          <span class="switch"><input type="checkbox" data-field="usePromo" ${state.product.usePromo ? 'checked' : ''}><span class="switch-slider"></span></span>
        </label>
      </section>
      <section class="panel">
        <div class="section-head"><h2 class="section-title">商品图<i class="req" aria-hidden="true">*</i></h2><span class="section-note">${state.images.length} / 8 · 每行 3 张</span></div>
        ${state.images.length ? `<div class="thumbs">${state.images.map((image) => `
          <div class="thumb">
            <img src="${esc(image.previewUrl ?? image.url)}" alt="${esc(image.name)}">
            <span class="thumb-role"><select data-image-role="${esc(image.id)}" aria-label="图片角色">
              ${Object.entries(ROLE_LABELS).map(([value, label]) => `<option value="${value}" ${image.role === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select></span>
            <span class="thumb-name">${esc(image.name)}</span>
            <button class="x" data-action="remove-image" data-id="${esc(image.id)}" title="移除">×</button>
          </div>`).join('')}</div>` : ''}
        <label class="dropzone">
          <input type="file" id="f-files" accept="image/*" multiple>
          <div class="dz-icon">＋</div>
          <div>拖拽或点击上传</div>
          <div style="font-size:10.5px">JPG / PNG / WebP · 单张 ≤ 8MB</div>
        </label>

        <div class="section-head" style="margin-top:24px"><h2 class="section-title">商品描述<i class="req" aria-hidden="true">*</i></h2><span class="section-head-right"><button class="btn btn-sm btn-ghost" data-action="load-demo">载入示例</button><button class="btn btn-sm btn-violet" data-action="describe-product" ${state.busy || !canDescribeProduct() ? 'disabled' : ''} title="${canDescribeProduct() ? '根据商品图生成描述' : '需要先填写商品名并上传至少 1 张商品图'}">${state.pendingAction === 'describe-product' ? '识图中…' : 'AI 识图生成'}</button></span></div>
        <div class="field">
          <label for="f-description"><span>可使用 AI 识图生成，先填充后修改</span></label>
          <textarea class="inp" id="f-description" data-brief-field="description" rows="7" placeholder="上传商品图后，点「AI 识图生成」；看不清的地方它会写不确定。">${esc(state.brief.description)}</textarea>
          <span class="field-hint">这段描述会作为卖点、视觉策略和提示词的依据；它不是事实表，不会被拆成字段，也不会生成缺口。</span>
        </div>
        <div class="field"><label for="f-style">风格偏好（可选）</label><input class="inp" id="f-style" data-brief-field="stylePreference" value="${esc(state.brief.stylePreference)}" placeholder="如：自然、温暖、留白"><span class="field-hint">用 2–4 个词告诉 AI 你想要的调性；不填则由 AI 根据商品和平台判断。</span></div>
      </section>
    </div>
    <div class="step-actions">
      <span class="action-hint">${canEnterInfo() ? '可以进入下一步' : '完成必填项后继续'}</span>
      <div class="action-group">
        <button class="btn" data-action="reset">重置</button>
        <button class="btn btn-primary" data-action="to-selling" ${canEnterInfo() ? '' : 'disabled'}>下一步 →</button>
      </div>
    </div>`;
}

function renderSellingStep() {
  const points = state.selling ?? [];
  const selected = selectedPoints();
  const sourceTag = (point) => {
    if (point.source === 'ai') return '<span class="source-tag ai">AI 生成</span>';
    if (point.source === 'custom') return '<span class="source-tag custom">手动添加</span>';
    return '<span class="source-tag rule">规则草稿</span>';
  };
  return `
    <p class="step-eyebrow">02 / 确认卖点</p>
    <h1 class="step-title">挑选并补充卖点</h1>
    <p class="step-lede">卖点由 AI 根据商品描述、商品图和品类卖点维度等信息自动生成。遇到好的想法可以手动补充。不满意可以重新生成。</p>
    <div class="notice"><span>※</span><span>已选 <strong data-counter="selling">${selected.length}</strong> / 6 条，排序只作为 AI 生成的参考顺序。</span></div>
    ${state.sellingError ? `<div class="notice"><span>!</span><span>${esc(state.sellingError)}</span><button class="btn btn-sm" data-action="regenerate-selling" ${state.busy ? 'disabled' : ''}>重试</button></div>` : ''}
    ${state.strategyError ? `<div class="notice"><span>!</span><span>${esc(state.strategyError)}</span><span class="action-group"><button class="btn btn-sm" data-action="generate-strategy" ${state.busy ? 'disabled' : ''}>重新生成策略</button></span></div>` : ''}
    <div class="section-head">
      <h2 class="section-title">卖点候选<i class="req" aria-hidden="true">*</i></h2>
      <span class="section-head-right">
        <span class="section-note">至少选 1 条 · ${points.length} 条 · 可修改或删除</span>
        <button class="btn btn-sm" data-action="regenerate-selling" ${state.busy ? 'disabled' : ''}>↻ 重新生成</button>
      </span>
    </div>
    <div class="candidate-list">
      ${points.map((point) => {
        const order = selected.findIndex((item) => item.id === point.id);
        const risky = point.risk === 'no_evidence';
        return `<article class="candidate ${point.selected ? 'selected' : ''} ${risky ? 'risky' : ''}">
          <input class="candidate-check" type="checkbox" data-candidate-select="${esc(point.id)}" ${point.selected ? 'checked' : ''} aria-label="选择${esc(point.dimensionName)}">
          <button type="button" class="dimension-tag" data-candidate-toggle="${esc(point.id)}" aria-pressed="${point.selected ? 'true' : 'false'}" title="点击选中/取消这条卖点">${esc(point.dimensionName)}</button>
          <input class="candidate-text" type="text" data-candidate-text="${esc(point.id)}" value="${esc(point.text)}" aria-label="${esc(point.dimensionName)}文案">
          <span class="candidate-meta">
            ${sourceTag(point)}
            ${point.selected ? `<span class="order-tag">第 ${order + 1} 位</span>` : ''}
            <span><i class="evidence-dot ${risky ? 'empty' : ''}"></i>${risky ? '无图片辅佐 · 仅方向' : `参考图 ${point.evidenceIds.length} 张`}</span>
            ${point.selected ? `<span class="move-row"><button data-action="move-up" data-id="${esc(point.id)}" title="上移">↑</button><button data-action="move-down" data-id="${esc(point.id)}" title="下移">↓</button></span>` : ''}
            <button class="candidate-del" data-action="remove-selling" data-id="${esc(point.id)}" title="删除这条卖点">删除</button>
          </span>
        </article>`;
      }).join('') || (state.busy
        ? '<div class="stage-loading">正在生成候选…</div>'
        : '<p class="context-empty">候选已全部删除，可以重新生成或手动新增。</p>')}
    </div>
    <div class="selling-add">
      <input class="inp" data-selling-draft value="${esc(state.sellingDraft)}" placeholder="有新的卖点想法？例如：双层杯身隔热，握持不烫手" aria-label="新增卖点">
      <button class="btn" data-action="add-selling">＋ 新增卖点</button>
    </div>
    <div class="step-actions">
      <button class="btn btn-ghost" data-action="to-product">← 返回商品信息</button>
      <div class="action-group">
        <button class="btn btn-primary" data-action="generate-strategy" ${selected.length ? '' : 'disabled'}>生成视觉策略 →</button>
      </div>
    </div>`;
}

function copyBudgetTags(budget) {
  const parts = [];
  if (budget.headlineMax) parts.push(`标题 ≤${budget.headlineMax}`);
  if (budget.subheadMax) parts.push(`副标题 ≤${budget.subheadMax}`);
  if (budget.bulletCount) parts.push(`${budget.bulletCount} 条短卖点 ≤${budget.bulletMax}`);
  if (budget.labelMax) parts.push(`标签 ≤${budget.labelMax}`);
  return parts.length ? `文案预算：${parts.join(' · ')}` : '文案预算：无';
}

function statusTagFor(unitKey) {
  const generated = state.generated[unitKey];
  const composed = state.composed[unitKey];
  const itemStatus = state.jobItems[unitKey];
  if (generated) return composed ? '<div class="done-tag">已合成文案</div>' : '<div class="done-tag">已生成</div>';
  if (itemStatus === 'running') return '<div class="status"><div class="spinner"></div>生成中…</div>';
  if (itemStatus === 'queued') return '<div class="status"><span class="queue-num">排队中</span></div>';
  if (itemStatus === 'failed') return '<div class="status"><span style="color:var(--danger);font-size:16px">✕</span><span style="font-weight:600;color:var(--danger-dark)">生成失败</span></div>';
  if (itemStatus === 'skipped') return '<div class="status"><span class="queue-num">本轮跳过</span></div>';
  return '<div class="done-tag">已规划</div>';
}

function isProductionMode() {
  return Boolean(state.catalog?.runtime?.production);
}

function textModelConfigured() {
  const config = state.modelConfig;
  return !config || (config.text.provider !== 'none' && Boolean(config.text.hasKey));
}

function imageModelConfigured() {
  const config = state.modelConfig;
  return !config || (config.image.provider !== 'none' && Boolean(config.image.hasKey));
}

/** 文本与生图都可用才算配置完整；任一为「不使用」都持续提示。 */
function modelConfigUsable() {
  return textModelConfigured() && imageModelConfigured();
}

function ensureTextModelReady() {
  if (textModelConfigured()) return true;
  showToast('请先在「系统设置 → 模型与密钥」配置或导入文本模型后再使用', true);
  return false;
}

function ensureImageModelReady() {
  if (imageModelConfigured()) return true;
  showToast('请先在「系统设置 → 模型与密钥」配置或导入生图模型后再使用', true);
  return false;
}

function modelConfigGateHtml() {
  if (!state.modelConfig || modelConfigUsable()) return '';
  const disabled = [];
  if (state.modelConfig.text.provider === 'none') disabled.push('文本模型');
  if (state.modelConfig.image.provider === 'none') disabled.push('图片模型');
  const detail = disabled.length ? `当前${disabled.join('、')}为「不使用」。` : '模型与密钥尚未配置完整。';
  return `<div class="notice model-gate"><span class="req" aria-hidden="true">!</span><span><b>请先配置或导入模型与密钥。</b>${detail}识图、卖点、视觉策略、提示词和生图都需要模型；请到「系统设置 → 模型与密钥」配置，或从「备份与迁移」导入后再使用。</span><span class="action-group"><button class="btn btn-sm btn-primary" data-action="settings">去配置模型</button></span></div>`;
}

function promptLimit(kind) {
  const mode = kind === 'main' ? appSettings.mainScope : appSettings.detailScope;
  if (mode === 'all') return Number.POSITIVE_INFINITY;
  return kind === 'main' ? appSettings.maxMain : appSettings.maxDetail;
}

/** 生图范围变化后，提示词勾选需要按新范围重新预选。 */
function resetPromptSelectionAfterScopeChange() {
  if (state.jobActive) return;
  state.promptSelection = {};
  state.generationScope = null;
}

/** 服务端 limits：全量用一个足够大的上限表示“不限张数”。 */
function generationLimits() {
  return {
    maxMain: appSettings.mainScope === 'all' ? ALL_UNITS_LIMIT : appSettings.maxMain,
    maxDetail: appSettings.detailScope === 'all' ? ALL_UNITS_LIMIT : appSettings.maxDetail,
  };
}

function allPlanUnits() {
  const plan = state.planResult?.plan;
  if (!plan) return [];
  return [
    ...plan.main.order.map((unit) => ({ ...unit, kind: 'main' })),
    ...plan.detail.order.map((unit) => ({ ...unit, kind: 'detail' })),
  ];
}

function ensureUnitParticipation(plan, { preserve = true } = {}) {
  const units = [
    ...plan.main.order.map((unit) => ({ ...unit, kind: 'main' })),
    ...plan.detail.order.map((unit) => ({ ...unit, kind: 'detail' })),
  ];
  const next = {};
  for (const unit of units) {
    next[unit.key] = preserve ? state.unitParticipation[unit.key] !== false : true;
  }
  state.unitParticipation = next;
}

function isUnitParticipating(unitKey) {
  return state.unitParticipation[unitKey] !== false;
}

function participatingUnitKeys() {
  return allPlanUnits()
    .filter((unit) => isUnitParticipating(unit.key))
    .map((unit) => unit.key);
}

function participatingCount(kind) {
  return allPlanUnits().filter((unit) => unit.kind === kind && isUnitParticipating(unit.key)).length;
}

function compiledMatchesParticipation() {
  const compiled = state.planResult?.compiled?.prompts?.map((prompt) => prompt.unitKey).sort() ?? [];
  const participants = participatingUnitKeys().sort();
  return compiled.length > 0 && compiled.length === participants.length && compiled.every((key, index) => key === participants[index]);
}

/**
 * 参与生成但还没有编译出提示词的图位。
 *
 * 提示词流式生成时，某个图位连续失败会让整条流以 error 结束，此时前面的图位已经编译好。
 * 这类「部分失败」必须显性化：否则界面只看得到已完成的图位，用户以为流程正常，
 * 生成图片时又会静默少生成几张。这里统一算出缺口，供提示条与生成前校验使用。
 */
function missingPromptUnits() {
  const compiledKeys = new Set((state.planResult?.compiled?.prompts ?? []).map((prompt) => prompt.unitKey));
  return allPlanUnits().filter((unit) => isUnitParticipating(unit.key) && !compiledKeys.has(unit.key));
}

function promptCoverageIssue() {
  const missing = missingPromptUnits();
  if (!missing.length) return '';
  const labels = missing
    .slice(0, 6)
    .map((unit) => `${unit.kind === 'main' ? '主图' : '详情'}「${unit.name}」`)
    .join('、');
  const rest = missing.length > 6 ? ` 等 ${missing.length} 个图位` : '';
  return `有 ${missing.length} 个参与生成的图位还没有提示词：${labels}${rest}`;
}

/** 结果页按已编译的提示词判断文案模式，避免和图位页草稿状态混淆。 */
function textBakedInResult() {
  return (state.planResult?.compiled?.prompts ?? []).some((prompt) => prompt.textMode === 'baked');
}

function markPromptsStale() {
  if (state.planResult?.compiled) state.compiledStale = true;
}

function initPromptSelection(result) {
  const selection = {};
  const counts = { main: 0, detail: 0 };
  for (const prompt of result?.compiled?.prompts ?? []) {
    counts[prompt.kind] += 1;
    selection[prompt.unitKey] = counts[prompt.kind] <= promptLimit(prompt.kind);
  }
  return selection;
}

function ensurePromptSelection() {
  if (!state.planResult) return;
  if (!Object.keys(state.promptSelection).length) {
    state.promptSelection = initPromptSelection(state.planResult);
  }
}

function selectedPromptKeys() {
  const prompts = state.planResult?.compiled?.prompts ?? [];
  return prompts.map((prompt) => prompt.unitKey).filter((key) => state.promptSelection[key]);
}

function selectedPromptCount(kind) {
  const prompts = state.planResult?.compiled?.prompts ?? [];
  return prompts.filter((prompt) => prompt.kind === kind && state.promptSelection[prompt.unitKey]).length;
}

function togglePromptSelection(unitKey) {
  if (state.busy || state.pendingAction) return;
  ensurePromptSelection();
  const prompt = state.planResult?.compiled?.prompts.find((item) => item.unitKey === unitKey);
  if (!prompt) return;
  const next = !state.promptSelection[unitKey];
  if (next) {
    const limit = promptLimit(prompt.kind);
    if (selectedPromptCount(prompt.kind) >= limit) {
      showToast(`开发环境最多生成${prompt.kind === 'main' ? '主图' : '详情'} ${limit} 张`, true);
      render();
      return;
    }
  }
  state.promptSelection[unitKey] = next;
  render();
}

/** 03 页用清单展示提示词，点击行打开完整提示词弹窗。 */
function movePrompt(unitKey, direction) {
  if (state.busy || state.pendingAction) return;
  const result = state.planResult;
  if (!result?.plan) return;
  const section = state.tab === 'main' ? result.plan.main : result.plan.detail;
  const index = section.order.findIndex((unit) => unit.key === unitKey);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= section.order.length) return;
  [section.order[index], section.order[next]] = [section.order[next], section.order[index]];
  section.order.forEach((unit, position) => {
    unit.order = position + 1;
  });
  const positions = new Map(
    [...result.plan.main.order, ...result.plan.detail.order].map((unit, position) => [unit.key, position]),
  );
  result.compiled.prompts.sort(
    (a, b) => (positions.get(a.unitKey) ?? 999) - (positions.get(b.unitKey) ?? 999),
  );
  result.compiled.copies.sort(
    (a, b) => (positions.get(a.unitKey) ?? 999) - (positions.get(b.unitKey) ?? 999),
  );
  render();
}

function promptRow(unit, kind) {
  const { prompt } = findCompiled(unit.key);
  const promptText = (prompt?.prompt ?? '尚未编译提示词').replace(/\s*\n+\s*/g, ' ').trim();
  const title = `${kind === 'main' ? '主图' : '详情'} ${unit.order}`;
  const selected = Boolean(state.promptSelection[unit.key]);
  return `<article class="prompt-row ${selected ? '' : 'is-excluded'}" data-open-prompt="${kind}" data-unit="${esc(unit.key)}" tabindex="0" role="button" aria-label="查看${esc(title)}完整提示词">
    <input class="candidate-check" type="checkbox" data-prompt-select="${esc(unit.key)}" ${selected ? 'checked' : ''} aria-label="生成${esc(title)}">
    <div class="pr-index">
      <span class="pr-no">${String(unit.order).padStart(2, '0')}</span>
      <span class="pr-kind ${kind === 'main' ? 'is-main' : 'is-detail'}">${title}</span>
    </div>
    <div class="pr-body">
      <div class="pr-head"><span class="pr-name">${esc(unit.name)}</span><span class="pr-role">${esc(unit.role)}${kind === 'detail' && unit.tier ? ` · ${esc(unit.tier)}` : ''}</span></div>
      <p class="pr-prompt">${esc(promptText)}</p>
      <div class="pr-meta">
        <span class="pr-pill">${esc(unit.ratio)}</span>
        <span class="pr-pill">${prompt?.source === 'rule' ? '规则草稿' : 'AI 生成'}</span>
        ${prompt?.textMode === 'baked' ? '<span class="pr-pill">文案入图</span>' : ''}
        <span class="pr-pill">${esc(copyBudgetTags(unit.copyBudget))}</span>
      </div>
    </div>
    <div class="pr-side">
      <span class="move-row prompt-move"><button data-action="move-prompt-up" data-id="${esc(unit.key)}" title="上移">↑</button><button data-action="move-prompt-down" data-id="${esc(unit.key)}" title="下移">↓</button></span>
      <button class="btn btn-sm" data-action="rewrite-prompt" data-key="${esc(unit.key)}">单张重写</button>
      ${statusTagFor(unit.key)}
      <span class="pr-open">查看提示词 →</span>
    </div>
  </article>`;
}

// 当前默认图片模型 gpt-image-2（65535.space）约 $0.038/张；人民币金额按当日汇率折算。
const IMAGE_UNIT_COST_USD = 0.038;
let usdCnyRate = 6.67;

function estimatePlanCost(total) {
  const unitCny = IMAGE_UNIT_COST_USD * usdCnyRate;
  return { total, unitCny, cny: total * unitCny };
}

async function loadExchangeRate() {
  try {
    const data = await api('/api/exchange-rate');
    const rate = Number(data?.rate);
    if (Number.isFinite(rate) && rate > 0) {
      usdCnyRate = rate;
      if (state.planResult) render();
    }
  } catch {
    // 汇率接口不可用时沿用默认值，不阻塞主流程
  }
}

/** 04 页展示成图结果与单张操作。 */
function resultCell(unit, kind) {
  const generated = state.generated[unit.key];
  const composed = state.composed[unit.key];
  const title = `${kind === 'main' ? '主图' : '详情'} ${unit.order}`;
  const isPackshot = unit.role === 'packshot';
  const hasImage = Boolean(generated);
  const previewAttrs = hasImage
    ? ` data-preview-result="${kind}" data-unit="${esc(unit.key)}" role="button" tabindex="0" aria-label="预览${esc(unit.name)}"`
    : '';
  return `<div class="cell result-cell ${isPackshot ? 'is-packshot' : ''}">
    <div class="cell-img"${previewAttrs}>
      ${hasImage
        ? `<img class="gen" src="${esc(composed ?? generated)}" alt="${esc(unit.name)}">`
        : `<div class="ph"><span class="glyph">${glyph(unit.role)}</span>${esc(unit.name)}</div>`}
      <div class="badge ${kind === 'main' ? 'cat-main' : 'cat-det'}">${title}</div>
      ${hasImage && !isPackshot ? `<button class="detail-btn" data-action="open-detail" data-kind="${kind}" data-key="${esc(unit.key)}" title="查看详情" aria-label="查看详情">⋯</button>` : ''}
      ${hasImage && !isPackshot && !textBakedInResult() ? `<button class="compose-btn" data-action="compose-image" data-key="${esc(unit.key)}" data-kind="${kind}" title="编辑文案层：文字/字体/表格/遮罩">T</button>` : ''}
      ${statusTagFor(unit.key)}
    </div>
    <div class="cell-foot">
      <span class="nm">${esc(unit.name)}</span>
      ${isPackshot && hasImage ? `<span class="cell-inline-actions">
        <button type="button" data-action="regenerate-image" data-kind="${kind}" data-key="${esc(unit.key)}">重新生成</button>
        <button type="button" data-action="open-detail" data-kind="${kind}" data-key="${esc(unit.key)}">详情</button>
        <button type="button" data-action="download-image" data-key="${esc(unit.key)}">下载</button>
      </span>` : ''}
    </div>
  </div>`;
}

function renderMarketing(marketing) {
  const busy = state.busy || state.jobActive || Boolean(state.pendingAction);
  const regenerating = state.pendingAction === 'regenerate-marketing';
  const flags = marketing.compliance?.flags ?? [];
  const bullets = Array.isArray(marketing.bullets) ? marketing.bullets : [];
  const keywords = Array.isArray(marketing.keywords) ? marketing.keywords : [];
  const line = (label, content, className = '') =>
    `<p class="mkt-line${className ? ` ${className}` : ''}"><b>${label}：</b><span>${content}</span></p>`;
  const bulletText = bullets.length ? bullets.map((item) => esc(item)).join('；') : '—';
  const keywordText = keywords.length ? keywords.map((item) => esc(item)).join('、') : '—';
  const flagText = flags.length ? flags.map((item) => esc(item)).join('；') : '未触发禁用词改写';
  return `<div class="mkt-panel mkt-card">
    <div class="bg-head mkt-head">
      <span class="bg-tag" style="background:var(--blue)">营销文案</span>
      <span class="bg-meta">按类别整理 · 与图内文字分离</span>
      <span class="bg-actions">
        <button class="btn btn-sm" data-action="regenerate-marketing" ${busy ? 'disabled' : ''}>${regenerating ? '生成中…' : '重新生成文案'}</button>
        <button class="btn btn-sm" data-action="copy-marketing">复制文案包</button>
      </span>
    </div>
    <div class="mkt-lines">
      ${line('商品标题', esc(marketing.title || '—'))}
      ${line('介绍', esc(marketing.shortDescription || '—'))}
      ${line('核心卖点', bulletText)}
      ${line('价格 / 促销', marketing.promo ? esc(marketing.promo) : '未提供价格')}
      ${line('详情引导', esc(marketing.detailIntro || '—'))}
      ${line('关键词', keywordText)}
      ${line('语气', esc(marketing.tone || '—'))}
      ${line('合规改写', flagText, flags.length ? 'is-warn' : '')}
    </div>
  </div>`;
}

function strategyField(label, field, value, multiline = false, hint = '', autoGrow = false) {
  return `<div class="field"><label><span>${esc(label)}<i class="req" aria-hidden="true">*</i></span></label>${
    multiline
      ? `<textarea class="inp" data-strategy-field="${esc(field)}" rows="${multiline === true ? 3 : multiline}"${autoGrow ? ' data-autogrow' : ''}>${esc(value)}</textarea>`
      : `<input class="inp" data-strategy-field="${esc(field)}" value="${esc(value)}">`
  }${hint ? `<span class="field-hint">${esc(hint)}</span>` : ''}</div>`;
}

/** 多行输入按内容撑高，默认就能看到完整内容。 */
function autoGrowTextareas(root = document) {
  for (const area of root.querySelectorAll('textarea[data-autogrow]')) {
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + 2}px`;
  }
}

const PALETTE_ROLE_CN = {
  primary: '主色',
  secondary: '辅色',
  accent: '点缀色',
  neutral: '中性色',
};

function safeHex(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value ?? '').trim()) ? String(value).trim() : '#d1d5db';
}

function paletteChips(palette) {
  return palette
    .map((item) => `<span class="palette-chip"><i style="background:${safeHex(item.hex)}"></i>${esc(item.name)} ${esc(item.hex)} · ${PALETTE_ROLE_CN[item.role] ?? esc(item.role)}</span>`)
    .join('');
}

function syncStrategyColorPreview() {
  const background = document.querySelector('[data-strategy-field="backgroundHex"]')?.value?.trim();
  const swatch = document.querySelector('[data-color-preview="background"]');
  if (swatch && background) swatch.style.background = safeHex(background);
}

const STRATEGY_TAG_SUGGESTIONS = {
  materials: ['陶瓷', '玻璃', '金属', '木质', '织物', '皮革', '塑料', '纸质', '石材', '硅胶'],
  composition: ['主体居中', '留白呼吸', '三分构图', '对角线构图', '近景特写', '平视构图', '45° 中景', '俯拍'],
  avoid: ['文字', '水印', 'logo', '多余手指', '结构错位', '低清晰度', '过曝', '强反光', '杂乱背景', '廉价感'],
};

const STRATEGY_TAG_LIMITS = { materials: 6, composition: 6, avoid: 16 };

const STRATEGY_TAG_PLACEHOLDER = {
  materials: '输入材质，回车添加',
  composition: '输入构图原则，回车添加',
  avoid: '输入禁忌词，回车添加',
};

function tagChipsHtml(values) {
  return values
    .map(
      (value) =>
        `<span class="tag-chip" data-tag-chip="${esc(value)}">${esc(value)}<button type="button" data-tag-remove="${esc(value)}" aria-label="移除 ${esc(value)}">×</button></span>`,
    )
    .join('');
}

function strategyTagField(label, field, values, hint = '') {
  const current = [...new Set((values ?? []).map((item) => String(item).trim()).filter(Boolean))];
  const suggestions = [...new Set([...(STRATEGY_TAG_SUGGESTIONS[field] ?? []), ...current])];
  const placeholder = STRATEGY_TAG_PLACEHOLDER[field] ?? '输入后回车添加';
  return `<div class="field strategy-tag-field" data-tag-field="${esc(field)}">
    <label><span>${esc(label)}<i class="req" aria-hidden="true">*</i></span></label>
    <div class="tag-select" data-tag-editor>
      <div class="tag-select-control" data-tag-control>
        <div class="tag-chips" data-tag-chips>${tagChipsHtml(current)}</div>
        <input class="tag-input" data-tag-input placeholder="${esc(placeholder)}" aria-label="新增${esc(label)}" autocomplete="off">
        <button class="tag-caret" type="button" data-action="toggle-tag-menu" aria-label="展开候选项" tabindex="-1">▾</button>
      </div>
      <div class="tag-menu" data-tag-menu hidden>
        <p class="tag-menu-label">候选</p>
        <div class="tag-options">
          ${suggestions
            .map((item) => {
              const selected = current.includes(item);
              return `<button type="button" class="tag-option${selected ? ' is-selected' : ''}" role="option" aria-selected="${selected}" data-tag-add="${esc(item)}"><i class="tag-option-check">✓</i><span>${esc(item)}</span></button>`;
            })
            .join('')}
        </div>
        <p class="tag-menu-empty" data-tag-empty hidden>没有匹配项，回车可新增</p>
      </div>
      <input type="hidden" data-tag-value data-strategy-field="${esc(field)}" value="${esc(current.join('\n'))}">
    </div>
    ${hint ? `<span class="field-hint">${esc(hint)}</span>` : ''}
  </div>`;
}

function applyStrategyTagValues(field, values) {
  if (!state.strategyDraft) return;
  if (field === 'materials') state.strategyDraft.materials = values;
  else if (field === 'composition') state.strategyDraft.composition = values;
  else if (field === 'avoid') state.strategyDraft.avoid = values;
  markPromptsStale();
}

function currentTagValues(editor) {
  return [...editor.querySelectorAll('[data-tag-chip]')].map((chip) => chip.dataset.tagChip).filter(Boolean);
}

function syncStrategyTags(editor) {
  const values = currentTagValues(editor);
  const hidden = editor.querySelector('[data-tag-value]');
  if (hidden) hidden.value = values.join('\n');
  const field = editor.closest('[data-tag-field]')?.dataset.tagField;
  if (field) applyStrategyTagValues(field, values);
  const limit = STRATEGY_TAG_LIMITS[field] ?? 16;
  for (const option of editor.querySelectorAll('[data-tag-add]')) {
    const selected = values.includes(option.dataset.tagAdd);
    option.classList.toggle('is-selected', selected);
    option.setAttribute('aria-selected', String(selected));
    option.disabled = !selected && values.length >= limit;
  }
  const input = editor.querySelector('[data-tag-input]');
  if (input) input.placeholder = values.length ? '' : STRATEGY_TAG_PLACEHOLDER[field] ?? '输入后回车添加';
}

function filterTagOptions(editor, keyword) {
  const query = String(keyword ?? '').trim().toLowerCase();
  let visible = 0;
  for (const option of editor.querySelectorAll('[data-tag-add]')) {
    const match = !query || String(option.dataset.tagAdd).toLowerCase().includes(query);
    option.hidden = !match;
    if (match) visible += 1;
  }
  const empty = editor.querySelector('[data-tag-empty]');
  if (empty) empty.hidden = visible > 0;
}

function openTagMenu(editor) {
  const menu = editor.querySelector('[data-tag-menu]');
  if (!menu) return;
  menu.removeAttribute('hidden');
  editor.querySelector('.tag-select')?.classList.add('is-open');
}

function closeTagMenu(editor) {
  const menu = editor.querySelector('[data-tag-menu]');
  if (!menu) return;
  menu.setAttribute('hidden', '');
  editor.querySelector('.tag-select')?.classList.remove('is-open');
}

function closeOtherTagMenus(except) {
  for (const editor of document.querySelectorAll('[data-tag-editor]')) {
    if (editor !== except) closeTagMenu(editor);
  }
}

function addStrategyTag(editor, value) {
  const text = String(value ?? '').trim();
  const input = editor.querySelector('[data-tag-input]');
  if (!text) {
    if (input) input.value = '';
    return;
  }
  const field = editor.closest('[data-tag-field]')?.dataset.tagField;
  const values = currentTagValues(editor);
  if (values.includes(text)) {
    if (input) input.value = '';
    filterTagOptions(editor, '');
    syncStrategyTags(editor);
    return;
  }
  const limit = STRATEGY_TAG_LIMITS[field] ?? 16;
  if (values.length >= limit) {
    showToast(`最多保留 ${limit} 项`, true);
    return;
  }
  if (input) input.value = '';
  filterTagOptions(editor, '');
  editor.querySelector('[data-tag-chips]').insertAdjacentHTML('beforeend', tagChipsHtml([text]));
  syncStrategyTags(editor);
}

function removeStrategyTag(editor, value) {
  const chip = [...editor.querySelectorAll('[data-tag-chip]')].find((item) => item.dataset.tagChip === value);
  chip?.remove();
  syncStrategyTags(editor);
}

function toggleStrategyTag(editor, value) {
  if (currentTagValues(editor).includes(value)) removeStrategyTag(editor, value);
  else addStrategyTag(editor, value);
  editor.querySelector('[data-tag-input]')?.focus();
}

function themePaletteField(palette) {
  return `<div class="field">
    <label><span>主题配色<i class="req" aria-hidden="true">*</i></span><span class="field-inline-note">点击可修改</span></label>
    <button type="button" class="theme-palette" data-action="edit-palette" title="编辑主题配色">
      <span class="palette-preview">${paletteChips(palette)}</span>
      <span class="palette-edit">编辑</span>
    </button>
    <span class="field-hint">所有图位共用这一套颜色，背景色可单独设置。</span>
  </div>`;
}

function defaultPalette() {
  const source = state.planResult?.strategy?.palette ?? state.strategyDraft?.palette ?? [];
  return JSON.parse(JSON.stringify(source));
}

function paletteEditRow(item, index) {
  const hex = safeHex(item.hex);
  return `<div class="palette-edit-row" data-palette-row>
    <span class="palette-dot" data-palette-dot style="background:${hex}"></span>
    <input class="inp palette-name" data-palette-name value="${esc(item.name)}" placeholder="颜色名称" aria-label="第 ${index + 1} 个颜色名称">
    <input class="inp palette-hex" data-palette-hex value="${esc(item.hex)}" maxlength="7" placeholder="#RRGGBB" aria-label="第 ${index + 1} 个颜色值">
    <input class="palette-color" type="color" data-palette-color value="${hex}" aria-label="选择第 ${index + 1} 个颜色">
    <select class="inp palette-role" data-palette-role aria-label="第 ${index + 1} 个颜色角色">
      ${Object.entries(PALETTE_ROLE_CN)
        .map(([key, label]) => `<option value="${key}" ${item.role === key ? 'selected' : ''}>${label}</option>`)
        .join('')}
    </select>
    <button type="button" class="palette-remove" data-action="remove-palette-row" title="删除这个颜色">×</button>
  </div>`;
}

function renderPaletteEditor(palette) {
  paletteBody.innerHTML = `
    <p class="palette-editor-hint">主题配色决定整套图的色彩关系。背景色、主色、辅色、点缀色和中性色都可以改，保留 3–6 个颜色。</p>
    <div class="palette-editor">${palette.map((item, index) => paletteEditRow(item, index)).join('')}</div>`;
}

function openPaletteModal() {
  if (!state.strategyDraft) return;
  renderPaletteEditor(state.strategyDraft.palette);
  paletteOverlay.classList.add('show');
}

function closePaletteModal() {
  paletteOverlay.classList.remove('show');
}

function readPaletteRows() {
  return [...paletteBody.querySelectorAll('[data-palette-row]')].map((row) => ({
    name: row.querySelector('[data-palette-name]')?.value?.trim() || '颜色',
    hex: row.querySelector('[data-palette-hex]')?.value?.trim() || '',
    role: row.querySelector('[data-palette-role]')?.value || 'neutral',
  }));
}

function savePaletteModal() {
  if (!state.strategyDraft) return;
  const palette = readPaletteRows();
  if (palette.length < 3 || palette.length > 6) {
    showToast('主题配色请保留 3–6 个颜色', true);
    return;
  }
  const invalid = palette.find((item) => !/^#[0-9a-f]{6}$/i.test(item.hex));
  if (invalid) {
    showToast(`颜色值不合法：${invalid.hex || '空'}，请用 #RRGGBB`, true);
    return;
  }
  state.strategyDraft.palette = palette;
  markPromptsStale();
  closePaletteModal();
  render();
  showToast('主题配色已更新');
}

function resetPaletteModal() {
  renderPaletteEditor(defaultPalette());
  showToast('已恢复 AI 默认方案，点「保存配色」后生效');
}

function renderStrategyEditor(result) {
  const plan = result.plan;
  const strategy = state.strategyDraft ?? result.strategy;
  return `
    <p class="step-eyebrow">03 / 视觉风格确认</p>
    <h1 class="step-title">确认视觉风格</h1>
    <p class="step-lede">AI 根据商品描述、卖点、品类和平台给出了视觉方案。不满意可以点「重新生成」按钮换一版，策略确认后将进入图位确认。</p>
    <div class="stage-toolbar">
      <button class="btn btn-sm btn-ghost" data-action="to-selling">← 返回卖点</button>
      <div class="action-group">
        <button class="btn btn-sm btn-primary" data-action="regenerate-strategy" ${state.busy ? 'disabled' : ''}>重新生成</button>
      </div>
    </div>
    ${result.issues?.length ? `<div class="notice"><span>!</span><span>计划校验提示：${result.issues.map(esc).join('；')}</span></div>` : ''}
    ${state.strategyError ? `<div class="notice"><span>!</span><span>${esc(state.strategyError)}</span><span class="action-group"><button class="btn btn-sm" data-action="generate-strategy" ${state.busy ? 'disabled' : ''}>重新生成</button></span></div>` : ''}
    ${strategy.source === 'rule' || state.ruleDraft ? `<div class="notice"><span>!</span><span>当前是规则草稿，AI 未参与；只用于临时占位，建议重新生成。</span></div>` : ''}
    <div class="bg">
      <div class="bg-head">
        <span class="bg-tag">${strategy.source === 'rule' ? '规则草稿' : 'AI 生成'}</span>
        <span class="bg-name">${esc(strategy.theme)}</span>
        <span class="bg-meta">主图 ${plan.main.screenCount} 个 · 详情 ${plan.detail.screenCount} 屏 · 所有图位共享同一套背景、光线与主题配色 · <i class="req" aria-hidden="true">*</i> 为必填</span>
      </div>
      <div class="strategy-summary">
        ${strategyField('视觉主题', 'theme', strategy.theme)}
        ${strategyField('为什么这样定', 'rationale', strategy.rationale, 2, '', true)}
        <div class="strategy-grid strategy-grid-3">
          ${strategyField('氛围词', 'mood', strategy.mood.join('、'), false, '2–4 个，用顿号分隔')}
          <div class="field">
            <label><span>背景色<i class="req" aria-hidden="true">*</i></span></label>
            <div class="color-input-row">
              <input class="inp" data-strategy-field="backgroundHex" value="${esc(strategy.background.hex)}">
              <span class="color-swatch" data-color-preview="background" style="background:${safeHex(strategy.background.hex)}" title="${esc(strategy.background.hex)}"></span>
            </div>
          </div>
          ${strategyField('背景材质', 'backgroundDescription', strategy.background.description, 2, '', true)}
        </div>
        ${themePaletteField(strategy.palette)}
        <div class="strategy-grid strategy-grid-3">
          ${strategyField('光线', 'light', strategy.light, 2, '', true)}
          ${strategyField('纹理/质感', 'texture', strategy.texture, 2, '', true)}
          ${strategyTagField('材质', 'materials', strategy.materials, '回车新增；点右侧箭头展开候选')}
        </div>
        <div class="strategy-grid strategy-grid-2">
          ${strategyTagField('构图原则', 'composition', strategy.composition, '回车新增；点右侧箭头展开候选')}
          ${strategyTagField('提示词负面清单', 'avoid', strategy.avoid, '这些词会进入负向提示词，不会出现在画面里')}
        </div>
        ${strategyField('全图统一约束', 'consistencyRules', strategy.consistencyRules.join('\n'), 3, '所有图位都必须遵守的约束，一行一条', true)}
      </div>
    </div>

    <div class="step-actions">
      <button class="btn btn-ghost" data-action="to-selling">← 返回卖点</button>
      <div class="action-group">
        <button class="btn btn-primary" data-action="to-plan" ${state.busy ? 'disabled' : ''}>下一步：图位确认 →</button>
      </div>
    </div>`;
}

const UNIT_FIELD_META = {
  packshot: { selling: false, focusLabel: '抠图主体与构图', proofLabel: '抠图规范', rationaleLabel: '为什么用这张做白底图' },
  angle45: { selling: false, focusLabel: '展示重点', proofLabel: '角度与结构要求' },
  detail: { selling: false, focusLabel: '细节重点', proofLabel: '可验证细节' },
  scene: { selling: false, focusLabel: '使用场景', proofLabel: '场景依据' },
  scenarios: { selling: false, focusLabel: '使用场景', proofLabel: '场景依据' },
  specs: { selling: false, focusLabel: '规格重点', proofLabel: '规格依据' },
  parameters: { selling: false, focusLabel: '参数重点', proofLabel: '参数依据' },
  structure: { selling: false, focusLabel: '结构/工艺重点', proofLabel: '工艺依据' },
  compare: { selling: false, focusLabel: '对比维度', proofLabel: '对比依据' },
  steps: { selling: false, focusLabel: '步骤说明', proofLabel: '操作依据' },
  model: { selling: false, focusLabel: '使用状态', proofLabel: '使用依据' },
  package: { selling: false, focusLabel: '包装重点', proofLabel: '包装信息' },
  delivery: { selling: false, focusLabel: '交付信息', proofLabel: '交付说明' },
  service: { selling: false, focusLabel: '服务内容', proofLabel: '服务说明' },
  trust: { selling: false, focusLabel: '信任依据', proofLabel: '依据来源' },
  brand: { selling: false, focusLabel: '品牌/产地信息', proofLabel: '信息依据' },
  care: { selling: false, focusLabel: '保养方式', proofLabel: '保养依据' },
  faq: { selling: false, focusLabel: '常见问题', proofLabel: '回答依据' },
  guidance: { selling: false, focusLabel: '适用建议', proofLabel: '判断依据' },
  accessories: { selling: false, focusLabel: '配件/搭配重点', proofLabel: '搭配依据' },
  hero: { selling: true, focusLabel: '首屏重点', proofLabel: '购买理由' },
};

function unitFieldMeta(unit) {
  const meta = UNIT_FIELD_META[unit.role] ?? {};
  return {
    selling: meta.selling ?? true,
    sellingLabel: meta.sellingLabel ?? '讲哪个卖点',
    focusLabel: meta.focusLabel ?? '具体讲什么',
    proofLabel: meta.proofLabel ?? '怎么证明',
    rationaleLabel: meta.rationaleLabel ?? '为什么这样拍',
  };
}

/**
 * 「是否输出高清图片」只在「生图分辨率」选「自动」时生效：
 * 固定档位下不显示开关，也不把高清参数带给生图任务。
 */
function isAutoImageResolution() {
  return !state.modelConfig?.image?.resolution;
}

function hdImagesEnabled() {
  return Boolean(state.hdImages) && isAutoImageResolution();
}

function renderUnitPlanStep(result) {
  const plan = result.plan;
  const strategy = state.strategyDraft ?? result.strategy;
  const points = selectedPoints();
  const hdAvailable = isAutoImageResolution();
  if (!hdAvailable) state.hdImages = false;
  ensureUnitParticipation(plan, { preserve: true });
  const allUnits = allPlanUnits();
  const kind = state.tab === 'detail' ? 'detail' : 'main';
  const units = kind === 'main' ? plan.main.order : plan.detail.order;
  const participatingAll = allUnits.filter((unit) => isUnitParticipating(unit.key)).length;
  const participatingKind = units.filter((unit) => isUnitParticipating(unit.key)).length;
  const kindLabel = kind === 'main' ? '主图' : '详情';
  const scopeText = (limit, unit) => (Number.isFinite(limit) ? `前 ${limit} ${unit}` : '全量');
  const scopeKeys = new Set();
  for (const scopeKind of ['main', 'detail']) {
    const scopeUnits = scopeKind === 'main' ? plan.main.order : plan.detail.order;
    const limit = promptLimit(scopeKind);
    let count = 0;
    for (const unit of scopeUnits) {
      if (!isUnitParticipating(unit.key)) continue;
      if (count >= limit) break;
      scopeKeys.add(unit.key);
      count += 1;
    }
  }
  return `
    <p class="step-eyebrow">04 / 图位确认</p>
    <h1 class="step-title">确认图位</h1>
    <p class="step-lede">图位确认决定每张图讲什么、怎么呈现。主图与详情分开管理；所有图位默认参与提示词生成，需要排除时再点「批量管理」勾选。</p>
    ${state.strategyError ? `<div class="notice"><span class="req" aria-hidden="true">!</span><span>${esc(state.strategyError)}</span><span class="action-group"><button class="btn btn-sm" data-action="to-strategy">返回视觉风格重新生成</button></span></div>` : ''}
    <div class="stage-toolbar">
      <button class="btn btn-sm btn-ghost" data-action="to-strategy">← 返回视觉风格</button>
      <div class="action-group">
        <button class="btn btn-sm ${state.unitBatchMode ? 'is-active' : ''}" data-action="toggle-batch">${state.unitBatchMode ? '退出批量管理' : '批量管理'}</button>
        <button class="btn btn-sm btn-primary" data-action="to-prompts" ${state.busy || !participatingAll ? 'disabled' : ''}>下一步：生成提示词 →</button>
      </div>
    </div>
    <div class="notice"><span class="${participatingAll ? '' : 'req'}" aria-hidden="true">${participatingAll ? 'i' : '*'}</span><span>${participatingAll ? '' : '至少保留 1 个图位参与提示词生成。'}当前 ${participatingAll} / ${allUnits.length} 个图位参与提示词生成，其中本轮生图范围内 ${scopeKeys.size} 个；未参与的图位不会出现在下一页，也不会生成图内文案层。系统生图范围：主图${scopeText(promptLimit('main'), '张')}、详情${scopeText(promptLimit('detail'), '屏')}，下一步会按此范围预选。</span></div>
    <div class="text-mode-card ${state.textInImage ? 'is-on' : ''}">
      <label class="text-mode-label">
        <span class="switch"><input type="checkbox" data-field="textInImage" ${state.textInImage ? 'checked' : ''}><span class="switch-slider"></span></span>
        <span class="text-mode-text">
          <b>文案是否参与生图流程</b>
          <span>${state.textInImage
            ? '已开启：提示词会一并带上中文文案、价格与合规话术，由模型直接生成带字图片；本轮以最终成图为交付结果，文案层调整需在生成前完成。'
            : '已关闭：只出摄影底图，文字 / 表格 / 标签由确定性渲染层合成。'}</span>
        </span>
        <span class="text-mode-state">${state.textInImage ? '文案入图 · 开启' : '仅底图 · 关闭'}</span>
      </label>
      <p class="text-mode-hint">切换后会重新生成提示词；开启时白底图仍保持无字抠图，避免违反平台规则。</p>
    </div>
    ${hdAvailable ? `<div class="text-mode-card hd-mode-card ${state.hdImages ? 'is-on' : ''}">
      <label class="text-mode-label">
        <span class="switch"><input type="checkbox" data-field="hdImages" ${state.hdImages ? 'checked' : ''}><span class="switch-slider"></span></span>
        <span class="text-mode-text">
          <b>是否输出高清图片</b>
          <span>${state.hdImages
            ? '已开启：按「自动」档位的推荐尺寸 ×2 输出，最长边不超过 4096；生成耗时、体积和费用可能增加。'
            : '已关闭：按「自动」档位的推荐尺寸输出。'}</span>
        </span>
        <span class="text-mode-state">${state.hdImages ? '高清输出 · 开启' : '标准输出 · 关闭'}</span>
      </label>
    </div>` : ''}
    ${state.unitBatchMode ? `<div class="batch-bar">
      <span><b>批量管理</b> · 本页${kindLabel}已选 <b>${participatingKind} / ${units.length}</b> 个；勾选表示参与提示词生成</span>
      <span class="batch-actions">
        <button class="btn btn-sm" data-action="batch-all">全选本页</button>
        <button class="btn btn-sm" data-action="batch-none">全不选本页</button>
        <button class="btn btn-sm" data-action="batch-done">完成</button>
      </span>
    </div>` : ''}
    <div class="tab-switch">
      <button class="tab-btn ${kind === 'main' ? 'on' : ''}" data-action="tab-main">主图 · ${participatingCount('main')}/${plan.main.screenCount}</button>
      <button class="tab-btn ${kind === 'detail' ? 'on' : ''}" data-action="tab-detail">详情 · ${participatingCount('detail')}/${plan.detail.screenCount}</button>
    </div>
    <div class="bg">
      <div class="bg-head">
        <span class="bg-tag">图位确认</span>
        <span class="bg-name">${kindLabel} · 每张图讲什么、怎么呈现</span>
        <span class="bg-meta">${units.length} 个图位 · ${participatingKind} 个参与提示词生成 · 与视觉风格共用同一套视觉</span>
      </div>
      <div class="unit-plan-list">
        ${units.map((unit) => {
          const item = strategy.units.find((entry) => entry.unitKey === unit.key) ?? {
            unitKey: unit.key,
            role: unit.role,
            name: unit.name,
            sellingPoint: points[0]?.text ?? '',
            focus: unit.name,
            proof: '',
            rationale: '',
          };
          const options = points.length
            ? `${points
                .map(
                  (point) =>
                    `<option value="${esc(point.text)}" ${point.text === item.sellingPoint ? 'selected' : ''}>${esc(point.text)}</option>`,
                )
                .join('')}${
                points.some((point) => point.text === item.sellingPoint)
                  ? ''
                  : `<option value="${esc(item.sellingPoint)}" selected>${esc(item.sellingPoint)}</option>`
              }`
            : `<option value="${esc(item.sellingPoint)}">${esc(item.sellingPoint)}</option>`;
          const compiledPrompt = result.compiled?.prompts?.find((prompt) => prompt.unitKey === unit.key);
          const participating = isUnitParticipating(unit.key);
          const meta = unitFieldMeta(unit);
          return `<article class="unit-plan-card ${participating ? '' : 'is-excluded'}" data-strategy-unit="${esc(unit.key)}">
            <div class="unit-plan-head">
              <span class="unit-plan-no">${String(unit.order).padStart(2, '0')}</span>
              <div class="unit-plan-title">
                <b>${esc(unit.name)}</b>
                <span>${esc(unit.role)} · ${esc(unit.ratio)}</span>
              </div>
              <span class="unit-plan-kind ${kind === 'main' ? 'is-main' : 'is-detail'}">${kindLabel}</span>
              <span class="unit-participation-tag ${participating ? 'is-on' : 'is-off'}" title="${participating ? '默认参与提示词生成；需要排除时点「批量管理」' : '当前不参与提示词生成；点「批量管理」可改'}">${participating ? '参与提示词' : '不参与提示词'}</span>
              ${participating && !scopeKeys.has(unit.key) ? '<span class="unit-scope-tag is-out" title="超出系统生图范围，下一步默认不勾选">范围外</span>' : ''}
              ${state.unitBatchMode ? `<label class="unit-participate" title="勾选表示参与提示词生成">
                <input type="checkbox" data-unit-participate="${esc(unit.key)}" ${participating ? 'checked' : ''}>
                <span>参与生成</span>
              </label>` : ''}
            </div>
            <div class="unit-plan-grid">
              ${meta.selling
                ? `<label class="unit-plan-field unit-plan-wide"><span>${esc(meta.sellingLabel)}</span><select class="inp" data-unit-field="sellingPoint">${options}</select></label>`
                : `<input type="hidden" data-unit-field="sellingPoint" value="${esc(item.sellingPoint)}">`}
              <label class="unit-plan-field unit-plan-wide"><span>${esc(meta.focusLabel)}</span><textarea class="inp" rows="2" data-autogrow data-unit-field="focus">${esc(item.focus)}</textarea></label>
              <label class="unit-plan-field"><span>${esc(meta.proofLabel)}</span><textarea class="inp" rows="2" data-autogrow data-unit-field="proof">${esc(item.proof)}</textarea></label>
              <label class="unit-plan-field"><span>${esc(meta.rationaleLabel)}</span><textarea class="inp" rows="2" data-autogrow data-unit-field="rationale">${esc(item.rationale)}</textarea></label>
            </div>
            ${compiledPrompt
              ? `<details class="unit-plan-prompt"><summary>查看当前提示词</summary><pre>${esc(compiledPrompt.prompt)}</pre></details>`
              : '<p class="unit-plan-hint">生成提示词后可在这里查看该图位的完整提示词。</p>'}
          </article>`;
        }).join('')}
      </div>
    </div>
    <div class="step-actions">
      <button class="btn btn-ghost" data-action="to-strategy">← 返回视觉风格</button>
      <div class="action-group">
        <button class="btn btn-primary" data-action="to-prompts" ${state.busy || !participatingAll ? 'disabled' : ''}>下一步：生成提示词 →</button>
      </div>
    </div>`;
}

function renderPlanStep() {
  const result = state.planResult;
  if (!result) return '<div class="stage-loading">正在生成视觉策略…</div>';
  return renderPromptList(result);
}

function renderPromptList(result) {
  const plan = result.plan;
  const compiledPrompts = result.compiled?.prompts ?? [];
  const mainPrompts = compiledPrompts.filter((prompt) => prompt.kind === 'main');
  const detailPrompts = compiledPrompts.filter((prompt) => prompt.kind === 'detail');
  const mainCount = mainPrompts.length;
  const detailCount = detailPrompts.length;
  const kind = state.tab === 'detail' ? 'detail' : 'main';
  const prompts = kind === 'main' ? mainPrompts : detailPrompts;
  const unitByKey = new Map(allPlanUnits().map((unit) => [unit.key, unit]));
  const units = prompts.map((prompt) => unitByKey.get(prompt.unitKey)).filter(Boolean);
  ensurePromptSelection();
  const tabGenerated = units.filter((unit) => state.generated[unit.key]).length;
  const selectedMain = selectedPromptCount('main');
  const selectedDetail = selectedPromptCount('detail');
  const selectedTotal = selectedPromptKeys().length;
  const cost = estimatePlanCost(selectedTotal);
  const participating = participatingUnitKeys().length;
  const baked = textBakedInResult();
  const missing = missingPromptUnits();
  const promptProblem = [state.promptError, promptCoverageIssue()].filter(Boolean).join('；');
  const limitText = `生图范围：主图${appSettings.mainScope === 'all' ? '全量' : `前 ${appSettings.maxMain} 张`}、详情${appSettings.detailScope === 'all' ? '全量' : `前 ${appSettings.maxDetail} 屏`}（可在系统设置调整）`;
  return `
    <p class="step-eyebrow">05 / 提示词确认</p>
    <h1 class="step-title">确认每个图位的提示词</h1>
    <p class="step-lede">AI 按已确认的图位，为参与生成的每个图位写了画面内容；程序再把内容套进固定格式。${baked ? '本轮文案参与生图，提示词里已经写入中文文案、价格与合规话术。' : '这里看的是底图要画什么、用什么提示词，还不是最终成图。'}</p>
    ${promptProblem ? `<div class="notice is-error" role="alert" data-prompt-error><span class="req" aria-hidden="true">!</span><span><strong>提示词生成未完成：</strong>${esc(promptProblem)}。缺失的图位不会生成图片，请先补齐或重新生成提示词后再继续。</span><span class="action-group">${missing.length ? `<button class="btn btn-sm" data-action="retry-missing-prompts" ${state.busy || state.jobActive ? 'disabled' : ''}>补齐缺失提示词</button>` : ''}<button class="btn btn-sm" data-action="regenerate-prompts" ${state.busy || state.jobActive ? 'disabled' : ''}>全部重新生成</button></span></div>` : ''}
    ${state.compiledStale ? `<div class="notice"><span>!</span><span>视觉风格、图位参与范围或文案模式已修改，当前提示词可能已过期；请点右上角「重新生成提示词」。</span></div>` : ''}
    ${baked ? '<div class="notice"><span>i</span><span>文案已参与生图：本轮以最终成图为准，白底图仍保持无字抠图。</span></div>' : ''}
    ${result.strategy?.source === 'rule' || state.ruleDraft ? `<div class="notice"><span>!</span><span>当前是规则草稿（AI 未参与），只用于临时占位；建议返回视觉风格页重新生成。</span></div>` : ''}
    <div class="plan-strip">
      <div class="strip-cell"><span class="strip-value">${mainCount}</span><span class="strip-label">主图提示词</span></div>
      <div class="strip-cell"><span class="strip-value">${detailCount}</span><span class="strip-label">详情提示词</span></div>
      <div class="strip-cell" title="按已选 ${cost.total} 张、约 ¥${cost.unitCny.toFixed(2)}/张估算；实际以账单为准"><span class="strip-value">≈¥${cost.cny.toFixed(2)}</span><span class="strip-label">预计花费</span></div>
      <div class="strip-cell"><span class="strip-value strip-text">${esc(getPlatform()?.name ?? '—')}</span><span class="strip-label">适用平台</span></div>
    </div>
    ${result.issues?.length ? `<div class="notice"><span>!</span><span>计划校验提示：${result.issues.map(esc).join('；')}</span></div>` : ''}
    <div class="notice"><span class="req" aria-hidden="true">*</span><span>至少勾选 1 张提示词参与本轮生成。${limitText}。当前已选主图 ${selectedMain} 张、详情 ${selectedDetail} 张；未勾选的提示词不参与本轮生成。参与提示词生成的图位共 ${participating} 个。</span></div>
    <div class="tab-switch">
      <button class="tab-btn ${kind === 'main' ? 'on' : ''}" data-action="tab-main">主图 · ${selectedMain}/${mainCount}</button>
      <button class="tab-btn ${kind === 'detail' ? 'on' : ''}" data-action="tab-detail">详情 · ${selectedDetail}/${detailCount}</button>
    </div>
    <div class="bg">
      ${state.generationScope?.enabled ? `<div class="notice"><span>i</span><span>开发模式：本轮按勾选生成，主图${appSettings.mainScope === 'all' ? '全量' : `最多 ${state.generationScope.maxMain} 张`}、详情${appSettings.detailScope === 'all' ? '全量' : `最多 ${state.generationScope.maxDetail} 张`}。</span></div>` : ''}
      <div class="bg-head">
        <span class="bg-tag">套 A</span>
        <span class="bg-name">${esc(getCategory()?.name ?? '')} · ${esc(getPlatform()?.name ?? '')}</span>
        <span class="bg-meta">${kind === 'main' ? '主图' : '详情'} ${units.length} 张 · 已选 ${units.filter((unit) => state.promptSelection[unit.key]).length} · ${state.jobActive ? '生成中' : tabGenerated ? `已生成 ${tabGenerated} / ${units.length}` : '待生成'}</span>
        <span class="bg-actions"><button class="btn btn-sm" data-action="regenerate-prompts" ${state.busy || state.jobActive ? 'disabled' : ''}>${state.busy ? '生成中…' : '重新生成提示词'}</button></span>
      </div>
      ${units.length
        ? `<div class="prompt-list">${units.map((unit) => promptRow(unit, kind)).join('')}</div>`
        : '<p class="context-empty">这个子页没有参与提示词生成的图位；可以返回图位确认勾选，或重新生成提示词。</p>'}
    </div>
    <div class="step-actions">
      <div class="action-group" style="margin-left:0">
        <button class="btn btn-ghost" data-action="to-plan">← 返回图位确认</button>
        <button class="btn btn-ghost" data-action="edit-strategy">← 修改视觉风格</button>
      </div>
      <div class="action-group">
        <button class="btn btn-primary" data-action="generate-and-view" title="${missing.length ? `还有 ${missing.length} 个图位没有提示词，补齐后才能生成` : ''}" ${state.jobActive || !selectedTotal || state.compiledStale || missing.length ? 'disabled' : ''}>生成 →</button>
      </div>
    </div>`;
}

function renderResultsStep() {
  const result = state.planResult;
  if (!result) return '<div class="stage-loading">正在读取生成结果…</div>';
  const plan = result.plan;
  const kind = state.tab === 'main' ? 'main' : 'detail';
  const units = allPlanUnits().filter((unit) => unit.kind === kind && isUnitParticipating(unit.key));
  const generatedCount = Object.keys(state.generated).length;
  const tabGenerated = units.filter((unit) => state.generated[unit.key]).length;
  const baked = textBakedInResult();
  const exportable = generatedCount > 0;
  const missing = missingPromptUnits();
  return `
    <p class="step-eyebrow">06 / 生成结果</p>
    <h1 class="step-title">生成结果</h1>
    <p class="step-lede">${baked ? '本轮文案已随提示词进入画面，以最终成图为准。' : '底图与文案层分开，常规卡片右上角的 T 可继续调整文案层。'}营销文案按类别完整展示，不满意可单独重新生成。</p>
    ${missing.length ? `<div class="notice is-error" role="alert" data-prompt-error><span class="req" aria-hidden="true">!</span><span><strong>提示词不完整：</strong>${esc(promptCoverageIssue())}。缺失的图位不会生成图片，请返回提示词页补齐后再生成。</span><span class="action-group"><button class="btn btn-sm" data-action="to-prompts">返回提示词页</button></span></div>` : ''}
    <div class="quick-bar">
      <div class="quick-bar-text">
        <b>这一套已完成</b>
        <span>想再做一套新商品，点「新建商品」；要查看之前生成的内容，点「历史记录」。已导出的文件和历史记录都会保留。</span>
      </div>
      <span class="quick-actions">
        <button class="btn btn-sm" data-action="history">历史记录</button>
        <button class="btn btn-sm" data-action="new-product">+ 新建商品</button>
        <button class="btn btn-sm btn-success" data-action="export-suite" ${exportable ? '' : 'disabled'}>导出整套</button>
      </span>
    </div>
    <div class="notice"><span>i</span><span>已生成 ${generatedCount} 张。点图片查看大图，在预览中可重新生成、查看详情或下载；白底图也可直接在卡片下方操作${baked ? '。文案已入图，本轮以最终成图为准。' : '。常规卡片右上角 T 可编辑文案层（文字/字体/表格/遮罩）。'}</span></div>
    ${result.compiled ? renderMarketing(result.compiled.marketing) : ''}
    <div class="tab-switch">
      <button class="tab-btn ${state.tab === 'main' ? 'on' : ''}" data-action="tab-main">主图 · ${participatingCount('main')} 位</button>
      <button class="tab-btn ${state.tab === 'detail' ? 'on' : ''}" data-action="tab-detail">详情 · ${participatingCount('detail')} 屏</button>
    </div>
    <div class="bg">
      <div class="bg-head">
        <span class="bg-tag">套 A</span>
        <span class="bg-name">${esc(getCategory()?.name ?? '')} · ${esc(getPlatform()?.name ?? '')}</span>
        <span class="bg-meta">${kind === 'main' ? '主图' : '详情'} ${units.length} 张 · ${state.jobActive ? '生成中' : tabGenerated ? `已生成 ${tabGenerated} / ${units.length}` : '待生成'}</span>
        <span class="bg-actions"><button class="btn btn-sm ${generatedCount ? '' : 'btn-primary'}" data-action="generate-images" title="${missing.length ? `还有 ${missing.length} 个图位没有提示词，补齐后才能生成` : ''}" ${state.jobActive || missing.length ? 'disabled' : ''}>${state.jobActive ? '生成中…' : generatedCount ? '重新生成' : '生成本套'}</button></span>
      </div>
      ${units.length ? `<div class="grid">${units.map((unit) => resultCell(unit, kind)).join('')}</div>` : '<p class="context-empty">这一组还没有图位。</p>'}
    </div>
    <div class="step-actions">
      <button class="btn btn-ghost" data-action="to-prompts">← 返回提示词</button>
      <div class="action-group">
        <button class="btn" data-action="new-product">新建商品</button>
        <button class="btn btn-success" data-action="export-suite" ${exportable ? '' : 'disabled'}>导出整套</button>
      </div>
    </div>`;
}

function renderStage() {
  let body = '';
  if (state.step === 1) body = renderProductStep();
  if (state.step === 2) body = renderSellingStep();
  if (state.step === 3) {
    body = state.planResult
      ? renderStrategyEditor(state.planResult)
      : state.strategyLoading
        ? '<div class="stage-loading">已进入视觉策略页，AI 正在生成全局主题与各图位策略…</div>'
        : state.strategyError
          ? `<div class="notice"><span>!</span><span>视觉策略生成失败：${esc(state.strategyError)}</span></div><div class="model-save-row"><button class="btn btn-primary" data-action="generate-strategy">重新生成</button><button class="btn btn-sm" data-action="to-selling">返回卖点</button></div>`
          : '<div class="stage-loading">还没有视觉策略。请返回卖点页，点「生成视觉策略」。</div>';
  }
  if (state.step === 4) {
    body = state.planResult
      ? renderUnitPlanStep(state.planResult)
      : '<div class="stage-loading">还没有图位。请先返回视觉风格页生成方案。</div>';
  }
  if (state.step === 5) {
    body = state.promptsLoading && !(state.planResult?.compiled?.prompts?.length)
      ? '<div class="stage-loading">已进入提示词页，AI 正在按图位生成画面内容；完成的图位会陆续出现。</div>'
      : renderPlanStep();
  }
  if (state.step === 6) body = renderResultsStep();
  stage.innerHTML = `<div class="stage-inner">${modelConfigGateHtml()}${body}</div>`;
  autoGrowTextareas(stage);
}

function setActionButton(action, idleLabel, busyLabel, disabledWhenIdle = false) {
  const button = document.querySelector(`[data-action="${action}"]`);
  if (!button) return;
  const active = state.pendingAction === action;
  button.textContent = active ? busyLabel : idleLabel;
  button.disabled = active || disabledWhenIdle || (Boolean(state.pendingAction) && !active);
}

function updateProgress() {
  const active = state.busy || Boolean(state.pendingAction) || state.jobActive;
  progressEl.classList.toggle('show', active);
  progressEl.setAttribute('aria-hidden', active ? 'false' : 'true');
  const fallback = state.jobActive ? '正在生成图片，逐张更新…' : '处理中，请稍候…';
  let text = state.progressText || (active ? fallback : '');
  if (state.strategyLoading && state.strategyStartedAt) {
    const elapsed = Math.floor((Date.now() - state.strategyStartedAt) / 1000);
    const remaining = (state.strategyEstimateSec ?? 90) - elapsed;
    text += remaining > 0 ? ` · 预计剩余 ${remaining} 秒` : ' · 即将完成';
  }
  progressTxtEl.textContent = text;
}

function beginAction(action, text) {
  state.pendingAction = action;
  state.progressText = text;
  updateChrome();
}

function endAction() {
  state.pendingAction = null;
  state.progressText = '';
  updateChrome();
}

function updateChrome() {
  renderSteps();
  updateProgress();
  const toSelling = state.step === 1 ? document.querySelector('[data-action="to-selling"]') : null;
  if (toSelling) toSelling.disabled = !canEnterInfo() || state.busy;
  const generate = document.querySelector('[data-action="generate-strategy"]');
  if (generate) generate.disabled = selectedPoints().length === 0 || state.busy || Boolean(state.pendingAction);
  setActionButton('regenerate-selling', '↻ 重新生成', '抽卡中…');
  setActionButton('describe-product', 'AI 识图生成', '识图中…', !canDescribeProduct());
}

function render() {
  updateTopClock();
  stepNoEl.textContent = String(state.step);
  renderStage();
  updateChrome();
}

function loadDemo() {
  state.product.name = '拾山茶事 · 陶瓷手冲滤杯';
  state.product.categoryKey = 'home';
  state.product.platformKey = 'taobao';
  state.product.priceText = '¥129';
  state.product.promoText = '';
  state.product.usePrice = true;
  state.product.usePromo = false;
  state.brief.description = '一只米白哑光釉的陶瓷手冲滤杯，锥形杯体，内壁有导流棱，杯口平整，底部有圈足；适合放在浅木台面上做手冲咖啡，包装不确定。';
  state.brief.stylePreference = '自然、温暖、留白';
  state.descriptionSource = 'demo';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#f2ede4"/><ellipse cx="200" cy="326" rx="92" ry="16" fill="#cfc3b2"/><path d="M128 130h144l-24 164a48 48 0 0 1-48 42h-0a48 48 0 0 1-48-42z" fill="#b9a48a"/><ellipse cx="200" cy="130" rx="72" ry="20" fill="#e7ddcd"/><ellipse cx="200" cy="130" rx="52" ry="12" fill="#9c876d"/></svg>`;
  state.images = [{
    id: makeImageId(),
    name: '示例-滤杯正面.svg',
    role: 'front',
    demo: true,
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
  }];
  state.selling = null;
  state.sellingVariation = 0;
  state.sellingDraft = '';
  state.planResult = null;
  state.strategyDraft = null;
  state.promptContents = [];
  state.promptError = null;
  state.strategyError = null;
  state.ruleDraft = false;
  state.promptSelection = {};
  state.unitParticipation = {};
  state.unitBatchMode = false;
  state.textInImage = false;
  state.hdImages = false;
  state.compiledStale = false;
  state.composeLayouts = {};
  state.generated = {};
  state.composed = {};
  state.jobItems = {};
  state.jobActive = false;
  state.maxStep = 1;
  closeComposeEditor();
  render();
  showToast('示例已载入；图片仅为占位示意');
}

/**
 * 生成前先取倒计时估计：后端按「平台 + 文本模型」统计成功响应时间均值，
 * 再叠加 15%~30% 余量。取不到时保留上一次的值（初始为 90 秒兜底）。
 */
async function loadStrategyEstimate() {
  try {
    const platform = encodeURIComponent(state.product.platformKey || '');
    const data = await api(`/api/strategy/estimate?platform=${platform}`);
    const seconds = Math.round(Number(data?.seconds));
    if (Number.isFinite(seconds) && seconds > 0) {
      state.strategyEstimateSec = seconds;
      state.strategyEstimateSource = data?.source ?? 'default';
      state.strategyEstimateSamples = Number(data?.samples) || 0;
    }
  } catch {
    // 估计失败不影响生成，沿用上次估计
  }
}

async function generateStrategy() {
  if (!ensureTextModelReady()) return;
  const points = selectedPoints();
  if (!points.length) return;
  state.busy = true;
  state.strategyError = null;
  state.promptError = null;
  state.strategyLoading = true;
  state.progressText = 'AI 正在生成视觉风格…';
  updateChrome();
  render();
  // 倒计时按历史成功耗时估算；先取估计再开始计时，避免把请求耗时算进倒计时。
  await loadStrategyEstimate();
  state.strategyStartedAt = Date.now();
  updateChrome();
  try {
    const placeholder = {
      source: 'ai',
      rationale: '',
      theme: '',
      mood: [],
      background: { hex: '#FFFFFF', description: '' },
      palette: [],
      light: '',
      materials: [],
      texture: '',
      composition: [],
      avoid: [],
      consistencyRules: [],
      units: [],
    };
    let planMeta = state.planResult?.plan ?? null;
    let gateMeta = state.planResult?.gate ?? null;
    let issueMeta = state.planResult?.issues ?? [];
    const applyStrategy = (strategy, plan = planMeta) => {
      if (!plan) return;
      state.planResult = {
        plan,
        strategy,
        gate: gateMeta,
        issues: issueMeta,
        compiled: null,
        contents: [],
      };
      state.strategyDraft = JSON.parse(JSON.stringify(strategy));
      render();
    };
    await streamNdjson(
      '/api/strategy/stream',
      {
        brief: buildBrief(),
        templateId: state.catalog.template.id,
        selectedSellingPoints: points.map((point) => ({
          text: point.text,
          dimensionKey: point.dimensionKey,
          evidenceIds: point.evidenceIds,
        })),
      },
      (event) => {
        if (event.type === 'init') {
          planMeta = event.plan;
          gateMeta = event.gate;
          issueMeta = event.issues ?? [];
          if (!state.planResult) applyStrategy(placeholder, planMeta);
          return;
        }
        if (event.type === 'retry') {
          state.strategyError = null;
          state.progressText = `视觉策略生成失败，正在自动重试 ${event.attempt}/${event.maxAttempts}…`;
          updateChrome();
          render();
          return;
        }
        if (event.type === 'global') {
          const current = state.strategyDraft ?? placeholder;
          applyStrategy({ ...current, ...event.strategy, units: current.units ?? [] });
          return;
        }
        if (event.type === 'units') {
          const current = state.strategyDraft ?? placeholder;
          const merged = new Map((current.units ?? []).map((unit) => [unit.unitKey, unit]));
          for (const unit of event.units ?? []) merged.set(unit.unitKey, unit);
          applyStrategy({ ...current, units: [...merged.values()] });
          return;
        }
        if (event.type === 'done') {
          planMeta = event.plan ?? planMeta;
          gateMeta = event.gate ?? gateMeta;
          issueMeta = event.issues ?? issueMeta;
          const strategy = event.strategy ?? state.strategyDraft ?? placeholder;
          state.planResult = {
            plan: planMeta,
            strategy,
            gate: gateMeta,
            issues: issueMeta,
            compiled: null,
            contents: [],
          };
          state.strategyDraft = JSON.parse(JSON.stringify(strategy));
          state.promptContents = [];
          state.promptError = null;
          state.ruleDraft = false;
          state.promptSelection = {};
          state.unitParticipation = {};
          if (planMeta) ensureUnitParticipation(planMeta, { preserve: false });
          state.unitBatchMode = false;
          state.compiledStale = false;
          state.composeLayouts = {};
          closeComposeEditor();
          state.generationScope = null;
          state.tab = 'main';
          state.step = 3;
          state.maxStep = Math.max(state.maxStep, 3);
          render();
        }
      },
    );
    showToast('视觉策略已生成，你可以直接修改或重新生成');
  } catch (error) {
    state.strategyError = error.message;
    if (error.status === 422 && error.body?.gate) {
      showToast(error.body.gate.hard[0]?.message || '就绪检查未通过', true);
    } else {
      showToast(error.message || '视觉策略生成失败', true);
    }
    render();
  } finally {
    state.busy = false;
    state.strategyLoading = false;
    state.strategyStartedAt = null;
    state.progressText = '';
    updateChrome();
    render();
  }
}

function splitStrategyList(value, mode = 'line') {
  const parts = mode === 'comma'
    ? String(value ?? '').split(/[、,，\n]+/)
    : String(value ?? '').split(/\n+/);
  return parts.map((item) => item.trim()).filter(Boolean);
}

/**
 * 读取视觉风格表单。
 *
 * 只有页面上确实存在的输入框才覆盖草稿值：第 4 步「图位确认」没有主题/氛围词等输入，
 * 以前会把草稿里的数组重新 join 再 split，模型的换行或顿号会被拆成更短的碎片，
 * 导致服务端 schema 拒绝整个提示词请求。这里不再做无意义的二次拆分。
 */
function readStrategyForm() {
  const base = state.strategyDraft ?? state.planResult?.strategy;
  if (!base) throw new Error('还没有视觉策略');
  const next = JSON.parse(JSON.stringify(base));
  const input = (field) => document.querySelector(`[data-strategy-field="${field}"]`);
  const readText = (field, fallback) => {
    const element = input(field);
    return element ? element.value.trim() : fallback;
  };
  next.theme = readText('theme', next.theme);
  next.rationale = readText('rationale', next.rationale);
  const moodInput = input('mood');
  next.mood = moodInput ? splitStrategyList(moodInput.value, 'comma') : next.mood;
  next.background = {
    hex: readText('backgroundHex', next.background?.hex),
    description: readText('backgroundDescription', next.background?.description),
  };
  next.light = readText('light', next.light);
  next.texture = readText('texture', next.texture);
  // materials / composition / avoid 在第 3 步是标签编辑器，值已经写进 strategyDraft，
  // 这里不要再 join/split，否则会把模型写的换行拆成碎片。
  const consistencyInput = input('consistencyRules');
  next.consistencyRules = consistencyInput
    ? splitStrategyList(consistencyInput.value)
    : next.consistencyRules;
  if (!Array.isArray(next.units)) next.units = [];
  for (const row of document.querySelectorAll('[data-strategy-unit]')) {
    const key = row.dataset.strategyUnit;
    if (!key) continue;
    let unit = next.units.find((item) => item?.unitKey === key);
    if (!unit) {
      // 视觉策略没覆盖这个图位（生成中断或模型漏图位）：用方案里的角色/名称补齐展示字段，
      // 内容留空，由提交前的检查给出中文提示，而不是让服务端回一句“请求不合法”。
      const meta = allPlanUnits().find((item) => item.key === key);
      unit = {
        unitKey: key,
        role: meta?.role ?? '',
        name: meta?.name ?? key,
        sellingPoint: '',
        focus: meta?.name ?? '',
        proof: '',
        rationale: '',
      };
      next.units.push(unit);
    }
    const field = (name) => row.querySelector(`[data-unit-field="${name}"]`)?.value?.trim();
    unit.sellingPoint = field('sellingPoint') || unit.sellingPoint;
    unit.focus = field('focus') || unit.focus;
    unit.proof = field('proof') || unit.proof;
    unit.rationale = field('rationale') || unit.rationale;
  }
  return next;
}

/** 按 UTF-16 长度裁剪，和服务端 zod 的 `.length` 保持一致（emoji / 生僻字不会溢出）。 */
function clipStrategyText(value, max) {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  let out = '';
  for (const char of text) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out;
}

/** 列表裁剪：丢空条目，并把比 schema 下限更短的碎片并回上一条。 */
function clipStrategyList(value, { maxItems, maxChars, minChars = 1 }) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = clipStrategyText(item, maxChars);
    if (!text) continue;
    if (text.length < minChars && result.length) {
      result[result.length - 1] = clipStrategyText(`${result[result.length - 1]}，${text}`, maxChars);
      continue;
    }
    result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

/** 服务端 /api/prompts* 的策略契约；字段上限与 src/lib/workflow/schemas.ts 保持一致。 */
function sanitizeStrategyForRequest(strategy) {
  const background = strategy?.background && typeof strategy.background === 'object'
    ? {
        hex: typeof strategy.background.hex === 'string' ? strategy.background.hex.trim() : strategy.background.hex,
        description: clipStrategyText(strategy.background.description, 120),
      }
    : strategy?.background;
  const units = Array.isArray(strategy?.units)
    ? strategy.units
        .map((unit) => {
          if (!unit || typeof unit !== 'object') return null;
          const unitKey = String(unit.unitKey ?? '').trim();
          if (!unitKey) return null;
          return {
            unitKey,
            role: String(unit.role ?? '').trim(),
            name: String(unit.name ?? '').trim(),
            // 服务端对 sellingPoint 没有上限，裁剪会导致和已选卖点对不上。
            sellingPoint: String(unit.sellingPoint ?? '').trim(),
            focus: clipStrategyText(unit.focus, 80),
            proof: clipStrategyText(unit.proof, 120),
            rationale: clipStrategyText(unit.rationale, 160),
          };
        })
        .filter(Boolean)
    : [];
  return {
    source: strategy?.source === 'rule' ? 'rule' : 'ai',
    rationale: clipStrategyText(strategy?.rationale, 400),
    theme: clipStrategyText(strategy?.theme, 60),
    mood: clipStrategyList(strategy?.mood, { maxItems: 6, maxChars: 20 }),
    background,
    palette: Array.isArray(strategy?.palette)
      ? strategy.palette.slice(0, 6).map((item) => ({
          name: clipStrategyText(item?.name, 20) || '颜色',
          hex: typeof item?.hex === 'string' ? item.hex.trim() : item?.hex,
          role: item?.role,
        }))
      : strategy?.palette,
    light: clipStrategyText(strategy?.light, 160),
    materials: clipStrategyList(strategy?.materials, { maxItems: 6, maxChars: 20 }),
    texture: clipStrategyText(strategy?.texture, 160),
    composition: clipStrategyList(strategy?.composition, { maxItems: 6, maxChars: 80, minChars: 2 }),
    avoid: clipStrategyList(strategy?.avoid, { maxItems: 16, maxChars: 30 }),
    consistencyRules: clipStrategyList(strategy?.consistencyRules, { maxItems: 8, maxChars: 120, minChars: 2 }),
    units,
  };
}

/**
 * 提交前的中文检查：与服务端 `promptStrategyIssues` 同一套规则。
 * 这里的每一条都能被用户看懂并直接修，不再出现“提示词请求不合法”。
 */
function strategyContractIssues(strategy, expectedUnits = []) {
  const issues = [];
  const len = (value) => String(value ?? '').trim().length;
  const hex = /^#[0-9A-Fa-f]{6}$/;
  if (!strategy || typeof strategy !== 'object') return ['视觉策略为空，请先生成视觉策略'];
  if (len(strategy.theme) < 2) issues.push('视觉主题至少 2 个字');
  if (len(strategy.rationale) < 4) issues.push('“为什么这样定”至少 4 个字');
  if (!Array.isArray(strategy.mood) || strategy.mood.length < 2) issues.push('氛围词至少 2 个');
  if (!strategy.background || !hex.test(String(strategy.background.hex ?? ''))) {
    issues.push('背景色必须是 #RRGGBB');
  } else if (len(strategy.background.description) < 2) {
    issues.push('背景材质至少 2 个字');
  }
  if (!Array.isArray(strategy.palette) || strategy.palette.length < 3) {
    issues.push('主题配色至少 3 个颜色');
  } else {
    if (strategy.palette.some((item) => !hex.test(String(item?.hex ?? '')) || !item?.role)) {
      issues.push('主题配色里存在不合法的颜色值或颜色角色');
    }
    if (!strategy.palette.some((item) => item.role === 'primary')) issues.push('主题配色必须包含主色');
    if (!strategy.palette.some((item) => item.role === 'neutral')) issues.push('主题配色必须包含中性色');
  }
  if (len(strategy.light) < 4) issues.push('光线说明至少 4 个字');
  if (!Array.isArray(strategy.materials) || !strategy.materials.length) issues.push('材质至少 1 条');
  if (len(strategy.texture) < 2) issues.push('纹理/质感至少 2 个字');
  if (!Array.isArray(strategy.composition) || !strategy.composition.length) issues.push('构图原则至少 1 条');
  if (!Array.isArray(strategy.avoid) || !strategy.avoid.length) issues.push('负面清单至少 1 条');
  if (!Array.isArray(strategy.consistencyRules) || !strategy.consistencyRules.length) {
    issues.push('全图统一约束至少 1 条');
  }
  const units = Array.isArray(strategy.units) ? strategy.units : [];
  const unitMap = new Map(units.map((unit) => [String(unit?.unitKey ?? ''), unit]));
  if (!units.length) issues.push('图位策略为空，请重新生成视觉策略');
  for (const meta of expectedUnits) {
    const unit = unitMap.get(meta.unitKey);
    const label = meta.name || meta.unitKey;
    if (!unit) {
      issues.push(`视觉策略缺少图位「${label}」，请返回视觉风格页重新生成`);
      continue;
    }
    if (!len(unit.role) || !len(unit.name)) {
      issues.push(`图位「${label}」缺少角色或名称，请返回视觉风格页重新生成`);
    }
    if (len(unit.sellingPoint) < 1) issues.push(`图位「${label}」没有选择卖点`);
    if (len(unit.focus) < 2) issues.push(`图位「${label}」的具体讲什么至少 2 个字`);
    if (len(unit.proof) < 2) issues.push(`图位「${label}」的证明方式至少 2 个字`);
    if (len(unit.rationale) < 2) issues.push(`图位「${label}」的为什么这样拍至少 2 个字`);
  }
  return issues;
}

/** 本轮参与提示词生成的图位（交给提交前检查用）。 */
function expectedStrategyUnits(unitKeys) {
  const wanted = new Set(unitKeys);
  return allPlanUnits()
    .filter((unit) => wanted.has(unit.key))
    .map((unit) => ({ unitKey: unit.key, role: unit.role, name: unit.name }));
}

const PROMPT_IMAGE_ROLES = ['front', 'angle45', 'detail', 'scene', 'gallery'];

/**
 * 提交前的整体检查：商品信息、卖点、图位和视觉策略都过一遍。
 *
 * 服务端 schema 的报错是英文字段路径，用户看不懂；这里提前拦住并给中文原因，
 * 正常流程就不会再看到“提示词请求数据不完整”。
 */
function promptRequestIssues(payload, expectedUnits) {
  const issues = [];
  const brief = payload?.brief ?? {};
  if (!String(brief.name ?? '').trim()) issues.push('商品名称不能为空');
  if (!String(brief.categoryKey ?? '').trim()) issues.push('请选择商品品类');
  if (!String(brief.platformKey ?? '').trim()) issues.push('请选择平台');
  const images = Array.isArray(brief.images) ? brief.images : [];
  images.forEach((image, index) => {
    if (
      !image ||
      !String(image.id ?? '').trim() ||
      !String(image.name ?? '').trim() ||
      !PROMPT_IMAGE_ROLES.includes(image.role)
    ) {
      issues.push(`第 ${index + 1} 张商品图缺少编号、文件名或角色，请重新上传`);
    }
  });
  const points = Array.isArray(payload?.selectedSellingPoints) ? payload.selectedSellingPoints : [];
  if (!points.length) issues.push('至少选择 1 条卖点');
  if (points.length > 6) issues.push('最多选择 6 条卖点');
  points.forEach((point, index) => {
    if (!String(point?.text ?? '').trim()) issues.push(`第 ${index + 1} 条卖点是空的`);
    if (!String(point?.dimensionKey ?? '').trim()) issues.push(`第 ${index + 1} 条卖点缺少维度`);
    if (Array.isArray(point?.evidenceIds) && point.evidenceIds.some((id) => typeof id !== 'string')) {
      issues.push(`第 ${index + 1} 条卖点的参考图编号不合法`);
    }
  });
  if (!String(payload?.templateId ?? '').trim()) issues.push('模板版本缺失，请刷新页面后重试');
  const unitKeys = Array.isArray(payload?.unitKeys) ? payload.unitKeys : [];
  if (!unitKeys.length) issues.push('至少保留 1 个图位参与提示词生成');
  if (unitKeys.length > 50) issues.push('参与提示词生成的图位过多，请减少后重试');
  issues.push(...strategyContractIssues(payload?.strategy, expectedUnits));
  return issues;
}

/**
 * 生成提示词。
 *
 * `options.unitKeys` 只补生成指定图位，用于「部分失败」后补齐缺失提示词；其余图位已编译的
 * 提示词保持不动。任何失败都会写入 `state.promptError` 并在第 5 步常驻展示，
 * 不再只弹一条 3 秒 toast 了事。
 */
async function generatePrompts(options = {}) {
  if (!state.planResult?.strategy) return;
  if (!ensureTextModelReady()) return;
  const onlyKeys = Array.isArray(options.unitKeys) && options.unitKeys.length
    ? [...new Set(options.unitKeys)]
    : null;
  const unitKeys = onlyKeys ?? participatingUnitKeys();
  if (!unitKeys.length) {
    showToast('先在图位确认里勾选至少一个参与提示词生成的图位', true);
    return;
  }
  let strategy;
  try {
    strategy = readStrategyForm();
  } catch (error) {
    showToast(error.message || '策略读取失败', true);
    return;
  }
  const points = selectedPoints();
  const payload = {
    brief: buildBrief(),
    templateId: state.catalog.template.id,
    selectedSellingPoints: points.map((point) => ({
      text: point.text,
      dimensionKey: point.dimensionKey,
      evidenceIds: point.evidenceIds,
    })),
    strategy: sanitizeStrategyForRequest(strategy),
    unitKeys,
    textMode: state.textInImage ? 'baked' : 'overlay',
  };
  if (onlyKeys && state.planResult.contents?.length) payload.existingContents = state.planResult.contents;
  const requestIssues = promptRequestIssues(payload, expectedStrategyUnits(unitKeys));
  if (requestIssues.length) {
    state.promptError = `提示词生成前检查未通过：${requestIssues.join('；')}`;
    showToast(state.promptError, true);
    render();
    return;
  }
  const advance = state.step < 5;
  const selectionBefore = { ...state.promptSelection };
  state.promptError = null;
  state.busy = true;
  state.promptsLoading = true;
  state.progressText = onlyKeys
    ? `AI 正在补齐 ${onlyKeys.length} 个图位的画面内容…`
    : 'AI 正在按策略写每张图的画面内容…';
  if (advance) {
    state.step = 5;
    state.maxStep = Math.max(state.maxStep, 5);
  }
  updateChrome();
  render();
  let finished = false;
  try {
    const mergeCompiled = (incoming) => {
      const current = state.planResult?.compiled;
      const prompts = new Map((current?.prompts ?? []).map((prompt) => [prompt.unitKey, prompt]));
      for (const prompt of incoming?.prompts ?? []) prompts.set(prompt.unitKey, prompt);
      return { ...(current ?? {}), ...(incoming ?? {}), prompts: [...prompts.values()] };
    };
    const mergeContents = (incoming) => {
      const contents = new Map((state.promptContents ?? []).map((content) => [content.unitKey, content]));
      for (const content of incoming ?? []) contents.set(content.unitKey, content);
      return [...contents.values()];
    };
    await streamNdjson(
      '/api/prompts/stream',
      payload,
      (event) => {
        if (event.type === 'init') {
          if (state.planResult) {
            state.planResult = { ...state.planResult, plan: event.plan, gate: event.gate, issues: event.issues ?? [] };
          }
          return;
        }
        if (event.type === 'partial') {
          const contents = mergeContents(event.contents);
          state.promptContents = contents;
          state.planResult = {
            ...(state.planResult ?? {}),
            contents,
            compiled: mergeCompiled(event.compiled),
          };
          state.promptSelection = {
            ...initPromptSelection(state.planResult),
            ...(onlyKeys ? selectionBefore : {}),
          };
          render();
          return;
        }
        if (event.type === 'done') {
          finished = true;
          if (onlyKeys) {
            // 只补部分图位：保留已编译的其它提示词和用户勾选。
            const contents = mergeContents(event.contents);
            state.planResult = {
              ...state.planResult,
              plan: event.plan ?? state.planResult?.plan,
              strategy: event.strategy ?? state.planResult?.strategy,
              gate: event.gate ?? state.planResult?.gate,
              issues: event.issues ?? state.planResult?.issues,
              compiled: mergeCompiled(event.compiled),
              contents,
              ...(event.suiteId ? { suiteId: event.suiteId } : {}),
            };
            state.promptContents = contents;
            state.promptSelection = { ...initPromptSelection(state.planResult), ...selectionBefore };
          } else {
            state.planResult = {
              plan: event.plan,
              strategy: event.strategy,
              gate: event.gate,
              issues: event.issues,
              compiled: event.compiled,
              contents: event.contents,
              suiteId: event.suiteId,
            };
            state.textInImage = event.compiled?.prompts?.some((prompt) => prompt.textMode === 'baked') ?? false;
            state.strategyDraft = JSON.parse(JSON.stringify(event.strategy));
            state.promptContents = event.contents ?? [];
            state.ruleDraft = event.strategy.source === 'rule';
            state.promptSelection = initPromptSelection(state.planResult);
          }
          state.promptError = null;
          state.compiledStale = false;
          state.unitBatchMode = false;
          state.composeLayouts = {};
          state.generationScope = null;
          state.tab = 'main';
          state.step = 5;
          state.maxStep = Math.max(state.maxStep, 5);
          const coverage = promptCoverageIssue();
          const fromRule = state.planResult?.strategy?.source === 'rule';
          const doneMessage = coverage
            ? `提示词只完成了部分图位：${coverage}`
            : onlyKeys
              ? `已补齐 ${onlyKeys.length} 个图位的提示词`
              : fromRule ? '已生成规则草稿（AI 未参与）' : '提示词已生成，可以逐张查看';
          showToast(doneMessage, Boolean(coverage));
          render();
        }
      },
    );
    if (!finished && !state.promptError) {
      // 流被中断（断网、进程被杀）时既没有 done 也没有 error，必须显性提示，不能静默停在半套。
      state.promptError = '提示词生成没有正常结束（连接中断或服务未返回结果），已完成的图位仍可查看';
    }
  } catch (error) {
    state.promptError = error.message || '提示词生成失败';
    showToast(state.promptError, true);
  } finally {
    state.busy = false;
    state.promptsLoading = false;
    state.progressText = '';
    updateChrome();
    render();
  }
}

/** 只补生成缺失的图位，用于「部分失败」后的恢复。 */
async function retryMissingPrompts() {
  const missing = missingPromptUnits();
  if (!missing.length) {
    showToast('所有参与生成的图位都已有提示词');
    return;
  }
  await generatePrompts({ unitKeys: missing.map((unit) => unit.key) });
}


async function proceedToPrompts() {
  const keys = participatingUnitKeys();
  if (!keys.length) {
    showToast('先勾选至少一个参与提示词生成的图位', true);
    return;
  }
  if (state.planResult?.compiled && !state.compiledStale && compiledMatchesParticipation()) {
    await goStep(5);
    return;
  }
  await generatePrompts();
}

function setBatchParticipation(kind, value) {
  for (const unit of allPlanUnits()) {
    if (unit.kind === kind) state.unitParticipation[unit.key] = value;
  }
  markPromptsStale();
  render();
}

async function rewriteSinglePrompt(unitKey) {
  if (!state.planResult?.strategy || !state.planResult?.compiled) return;
  if (!ensureTextModelReady()) return;
  let strategy;
  try {
    strategy = readStrategyForm();
  } catch {
    strategy = state.planResult.strategy;
  }
  const points = selectedPoints();
  const payload = {
    brief: buildBrief(),
    templateId: state.catalog.template.id,
    selectedSellingPoints: points.map((point) => ({
      text: point.text,
      dimensionKey: point.dimensionKey,
      evidenceIds: point.evidenceIds,
    })),
    strategy: sanitizeStrategyForRequest(strategy),
    unitKeys: [unitKey],
    existingContents: state.planResult.contents ?? [],
    textMode: state.textInImage ? 'baked' : 'overlay',
  };
  const requestIssues = promptRequestIssues(payload, expectedStrategyUnits([unitKey]));
  if (requestIssues.length) {
    state.strategyError = `提示词生成前检查未通过：${requestIssues.join('；')}`;
    showToast(state.strategyError, true);
    render();
    return;
  }
  state.busy = true;
  state.progressText = '正在重写这张图的画面内容…';
  updateChrome();
  try {
    const result = await api('/api/prompts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.planResult = {
      ...state.planResult,
      compiled: result.compiled,
      contents: result.contents,
    };
    state.promptContents = result.contents ?? [];
    state.compiledStale = false;
    render();
    showToast('已重写这张图的提示词');
  } catch (error) {
    showToast(error.message || '单张重写失败', true);
  } finally {
    state.busy = false;
    state.progressText = '';
    updateChrome();
  }
}

function toggleCandidate(id) {
  if (state.busy || state.pendingAction) return;
  const point = state.selling?.find((item) => item.id === id);
  if (!point) return;
  if (!point.selected && selectedPoints().length >= 6) {
    showToast('最多选择 6 条卖点', true);
    // 驳回勾选后重绘，避免复选框停留在已勾选状态
    render();
    return;
  }
  point.selected = !point.selected;
  if (point.selected) {
    point.sort = Math.max(0, ...state.selling.map((item) => item.sort)) + 1;
  }
  invalidatePlanAfterSellingChange();
  render();
}

function addSellingPoint() {
  if (state.busy || state.pendingAction) return;
  const text = state.sellingDraft.trim().replace(/\s+/g, ' ');
  if (!text) {
    showToast('先写下想补充的卖点', true);
    return;
  }
  if ([...text].length < 4) {
    showToast('卖点写具体一点，至少 4 个字', true);
    return;
  }
  const key = normalizeSellingText(text);
  if ((state.selling ?? []).some((item) => normalizeSellingText(item.text) === key)) {
    showToast('这条卖点已经在列表里了', true);
    return;
  }
  const selected = selectedPoints();
  const canSelect = selected.length < 6;
  state.selling = [
    ...(state.selling ?? []),
    {
      id: `sp_custom_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      text,
      dimensionKey: 'custom',
      dimensionName: '自定义',
      evidenceIds: [],
      confidence: 1,
      risk: 'no_evidence',
      source: 'custom',
      selected: canSelect,
      sort: selected.length ? Math.max(...selected.map((item) => item.sort)) + 1 : 0,
    },
  ];
  state.sellingDraft = '';
  invalidatePlanAfterSellingChange();
  render();
  showToast(canSelect ? '已新增并选中这条卖点' : '已新增；当前已选满 6 条，可先取消一条再选');
}

function removeSellingPoint(id) {
  if (state.busy || state.pendingAction) return;
  const point = state.selling?.find((item) => item.id === id);
  if (!point) return;
  state.selling = (state.selling ?? []).filter((item) => item.id !== id);
  selectedPoints().forEach((item, index) => {
    item.sort = index;
  });
  invalidatePlanAfterSellingChange();
  render();
  showToast('已删除这条卖点');
}

function moveCandidate(id, direction) {
  const ordered = selectedPoints();
  const index = ordered.findIndex((item) => item.id === id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= ordered.length) return;
  const current = ordered[index];
  const other = ordered[next];
  const currentSort = current.sort;
  current.sort = other.sort;
  other.sort = currentSort;
  invalidatePlanAfterSellingChange();
  render();
}

function resetAll() {
  billingId = createBillingId();
  state.images.forEach((image) => {
    if (image.objectUrl) URL.revokeObjectURL(image.url);
  });
  state.product = { name: '', categoryKey: defaultCategoryKey(), platformKey: defaultPlatformKey(), priceText: '', promoText: '', usePrice: false, usePromo: false };
  state.brief = { description: '', stylePreference: '' };
  state.descriptionSource = null;
  state.images = [];
  state.selling = null;
  state.sellingVariation = 0;
  state.sellingDraft = '';
  state.planResult = null;
  state.strategyDraft = null;
  state.promptContents = [];
  state.promptError = null;
  state.strategyError = null;
  state.ruleDraft = false;
  state.promptSelection = {};
  state.unitParticipation = {};
  state.unitBatchMode = false;
  state.textInImage = false;
  state.hdImages = false;
  state.compiledStale = false;
  state.composeLayouts = {};
  state.generationScope = null;
  state.generated = {};
  state.composed = {};
  state.jobItems = {};
  state.jobActive = false;
  state.step = 1;
  state.maxStep = 1;
  state.tab = 'main';
  closeComposeEditor();
  closeDrawer();
  render();
}

function findUnit(kind, key) {
  const plan = state.planResult?.plan;
  if (!plan) return null;
  const list = kind === 'main' ? plan.main.order : plan.detail.order;
  return list.find((unit) => unit.key === key) ?? null;
}

function findCompiled(unitKey) {
  const compiled = state.planResult?.compiled;
  return {
    prompt: compiled?.prompts.find((item) => item.unitKey === unitKey) ?? null,
    copy: compiled?.copies.find((item) => item.unitKey === unitKey) ?? null,
  };
}

function renderUnitDrawer(unit, kind) {
  const strategyUnit = state.planResult?.strategy?.units.find((item) => item.unitKey === unit.key) ?? null;
  const budget = unit.copyBudget;
  const { prompt, copy } = findCompiled(unit.key);
  return `
    <div class="dw-prev">
      <div class="dw-thumb">${glyph(unit.role)}</div>
      <div class="meta">
        <b>${esc(unit.name)}</b>
        <div class="kv"><span>角色</span><span>${esc(unit.role)}${kind === 'detail' ? ` · ${esc(unit.tier)}` : ''}</span></div>
        <div class="kv"><span>比例</span><span>${esc(unit.ratio)}</span></div>
        <div class="kv"><span>状态</span><span style="color:#047857;font-weight:600">已规划 · 未生成</span></div>
      </div>
    </div>
    <div class="sec-t">① 图位策略</div>
    <div class="spec-grid">
      <div class="spec-item" style="grid-column:1/-1"><div class="k">讲哪个卖点</div><div class="v">${esc(strategyUnit?.sellingPoint ?? '—')}</div></div>
      <div class="spec-item" style="grid-column:1/-1"><div class="k">这张图讲什么</div><div class="v">${esc(strategyUnit?.focus ?? '—')}</div></div>
      <div class="spec-item" style="grid-column:1/-1"><div class="k">怎么证明</div><div class="v">${esc(strategyUnit?.proof ?? '—')}</div></div>
      <div class="spec-item" style="grid-column:1/-1"><div class="k">为什么这样拍</div><div class="v">${esc(strategyUnit?.rationale ?? '—')}</div></div>
      <div class="spec-item"><div class="k">方案来源</div><div class="v">${state.planResult?.strategy?.source === 'rule' ? '规则草稿（AI 未参与）' : 'AI 生成'}</div></div>
    </div>
    <div class="sec-t">② 文案预算</div>
    <div class="spec-grid">
      <div class="spec-item"><div class="k">主标题</div><div class="v">${budget.headlineMax ? `≤ ${budget.headlineMax} 字` : '无'}</div></div>
      <div class="spec-item"><div class="k">副标题</div><div class="v">${budget.subheadMax ? `≤ ${budget.subheadMax} 字` : '无'}</div></div>
      <div class="spec-item"><div class="k">短卖点</div><div class="v">${budget.bulletCount ? `${budget.bulletCount} 条 · ≤${budget.bulletMax} 字` : '无'}</div></div>
      <div class="spec-item"><div class="k">标签 / CTA</div><div class="v">${budget.labelMax ? `≤ ${budget.labelMax} 字` : '—'}</div></div>
    </div>
    ${prompt ? `<div class="sec-t">③ 生图提示词 <span class="tag tag-prompt">overlay · 底图无文字</span></div>
      <div class="prompt-pre">${esc(prompt.prompt)}</div>
      <div class="kv"><span>负向词</span><span>${esc(prompt.negativePrompt)}</span></div>
      <div class="kv"><span>promptHash</span><span>${esc(prompt.promptHash.slice(0, 16))}…</span></div>` : ''}
    ${copy ? `<div class="sec-t">⑤ 文案层 <span class="tag tag-direct">改字无需重生</span></div>
      <div class="spec-grid">
        <div class="spec-item"><div class="k">主标题</div><div class="v">${esc(copy.headline) || '<span class="muted">无</span>'}</div></div>
        <div class="spec-item"><div class="k">副标题</div><div class="v">${esc(copy.subhead) || '<span class="muted">无</span>'}</div></div>
        <div class="spec-item" style="grid-column:1/-1"><div class="k">短卖点</div><div class="v">${copy.bullets.length ? copy.bullets.map((item) => esc(item)).join('；') : '<span class="muted">无</span>'}</div></div>
        ${copy.price ? `<div class="spec-item"><div class="k">价格</div><div class="v">${esc(copy.price)}</div></div>` : ''}
      </div>` : ''}
  `;
}

function openDrawer(kind, key) {
  const unit = findUnit(kind, key);
  if (!unit) return;
  dwTitle.textContent = `${kind === 'main' ? '主图' : '详情'} ${unit.order} · ${unit.name}`;
  dwSub.textContent = `套 A · ${unit.role} · ${unit.ratio}`;
  dwBody.innerHTML = renderUnitDrawer(unit, kind);
  drawer.classList.add('open');
  overlay.classList.add('show');
}

function closeDrawer() {
  drawer.classList.remove('open');
  overlay.classList.remove('show');
}

function renderPromptModal(unit, kind) {
  const { prompt } = findCompiled(unit.key);
  const images = state.images;
  const mode = images.length ? '图生图' : '文生图';
  const references = images
    .map((image) => `<img src="${esc(image.previewUrl ?? image.url)}" alt="${esc(image.name)}" title="${esc(image.name)}">`)
    .join('');
  return `
    <div class="pm-mode ${images.length ? 'image' : 'text'}">
      <div><b>${mode}</b><span>${images.length ? `将使用 ${images.length} 张商品图作为参考图` : '未上传商品图，按文生图生成'}</span></div>
      <span class="pm-ratio">${esc(unit.ratio)}</span>
    </div>
    <div class="pm-refs">${references || '<span class="context-empty">暂无商品图参考</span>'}</div>
    <div class="sec-t">① 生图提示词 <span class="tag tag-prompt">可直接编辑</span></div>
    <textarea class="inp prompt-edit" data-prompt-field="prompt" data-prompt-unit="${esc(unit.key)}" rows="9" aria-label="生图提示词">${esc(prompt?.prompt ?? '')}</textarea>
    <div class="sec-t">② 负向提示词</div>
    <textarea class="inp prompt-edit" data-prompt-field="negativePrompt" data-prompt-unit="${esc(unit.key)}" rows="3" aria-label="负向提示词">${esc(prompt?.negativePrompt ?? '')}</textarea>
    <div class="sec-t">③ 图位信息</div>
    <div class="spec-grid">
      <div class="spec-item"><div class="k">图位</div><div class="v">${esc(kind === 'main' ? '主图' : '详情')} ${unit.order} · ${esc(unit.name)}</div></div>
      <div class="spec-item"><div class="k">角色</div><div class="v">${esc(unit.role)}${kind === 'detail' && unit.tier ? ` · ${esc(unit.tier)}` : ''}</div></div>
      <div class="spec-item" style="grid-column:1/-1"><div class="k">文案预算</div><div class="v">${esc(copyBudgetTags(unit.copyBudget))}</div></div>
    </div>
    <p class="settings-note">提示词修改会写回当前方案，后续生成使用该版本；已经生成的图片不会被改动。</p>`;
}

function openPromptModal(kind, key) {
  const unit = findUnit(kind, key);
  if (!unit) return;
  const mode = state.images.length ? '图生图' : '文生图';
  pmTitle.textContent = `${kind === 'main' ? '主图' : '详情'} ${unit.order} · ${unit.name}`;
  pmSub.textContent = `${mode} · 套 A · ${unit.role} · ${unit.ratio}`;
  pmBody.innerHTML = renderPromptModal(unit, kind);
  promptOverlay.classList.add('show');
}

function closePromptModal() {
  promptOverlay.classList.remove('show');
}

function renderRegenerateModal(unit, kind) {
  const { prompt } = findCompiled(unit.key);
  const images = state.images.slice(0, 3);
  const references = images
    .map(
      (image, index) => `<label class="regen-ref">
        <input type="checkbox" data-regen-ref="${index}" checked>
        <img src="${esc(image.previewUrl ?? image.url)}" alt="${esc(image.name)}">
        <span>${esc(image.name)}</span>
      </label>`,
    )
    .join('');
  return `
    <div class="pm-mode ${images.length ? 'image' : 'text'}">
      <div><b>${images.length ? '图生图' : '文生图'}</b><span>${images.length ? '可勾选下方参考图，最多使用 3 张' : '本次没有参考图，将按提示词生成'}</span></div>
      <span class="pm-ratio">${esc(unit.ratio)}</span>
    </div>
    ${images.length ? `<div class="regen-refs">${references}</div>` : '<p class="context-empty">暂无商品图参考</p>'}
    <div class="sec-t">生图提示词 <span class="tag tag-prompt">可编辑</span></div>
    <textarea class="inp prompt-edit" data-regen-field="prompt" rows="10" aria-label="生图提示词">${esc(prompt?.prompt ?? '')}</textarea>
    <div class="sec-t">负向提示词</div>
    <textarea class="inp prompt-edit" data-regen-field="negativePrompt" rows="3" aria-label="负向提示词">${esc(prompt?.negativePrompt ?? '')}</textarea>
    <p class="settings-note">修改只影响这次重新生成，不会改动已保存的方案。</p>`;
}

function openRegenerateModal(kind, key) {
  const unit = findUnit(kind, key);
  const { prompt } = findCompiled(key);
  if (!unit || !prompt) {
    showToast('缺少图位提示词，请先生成提示词', true);
    return;
  }
  if (!state.activeJobId) {
    showToast('请先生成本套图片，再单张重新生成', true);
    return;
  }
  regenTarget = { kind, key };
  regenTitle.textContent = `重新生成 · ${kind === 'main' ? '主图' : '详情'} ${unit.order}`;
  regenSub.textContent = `${unit.name} · ${unit.ratio} · 修改后确认提交`;
  regenBody.innerHTML = renderRegenerateModal(unit, kind);
  regenSubmit.disabled = false;
  regenSubmit.textContent = '确认并重新生成';
  regenOverlay.classList.add('show');
}

function closeRegenerateModal() {
  regenOverlay.classList.remove('show');
  regenTarget = null;
}

async function submitRegenerate() {
  if (!regenTarget) return;
  const prompt = regenBody.querySelector('[data-regen-field="prompt"]')?.value?.trim() ?? '';
  const negativePrompt = regenBody.querySelector('[data-regen-field="negativePrompt"]')?.value ?? '';
  if (!prompt) {
    showToast('生图提示词不能为空', true);
    return;
  }
  const referenceImages = [...regenBody.querySelectorAll('[data-regen-ref]')]
    .filter((input) => input.checked)
    .map((input) => state.images[Number(input.dataset.regenRef)])
    .filter(Boolean)
    .slice(0, 3)
    .map((image) => image.previewUrl ?? image.url);
  const target = regenTarget;
  regenSubmit.disabled = true;
  regenSubmit.textContent = '生成中…';
  try {
    const ok = await regenerateImage(target.key, { prompt, negativePrompt, referenceImages });
    if (ok) closeRegenerateModal();
  } finally {
    regenSubmit.disabled = false;
    regenSubmit.textContent = '确认并重新生成';
  }
}

function jobStatusLabel(status) {
  if (status === 'succeeded') return '完成';
  if (status === 'partial') return '部分完成';
  if (status === 'blocked') return '输入缺失';
  return '失败';
}

function renderHistoryMarketing(record) {
  const marketing = record.compiled?.marketing;
  if (!marketing) return '<p class="context-empty">这条记录没有保存营销文案。</p>';
  return `<div class="history-mkt">
    <div class="mkt-row"><span class="mkt-k">商品标题</span><span class="mkt-v">${esc(marketing.title)}</span></div>
    <div class="mkt-row"><span class="mkt-k">短描述</span><span class="mkt-v">${esc(marketing.shortDescription)}</span></div>
    <div class="mkt-row"><span class="mkt-k">核心卖点</span><span class="mkt-v">${(marketing.bullets ?? []).map((item) => esc(item)).join('；')}</span></div>
    <div class="mkt-row"><span class="mkt-k">详情引导</span><span class="mkt-v">${esc(marketing.detailIntro ?? '')}</span></div>
    <div class="mkt-row"><span class="mkt-k">关键词</span><span class="mkt-v">${(marketing.keywords ?? []).map((item) => esc(item)).join(' / ')}</span></div>
  </div>`;
}

function taskNo(record) {
  return `#${String(record.id ?? '').slice(0, 8).toUpperCase()}`;
}

function renderHistoryDetail(record) {
  const images = record.items.filter((item) => item.image);
  const errors = [...new Set(record.items.map((item) => item.error).filter(Boolean))];
  const keyHint = errors.some((error) => /API key format|AuthenticationError|401/i.test(String(error)))
    ? '火山引擎接口返回鉴权失败：请检查「模型与密钥」中的接入方式、Base URL 和 Key 是否匹配。Agent Plan 用 /api/plan/v3 + 专属 Key，标准 API 用 /api/v3 + 普通方舟 Key，Coding Plan 用 /api/coding/v3 + Coding Key，三者不能混用。'
    : '';
  const sizeHint = errors.some((error) => /image area must be at least 921600/i.test(String(error)))
    ? '详情图 3:4 的旧尺寸映射为 768×1024，低于 Seedream 要求的最小面积 921600 像素。已改为 864×1152，重新生成这套图即可成功。'
    : '';
  const items = record.items
    .map((item) => `<div class="history-item">
      ${item.image
        ? `<button class="history-item-img" data-history-image data-src="${esc(item.image)}" title="预览${esc(item.name)}"><img src="${esc(item.image)}" alt="${esc(item.name)}"></button>`
        : '<div class="history-item-img empty">×</div>'}
      <div class="history-item-meta"><b>${esc(item.name)}</b><span>${esc(item.unitKey)} · ${esc(item.role)}</span><span>${item.error ? esc(item.error) : item.image ? '已生成' : '未生成'}</span></div>
    </div>`)
    .join('');
  return `<button class="btn btn-sm history-back" data-action="history-back">← 返回历史</button>
    <div class="history-detail-summary">
      <div><span>任务编号</span><b title="${esc(record.id)}">${esc(taskNo(record))}</b></div>
      <div><span>状态</span><b>${jobStatusLabel(record.status)}</b></div>
      <div><span>模型</span><b>${esc(record.model ? `${record.provider} · ${record.model}` : record.provider)}</b></div>
      <div><span>成图</span><b>${images.length} 张</b></div>
      <div><span>时间</span><b>${formatShanghaiDateTime(record.createdAt)}</b></div>
    </div>
    ${errors.length ? `<div class="notice"><span>!</span><span>失败原因：${errors.map(esc).join('；')}</span></div>` : ''}
    ${keyHint ? `<div class="notice"><span>i</span><span>${esc(keyHint)}</span></div>` : ''}
    ${sizeHint ? `<div class="notice"><span>i</span><span>${esc(sizeHint)}</span></div>` : ''}
    ${record.resumeBlocked ? `<p class="context-empty">${esc(record.resumeBlocked)}</p>` : ''}
    <div class="sec-t">营销文案</div>
    ${renderHistoryMarketing(record)}
    <div class="sec-t">图位与成图 <span class="tag tag-direct">点击图片预览</span></div>
    <div class="history-items">${items || '<p class="context-empty">没有图位记录。</p>'}</div>`;
}

function renderHistoryList() {
  if (!state.history.length) {
    return '<p class="context-empty">还没有生成记录，先在提示词生成页「生成本套」。</p>';
  }
  const toolbar = `<div class="history-toolbar"><span>共 ${state.history.length} 个任务</span><button class="btn btn-sm" data-action="clear-history">清除全部</button></div>`;
  return toolbar + state.history
    .map((record) => {
      const images = record.items.filter((item) => item.image);
      const thumbs = images
        .slice(0, 6)
        .map(
          (item) =>
            `<button class="history-thumb" data-history-image data-src="${esc(item.image)}" title="预览 ${esc(item.name)}"><img src="${esc(item.image)}" alt="${esc(item.name)}"></button>`,
        )
        .join('');
      return `<article class="history-card" data-history-task="${esc(record.id)}" tabindex="0" role="button" aria-label="查看 ${esc(record.productName)} 任务详情">
        <div class="history-head">
          <span class="history-name">${esc(record.productName)}</span>
          <span class="history-status ${esc(record.status)}">${jobStatusLabel(record.status)}</span>
        </div>
        <div class="history-sub">
          <span title="${esc(record.id)}">任务 ${esc(taskNo(record))}</span>
          <span>${esc(record.provider)}</span>
          <span>${images.length} 张成图</span>
          <span>${formatShanghaiDateTime(record.createdAt)}</span>
          <span class="history-detail-link">查看详情 →</span>
        </div>
        <div class="history-thumbs">${thumbs || '<span class="context-empty">无成图</span>'}</div>
      </article>`;
    })
    .join('');
}

function openImagePreview(src, context = null) {
  if (!src) return;
  lightboxContext = context;
  lightboxImage.src = src;
  lightboxActions.hidden = !context;
  imageLightbox.classList.add('show');
}

function openResultPreview(kind, key) {
  const src = state.composed[key] ?? state.generated[key];
  if (!src) return;
  openImagePreview(src, { kind, key });
}

function closeImagePreview() {
  imageLightbox.classList.remove('show');
  lightboxImage.removeAttribute('src');
  lightboxContext = null;
  lightboxActions.hidden = true;
}

function openHistoryDetail(id) {
  const record = state.history.find((item) => item.id === id);
  if (!record) return;
  dwTitle.textContent = record.productName;
  dwSub.textContent = `${jobStatusLabel(record.status)} · ${formatShanghaiDateTime(record.createdAt)}`;
  dwBody.innerHTML = renderHistoryDetail(record);
  drawer.classList.add('open');
  overlay.classList.add('show');
}

async function clearHistory() {
  if (!state.history.length) return;
  if (!window.confirm(`确定清除 ${state.history.length} 条历史记录？已生成图片文件会保留。`)) return;
  try {
    const result = await api('/api/jobs', { method: 'DELETE' });
    state.history = [];
    dwTitle.textContent = '历史生成记录';
    dwSub.textContent = `0 个任务 · 成图已落盘，可下载复用`;
    dwBody.innerHTML = renderHistoryList();
    showToast(`已清除 ${result.removed ?? 0} 条历史记录`);
  } catch (error) {
    showToast(error.message || '清除历史记录失败', true);
  }
}

async function openHistoryDrawer() {
  state.busy = true;
  updateChrome();
  try {
    state.history = await api('/api/jobs');
    dwTitle.textContent = '历史生成记录';
    dwSub.textContent = `${state.history.length} 个任务 · 成图已落盘，可下载复用`;
    dwBody.innerHTML = renderHistoryList();
    drawer.classList.add('open');
    overlay.classList.add('show');
  } catch (error) {
    showToast(error.message || '读取历史记录失败', true);
  } finally {
    state.busy = false;
    updateChrome();
  }
}

function openJobStream(jobId) {
  const stream = new EventSource(`/api/jobs/${jobId}/events`);
  let finished = false;

  stream.onmessage = (message) => {
    let event;
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    if (event.type === 'item.start' && event.item) {
      state.jobItems[event.item.unitKey] = 'running';
      render();
    } else if (event.type === 'item.done' && event.item) {
      state.generated[event.item.unitKey] = event.data?.image;
      state.jobItems[event.item.unitKey] = 'done';
      render();
    } else if (event.type === 'item.fail' && event.item) {
      state.jobItems[event.item.unitKey] = 'failed';
      render();
    } else if (event.type === 'job.done') {
      finished = true;
      state.jobActive = false;
      state.maxStep = Math.max(state.maxStep, 6);
      stream.close();
      const done = Number(event.data?.done ?? 0);
      const failed = Number(event.data?.failed ?? 0);
      showToast(failed > 0 ? `生成完成：成功 ${done} · 失败 ${failed}` : `已生成 ${done} 张，可进入「生成结果」`);
      render();
    }
  };

  stream.onerror = () => {
    if (!finished) {
      stream.close();
      state.jobActive = false;
      showToast('任务连接中断，请重试', true);
    }
  };
}

function makeComposeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1000)}`;
}

function ratioAspect(ratio) {
  const [w, h] = String(ratio || '1:1').split(':').map((part) => Number(part));
  return `${w > 0 ? w : 1} / ${h > 0 ? h : 1}`;
}

function clampValue(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function composeFontStack(fontFamily) {
  return COMPOSE_FONT_STACKS[fontFamily] ?? COMPOSE_FONT_STACKS.sans;
}

function hexToRgba(hex, opacity) {
  const safe = /^#[0-9a-f]{6}$/i.test(String(hex)) ? String(hex) : '#ffffff';
  const r = Number.parseInt(safe.slice(1, 3), 16);
  const g = Number.parseInt(safe.slice(3, 5), 16);
  const b = Number.parseInt(safe.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${clampValue(Number(opacity), 0, 1)})`;
}

function composeTextBlock(overrides = {}) {
  return {
    type: 'text',
    id: makeComposeId('text'),
    x: 0.06,
    y: 0.72,
    width: 0.66,
    text: '',
    fontFamily: 'sans',
    fontSize: 36,
    fontWeight: 600,
    color: '#111827',
    align: 'left',
    lineHeight: 1.35,
    ...overrides,
  };
}

function composeRectBlock(overrides = {}) {
  return {
    type: 'rect',
    id: makeComposeId('rect'),
    x: 0,
    y: 0.68,
    width: 1,
    height: 0.32,
    fill: '#ffffff',
    opacity: 0.86,
    radius: 0,
    ...overrides,
  };
}

function composeTableBlock(overrides = {}) {
  return {
    type: 'table',
    id: makeComposeId('table'),
    x: 0.08,
    y: 0.18,
    width: 0.55,
    rows: [['规格', '说明'], ['容量', '320ml'], ['材质', '哑光陶瓷']],
    header: true,
    fontSize: 20,
    color: '#111827',
    borderColor: '#d1d5db',
    fill: '#ffffff',
    opacity: 0.92,
    ...overrides,
  };
}

/** 根据当前图位文案层生成一份可编辑的默认排版，坐标均为 0–1 比例。 */
function defaultComposeBlocks(copy, visual) {
  const blocks = [];
  const primary = visual?.palette?.find((item) => item.role === 'primary')?.hex ?? '#1f2937';
  const bullets = (copy?.bullets ?? []).filter(Boolean);
  const hasText = Boolean(copy?.headline || copy?.subhead || bullets.length || copy?.price);
  if (!hasText) return blocks;

  blocks.push(composeRectBlock({ x: 0, y: 0.68, width: 1, height: 0.32, fill: '#ffffff', opacity: 0.86, radius: 0 }));
  if (copy.headline) {
    blocks.push(composeTextBlock({
      x: 0.06, y: 0.72, width: 0.64, text: copy.headline,
      fontFamily: 'serif', fontSize: 52, fontWeight: 700, color: primary, align: 'left', lineHeight: 1.3,
    }));
  }
  if (copy.subhead) {
    blocks.push(composeTextBlock({
      x: 0.06, y: 0.83, width: 0.72, text: copy.subhead,
      fontFamily: 'sans', fontSize: 28, fontWeight: 400, color: '#374151', align: 'left', lineHeight: 1.35,
    }));
  }
  if (bullets.length) {
    blocks.push(composeTextBlock({
      x: 0.06, y: 0.89, width: 0.78, text: bullets.map((item) => `• ${item}`).join('\n'),
      fontFamily: 'sans', fontSize: 22, fontWeight: 400, color: '#4b5563', align: 'left', lineHeight: 1.4,
    }));
  }
  if (copy.price) {
    blocks.push(composeTextBlock({
      x: 0.74, y: 0.72, width: 0.2, text: copy.price,
      fontFamily: 'display', fontSize: 44, fontWeight: 800, color: primary, align: 'right', lineHeight: 1.2,
    }));
  }
  return blocks;
}

function parseComposeRows(text) {
  const rows = String(text ?? '')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (line.includes('\t') ? line.split('\t') : line.split(/\s*\|\s*/)).map((cell) => cell.trim()).slice(0, 6))
    .slice(0, 12);
  return rows.length ? rows : [['']];
}

function composeRowsText(rows) {
  return (rows ?? []).map((row) => row.join('\t')).join('\n');
}

function composeBlockLabel(block) {
  if (block.type === 'text') {
    const text = block.text.replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 16) : '空文字';
  }
  if (block.type === 'rect') return '色块 / 遮罩';
  return '规格 / 成分表';
}

function renderComposeBlockElement(block) {
  const selected = block.id === state.composeEditor.selectedId ? ' is-selected' : '';
  const position = `left:${(block.x * 100).toFixed(2)}%;top:${(block.y * 100).toFixed(2)}%;`;
  if (block.type === 'text') {
    return `<div class="cb cb-text${selected}" data-compose-block="${esc(block.id)}" style="${position}width:${(block.width * 100).toFixed(2)}%;font-family:${esc(composeFontStack(block.fontFamily))};font-size:${(block.fontSize / 10).toFixed(3)}cqw;font-weight:${block.fontWeight};color:${esc(block.color)};text-align:${block.align};line-height:${block.lineHeight}">${esc(block.text)}</div>`;
  }
  if (block.type === 'rect') {
    return `<div class="cb cb-rect${selected}" data-compose-block="${esc(block.id)}" style="${position}width:${(block.width * 100).toFixed(2)}%;height:${(block.height * 100).toFixed(2)}%;background:${esc(block.fill)};opacity:${block.opacity};border-radius:${(block.radius / 10).toFixed(2)}cqw"></div>`;
  }
  const rows = block.rows.length ? block.rows : [['']];
  const body = rows
    .map(
      (row, rowIndex) =>
        `<tr>${row.map((cell) => `<td class="${block.header && rowIndex === 0 ? 'th' : ''}">${cell ? esc(cell) : '&nbsp;'}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<div class="cb cb-table${selected}" data-compose-block="${esc(block.id)}" style="${position}width:${(block.width * 100).toFixed(2)}%;background:${hexToRgba(block.fill, block.opacity)};color:${esc(block.color)};--tbl-border:${esc(block.borderColor)};font-size:${(block.fontSize / 10).toFixed(3)}cqw"><table><tbody>${body}</tbody></table></div>`;
}

function renderComposeStage() {
  const editor = state.composeEditor;
  const blocks = editor.blocks.map(renderComposeBlockElement).join('');
  return `<div class="compose-stage" id="composeStage" style="aspect-ratio:${ratioAspect(editor.ratio)}">
    <img class="compose-base" src="${esc(editor.baseImage)}" alt="待合成底图">
    ${blocks}
    ${editor.blocks.length ? '' : '<div class="compose-empty">还没有文案层元素<br>从右侧添加文字、遮罩或规格表</div>'}
  </div>`;
}

function composePercentField(label, field, value, block) {
  return `<label class="compose-field"><span>${label}</span><input class="inp" type="number" step="1" data-compose-field="${field}" data-compose-id="${esc(block.id)}" value="${Math.round(value * 100)}"></label>`;
}

function renderComposeBlockForm(block) {
  const fontOptions = COMPOSE_FONT_OPTIONS
    .map(([value, label]) => `<option value="${value}" ${block.fontFamily === value ? 'selected' : ''}>${label}</option>`)
    .join('');
  const head = `<div class="compose-form-head"><b>${block.type === 'text' ? '文字层' : block.type === 'rect' ? '色块 / 遮罩' : '规格 / 成分表'}</b><span class="compose-form-actions"><button class="btn btn-sm" data-action="compose-layer-down" title="下移一层">↓ 下移</button><button class="btn btn-sm" data-action="compose-layer-up" title="上移一层">↑ 上移</button><button class="btn btn-sm" data-action="compose-delete">删除</button></span></div>`;
  if (block.type === 'text') {
    return `<div class="compose-form">
      ${head}
      <label class="compose-field compose-wide"><span>文案内容</span><textarea class="inp" rows="3" data-compose-field="text" data-compose-id="${esc(block.id)}" placeholder="输入要叠加的文字">${esc(block.text)}</textarea></label>
      <div class="compose-grid">
        <label class="compose-field"><span>字体</span><select class="inp" data-compose-field="fontFamily" data-compose-id="${esc(block.id)}">${fontOptions}</select></label>
        <label class="compose-field"><span>字号</span><input class="inp" type="number" min="8" max="200" step="1" data-compose-field="fontSize" data-compose-id="${esc(block.id)}" value="${block.fontSize}"></label>
        <label class="compose-field"><span>字重</span><select class="inp" data-compose-field="fontWeight" data-compose-id="${esc(block.id)}">${[300, 400, 500, 600, 700, 800, 900].map((value) => `<option value="${value}" ${block.fontWeight === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
        <label class="compose-field"><span>对齐</span><select class="inp" data-compose-field="align" data-compose-id="${esc(block.id)}"><option value="left" ${block.align === 'left' ? 'selected' : ''}>左对齐</option><option value="center" ${block.align === 'center' ? 'selected' : ''}>居中</option><option value="right" ${block.align === 'right' ? 'selected' : ''}>右对齐</option></select></label>
        <label class="compose-field"><span>颜色</span><input class="inp compose-color" type="color" data-compose-field="color" data-compose-id="${esc(block.id)}" value="${esc(block.color)}"></label>
        <label class="compose-field"><span>行高</span><input class="inp" type="number" min="1" max="3" step="0.05" data-compose-field="lineHeight" data-compose-id="${esc(block.id)}" value="${block.lineHeight}"></label>
        ${composePercentField('X 位置 %', 'xPercent', block.x, block)}
        ${composePercentField('Y 位置 %', 'yPercent', block.y, block)}
        ${composePercentField('宽度 %', 'widthPercent', block.width, block)}
      </div>
    </div>`;
  }
  if (block.type === 'rect') {
    return `<div class="compose-form">
      ${head}
      <div class="compose-grid">
        <label class="compose-field"><span>填充色</span><input class="inp compose-color" type="color" data-compose-field="fill" data-compose-id="${esc(block.id)}" value="${esc(block.fill)}"></label>
        <label class="compose-field"><span>透明度</span><input class="inp" type="number" min="0" max="1" step="0.05" data-compose-field="opacity" data-compose-id="${esc(block.id)}" value="${block.opacity}"></label>
        <label class="compose-field"><span>圆角</span><input class="inp" type="number" min="0" max="120" step="1" data-compose-field="radius" data-compose-id="${esc(block.id)}" value="${block.radius}"></label>
        ${composePercentField('X 位置 %', 'xPercent', block.x, block)}
        ${composePercentField('Y 位置 %', 'yPercent', block.y, block)}
        ${composePercentField('宽度 %', 'widthPercent', block.width, block)}
        ${composePercentField('高度 %', 'heightPercent', block.height, block)}
      </div>
      <p class="compose-hint">遮罩可以垫在文字下面，降低背景干扰；也可以单独作为色块/标注区。</p>
    </div>`;
  }
  return `<div class="compose-form">
    ${head}
    <label class="compose-field compose-wide"><span>表格内容</span><textarea class="inp compose-table-input" rows="5" data-compose-field="rowsText" data-compose-id="${esc(block.id)}" placeholder="每行一行，单元格用 Tab 或 | 分隔">${esc(composeRowsText(block.rows))}</textarea><span class="compose-hint">示例：容量 | 320ml（首行可作表头）</span></label>
    <label class="compose-check"><input type="checkbox" data-compose-field="header" data-compose-id="${esc(block.id)}" ${block.header ? 'checked' : ''}> 首行作为表头加粗</label>
    <div class="compose-grid">
      <label class="compose-field"><span>字号</span><input class="inp" type="number" min="8" max="120" step="1" data-compose-field="fontSize" data-compose-id="${esc(block.id)}" value="${block.fontSize}"></label>
      <label class="compose-field"><span>文字色</span><input class="inp compose-color" type="color" data-compose-field="color" data-compose-id="${esc(block.id)}" value="${esc(block.color)}"></label>
      <label class="compose-field"><span>边框色</span><input class="inp compose-color" type="color" data-compose-field="borderColor" data-compose-id="${esc(block.id)}" value="${esc(block.borderColor)}"></label>
      <label class="compose-field"><span>底色</span><input class="inp compose-color" type="color" data-compose-field="fill" data-compose-id="${esc(block.id)}" value="${esc(block.fill)}"></label>
      <label class="compose-field"><span>透明度</span><input class="inp" type="number" min="0" max="1" step="0.05" data-compose-field="opacity" data-compose-id="${esc(block.id)}" value="${block.opacity}"></label>
      ${composePercentField('X 位置 %', 'xPercent', block.x, block)}
      ${composePercentField('Y 位置 %', 'yPercent', block.y, block)}
      ${composePercentField('宽度 %', 'widthPercent', block.width, block)}
    </div>
  </div>`;
}

function renderComposeSide() {
  const editor = state.composeEditor;
  const block = editor.blocks.find((item) => item.id === editor.selectedId) ?? null;
  const layers = editor.blocks
    .map(
      (item, index) => `<button type="button" class="compose-layer ${item.id === editor.selectedId ? 'is-selected' : ''}" data-action="compose-select" data-id="${esc(item.id)}">
        <span class="cl-no">${index + 1}</span>
        <span class="cl-name">${esc(composeBlockLabel(item))}</span>
        <span class="cl-type">${item.type === 'text' ? '文字' : item.type === 'rect' ? '遮罩' : '表格'}</span>
      </button>`,
    )
    .join('');
  return `<div class="compose-side-head">
      <span>图层</span>
      <div class="compose-add-row">
        <button class="btn btn-sm" data-action="compose-add-text">＋ 文字</button>
        <button class="btn btn-sm" data-action="compose-add-rect">＋ 遮罩</button>
        <button class="btn btn-sm" data-action="compose-add-table">＋ 规格表</button>
      </div>
    </div>
    <div class="compose-layers">${layers || '<p class="context-empty">还没有图层</p>'}</div>
    ${block ? renderComposeBlockForm(block) : '<p class="compose-hint">点击画布上的元素或上方图层进行编辑；拖动元素可移动位置。</p>'}
    <p class="settings-note">合成只叠加文案层，不会重新画底图；文字、表格和遮罩都以矢量层保存。</p>`;
}

function renderComposeEditor() {
  const editor = state.composeEditor;
  if (!editor.open) return;
  const unit = findUnit(editor.kind, editor.unitKey);
  const kindLabel = editor.kind === 'main' ? '主图' : '详情';
  const saveButton = document.querySelector('[data-action="compose-save"]');
  if (saveButton) {
    saveButton.disabled = false;
    saveButton.textContent = '合成到图片';
  }
  composeTitle.textContent = `${kindLabel} ${unit?.order ?? ''} · ${unit?.name ?? '合成文案'}`;
  composeSub.textContent = `文案层合成 · 底图无文字 · ${editor.ratio} · 可编辑文字/字体/表格/遮罩`;
  composeBody.innerHTML = `<div class="compose-stage-wrap">${renderComposeStage()}</div><aside class="compose-side" id="composeSide">${renderComposeSide()}</aside>`;
  requestAnimationFrame(fitComposeStage);
}

function fitComposeStage() {
  if (!state.composeEditor.open) return;
  const wrap = composeBody.querySelector('.compose-stage-wrap');
  const stageEl = composeBody.querySelector('#composeStage');
  if (!wrap || !stageEl) return;
  const [rw, rh] = String(state.composeEditor.ratio || '1:1').split(':').map((part) => Number(part));
  const ratioW = rw > 0 ? rw : 1;
  const ratioH = rh > 0 ? rh : 1;
  const availW = Math.max(120, wrap.clientWidth - 36);
  const availH = Math.max(120, wrap.clientHeight - 36);
  const scale = Math.min(availW / ratioW, availH / ratioH);
  stageEl.style.width = `${Math.floor(ratioW * scale)}px`;
  stageEl.style.height = `${Math.floor(ratioH * scale)}px`;
}

function selectComposeBlock(id) {
  state.composeEditor.selectedId = id;
  composeBody.querySelectorAll('[data-compose-block]').forEach((element) => {
    element.classList.toggle('is-selected', element.dataset.composeBlock === id);
  });
  const side = composeBody.querySelector('#composeSide');
  if (side) side.innerHTML = renderComposeSide();
}

function openComposeEditor(kind, key) {
  if (textBakedInResult()) {
    showToast('文案已参与生图，本轮以最终成图为准；如需调整文案层，请返回图位确认关闭文案入图', true);
    return;
  }
  const unit = findUnit(kind, key);
  const baseImage = state.generated[key];
  const compiled = state.planResult?.compiled;
  if (!unit || !baseImage || !compiled) {
    showToast('请先生成这张图的底图', true);
    return;
  }
  const copy = findCompiled(key).copy;
  if (!copy) {
    showToast('提示词已变化，请先重新生成提示词再编辑文案层', true);
    return;
  }
  const saved = state.composeLayouts[key];
  const blocks = saved
    ? JSON.parse(JSON.stringify(saved.blocks ?? []))
    : defaultComposeBlocks(copy, compiled.globalVisual);
  state.composeEditor = {
    open: true,
    unitKey: key,
    kind,
    ratio: unit.ratio || '1:1',
    blocks,
    selectedId: blocks[0]?.id ?? null,
    baseImage,
    saving: false,
    dirty: false,
  };
  composeOverlay.classList.add('show');
  renderComposeEditor();
}

function closeComposeEditor() {
  state.composeEditor.open = false;
  state.composeEditor.saving = false;
  composeOverlay.classList.remove('show');
}

function addComposeBlock(type) {
  const editor = state.composeEditor;
  if (!editor.open) return;
  const block = type === 'text'
    ? composeTextBlock({ text: '输入文案', x: 0.08, y: 0.2, width: 0.6, fontFamily: 'sans', fontSize: 40, fontWeight: 700 })
    : type === 'rect'
      ? composeRectBlock({ x: 0.05, y: 0.62, width: 0.9, height: 0.32, fill: '#ffffff', opacity: 0.88, radius: 12 })
      : composeTableBlock({ x: 0.08, y: 0.18, width: 0.55, rows: [['规格', '说明'], ['容量', '320ml'], ['材质', '哑光陶瓷']] });
  editor.blocks.push(block);
  editor.selectedId = block.id;
  editor.dirty = true;
  renderComposeEditor();
}

function deleteComposeBlock() {
  const editor = state.composeEditor;
  if (!editor.selectedId) return;
  editor.blocks = editor.blocks.filter((block) => block.id !== editor.selectedId);
  editor.selectedId = editor.blocks[0]?.id ?? null;
  editor.dirty = true;
  renderComposeEditor();
}

function moveComposeBlock(direction) {
  const editor = state.composeEditor;
  const index = editor.blocks.findIndex((block) => block.id === editor.selectedId);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= editor.blocks.length) return;
  [editor.blocks[index], editor.blocks[next]] = [editor.blocks[next], editor.blocks[index]];
  editor.dirty = true;
  renderComposeEditor();
}

function resetComposeBlocks() {
  const editor = state.composeEditor;
  if (!editor.open) return;
  const copy = findCompiled(editor.unitKey).copy;
  editor.blocks = defaultComposeBlocks(copy, state.planResult?.compiled?.globalVisual);
  editor.selectedId = editor.blocks[0]?.id ?? null;
  editor.dirty = true;
  renderComposeEditor();
  showToast('已恢复默认排版');
}

function updateComposeBlockField(target, { rerender = false } = {}) {
  const editor = state.composeEditor;
  if (!editor.open) return;
  const block = editor.blocks.find((item) => item.id === target.dataset.composeId);
  if (!block) return;
  const field = target.dataset.composeField;
  const raw = target.value;
  if (field === 'text') {
    block.text = raw;
    const element = composeBody.querySelector(`[data-compose-block="${block.id}"]`);
    if (element) element.textContent = raw;
  } else if (field === 'rowsText') {
    block.rows = parseComposeRows(raw);
  } else if (field === 'header') {
    block.header = Boolean(target.checked);
  } else if (field === 'opacity') {
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    block.opacity = clampValue(value, 0, 1);
    const element = composeBody.querySelector(`[data-compose-block="${block.id}"]`);
    if (element) element.style.opacity = String(block.opacity);
  } else if (field === 'fontFamily' || field === 'align') {
    block[field] = raw;
  } else if (field === 'color' || field === 'fill' || field === 'borderColor') {
    block[field] = raw;
  } else {
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    if (field === 'fontSize') block.fontSize = clampValue(value, 8, 200);
    else if (field === 'fontWeight') block.fontWeight = clampValue(value, 300, 900);
    else if (field === 'lineHeight') block.lineHeight = clampValue(value, 1, 3);
    else if (field === 'radius') block.radius = clampValue(value, 0, 120);
    else if (field === 'xPercent') block.x = clampValue(value, -50, 150) / 100;
    else if (field === 'yPercent') block.y = clampValue(value, -50, 150) / 100;
    else if (field === 'widthPercent') block.width = clampValue(value, 2, 150) / 100;
    else if (field === 'heightPercent') block.height = clampValue(value, 2, 150) / 100;
    else return;
  }
  editor.dirty = true;
  if (rerender) renderComposeEditor();
}

async function saveComposition() {
  const editor = state.composeEditor;
  if (!editor.open || editor.saving) return;
  const copy = findCompiled(editor.unitKey).copy;
  const globalVisual = state.planResult?.compiled?.globalVisual;
  if (!copy || !globalVisual) {
    showToast('这条图位缺少文案层数据', true);
    return;
  }
  editor.saving = true;
  const button = document.querySelector('[data-action="compose-save"]');
  if (button) {
    button.disabled = true;
    button.textContent = '合成中…';
  }
  try {
    const layout = { ratio: editor.ratio, blocks: editor.blocks.map((block) => ({ ...block })) };
    const result = await api('/api/compose', {
      method: 'POST',
      body: JSON.stringify({
        image: editor.baseImage,
        copy,
        globalVisual,
        ratio: editor.ratio,
        layout,
      }),
    });
    state.composed[editor.unitKey] = result.url;
    state.composeLayouts[editor.unitKey] = JSON.parse(JSON.stringify(layout));
    closeComposeEditor();
    render();
    showToast('文案层已合成；点 T 可继续编辑');
  } catch (error) {
    editor.saving = false;
    if (button) {
      button.disabled = false;
      button.textContent = '合成到图片';
    }
    showToast(error.message || '文案合成失败', true);
  }
}

async function regenerateImage(unitKey, overrides = {}) {
  if (!state.activeJobId) {
    showToast('请先生成本套图片，再单张重新生成', true);
    return false;
  }
  state.busy = true;
  state.progressText = '正在重新生成这张图…';
  updateChrome();
  try {
    const compiled = findCompiled(unitKey);
    const response = await api(`/api/jobs/${state.activeJobId}/regenerate`, {
      method: 'POST',
      body: JSON.stringify({
        unitKey,
        prompt: overrides.prompt ?? compiled.prompt?.prompt,
        negativePrompt: overrides.negativePrompt ?? compiled.prompt?.negativePrompt,
        referenceImages: overrides.referenceImages
          ?? state.images.slice(0, 3).map((image) => image.previewUrl ?? image.url),
        hdImages: hdImagesEnabled(),
      }),
    });
    state.generated[unitKey] = response.image;
    state.jobItems[unitKey] = 'done';
    render();
    showToast('已重新生成这张图');
    return true;
  } catch (error) {
    showToast(error.message || '单张重生失败', true);
    return false;
  } finally {
    state.busy = false;
    state.progressText = '';
    updateChrome();
  }
}

async function generateImages() {
  if (!ensureImageModelReady()) return;
  if (!state.planResult?.compiled) {
    showToast('先生成策略再生成图片', true);
    return;
  }
  if (state.compiledStale) {
    showToast('策略或图位参与范围已修改，请先重新生成提示词', true);
    return;
  }
  if (state.jobActive) {
    showToast('已有生成任务进行中', true);
    return;
  }
  // 提示词只生成了一部分时，compiled.prompts 里根本没有缺失图位，勾选和计费都会静默少几张。
  // 这里按「参与生成的图位」兜底校验，缺任何一张都阻止生图并回到提示词页。
  const missingPrompts = missingPromptUnits();
  if (missingPrompts.length) {
    showToast(`还有 ${missingPrompts.length} 个图位没有提示词，已阻止生图；请先补齐提示词`, true);
    if (state.step !== 5) await goStep(5);
    render();
    return;
  }
  ensurePromptSelection();
  const selectedKeys = selectedPromptKeys();
  if (!selectedKeys.length) {
    showToast('先勾选至少一条要生成的提示词', true);
    return;
  }
  state.busy = true;
  state.progressText = '正在提交生图任务…';
  updateChrome();
  try {
    const response = await api('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({
        productName: state.product.name,
        compiled: state.planResult.compiled,
        // 火山方舟等网关要求公网 URL 或 Base64；本地 /uploads 不是公网地址，优先传 data URL。
        referenceImages: state.images.slice(0, 3).map((image) => image.previewUrl ?? image.url),
        suiteId: state.planResult.suiteId,
        limits: generationLimits(),
        selectedUnitKeys: selectedKeys,
        hdImages: hdImagesEnabled(),
      }),
    });
    state.generated = {};
    state.jobItems = {};
    state.generationScope = response.scope ?? null;
    const scope = state.generationScope;
    const selectedSet = new Set(selectedKeys);
    const counts = { main: 0, detail: 0 };
    for (const prompt of state.planResult.compiled.prompts) {
      if (!selectedSet.has(prompt.unitKey)) {
        state.jobItems[prompt.unitKey] = 'skipped';
        continue;
      }
      const limit = scope?.enabled
        ? prompt.kind === 'main' ? scope.maxMain : scope.maxDetail
        : Number.POSITIVE_INFINITY;
      counts[prompt.kind] += 1;
      state.jobItems[prompt.unitKey] = counts[prompt.kind] <= limit ? 'queued' : 'skipped';
    }
    state.jobActive = true;
    state.activeJobId = response.jobId;
    render();
    openJobStream(response.jobId);
  } catch (error) {
    showToast(error.message || '创建任务失败', true);
  } finally {
    state.busy = false;
    state.progressText = '';
    updateChrome();
  }
}

async function generateAndView() {
  if (!state.planResult?.compiled) {
    showToast('先生成提示词', true);
    return;
  }
  ensurePromptSelection();
  if (!selectedPromptKeys().length) {
    showToast('先勾选至少一条要生成的提示词', true);
    return;
  }
  if (!state.jobActive) await generateImages();
  if (state.jobActive) await goStep(6);
}

async function regenerateMarketing() {
  const result = state.planResult;
  if (!result?.compiled || state.busy || state.jobActive) return;
  const strategySelling = [
    ...new Set((result.strategy?.units ?? []).map((unit) => unit.sellingPoint).filter(Boolean)),
  ];
  const points = selectedPoints();
  beginAction('regenerate-marketing', 'AI 正在重新生成营销文案…');
  render();
  try {
    const data = await api('/api/marketing', {
      method: 'POST',
      body: JSON.stringify({
        brief: buildBrief(),
        selectedSellingPoints: points.map((point) => ({
          text: point.text,
          dimensionKey: point.dimensionKey,
          evidenceIds: point.evidenceIds,
        })),
        ...(strategySelling.length ? { selling: strategySelling } : {}),
        ...(result.suiteId ? { suiteId: result.suiteId } : {}),
      }),
    });
    if (!data.marketing) throw new Error('模型没有返回营销文案');
    state.planResult.compiled.marketing = data.marketing;
    showToast('营销文案已重新生成');
  } catch (error) {
    showToast(error.message || '营销文案重新生成失败', true);
  } finally {
    endAction();
    render();
  }
}

async function copyMarketing() {
  const marketing = state.planResult?.compiled?.marketing;
  if (!marketing) {
    showToast('先生成策略再复制', true);
    return;
  }
  try {
    await navigator.clipboard.writeText(JSON.stringify(marketing, null, 2));
    showToast('营销文案包已复制');
  } catch {
    showToast('浏览器未授权剪贴板，请手动复制', true);
  }
}

function downloadImage(unitKey) {
  const url = state.composed[unitKey] ?? state.generated[unitKey];
  if (!url) return;
  const plan = state.planResult?.plan;
  const all = [...(plan?.main.order ?? []), ...(plan?.detail.order ?? [])];
  const unit = all.find((item) => item.key === unitKey);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${unit?.name ?? unitKey}.${state.composed[unitKey] ? 'svg' : 'png'}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function exportSuite() {
  if (state.busy || state.jobActive) return;
  const result = state.planResult;
  if (!result?.plan) return;
  const files = [];
  for (const [kind, units] of [
    ['main', result.plan.main.order],
    ['detail', result.plan.detail.order],
  ]) {
    for (const unit of units) {
      const image = state.composed[unit.key] ?? state.generated[unit.key];
      if (!image) continue;
      const prompt = result.compiled?.prompts?.find((item) => item.unitKey === unit.key)?.prompt;
      files.push({
        unitKey: unit.key,
        name: unit.name,
        kind,
        image,
        ...(prompt ? { prompt } : {}),
      });
    }
  }
  if (!files.length) {
    showToast('还没有可导出的成图', true);
    return;
  }

  state.busy = true;
  state.progressText = '正在打包整套成图与营销文案…';
  updateChrome();
  try {
    const marketing = result.compiled?.marketing;
    const blob = await apiBlob('/api/export', {
      method: 'POST',
      body: JSON.stringify({
        productName: state.product.name || 'ListingFoundry',
        files,
        ...(marketing ? { marketing } : {}),
      }),
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.product.name || 'ListingFoundry'}-套图.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    openExportGuide(files.length);
  } catch (error) {
    showToast(error.message || '导出失败', true);
  } finally {
    state.busy = false;
    state.progressText = '';
    updateChrome();
  }
}

document.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
  if (target instanceof HTMLTextAreaElement && target.hasAttribute('data-autogrow')) {
    target.style.height = 'auto';
    target.style.height = `${target.scrollHeight + 2}px`;
  }

  if (target.dataset.composeField && state.composeEditor.open) {
    updateComposeBlockField(target, { rerender: false });
    return;
  }
  if (target.dataset.settingBodyFont !== undefined || target.dataset.settingTitleFont !== undefined) {
    const isBody = target.dataset.settingBodyFont !== undefined;
    const min = isBody ? 12 : 16;
    const max = isBody ? 20 : 36;
    const value = Number(target.value);
    if (Number.isFinite(value) && value >= min && value <= max) {
      if (isBody) appSettings.bodyFontSize = Math.round(value);
      else appSettings.titleFontSize = Math.round(value);
      applyFontSize();
      saveSettings();
    }
    return;
  }
  if (target.dataset.field) {
    const field = target.dataset.field;
    if (field === 'textInImage') {
      state.textInImage = target.checked;
      state.compiledStale = Boolean(state.planResult?.compiled);
      state.generated = {};
      state.composed = {};
      state.composeLayouts = {};
      state.activeJobId = null;
      render();
      showToast(
        target.checked
          ? '文案将参与生图；下一步会重新生成带文案的提示词'
          : '已关闭文案入图；下一步会重新生成纯底图提示词',
      );
      return;
    }
    if (field === 'hdImages') {
      if (!isAutoImageResolution()) return;
      state.hdImages = target.checked;
      render();
      showToast(target.checked
        ? '已开启高清图片：按「自动」档位分辨率 ×2 输出（最长边 4096）'
        : '已关闭高清图片，恢复「自动」档位尺寸');
      return;
    }
    if (field === 'usePrice') state.product.usePrice = target.checked;
    else if (field === 'usePromo') {
      state.product.usePromo = target.checked;
      render();
      return;
    } else {
      state.product[field] = target.value;
      if (field === 'priceText') state.product.usePrice = target.value.trim().length > 0;
    }
    updateChrome();
    return;
  }
  if (target.dataset.briefField) {
    const field = target.dataset.briefField;
    state.brief[field] = target.value;
    if (field === 'description') {
      state.descriptionSource = 'user';
      invalidateDownstream();
    }
    return;
  }
  if (target.dataset.paletteHex !== undefined) {
    const row = target.closest('[data-palette-row]');
    const hex = target.value.trim();
    if (row && /^#[0-9a-f]{6}$/i.test(hex)) {
      const color = row.querySelector('[data-palette-color]');
      const dot = row.querySelector('[data-palette-dot]');
      if (color) color.value = hex;
      if (dot) dot.style.background = hex;
    }
    return;
  }
  if (target.dataset.paletteColor !== undefined) {
    const row = target.closest('[data-palette-row]');
    if (row) {
      const hex = row.querySelector('[data-palette-hex]');
      const dot = row.querySelector('[data-palette-dot]');
      if (hex) hex.value = target.value;
      if (dot) dot.style.background = target.value;
    }
    return;
  }
  if (target.dataset.tagInput !== undefined) {
    const editor = target.closest('[data-tag-editor]');
    if (editor) {
      openTagMenu(editor);
      filterTagOptions(editor, target.value);
    }
    return;
  }
  if (target.dataset.autogrow !== undefined) {
    target.style.height = 'auto';
    target.style.height = `${Math.min(target.scrollHeight + 2, 420)}px`;
  }
  if (target.dataset.strategyField && state.strategyDraft) {
    const field = target.dataset.strategyField;
    const value = target.value;
    if (field === 'theme') state.strategyDraft.theme = value;
    else if (field === 'rationale') state.strategyDraft.rationale = value;
    else if (field === 'mood') state.strategyDraft.mood = splitStrategyList(value, 'comma');
    else if (field === 'backgroundHex') {
      state.strategyDraft.background.hex = value.trim();
      syncStrategyColorPreview();
    }
    else if (field === 'backgroundDescription') state.strategyDraft.background.description = value;
    else if (field === 'light') state.strategyDraft.light = value;
    else if (field === 'materials') state.strategyDraft.materials = splitStrategyList(value, 'comma');
    else if (field === 'texture') state.strategyDraft.texture = value;
    else if (field === 'composition') state.strategyDraft.composition = splitStrategyList(value);
    else if (field === 'avoid') state.strategyDraft.avoid = splitStrategyList(value);
    else if (field === 'consistencyRules') state.strategyDraft.consistencyRules = splitStrategyList(value);
    markPromptsStale();
    return;
  }
  if (target.dataset.unitField && state.strategyDraft) {
    const row = target.closest('[data-strategy-unit]');
    const unit = row ? state.strategyDraft.units.find((item) => item.unitKey === row.dataset.strategyUnit) : null;
    if (unit) unit[target.dataset.unitField] = target.value;
    markPromptsStale();
    return;
  }
  if (target.dataset.promptField && target.dataset.promptUnit) {
    const { prompt } = findCompiled(target.dataset.promptUnit);
    if (!prompt) return;
    if (target.dataset.promptField === 'prompt' || target.dataset.promptField === 'negativePrompt') {
      prompt[target.dataset.promptField] = target.value;
      if (target.dataset.promptField === 'prompt') {
        const row = [...document.querySelectorAll('.prompt-row')]
          .find((element) => element.dataset.unit === target.dataset.promptUnit);
        const preview = row?.querySelector('.pr-prompt');
        if (preview) preview.textContent = target.value;
      }
    }
    return;
  }
  if (target.dataset.candidateText && state.selling) {
    const point = state.selling.find((item) => item.id === target.dataset.candidateText);
    if (point) {
      point.text = target.value;
      invalidatePlanAfterSellingChange();
    }
    return;
  }
  if (target.dataset.sellingDraft !== undefined) {
    state.sellingDraft = target.value;
    return;
  }
  if (target.dataset.promptSelect) {
    togglePromptSelection(target.dataset.promptSelect);
    return;
  }
  if (target.dataset.candidateSelect) {
    toggleCandidate(target.dataset.candidateSelect);
  }
});

document.addEventListener('change', async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
  if (target.dataset.composeField && state.composeEditor.open) {
    updateComposeBlockField(target, { rerender: true });
    return;
  }
  if (target.dataset.networkEnabled !== undefined) {
    await setNetworkEnabled(target.checked);
    return;
  }
  if (target.dataset.unitParticipate !== undefined) {
    state.unitParticipation[target.dataset.unitParticipate] = target.checked;
    markPromptsStale();
    render();
    return;
  }
  if (target.id === 'f-files' && target.files) {
    await addFiles(target.files);
    target.value = '';
    return;
  }
  if (target.dataset.settingDefaultCategory !== undefined) {
    appSettings.defaultCategory = target.value;
    saveSettings();
    applyDefaultsIfPristine();
    return;
  }
  if (target.dataset.settingDefaultPlatform !== undefined) {
    appSettings.defaultPlatform = target.value;
    saveSettings();
    applyDefaultsIfPristine();
    return;
  }
  if (target.dataset.settingBodyFont !== undefined || target.dataset.settingTitleFont !== undefined) {
    const isBody = target.dataset.settingBodyFont !== undefined;
    const next = isBody
      ? clampFontSize(target.value, DEFAULT_SETTINGS.bodyFontSize, 12, 20)
      : clampFontSize(target.value, DEFAULT_SETTINGS.titleFontSize, 16, 36);
    if (isBody) appSettings.bodyFontSize = next;
    else appSettings.titleFontSize = next;
    target.value = String(next);
    applyFontSize();
    saveSettings();
    return;
  }
  if (target.dataset.settingMaxMain !== undefined) {
    appSettings.maxMain = clampSettingNumber(target.value, DEFAULT_SETTINGS.maxMain);
    appSettings.mainScope = 'limit';
    target.value = String(appSettings.maxMain);
    saveSettings();
    resetPromptSelectionAfterScopeChange();
    renderSettings();
    render();
    return;
  }
  if (target.dataset.settingMaxDetail !== undefined) {
    appSettings.maxDetail = clampSettingNumber(target.value, DEFAULT_SETTINGS.maxDetail);
    appSettings.detailScope = 'limit';
    target.value = String(appSettings.maxDetail);
    saveSettings();
    resetPromptSelectionAfterScopeChange();
    renderSettings();
    render();
    return;
  }
  if (target.dataset.modelTextProvider !== undefined) {
    const provider = target.value;
    const previousProvider = target.dataset.previousProvider;
    const profile = modelProviderProfile('text', provider);
    const label = TEXT_MODEL_PROVIDERS.find(([value]) => value === provider)?.[1] ?? provider;
    setModelProviderInputsDisabled('text', provider === 'none');
    const reasoning = document.querySelector('[data-model-text-reasoning]');
    if (reasoning) {
      const previous = reasoning.value;
      reasoning.innerHTML = settingOptions(reasoningOptions(provider, profile?.reasoningEffort ?? ''), '');
      const next = profile?.reasoningEffort
        || ([...reasoning.options].some((option) => option.value === previous) ? previous : '');
      reasoning.value = next;
    }
    const arkField = document.querySelector('[data-ark-plan-field="text"]');
    const arkNote = document.querySelector('[data-ark-plan-note="text"]');
    if (arkField) arkField.hidden = provider !== 'ark';
    if (arkNote) arkNote.hidden = provider !== 'ark';
    if (provider === 'none') {
      applyProviderProfile('text', provider, profile);
      target.dataset.previousProvider = provider;
      showToast('已切换为不使用文本模型，保存后生效');
      return;
    }
    if (provider === 'ark') {
      const planSelect = document.querySelector('[data-model-text-ark-plan]');
      const plan = profile?.arkPlan ?? planSelect?.value ?? 'standard';
      if (planSelect) planSelect.value = plan;
      applyArkPreset('text', plan);
      if (profile) applyProviderProfile('text', provider, profile);
      else setModelKeyPlaceholder('text', provider, null);
      target.dataset.previousProvider = provider;
      showToast(profile?.hasKey ? `已切换到已配置的${label}，保存后生效` : `${label}还没有配置 API Key，填写后才能使用`);
      return;
    }
    const nextPreset = TEXT_MODEL_PRESETS[provider];
    const prevPreset = TEXT_MODEL_PRESETS[previousProvider];
    const modelInput = document.querySelector('[data-model-text-model]');
    const baseInput = document.querySelector('[data-model-text-base]');
    if (profile) {
      applyProviderProfile('text', provider, profile);
    } else if (nextPreset) {
      if (modelInput) {
        modelInput.placeholder = nextPreset.model;
        if (!modelInput.value || modelInput.value === prevPreset?.model) modelInput.value = nextPreset.model;
      }
      if (baseInput) {
        baseInput.placeholder = nextPreset.base;
        if (!baseInput.value || baseInput.value === prevPreset?.base) baseInput.value = nextPreset.base;
      }
      setModelKeyPlaceholder('text', provider, null);
    }
    target.dataset.previousProvider = provider;
    showToast(profile?.hasKey ? `已切换到已配置的${label}，保存后生效` : `${label}还没有配置 API Key，填写后才能使用`);
    return;
  }
  if (target.dataset.modelImageProvider !== undefined) {
    const provider = target.value;
    const profile = modelProviderProfile('image', provider);
    const label = IMAGE_MODEL_PROVIDERS.find(([value]) => value === provider)?.[1] ?? provider;
    setModelProviderInputsDisabled('image', provider === 'none');
    const arkField = document.querySelector('[data-ark-plan-field="image"]');
    const arkNote = document.querySelector('[data-ark-plan-note="image"]');
    const resolutionField = document.querySelector('[data-image-resolution-field]');
    if (arkField) arkField.hidden = provider !== 'ark';
    if (arkNote) arkNote.hidden = provider !== 'ark';
    if (resolutionField) resolutionField.hidden = !IMAGE_RESOLUTION_OPTIONS[provider];
    if (provider === 'none') {
      setModelKeyPlaceholder('image', provider, profile);
      showToast('已切换为不使用图片模型，保存后生效');
      return;
    }
    const resolutionSelect = document.querySelector('[data-model-image-resolution]');
    if (resolutionSelect) {
      const options = IMAGE_RESOLUTION_OPTIONS[provider] ?? [['', '自动（由模型决定）']];
      resolutionSelect.innerHTML = settingOptions(options, profile?.resolution ?? '');
    }
    if (provider === 'ark') {
      const planSelect = document.querySelector('[data-model-image-ark-plan]');
      const plan = profile?.arkPlan ?? planSelect?.value ?? 'standard';
      if (planSelect) planSelect.value = plan;
      applyArkPreset('image', plan);
      if (profile) applyProviderProfile('image', provider, profile);
      else setModelKeyPlaceholder('image', provider, null);
    } else if (profile) {
      applyProviderProfile('image', provider, profile);
    } else {
      setModelKeyPlaceholder('image', provider, null);
    }
    showToast(profile?.hasKey ? `已切换到已配置的${label}，保存后生效` : `${label}还没有配置 API Key，填写后才能使用`);
    return;
  }
  if (target.dataset.modelTextArkPlan !== undefined) {
    applyArkPreset('text', target.value);
    return;
  }
  if (target.dataset.modelImageArkPlan !== undefined) {
    applyArkPreset('image', target.value);
    return;
  }
  if (target.dataset.field === 'categoryKey') {
    state.product.categoryKey = target.value;
    invalidateDownstream();
    state.maxStep = Math.min(state.maxStep, 1);
    render();
    return;
  }
  if (target.dataset.unitField && state.strategyDraft) {
    const row = target.closest('[data-strategy-unit]');
    const unit = row ? state.strategyDraft.units.find((item) => item.unitKey === row.dataset.strategyUnit) : null;
    if (unit) unit[target.dataset.unitField] = target.value;
    markPromptsStale();
    return;
  }
  if (target.dataset.imageRole) {
    const image = state.images.find((item) => item.id === target.dataset.imageRole);
    if (image) {
      image.role = target.value;
      invalidateDownstream();
      render();
    }
  }
});

document.addEventListener('click', async (event) => {
  const el = event.target instanceof Element ? event.target : null;
  if (!el) return;

  if (!el.closest('#restartDock')) restartDock?.classList.remove('open');
  closeOtherTagMenus(el.closest('[data-tag-editor]'));

  const tagToggle = el.closest('[data-action="toggle-tag-menu"]');
  if (tagToggle) {
    const editor = tagToggle.closest('[data-tag-editor]');
    if (editor) {
      const menu = editor.querySelector('[data-tag-menu]');
      if (menu?.hasAttribute('hidden')) {
        openTagMenu(editor);
        editor.querySelector('[data-tag-input]')?.focus();
      } else {
        closeTagMenu(editor);
      }
    }
    return;
  }
  const tagRemove = el.closest('[data-tag-remove]');
  if (tagRemove) {
    const editor = tagRemove.closest('[data-tag-editor]');
    if (editor) removeStrategyTag(editor, tagRemove.dataset.tagRemove);
    return;
  }
  const tagOption = el.closest('[data-tag-add]');
  if (tagOption) {
    const editor = tagOption.closest('[data-tag-editor]');
    if (editor) toggleStrategyTag(editor, tagOption.dataset.tagAdd);
    return;
  }
  const tagControl = el.closest('[data-tag-control]');
  if (tagControl) {
    const editor = tagControl.closest('[data-tag-editor]');
    if (editor) {
      openTagMenu(editor);
      editor.querySelector('[data-tag-input]')?.focus();
    }
    return;
  }

  // 卖点卡片的紫色维度标签：与勾选框等价，点击即可选中/取消这条卖点。
  const candidateTag = el.closest('[data-candidate-toggle]');
  if (candidateTag) {
    toggleCandidate(candidateTag.dataset.candidateToggle);
    return;
  }

  const downloadTarget = el.closest('[data-action="download-image"]');
  if (downloadTarget) {
    downloadImage(downloadTarget.dataset.key);
    return;
  }

  const detailTarget = el.closest('[data-action="open-detail"]');
  if (detailTarget) {
    openDrawer(detailTarget.dataset.kind || 'main', detailTarget.dataset.key);
    return;
  }

  const regenButton = el.closest('[data-action="regenerate-image"]');
  if (regenButton) {
    openRegenerateModal(regenButton.dataset.kind || 'main', regenButton.dataset.key);
    return;
  }

  const composeTarget = el.closest('[data-action="compose-image"]');
  if (composeTarget) {
    openComposeEditor(composeTarget.dataset.kind || 'main', composeTarget.dataset.key);
    return;
  }

  if (el.closest('[data-prompt-select]')) return;

  const previewTarget = el.closest('[data-preview-result]');
  if (previewTarget) {
    openResultPreview(previewTarget.dataset.previewResult, previewTarget.dataset.unit);
    return;
  }

  const historyImage = el.closest('[data-history-image]');
  if (historyImage) {
    openImagePreview(historyImage.dataset.src);
    return;
  }
  const historyTask = el.closest('[data-history-task]');
  if (historyTask) {
    openHistoryDetail(historyTask.dataset.historyTask);
    return;
  }

  const rewriteTarget = el.closest('[data-action="rewrite-prompt"]');
  if (rewriteTarget) {
    await rewriteSinglePrompt(rewriteTarget.dataset.key);
    return;
  }

  const promptTarget = el.closest('[data-open-prompt]');
  const promptMove = el.closest('[data-action="move-prompt-up"], [data-action="move-prompt-down"]');
  if (promptTarget && !promptMove) {
    openPromptModal(promptTarget.dataset.openPrompt, promptTarget.dataset.unit);
    return;
  }

  const themeTarget = el.closest('[data-theme-choice]');
  if (themeTarget) {
    setThemeMode(themeTarget.dataset.themeChoice);
    return;
  }

  const target = el.closest('[data-action], [data-step]');
  if (!target || target.disabled) return;
  if (target.dataset.step) {
    const step = Number(target.dataset.step);
    if (step > state.maxStep) {
      showToast('先完成前面的步骤', true);
      return;
    }
    await goStep(step);
    return;
  }
  const action = target.dataset.action;
  if (action === 'settings') openSettings();
  if (action === 'restart') openRestartConfirm();
  if (action === 'toggle-theme') {
    const next = resolvedTheme() === 'dark' ? 'light' : 'dark';
    setThemeMode(next);
    showToast(next === 'dark' ? '已切换到夜间主题' : '已切换到浅色主题');
    return;
  }
  if (action === 'close-settings') closeSettings();
  if (action === 'set-main-scope') {
    appSettings.mainScope = target.dataset.scope === 'all' ? 'all' : 'limit';
    saveSettings();
    resetPromptSelectionAfterScopeChange();
    renderSettings();
    render();
  }
  if (action === 'set-detail-scope') {
    appSettings.detailScope = target.dataset.scope === 'all' ? 'all' : 'limit';
    saveSettings();
    resetPromptSelectionAfterScopeChange();
    renderSettings();
    render();
  }
  if (action === 'reset-settings') resetSettings();
  if (action === 'save-model-settings') await saveModelSettingsFromForm(target.dataset.modelScope || 'all');
  if (action === 'reload-model-settings') await loadModelConfig(true);
  if (action === 'test-model-connectivity') await testModelConnectivity(target.dataset.modelScope || 'all');
  if (action === 'reset-model-settings') await resetModelSettings();
  if (action === 'reload-system-info') await loadSystemInfo(true);
  if (action === 'reload-network-settings') await loadNetworkConfig(true);
  if (action === 'save-network-settings') await saveNetworkSettingsFromForm();
  if (action === 'test-network') await testNetworkSettings();
  if (action === 'export-backup') await exportBackupFromSettings();
  if (action === 'restore-backup') await restoreBackupFromSettings();
  if (action === 'open-data-dir') {
    try {
      await api('/api/system/data-dir/open', { method: 'POST' });
    } catch (error) {
      showToast(error.message || '打开数据目录失败', true);
    }
    return;
  }
  if (action === 'change-data-dir') {
    try {
      const result = await api('/api/system/data-dir/select', { method: 'POST' });
      if (result?.canceled) return;
      showToast('正在重启并迁移数据目录…');
    } catch (error) {
      showToast(error.message || '更改数据目录失败', true);
    }
    return;
  }
  if (action === 'reset-data-dir') {
    try {
      const result = await api('/api/system/data-dir/reset', { method: 'POST' });
      if (result?.canceled) return;
      showToast('正在重启并恢复默认数据目录…');
    } catch (error) {
      showToast(error.message || '恢复默认数据目录失败', true);
    }
    return;
  }
  if (action === 'load-demo') loadDemo();
  if (action === 'describe-product') await describeProductImages();
  if (action === 'remove-image') removeImage(target.dataset.id);
  if (action === 'to-product') await goStep(1);
  if (action === 'to-selling') await goStep(2);
  if (action === 'to-strategy') await goStep(3);
  if (action === 'to-plan') await goStep(4);
  if (action === 'to-prompts') await proceedToPrompts();
  if (action === 'generate-strategy') await generateStrategy();
  if (action === 'regenerate-strategy') await generateStrategy();
  if (action === 'generate-prompts') await generatePrompts();
  if (action === 'retry-missing-prompts') await retryMissingPrompts();
  if (action === 'regenerate-prompts') await generatePrompts();
  if (action === 'toggle-batch') {
    state.unitBatchMode = !state.unitBatchMode;
    render();
  }
  if (action === 'batch-all') setBatchParticipation(state.tab, true);
  if (action === 'batch-none') setBatchParticipation(state.tab, false);
  if (action === 'batch-done') {
    state.unitBatchMode = false;
    render();
  }
  if (action === 'rewrite-prompt') await rewriteSinglePrompt(target.dataset.key);
  if (action === 'edit-strategy') {
    if (state.planResult?.strategy) {
      state.strategyDraft = JSON.parse(JSON.stringify(state.planResult.strategy));
      state.strategyError = null;
      await goStep(3);
    }
  }
  if (action === 'regenerate-selling') await regenerateSelling();
  if (action === 'add-selling') addSellingPoint();
  if (action === 'remove-selling') removeSellingPoint(target.dataset.id);
  if (action === 'move-up') moveCandidate(target.dataset.id, -1);
  if (action === 'move-down') moveCandidate(target.dataset.id, 1);
  if (action === 'move-prompt-up') movePrompt(target.dataset.id, -1);
  if (action === 'move-prompt-down') movePrompt(target.dataset.id, 1);

  if (action === 'tab-main') {
    state.tab = 'main';
    render();
  }
  if (action === 'tab-detail') {
    state.tab = 'detail';
    render();
  }
  if (action === 'copy-marketing') await copyMarketing();
  if (action === 'regenerate-marketing') await regenerateMarketing();
  if (action === 'billing') {
    window.location.href = '/billing.html';
  }
  if (action === 'history') {
    closeConfirm();
    await openHistoryDrawer();
  }
  if (action === 'toggle-restart-dock') {
    const open = restartDock?.classList.toggle('open') ?? false;
    el.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  if (action === 'new-product') {
    restartDock?.classList.remove('open');
    openNewProductConfirm();
  }
  if (action === 'close-confirm') closeConfirm();
  if (action === 'confirm-action') await runConfirmAction();
  if (action === 'history-back') {
    dwTitle.textContent = '历史生成记录';
    dwSub.textContent = `${state.history.length} 个任务 · 成图已落盘，可下载复用`;
    dwBody.innerHTML = renderHistoryList();
  }
  if (action === 'clear-history') await clearHistory();
  if (action === 'close-lightbox') closeImagePreview();
  if (action === 'preview-regenerate') {
    const previewContext = lightboxContext;
    closeImagePreview();
    if (previewContext) openRegenerateModal(previewContext.kind, previewContext.key);
  }
  if (action === 'preview-detail') {
    const previewContext = lightboxContext;
    closeImagePreview();
    if (previewContext) openDrawer(previewContext.kind, previewContext.key);
  }
  if (action === 'preview-download') {
    if (lightboxContext) downloadImage(lightboxContext.key);
  }
  if (action === 'close-regen') closeRegenerateModal();
  if (action === 'submit-regen') await submitRegenerate();
  if (action === 'generate-images') await generateImages();
  if (action === 'generate-and-view') await generateAndView();
  if (action === 'export-suite') await exportSuite();
  if (action === 'close-drawer') closeDrawer();
  if (action === 'close-prompt-modal') closePromptModal();
  if (action === 'edit-palette') openPaletteModal();
  if (action === 'close-palette') closePaletteModal();
  if (action === 'reset-palette') resetPaletteModal();
  if (action === 'save-palette') savePaletteModal();
  if (action === 'add-palette') {
    const rows = paletteBody.querySelectorAll('[data-palette-row]').length;
    if (rows >= 6) showToast('主题配色最多 6 个颜色', true);
    else
      paletteBody.querySelector('.palette-editor')?.insertAdjacentHTML(
        'beforeend',
        paletteEditRow({ name: '新颜色', hex: '#D1D5DB', role: 'neutral' }, rows),
      );
  }
  if (action === 'remove-palette-row') {
    const row = target.closest('[data-palette-row]');
    if (row && paletteBody.querySelectorAll('[data-palette-row]').length > 1) row.remove();
    else showToast('至少保留一个颜色', true);
  }
  if (action === 'close-compose') closeComposeEditor();
  if (action === 'compose-add-text') addComposeBlock('text');
  if (action === 'compose-add-rect') addComposeBlock('rect');
  if (action === 'compose-add-table') addComposeBlock('table');
  if (action === 'compose-select') selectComposeBlock(target.dataset.id);
  if (action === 'compose-delete') deleteComposeBlock();
  if (action === 'compose-layer-up') moveComposeBlock(1);
  if (action === 'compose-layer-down') moveComposeBlock(-1);
  if (action === 'compose-reset') resetComposeBlocks();
  if (action === 'compose-save') await saveComposition();
  if (action === 'reset') resetAll();
});

let composeDrag = null;

function startComposeDrag(event) {
  if (!state.composeEditor.open) return;
  const target = event.target instanceof Element ? event.target : null;
  const blockEl = target?.closest('[data-compose-block]');
  if (!blockEl) return;
  const stageEl = composeBody.querySelector('#composeStage');
  const block = state.composeEditor.blocks.find((item) => item.id === blockEl.dataset.composeBlock);
  if (!stageEl || !block) return;
  const rect = stageEl.getBoundingClientRect();
  selectComposeBlock(block.id);
  composeDrag = {
    id: block.id,
    startX: event.clientX,
    startY: event.clientY,
    originX: block.x,
    originY: block.y,
    width: Math.max(1, rect.width),
    height: Math.max(1, rect.height),
    moved: false,
  };
  blockEl.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function moveComposeDrag(event) {
  if (!composeDrag) return;
  const block = state.composeEditor.blocks.find((item) => item.id === composeDrag.id);
  if (!block) return;
  const dx = (event.clientX - composeDrag.startX) / composeDrag.width;
  const dy = (event.clientY - composeDrag.startY) / composeDrag.height;
  block.x = clampValue(composeDrag.originX + dx, -0.2, 1.2);
  block.y = clampValue(composeDrag.originY + dy, -0.2, 1.2);
  const element = composeBody.querySelector(`[data-compose-block="${block.id}"]`);
  if (element) {
    element.style.left = `${(block.x * 100).toFixed(2)}%`;
    element.style.top = `${(block.y * 100).toFixed(2)}%`;
  }
  composeDrag.moved = true;
}

function endComposeDrag() {
  if (!composeDrag) return;
  const moved = composeDrag.moved;
  composeDrag = null;
  if (moved) {
    state.composeEditor.dirty = true;
    const side = composeBody.querySelector('#composeSide');
    if (side) side.innerHTML = renderComposeSide();
  }
}

document.addEventListener('pointerdown', startComposeDrag);
document.addEventListener('pointermove', moveComposeDrag);
document.addEventListener('pointerup', endComposeDrag);
document.addEventListener('pointercancel', endComposeDrag);
window.addEventListener('resize', () => {
  if (state.composeEditor.open) fitComposeStage();
});

overlay.addEventListener('click', closeDrawer);
promptOverlay.addEventListener('click', (event) => {
  if (event.target === promptOverlay) closePromptModal();
});
regenOverlay.addEventListener('click', (event) => {
  if (event.target === regenOverlay) closeRegenerateModal();
});
paletteOverlay.addEventListener('click', (event) => {
  if (event.target === paletteOverlay) closePaletteModal();
});
composeOverlay.addEventListener('click', (event) => {
  if (event.target === composeOverlay) closeComposeEditor();
});
settingsOverlay.addEventListener('click', (event) => {
  if (event.target === settingsOverlay && Date.now() - settingsOpenedAt > 250) closeSettings();
});
confirmOverlay.addEventListener('click', (event) => {
  if (event.target === confirmOverlay) closeConfirm();
});
imageLightbox.addEventListener('click', (event) => {
  if (event.target === imageLightbox) closeImagePreview();
});
document.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement && event.target.dataset.tagInput !== undefined) {
    const editor = event.target.closest('[data-tag-editor]');
    if (editor && event.key === 'Enter') {
      event.preventDefault();
      const value = event.target.value.trim();
      if (value) {
        addStrategyTag(editor, value);
      } else if (editor.querySelector('[data-tag-menu]')?.hasAttribute('hidden') === false) {
        const first = [...editor.querySelectorAll('[data-tag-add]')].find(
          (option) => !option.hidden && !option.disabled,
        );
        if (first) addStrategyTag(editor, first.dataset.tagAdd);
      }
      return;
    }
    if (editor && event.key === 'Backspace' && !event.target.value) {
      const chips = [...editor.querySelectorAll('[data-tag-chip]')];
      const last = chips[chips.length - 1];
      if (last) {
        event.preventDefault();
        removeStrategyTag(editor, last.dataset.tagChip);
      }
      return;
    }
    if (editor && event.key === 'Escape') {
      event.stopPropagation();
      closeTagMenu(editor);
      return;
    }
  }
  if (event.key === 'Escape') {
    closeDrawer();
    closePromptModal();
    closeRegenerateModal();
    closePaletteModal();
    closeSettings();
    closeComposeEditor();
    closeImagePreview();
    closeConfirm();
  }
  if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
    const row = event.target.closest('[data-open-prompt]');
    if (row) {
      event.preventDefault();
      openPromptModal(row.dataset.openPrompt, row.dataset.unit);
    }
    const preview = event.target.closest('[data-preview-result]');
    if (preview) {
      event.preventDefault();
      openResultPreview(preview.dataset.previewResult, preview.dataset.unit);
    }
  }
});

// 只刷新顶部进度条文字，避免整页重绘；用于“预计剩余 X 秒”倒计时。
setInterval(() => {
  if (state.strategyLoading) updateProgress();
}, 1000);

/**
 * 恢复不含 uploads 的备份后，历史成图会 404。
 * 统一在这里把失效的 /uploads 图片换成占位块，避免整页裂图。
 */
function installImageFallback() {
  document.addEventListener(
    'error',
    (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || img.dataset.fallbackApplied === '1') return;
      const src = img.getAttribute('src') ?? '';
      if (!src.startsWith('/uploads/')) return;
      if (img.closest('.image-lightbox')) return;
      img.dataset.fallbackApplied = '1';
      const placeholder = document.createElement('span');
      placeholder.className = 'img-missing';
      placeholder.textContent = '图片缺失';
      placeholder.title = '图片文件不在当前数据目录中，重新上传后可再次生成';
      img.replaceWith(placeholder);
    },
    true,
  );
}

async function boot() {
  try {
    state.catalog = await api('/api/catalog');
    applyProductionDefaults();
    state.product.categoryKey = defaultCategoryKey();
    state.product.platformKey = defaultPlatformKey();
    applyTheme();
    applyFontSize();
    updateTopClock();
    setInterval(updateTopClock, 1000);
    setInterval(applyTheme, 60_000);
    render();
    void loadExchangeRate();
    // 「是否输出高清图片」是否展示取决于生图分辨率档位，先把模型配置取回来；失败时按「自动」处理。
    void loadModelConfig().then(() => {
      if (state.step === 4) render();
      if (modelConfigUsable()) return;
      state.modelConfigNotice = {
        error: true,
        label: '需要配置模型',
        text: '请先配置或从备份导入文本模型与生图模型，保存后再开始使用。',
      };
      render();
      if (isProductionMode()) {
        showToast('首次使用请先配置模型与密钥，或从备份导入', true);
      }
    });

    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1') {
      loadDemo();
      const target = Math.min(6, Math.max(1, Number(params.get('step') ?? '1')));
      if (target >= 2) await goStep(2);
      if (target >= 3) {
        const first = state.selling?.find((item) => item.evidenceIds.length) ?? state.selling?.[0];
        if (first) {
          first.selected = true;
          first.sort = 1;
          render();
        }
        await generateStrategy();
        if (target >= 4) await goStep(4);
        if (target >= 5) await generatePrompts();
        if (target >= 6) {
          await generateImages();
          await goStep(6);
        }
      }
    }
  } catch (error) {
    stage.innerHTML = `<div class="fatal">目录加载失败：${esc(error.message)}。请确认已通过 <code>pnpm dev</code> 启动服务。</div>`;
  }
}

installImageFallback();
void boot();
