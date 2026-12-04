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

export function resolveDisplayLabel(session: string | undefined, source: string | undefined, key: string): string {
  const cleanSession = session?.trim() || '';
  const cleanSource = source?.trim() || '';
  if (cleanSession && !isOpaqueSessionId(cleanSession)) {
    return cleanSession;
  }
  if (cleanSource) return cleanSource;
  return isOpaqueSessionId(key) ? 'AI' : key;
}
