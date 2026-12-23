/**
 * ── Text & Title Parsing Utilities ───────────────────────────────────────────
 *
 * Functions for extracting structured data (title, volume number) from
 * document titles and cleaning video titles.
 */

import { DEFAULT_TITLE_REGEXES } from '../constants';

/** Titles come from web pages: longer ones are cut before any pattern runs. */
const MAX_TITLE = 300;

/** Full-width digits and parentheses as ASCII, one character for one. */
const toHalfWidth = (text: string) => text.replace(/[０-９（）]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

const READER_SUFFIXES = [/\s*\|\s*(?:ッツ Ebook Reader|Yatsu Reader)\s*/i, /\s*[·|]\s*YomiYasu(?: Reader)?\s*$/i];
const YOMIYASU_PREFIX = /^YomiYasu\s*-\s*/i;
/** Publisher or label in trailing parentheses: "(MF文庫J)", "(ヒーローブックス)". */
const LABEL = /\s*\([^()]*(?:文庫|ブックス|ノベルス|コミックス|books)[^()]*\)\s*$/i;

/* Volume patterns after the rules; group 1 is the title, group 2 the volume.
   A bare number at the end only counts after Japanese text or punctuation, so
   "1Q84" stays whole. */
const VOLUME_PATTERNS = [
  /^(.*[^\s(])\s*\((\d{1,3})\)$/,
  /^(.*?)\s*第?\s*(\d{1,3})\s*(?:巻|話|章)$/,
  /^(.*?)[\s\-_]+(?:vol(?:ume)?\.?\s*|v|第)?(\d{1,3})$/i,
  /^(.*[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff々！？。」』】〕〜～!?)\]])(\d{1,3})$/,
];

/**
 * Unified parsing function shared consistently across popup UI, settings tab,
 * and content script tracker (Task 8).
 *
 * @param rawTitle - The raw document title from the browser tab
 * @param regexRules - Optional user-defined regex rules from configuration
 * @returns Object with `query` (clean title) and `volume` (number or undefined)
 */
export function parseDocumentTitle(
  rawTitle: string,
  regexRules?: Array<{ desc: string; re: string }>
): { query: string; volume: number | undefined } {
  let cleaned = (rawTitle || '').slice(0, MAX_TITLE);
  for (const suffix of READER_SUFFIXES) cleaned = cleaned.replace(suffix, '');
  const prefixed = cleaned.trim();
  cleaned = prefixed.replace(YOMIYASU_PREFIX, '').trim();

  /* Pure numeric titles are treated as-is (e.g., chapter numbers) */
  if (/^[\d０-９]+$/.test(cleaned)) {
    return { query: cleaned, volume: undefined };
  }
  cleaned = cleaned.replace(LABEL, '').trim() || cleaned;

  /* Matching runs on a half-width copy; titles are cut from the original. */
  const result = (subject: string, title: string, volume: string | undefined) => {
    const at = toHalfWidth(subject).indexOf(title);
    return {
      query: (at >= 0 ? subject.slice(at, at + title.length) : title).trim(),
      volume: volume ? parseInt(volume, 10) : undefined,
    };
  };

  // 1. Try regex rules (custom or default)
  const rules = regexRules ?? DEFAULT_TITLE_REGEXES;
  for (const item of rules) {
    try {
      // Rules written for the "YomiYasu - " prefix see the title before it is stripped.
      const subject = /^\^?yomiyasu/i.test(item.re) ? prefixed : cleaned;
      const match = toHalfWidth(subject).match(new RegExp(item.re, 'i'));
      if (match && match[1]) return result(subject, match[1].trim(), match[2]);
    } catch (_e) {
      /* Invalid regex — skip silently */
    }
  }

  // 2. Volume patterns (e.g. "Title (3)", "Title3巻", "Title vol.3", "Titleの1")
  const normalized = toHalfWidth(cleaned);
  for (const pattern of VOLUME_PATTERNS) {
    const match = normalized.match(pattern);
    const title = match?.[1].trim();
    if (match && title && !/^\d+$/.test(title)) return result(cleaned, title, match[2]);
  }

  return { query: cleaned, volume: undefined };
}

/**
 * Convenience wrapper parsing title with custom regex configuration (Task 8).
 */
export function parseTitle(
  docTitle: string,
  customRegexes?: Array<{ desc: string; re: string }>,
): { query: string; volume: number | undefined } {
  return parseDocumentTitle(docTitle, customRegexes);
}

/**
 * Convenience wrapper matching standard parsing logic for user interfaces (Task 8).
 */
export function parseTitleForUI(docTitle: string): { query: string; volume: number | undefined } {
  return parseDocumentTitle(docTitle);
}

/**
 * Clean up a video title by removing YouTube-specific prefixes/suffixes.
 */
export function stripVideoTitle(title: string): string {
  return title
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s*-\s*YouTube\s*$/i, '')
    .trim();
}

/**
 * HTML-escape a string to prevent XSS in innerHTML assignments.
 */
export function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
}
