/**
 * ── Japanese Page Detection ──────────────────────────────────────────────────
 *
 * Judges the text a reader can see. Kana tells Japanese from Chinese; the share
 * of Japanese letters tells Japanese pages from other pages that quote it.
 */

// No U+30FB (middle dot), which Chinese pages use too.
const KANA_RE = /[\u3041-\u3096\u309d-\u309f\u30a1-\u30fa\u30fc-\u30ff\uff66-\uff9f]/g;
const HAN_RE = /[\p{Script=Han}\u3005]/gu;
const LETTER_RE = /\p{L}/gu;
const IGNORED = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'SVG', 'TEXTAREA', 'SELECT', 'IFRAME', 'CANVAS']);

export function looksJapanese(text: string, langAttr: string): boolean {
  const kana = text.match(KANA_RE)?.length ?? 0;
  const jp = kana + (text.match(HAN_RE)?.length ?? 0);
  const letters = text.match(LETTER_RE)?.length ?? 0;
  if (jp === 0) return false;
  const jpShare = jp / Math.max(letters, jp);
  const lang = (langAttr || '').trim().toLowerCase().split(/[-_]/)[0];
  if (lang === 'ja') return jp >= 20 && jpShare >= 0.2;
  const kanaShare = kana / jp;
  if (lang === 'zh' || lang === 'ko') return kana >= 50 && kanaShare >= 0.3 && jpShare >= 0.6;
  return jp >= 40 && kana >= 15 && kanaShare >= 0.2 && jpShare >= 0.4;
}

/** Visible text: no scripts, styles, code or hidden subtrees. */
export function readableText(root: Element, limit = 20000): string {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 0x1 | 0x4 /* SHOW_ELEMENT | SHOW_TEXT */, {
    acceptNode(node) {
      if (node.nodeType !== 1) return 1; // FILTER_ACCEPT
      const el = node as Element;
      if (IGNORED.has(el.tagName.toUpperCase()) || el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
        return 2; // FILTER_REJECT
      }
      // checkVisibility() is also false for display:contents, whose children are visible.
      if ((el as any).checkVisibility && !(el as any).checkVisibility() && doc.defaultView!.getComputedStyle(el).display !== 'contents') {
        return 2;
      }
      return 3; // FILTER_SKIP
    },
  });
  let out = '';
  for (let n = walker.nextNode(); n && out.length < limit; n = walker.nextNode()) {
    const t = n.nodeValue!.replace(/\s+/g, ' ').trim();
    if (t) out += `${t} `;
  }
  return out.slice(0, limit);
}

export function detectJapanese(doc: Document): boolean {
  const main = doc.querySelector('main, [role="main"], article');
  let text = main ? readableText(main) : '';
  if (text.length < 500 && doc.body) text = readableText(doc.body);
  const root = doc.documentElement;
  return looksJapanese(text, root.getAttribute('lang') || root.getAttribute('xml:lang') || '');
}
