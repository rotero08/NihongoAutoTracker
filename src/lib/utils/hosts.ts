/**
 * ── Host Matching ────────────────────────────────────────────────────────────
 *
 * Site lists match a host and its subdomains on label boundaries, never by
 * substring: `x.com` must not catch `netflix.com`.
 */

/** Whether `host` is `rule` or one of its subdomains. */
export function hostMatches(host: string, rule: string): boolean {
  const h = (host || '').trim().toLowerCase().replace(/\.$/, '');
  const d = (rule || '').trim().toLowerCase().replace(/\.$/, '');
  if (!h || !d) return false;
  return h === d || h.endsWith(`.${d}`);
}

/**
 * What a user typed into a site list as a hostname:
 * "https://www.Example.com:443/a?b" becomes "example.com", IDN becomes
 * punycode like `location.hostname`. Null when it is not a hostname.
 */
export function normalizeSite(input: string): string | null {
  const raw = (input || '').trim().toLowerCase().replace(/^\*\./, '');
  if (!raw) return null;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return url.hostname.replace(/\.$/, '').replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}
