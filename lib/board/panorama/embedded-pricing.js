/**
 * P320：插件内嵌用量计价。
 *
 * - 价表来自 embedded-price-snapshot.js（开发期静态快照，来源与 MIT 许可见 THIRD_PARTY_NOTICES.md）；
 * - 不读取任何文件/外部服务，只做纯内存查价与计算；
 * - 费用按事件发生时刻匹配历史价与峰谷档，USD 渠道按内嵌汇率折成 CNY；
 * - 成本与 API 按量费用同源（没有套餐/plan 数据），未知模型只保留 token、费用为 0。
 */
import { createHash } from 'node:crypto';
import { EMBEDDED_PRICE_SNAPSHOT } from './embedded-price-snapshot.js';

/**
 * P321：内嵌价表版本。价表快照或峰谷规则数据变化时哈希随之变化，
 * 供用量扫描磁盘缓存判断是否需要整体失效重建。
 */
export const EMBEDDED_PRICE_VERSION = `sha256:${createHash('sha256')
  .update(JSON.stringify(EMBEDDED_PRICE_SNAPSHOT))
  .digest('hex')}`;

const TABLE = EMBEDDED_PRICE_SNAPSHOT && typeof EMBEDDED_PRICE_SNAPSHOT === 'object'
  ? EMBEDDED_PRICE_SNAPSHOT
  : {};
const BASE_PRICES = TABLE.models && typeof TABLE.models === 'object' ? TABLE.models : {};
const PROVIDERS = TABLE.providers && typeof TABLE.providers === 'object' ? TABLE.providers : {};
const PRICE_CURRENCY = TABLE.currency === 'CNY' ? 'CNY' : 'USD';
const EXCHANGE_RATE = Number(TABLE.exchangeRate) > 0 ? Number(TABLE.exchangeRate) : 1;
const PEAK = TABLE.peak && typeof TABLE.peak === 'object' ? TABLE.peak : {};
const PEAK_ENABLED = PEAK.enabled === true;
const PEAK_EFFECTIVE_AT = Date.parse(PEAK.effectiveAt || '') || NaN;
const PEAK_WINDOWS = Array.isArray(PEAK.windows) ? PEAK.windows : [];
const PEAK_HOLIDAYS = Array.isArray(PEAK.holidays) ? PEAK.holidays : [];
const LEGACY_BASE_BOUNDARY = Date.parse('2026-08-16T16:00:00Z');
const WEEKEND_OFFPEAK_EFFECTIVE_AT = Date.parse('2026-08-22T16:00:00Z');

const DIRECT_DEEPSEEK = new Set(['', 'deepseek', 'deepseek-official', 'deepseek-account']);
const GO_PROVIDER_ALIASES = new Set(['go', 'zen', 'opencode', 'opencode-go', 'opencode-go-plus', 'dsh-opencode-go']);
const SCOPED_PROVIDERS = new Set([
  'openrouter', 'tencent-tokenhub', 'opencode-zen', 'opencode-go', 'opencode-go-plus', 'zen', 'opencode',
  'opendesign', 'open-design', 'open-design-api', 'amr-link.open-design.ai',
]);
const LOCAL_PROVIDERS = new Set([
  'local', 'lmstudio', 'ollama', 'jan', 'gpt4all', 'koboldcpp', 'llamacpp', 'llama-cpp', 'localai',
  'vllm', 'sglang', 'tabbyapi', 'lmdeploy', 'oobabooga', 'text-generation-webui', 'llama-server',
]);
const MODEL_VENDOR_PREFIXES = {
  openai: /^(?:gpt|o\d|codex)/iu,
  anthropic: /^claude/iu,
  google: /^gemini/iu,
  stepfun: /^step-/iu,
  deepseek: /^deepseek/iu,
  moonshot: /^kimi/iu,
  'z-ai': /^glm/iu,
  xai: /^grok/iu,
  alibaba: /^qwen/iu,
  minimax: /^minimax/iu,
  tencent: /^(?:hunyuan|hy\d)/iu,
  xiaomi: /^mimo/iu,
  upstage: /^solar/iu,
  nvidia: /^nemotron/iu,
  mistral: /^mistral/iu,
  meta: /^(?:muse|llama)/iu,
  meituan: /^longcat/iu,
};

function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function modelNameText(id) {
  return String(id ?? '').normalize('NFKC').toLowerCase().replace(/[(（]\s*(?:go|zen)\s*[)）]/gu, ' ').trim();
}

