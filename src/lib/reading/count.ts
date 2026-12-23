/**
 * ── Character Counting ───────────────────────────────────────────────────────
 */

/* The characters ttu (ッツ) counts: letters, digits, kana and ideographs. */
const NOT_COUNTED = /[^0-9A-Z○◯々-〇〻ぁ-ゖゝ-ゞァ-ヺー０-９Ａ-Ｚｦ-ﾝ\p{Radical}\p{Unified_Ideograph}]+/gimu;

/** Kana, half-width kana and Han characters (including 々〆〇 and supplementary kanji). */
const JAPANESE = /[\u3041-\u3096\u309d-\u309f\u30a1-\u30fa\u30fc-\u30ff\uff66-\uff9f\u3005-\u3007\p{Script=Han}]/gu;

/** Characters as ttu counts them, so reader totals match its own. */
export function countReaderChars(text: string): number {
  return Array.from((text || '').replace(NOT_COUNTED, '')).length;
}

/** Japanese characters in a piece of text, e.g. a selection to log. */
export function countJapanese(text: string): number {
  return (text || '').match(JAPANESE)?.length ?? 0;
}
