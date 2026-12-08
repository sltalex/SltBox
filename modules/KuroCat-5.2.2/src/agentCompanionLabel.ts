/**
 * Display-name rules for AI companion status bubbles.
 *
 * Kept free of DOM/runtime imports so `scripts/test-agent-companion-label.mjs` can load it
 * directly under Node (same arrangement as `src/cat2dMath.ts`).
 */

/** Detect opaque hex/UUID/thread identifiers so bubbles display a clean client name instead of raw IDs. */
export function isOpaqueSessionId(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (/^dsh:/i.test(s)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return true;
  if (/^[0-9a-f_-]{14,}$/i.test(s)) return true;
  // `<prefix><4+ hex>` optionally followed by more `-`/`_` separated hex groups, so a hyphenated
  // UUID tail such as ZCode's `session_id` ("sess_814b715b-056c-4548-95b8-7a8442952a48") is a
  // machine id too instead of being shown verbatim as the bubble label.
  if (/^(sess|session|thread|conv|turn|task|t)[_-]?[0-9a-f]{4,}(?:[-_][0-9a-f]+)*$/i.test(s)) return true;
  return false;
}

export interface AgentUsageMetaInput {
  cost?: number;
  currency?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

function currencySymbolFor(raw?: string): string {
  const trimmed = raw?.trim() || '';
  if (!trimmed) return '¥';
  const upper = trimmed.toUpperCase();
  switch (upper) {
    case 'CNY':
    case 'RMB':
    case 'JPY':
    case '¥':
    case '￥':
      return '¥';
    case 'USD':
    case '$':
      return '$';
    case 'EUR':
    case '€':
      return '€';
    case 'GBP':
    case '£':
      return '£';
    default:
      return `${upper} `;
  }
}

function formatCostAmount(cost: number, currency?: string): string {
  const prefix = currencySymbolFor(currency);
  if (cost === 0) return `${prefix}0`;
  if (cost < 0.01) return `${prefix}${cost.toFixed(4)}`;
  if (cost < 10) return `${prefix}${cost.toFixed(3).replace(/(\.\d{2})0$/, '$1')}`;
  return `${prefix}${cost.toFixed(2)}`;
}

function formatTokenCount(total: number): string {
  if (total < 1000) return `${total} tok`;
  if (total >= 999_950) {
    const m = total / 1_000_000;
    const s = m >= 100 ? Math.round(m).toString() : m.toFixed(1).replace(/\.0$/, '');
    return `${s}M tok`;
  }
  const k = total / 1000;
  const s = k >= 100 ? Math.round(k).toString() : k.toFixed(1).replace(/\.0$/, '');
  return `${s}k tok`;
}

/**
 * Formats optional per-turn/session cost & token usage fields into a compact second-line metadata
 * string (e.g. "¥0.0012 · 缓存 83% · 70.8k tok"). Returns '' when no valid cost or token count exists.
 */
export function formatAgentUsageMeta(
  usage: AgentUsageMetaInput | null | undefined,
  cacheLabel = '缓存',
): string {
  if (!usage || typeof usage !== 'object') return '';
  const parts: string[] = [];

  if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
    parts.push(formatCostAmount(usage.cost, usage.currency));
  }

  const cleanTok = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;

  const inputTok = cleanTok(usage.inputTokens);
  const outputTok = cleanTok(usage.outputTokens);
  const cacheReadTok = cleanTok(usage.cacheReadTokens);
  const cacheWriteTok = cleanTok(usage.cacheWriteTokens);

  if (cacheReadTok > 0 && inputTok + cacheReadTok > 0) {
    const pct = Math.round((cacheReadTok / (inputTok + cacheReadTok)) * 100);
    const label = (cacheLabel || '缓存').trim() || '缓存';
    parts.push(`${label} ${pct}%`);
  }

  const totalTok = inputTok + outputTok + cacheReadTok + cacheWriteTok;
  if (totalTok > 0) {
    parts.push(formatTokenCount(totalTok));
  }

  return parts.join(' · ');
}

export function resolveDisplayLabel(session: string | undefined, source: string | undefined, key: string): string {
  const cleanSession = session?.trim() || '';
  const cleanSource = source?.trim() || '';
  if (cleanSession && !isOpaqueSessionId(cleanSession)) {
    return cleanSession;
  }
  if (cleanSource) return cleanSource;
  return isOpaqueSessionId(key) ? 'AI' : key;
}