function canonModelId(id) {
  return modelNameText(id).replace(/[\s._\-\u2010-\u2015\u2212]+/gu, '');
}

function stripIdDecor(id) {
  const text = modelNameText(id);
  const date = text.match(/[-_./:@](\d{4}-\d{2}-\d{2}|\d{8}|\d{6}|\d{4})$/u);
  if (date) {
    const digits = date[1].replaceAll('-', '');
    const year = digits.length === 4 ? 2000 : digits.length === 6 ? 2000 + Number(digits.slice(0, 2)) : Number(digits.slice(0, 4));
    const month = Number(digits.slice(-4, -2));
    const day = Number(digits.slice(-2));
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (year >= 2000 && parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day) {
      return text.slice(0, date.index);
    }
    return text;
  }
  return text.replace(/[-_./:@]latest$/u, '');
}

function matchModelId(modelId, candidates) {
  if (typeof modelId !== 'string' || modelId.length === 0) return null;
  const list = Array.isArray(candidates) ? candidates.filter(item => typeof item === 'string' && item.length > 0) : [];
  if (list.includes(modelId)) return modelId;
  let target = modelId.normalize('NFKC').trim();
  for (;;) {
    const canon = canonModelId(target);
    if (canon.length === 0) return null;
    const hits = list.filter(candidate => canonModelId(candidate) === canon);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
    const stripped = stripIdDecor(target);
    if (stripped === target.toLowerCase()) return null;
    target = stripped;
  }
}

function normalizeProvider(raw) {
  let provider = String(raw ?? '').trim().toLowerCase();
  if (provider.startsWith('llm-')) provider = provider.slice(4);
  if (provider === 'deepseek-modlens') return 'deepseek-official';
  if (provider.startsWith('modlens-')) provider = provider.slice('modlens-'.length);
  if (GO_PROVIDER_ALIASES.has(provider)) return 'opencode-go';
  if (provider === 'ark') return 'volcengine';
  if (provider === 'togetherai') return 'together';
  if (provider === 'fireworks-ai') return 'fireworks';
  return provider;
}

function isLocalModel(modelId) {
  const model = modelNameText(modelId);
  return ['lmstudio:', 'lmstudio/', 'ollama:', 'ollama/', 'jan:', 'jan/', 'gpt4all:', 'gpt4all/',
    'llamacpp:', 'llamacpp/', 'llama-cpp:', 'llama-cpp/', 'localai:', 'localai/', 'vllm:', 'vllm/',
    'sglang:', 'sglang/', 'tabbyapi:', 'tabbyapi/', 'lmdeploy:', 'oobabooga/', 'gguf:', 'local:']
    .some(prefix => model.startsWith(prefix));
}

function rawModelsOf(provider) {
  return provider === 'deepseek' ? BASE_PRICES : (PROVIDERS[provider]?.models ?? {});
}

function ownModelHit(provider, modelId) {
  const models = rawModelsOf(provider);
  const keys = Object.keys(models);
  if (Object.hasOwn(models, modelId)) return modelId;
  return matchModelId(modelId, keys);
}

