import type { TtuReader } from './types';

/** Space the button like the reader's own footer buttons while Whispersync is on. */
function alignWithFooterButtons(host: HTMLElement): void {
  const footer = document.getElementById('ttu-page-footer');
  if (!footer) return;

  const buttons = Array.from(footer.querySelectorAll('button')).filter((btn) => !host.contains(btn) && btn.offsetWidth > 0);
  if (buttons.length === 0) {
    host.style.setProperty('margin-left', '12px', 'important');
    return;
  }
  buttons.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

  let gap = 1;
  if (buttons.length >= 2) {
    const measured = buttons[1].getBoundingClientRect().left - buttons[0].getBoundingClientRect().right;
    if (measured > 0) gap = measured;
  } else {
    const style = window.getComputedStyle(footer);
    const value = parseFloat(style.gap || style.columnGap);
    if (!isNaN(value) && value > 0) gap = value;
  }

  const last = buttons[buttons.length - 1].getBoundingClientRect();
  const current = parseFloat(window.getComputedStyle(host).marginLeft) || 0;
  const margin = gap - (host.getBoundingClientRect().left - last.right) + current;
  host.style.setProperty('margin-left', `${margin >= -200 && margin < 100 ? margin : gap}px`, 'important');
}

export const yatsuAdapter: TtuReader = {
  id: 'yatsu',
  name: 'Yatsu Reader',
  hostname: 'app.yatsu.moe',

  isEnabled(config) {
    return config.yatsuEnabled !== false;
  },

  isReadingViewActive(doc) {
    return !!doc.querySelector('.book-content-container, .book-content, [data-ref="container"], .writing-container, #writing-container');
  },

  getTitle(rawTitle) {
    return rawTitle.replace(/\s*\|\s*Yatsu Reader\s*/i, '').trim() || rawTitle;
  },

  isPlaceholderTitle(title) {
    return !title || title === 'Yatsu Reader';
  },

  onUpdateStyles(host) {
    const footer = document.getElementById('ttu-page-footer');
    const whispersync = !!footer && (
      !!footer.querySelector('[class*="whispersync"], [id*="whispersync"]') ||
      Array.from(footer.querySelectorAll('button, div, span')).some((el) => el.textContent?.toLowerCase().includes('whispersync'))
    );
    if (!whispersync) {
      host.style.removeProperty('margin-left');
      host.style.removeProperty('gap');
      return;
    }
    host.style.setProperty('gap', '12px', 'important');
    const align = () => alignWithFooterButtons(host);
    align();
    requestAnimationFrame(align);
    setTimeout(align, 100);
    setTimeout(align, 500);
  },
};

const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

/** Whether a drawer, dialog or settings panel covers the book (the timer waits meanwhile). */
export function isYatsuDrawerOpen(doc: Document): boolean {
  const dismiss = doc.querySelector('.app-overlay-dismiss');
  if (dismiss && visible(dismiss)) return true;

  const view = doc.defaultView!;
  for (const node of doc.querySelectorAll('aside, dialog, [role="dialog"], [role="menu"]')) {
    const el = node as HTMLElement;
    const names = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
    // Our own UI, and dictionary and translation popups, are not reader panels.
    if (/nt-|jiten|yomichan|yomitan|anki|jpdb|lookup|popup/.test(names) || el.closest('#nt-ttu-chrono-wrapper, #nt-overlay')) continue;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
    const zIndex = parseInt(style.zIndex, 10);
    if (isNaN(zIndex) || zIndex < 30) continue;

    const backdrop = rect.width >= view.innerWidth * 0.9 && rect.height >= view.innerHeight * 0.9;
    const sidePanel = rect.height >= view.innerHeight * 0.7 && rect.width >= 150 && rect.width <= 600;
    const modal = rect.height >= 120 && rect.width >= 200 && rect.top > 80 && rect.bottom < view.innerHeight - 80;
    if (backdrop || sidePanel || modal) return true;
  }
  return false;
}
