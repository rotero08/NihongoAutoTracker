/**
 * ── Shared Constants ─────────────────────────────────────────────────────────
 *
 * Central repository for all magic strings, default lists, and regex patterns
 * used across the extension. Importing from here eliminates duplication and
 * ensures consistent behavior between content scripts, popup, and settings.
 */

/* ── Storage Keys (Task 5) ── */
export const THEME_CACHE_KEY = 'nta-theme-cache' as const;
export const FONT_CACHE_KEY = 'nta-font-cache' as const;
export const CUSTOM_COLORS_CACHE_KEY = 'nta-custom-colors-cache' as const;
export const ACTIVE_SETTINGS_TAB_KEY = 'local:activeSettingsTab' as const;

export const SESS_CLOSED_PREFIX = 'local:sess-closed-' as const;
export const LAST_FLUSH_DATE_KEY = 'local:lastFlushDate' as const;
export const STREMIO_LAST_POLL_AT_KEY = 'local:stremioLastPollAt' as const;
export const STREMIO_SYNC_STATE_KEY = 'local:stremioSyncState' as const;
export const LAST_LOG_SUBMITTED_AT_KEY = 'local:lastLogSubmittedAt' as const;
export const READER_COLORS_PREFIX = 'local:readerColors:' as const;

/* ── Title parsing regexes ────────────────────────────────────────────────── */

/**
 * Default regex rules for extracting book title and volume number
 * from document titles. These are evaluated top-to-bottom; the first
 * match wins.
 *
 * Each rule's `re` string has capture groups:
 *   - Group 1: title
 *   - Group 2: volume number (optional)
 */
export const DEFAULT_TITLE_REGEXES = [
  { desc: "YomiYasu Prefix (e.g., 'YomiYasu - Title 1')", re: "^YomiYasu\\s*-\\s*(.*?)\\s+(?:v|vol|第)?(\\d+)" },
  { desc: "Publisher/Label Trailing (e.g., 'Title 18 (MFブックス)')", re: "^(.*?)\\s+(?:v|vol|第)?(\\d+)\\s*(?:巻)?\\s*\\([^)]+\\)$" },
  { desc: "Volume Format 第X巻 (e.g., 'Title 第2巻')", re: "^(.*?)\\s+第(\\d+)巻$" },
  { desc: "Volume Format vX (e.g., 'Title v1')", re: "^(.*?)\\s+v(\\d+)$" },
  { desc: "Standard Space Number (e.g., 'Title 1')", re: "^(.*?)\\s+(\\d+)$" },
] as const;

/* ── Dynamic Extension Version & User Agent ── */
export function getExtensionVersion(): string {
  try {
    const api = typeof globalThis !== 'undefined' && ((globalThis as any).browser || (globalThis as any).chrome);
    return api?.runtime?.getManifest()?.version || '4.0.3';
  } catch {
    return '4.0.3';
  }
}

export const USER_AGENT = `NihongoAutoTracker/${getExtensionVersion()}`;