function completeTier(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rate = key => {
    const value = raw[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const cacheMiss = rate('cacheMiss') ?? rate('input') ?? 0;
  const cacheHit = rate('cacheHit') ?? rate('cachedInput') ?? rate('cacheRead') ?? cacheMiss;
  const output = rate('output') ?? 0;
  const cacheWrite = rate('cacheWrite');
  const reasoning = rate('reasoning');
  return {
    cacheHit,
    cacheMiss,
    output,
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

function completePeriod(raw) {
  const tier = completeTier(raw);
  if (tier === null) return null;
  const out = { ...tier };
  for (const key of ['peak', 'offPeak', 'legacyBase']) {
    if (raw[key] !== undefined) {
      const nested = completeTier(raw[key]);
      if (nested !== null) out[key] = nested;
    }
  }
  if (raw.longContext && typeof raw.longContext === 'object') {
    const long = completeTier(raw.longContext);
    const threshold = Number(raw.longContext.aboveInputTokens);
    if (long !== null && Number.isFinite(threshold) && threshold > 0) out.longContext = { aboveInputTokens: threshold, ...long };
  }
  return out;
}

function selectCurrencyEntry(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  if (entry.currency === 'CNY') return entry;
  if (PRICE_CURRENCY === 'CNY' && entry.cny && typeof entry.cny === 'object') {
    const regional = entry.cny;
    return {
      ...entry,
      ...regional,
      peak: regional.peak ?? entry.peak,
      offPeak: regional.offPeak ?? entry.offPeak,
      rateHistory: regional.rateHistory ?? entry.rateHistory,
      currency: 'CNY',
    };
  }
  return entry;
}

function normalizeEntry(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const base = completePeriod(raw);
  if (base === null) return null;
  if (raw.unpriced === true) return { unpriced: true, providerOnly: raw.providerOnly === true };
  const entry = { ...base };
  for (const key of ['billingMode', 'currency', 'peakSchedule']) {
    if (typeof raw[key] === 'string') entry[key] = raw[key];
  }
  if (raw.providerOnly === true) entry.providerOnly = true;
  if (Array.isArray(raw.rateHistory)) {
    entry.rateHistory = raw.rateHistory
      .map(period => {
        const completed = completePeriod(period);
        if (completed === null || typeof period.before !== 'string') return null;
        return { before: period.before, ...completed };
      })
      .filter(Boolean)
      .sort((a, b) => Date.parse(a.before) - Date.parse(b.before));
  }
  return entry;
}

function catalogMatch(provider, modelId, mode) {
  if (LOCAL_PROVIDERS.has(provider) || isLocalModel(modelId)) return null;
  const models = rawModelsOf(provider);
  if (Object.keys(models).length === 0) return null;
  let hit = null;
  if (Object.hasOwn(models, modelId)) hit = modelId;
  else if (mode === 'auto') hit = matchModelId(modelId, Object.keys(models));
  if (hit === null) return null;
  const raw = models[hit];
  return { provider, hit, raw };
}

/**
 * 查价：直连 DeepSeek / 渠道自报价优先；未知 provider 按 cost-meter 的 auto 口径回退到模型所在目录。
 * @returns {{priced:boolean, entry:object|null, billingMode:string, currency:'CNY'|'USD', provider:string, source:string}}
 */
function resolveEmbeddedPriceComputed(rawProvider, model, mode) {
  const normalized = normalizeProvider(rawProvider);
  if (model === '') return { priced: false, entry: null, billingMode: 'flat', currency: 'USD', provider: normalized, source: '' };

  if (LOCAL_PROVIDERS.has(normalized) || isLocalModel(model)) {
    return {
      priced: true,
      entry: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0, reasoning: 0 },
      billingMode: 'flat',
      currency: 'USD',
      provider: normalized,
      source: 'local',
    };
  }

  if (DIRECT_DEEPSEEK.has(normalized)) {
    const own = catalogMatch('deepseek', model, mode);
    if (own) {
      const normalizedEntry = normalizeEntry(selectCurrencyEntry(own.raw));
      if (normalizedEntry === null || normalizedEntry.unpriced === true) {
        return { priced: false, entry: null, billingMode: 'flat', currency: 'USD', provider: 'deepseek', source: 'deepseek' };
      }
      return {
        priced: true,
        entry: normalizedEntry,
        billingMode: 'deepseek-peak',
        currency: normalizedEntry.currency ?? 'CNY',
        provider: 'deepseek',
        source: 'deepseek',
      };
    }
    return { priced: false, entry: null, billingMode: 'flat', currency: 'USD', provider: 'deepseek', source: 'deepseek' };
  }

  const own = catalogMatch(normalized, model, mode);
  if (own) {
    const normalizedEntry = normalizeEntry(selectCurrencyEntry(own.raw));
    if (normalizedEntry === null || normalizedEntry.unpriced === true) {
      return { priced: false, entry: null, billingMode: 'flat', currency: 'USD', provider: normalized, source: normalized };
    }
    const billingMode = own.raw?.billingMode === 'utc-peak' || own.raw?.billingMode === 'deepseek-peak'
      ? own.raw.billingMode
      : 'flat';
    const currency = normalizedEntry.currency
      ?? (billingMode === 'deepseek-peak' && PRICE_CURRENCY === 'CNY' ? 'CNY' : 'USD');
    return { priced: true, entry: normalizedEntry, billingMode, currency, provider: normalized, source: normalized };
  }

  if (SCOPED_PROVIDERS.has(normalized)) {
    return { priced: false, entry: null, billingMode: 'flat', currency: 'USD', provider: normalized, source: '' };
  }

  // 未知 provider（网关/转发别名）：按模型名在全部非 scoped 目录里查找；按原 cost-meter 口径，同等级多渠道命中不猜价。
  if (mode === 'auto') {
    let best = null;
    let bestRank = -1;
    let ambiguous = false;
    const catalogs = [['deepseek', BASE_PRICES], ...Object.entries(PROVIDERS).map(([name, table]) => [name, table?.models ?? {}])];
    for (const [catalog, models] of catalogs) {
      if (catalog !== 'deepseek' && SCOPED_PROVIDERS.has(catalog)) continue;
      if (catalog === 'alibaba' && /^glm-/iu.test(model)) continue;
      if (Object.keys(models).length === 0) continue;
      let hit = null;
      let rank = 0;
      if (Object.hasOwn(models, model)) {
        hit = model;
        rank = 3;
      } else {
        hit = matchModelId(model, Object.keys(models));
        if (hit !== null) rank = 1;
      }
      if (hit === null) continue;
      const raw = models[hit];
      if (raw?.providerOnly === true) continue;
      const entry = normalizeEntry(selectCurrencyEntry(raw));
      if (entry === null) {
        if (rank > bestRank) {
          best = null;
          bestRank = rank;
          ambiguous = true;
        } else if (rank === bestRank) ambiguous = true;
        continue;
      }
      if (rank > bestRank) {
        best = { catalog, entry, raw, rank };
        bestRank = rank;
        ambiguous = false;
      } else if (rank === bestRank) {
        ambiguous = true;
      }
    }
    if (!ambiguous && best !== null) {
      const billingMode = best.catalog === 'deepseek'
        ? 'deepseek-peak'
        : (best.raw?.billingMode === 'utc-peak' || best.raw?.billingMode === 'deepseek-peak' ? best.raw.billingMode : 'flat');
      const currency = best.entry.currency
        ?? (billingMode === 'deepseek-peak' && PRICE_CURRENCY === 'CNY' ? 'CNY' : 'USD');
      return { priced: true, entry: best.entry, billingMode, currency, provider: best.catalog, source: `fallback:${best.catalog}` };
    }
  }
  return { priced: false, entry: null, billingMode: 'flat', currency: 'USD', provider: normalized, source: '' };
}

// P321：同一 provider/model 的查价结果稳定（后续只按时刻取档位），进程内缓存避免逐事件重扫价表目录。
const RESOLVE_PRICE_CACHE_LIMIT = 512;
const resolvePriceCache = new Map();

export function resolveEmbeddedPrice(provider, modelId, options = {}) {
  const rawProvider = String(provider ?? '').trim().toLowerCase();
  const model = String(modelId ?? '').trim();
  const mode = options.mode === 'exact' ? 'exact' : 'auto';
  const key = `${mode}\u0000${rawProvider}\u0000${model}`;
  const cached = resolvePriceCache.get(key);
  if (cached !== undefined) return cached;
  const result = resolveEmbeddedPriceComputed(rawProvider, model, mode);
  if (resolvePriceCache.size >= RESOLVE_PRICE_CACHE_LIMIT) {
    resolvePriceCache.delete(resolvePriceCache.keys().next().value);
  }
  resolvePriceCache.set(key, result);
  return result;
}

function priceAt(entry, atMs) {
  if (!entry || !Number.isFinite(atMs) || !Array.isArray(entry.rateHistory)) return entry;
  let chosen = null;
  let boundary = Infinity;
  for (const period of entry.rateHistory) {
    const until = Date.parse(period.before);
    if (atMs < until && until < boundary) {
      chosen = period;
      boundary = until;
    }
  }
  if (!chosen) return entry;
  const { before, ...rates } = chosen;
  return { ...entry, ...rates };
}

function weekendZoneAt(atMs) {
  if (!Number.isFinite(atMs) || atMs < WEEKEND_OFFPEAK_EFFECTIVE_AT) return null;
  const day = Math.floor((atMs + 8 * 3600000) / 86400000);
  const weekday = (day + 4) % 7;
  if (weekday !== 6 && weekday !== 0) return null;
  return { day };
}

function holidayZoneAt(atMs) {
  if (!Number.isFinite(atMs) || atMs < WEEKEND_OFFPEAK_EFFECTIVE_AT) return null;
  const day = Math.floor((atMs + 8 * 3600000) / 86400000);
  const key = new Date(day * 86400000).toISOString().slice(0, 10);
  return PEAK_HOLIDAYS.includes(key) ? { day } : null;
}

function isPeakHour(atMs, effectiveAtMs, windows, holidays) {
  if (!Array.isArray(windows) || windows.length === 0) return false;
  if (holidayZoneAt(atMs) !== null || weekendZoneAt(atMs) !== null) return false;
  if (Number.isFinite(effectiveAtMs) && atMs < effectiveAtMs) return false;
  const hour = new Date(atMs).getUTCHours();
  return windows.some(window => {
    const start = Number(window?.start);
    const end = Number(window?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
    return start < end ? hour >= start && hour < end : hour >= start || hour < end;
  });
}

function tierFor(resolved, atMs) {
  const base = priceAt(resolved.entry, atMs);
  if (!base) return { cacheHit: 0, cacheMiss: 0, output: 0 };
  const mode = resolved.billingMode;
  if (mode === 'utc-peak') {
    if (!PEAK_ENABLED || !Number.isFinite(atMs)) return completeTier(base);
    const date = new Date(atMs);
    const day = date.getUTCDay();
    const hour = date.getUTCHours();
    const high = day > 0 && day < 6 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
    return completeTier((high ? base.peak : base.offPeak) ?? base);
  }
  if (mode !== 'deepseek-peak') return completeTier(base);
  if (Number.isFinite(atMs) && atMs < LEGACY_BASE_BOUNDARY && base.legacyBase !== undefined) {
    return completeTier(base.legacyBase);
  }
  if (!PEAK_ENABLED) return completeTier(base);
  const effectiveAtMs = Number.isFinite(PEAK_EFFECTIVE_AT) ? PEAK_EFFECTIVE_AT : undefined;
  if (isPeakHour(atMs, effectiveAtMs, PEAK_WINDOWS, PEAK_HOLIDAYS)) {
    return completeTier(base.peak ?? base);
  }
  if (effectiveAtMs !== undefined && atMs >= effectiveAtMs) {
    return completeTier(base.offPeak ?? base);
  }
  return completeTier(base);
}

function currencyToCny(amount, currency) {
  return currency === 'CNY' ? amount : amount * EXCHANGE_RATE;
}

/**
 * 估算一次已结算模型调用的费用（CNY）。
 * @param {{input?:number,output?:number,cacheRead?:number,cacheWrite?:number,reasoning?:number}} tokens
 * @param {string} provider
 * @param {string} model
 * @param {number} atMs 事件发生时刻 epoch ms
 * @returns {{cost:number,apiCost:number,currency:'CNY',priced:boolean,provider:string,source:string,billingMode:string}}
 */
export function estimateEmbeddedCost(tokens, provider, model, atMs) {
  const resolved = resolveEmbeddedPrice(provider, model);
  if (!resolved.priced || !resolved.entry) {
    return {
      cost: 0,
      apiCost: 0,
      currency: 'CNY',
      priced: false,
      provider: resolved.provider,
      source: resolved.source,
      billingMode: resolved.billingMode,
    };
  }
  let tier = tierFor(resolved, atMs);
  const input = finiteNonNegative(tokens?.input);
  const output = finiteNonNegative(tokens?.output);
  const cacheRead = finiteNonNegative(tokens?.cacheRead);
  const cacheWrite = finiteNonNegative(tokens?.cacheWrite);
  const reasoning = finiteNonNegative(tokens?.reasoning);
  if (tier.longContext && input + cacheRead + cacheWrite > tier.longContext.aboveInputTokens) tier = tier.longContext;
  const cacheWritePrice = typeof tier.cacheWrite === 'number' ? tier.cacheWrite : tier.cacheHit;
  const reasoningPrice = typeof tier.reasoning === 'number' ? tier.reasoning : 0;
  const sourceCost = (input * tier.cacheMiss
    + output * tier.output
    + cacheRead * tier.cacheHit
    + cacheWrite * cacheWritePrice
    + reasoning * reasoningPrice) / 1_000_000;
  const cost = Number.isFinite(sourceCost) && sourceCost > 0 ? currencyToCny(sourceCost, resolved.currency) : 0;
  return {
    cost,
    apiCost: cost,
    currency: 'CNY',
    priced: true,
    provider: resolved.provider,
    source: resolved.source,
    billingMode: resolved.billingMode,
  };
}

/** 供测试/文档核对：列出当前内嵌快照的峰谷参数摘要。 */
export function embeddedPricingSummary() {
  return {
    currency: PRICE_CURRENCY,
    exchangeRate: EXCHANGE_RATE,
    peakEnabled: PEAK_ENABLED,
    peakEffectiveAt: PEAK.effectiveAt,
    peakWindows: PEAK_WINDOWS,
    peakHolidays: PEAK_HOLIDAYS.length,
    providers: Object.keys(PROVIDERS).length,
    models: Object.keys(BASE_PRICES).length,
  };
}
