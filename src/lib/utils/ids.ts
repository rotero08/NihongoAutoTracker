/**
 * ── Identifiers ──────────────────────────────────────────────────────────────
 */

/**
 * A random UUID. `crypto.randomUUID` only exists on secure pages, so content
 * scripts on plain http (LAN readers, old sites) build one from
 * `getRandomValues`, which is available everywhere.
 */
export function newId(): string {
  const api = globalThis.crypto;
  if (typeof api?.randomUUID === 'function') return api.randomUUID();

  const bytes = api.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
}
