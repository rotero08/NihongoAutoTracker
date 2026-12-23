/**
 * ── CSS Colour Validation ────────────────────────────────────────────────────
 *
 * Theme colours come from shared theme codes and are written into style sheets
 * on web pages, so anything that is not a plain colour is rejected.
 */

const HEX_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
/** Colour functions with plain arguments: no nested parentheses, so no `url()` or `var()`. */
const FUNCTION_RE = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([0-9a-z%.,\s/+-]*\)$/i;
/** Keywords such as `red`, `transparent` or `rebeccapurple`. */
const NAME_RE = /^[a-z]{3,30}$/i;

export function isSafeCssColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (!v || v.length > 100) return false;
  return HEX_RE.test(v) || (FUNCTION_RE.test(v) && !/url/i.test(v)) || NAME_RE.test(v);
}

/**
 * Copy of a colour record with every unsafe value replaced by the fallback's
 * value for that key, or left out when the fallback has none.
 */
export function sanitizeColors(
  record: Record<string, unknown> | null | undefined,
  fallback: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(record ?? {})) {
    if (isSafeCssColor(value)) out[key] = value.trim();
    else if (isSafeCssColor(fallback[key])) out[key] = fallback[key];
  }
  return out;
}
