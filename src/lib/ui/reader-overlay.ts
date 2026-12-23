/**
 * ── Reader Overlay Styles & DOM Builder ──────────────────────────────────────
 *
 * The small timer shown on Japanese pages without a reader integration.
 */
import { storage } from 'wxt/utils/storage';
import { parseDuration } from '@/components/reader/history';
import type { TrackerConfig } from '../types';
import { sanitizeColors } from '../utils/color';
import { fmt } from '../utils/time';
import type { TimerEngine } from '../utils/timer';
import { getTheme } from './themes';

/** Where the user dragged the overlay, for the configured corner at the time. */
export interface OverlayPosition {
  left: number;
  top: number;
  corner: string;
}

export const overlayPositionStorage = storage.defineItem<OverlayPosition | null>('local:nat:overlayPos', { fallback: null });

export function injectThemeStyles(themeName: string, fontName: string, customColors?: Record<string, string>) {
  const theme = getTheme(themeName);
  // Stored colours end up in a style sheet: only plain colour values get in.
  const colors: Record<string, string> = { ...theme.colors, ...sanitizeColors(customColors, { ...theme.colors }) };
  const muted = colors.textMuted || colors.muted;

  const fontValue = fontName === 'sans' ? 'system-ui, -apple-system, sans-serif' : (fontName === 'serif' ? 'Georgia, serif' : "'Courier New', monospace");

  const css = `
    #nt-overlay, #nt-ttu-chrono-wrapper {
      --nt-background: ${colors.background};
      --nt-surface: ${colors.surface};
      --nt-surfaceAlt: ${colors.surfaceAlt};
      --nt-border: ${colors.border};
      --nt-borderHover: ${colors.borderHover};
      --nt-text: ${colors.text};
      --nt-muted: ${muted};
      --nt-accent: ${colors.accent};
      --nt-accentHover: ${colors.accentHover};
      --nt-success: ${colors.success};
      --nt-error: ${colors.error};
      --nt-font: ${fontValue};
      --nt-font-mono: ${theme.typography.mono};
      --nt-rounded-box: ${theme.borderRadius}px;
      --nt-rounded-btn: ${theme.borderRadiusSmall}px;
    }
    #nt-overlay {
      background: var(--nt-surface) !important;
      border: 1px solid var(--nt-border) !important;
      color: var(--nt-text) !important;
      border-radius: ${theme.borderRadius}px !important;
      box-shadow: 0 4px 20px rgba(0,0,0,.5) !important;
      font-family: var(--nt-font) !important;
    }
    #nt-overlay .nt-handle { color: var(--nt-muted) !important; }
    #nt-overlay .nt-time { color: var(--nt-accent) !important; font-family: var(--nt-font) !important; }
    #nt-overlay .nt-ctrl {
      color: var(--nt-muted) !important;
      font-family: var(--nt-font) !important;
    }
    #nt-overlay .nt-ctrl:hover { color: var(--nt-text) !important; }
    #nt-overlay .nt-close { color: var(--nt-muted) !important; }
    #nt-overlay .nt-close:hover { color: var(--nt-error) !important; }
    #nt-overlay .nt-edit, #nt-overlay .nt-menu {
      background: var(--nt-surfaceAlt) !important;
      color: var(--nt-text) !important;
      border: 1px solid var(--nt-border) !important;
      font-family: var(--nt-font) !important;
    }
    #nt-overlay .nt-menu button { color: var(--nt-text) !important; font-family: var(--nt-font) !important; }
  `;

  let style = document.getElementById('nt-theme-styles') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'nt-theme-styles';
  }
  if (style.textContent !== css) style.textContent = css;
  if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
}

function injectOverlayOverrides() {
  if (document.getElementById('nt-overlay-custom-overrides')) return;
  const style = document.createElement('style');
  style.id = 'nt-overlay-custom-overrides';
  style.textContent = `
    #nt-overlay {
      opacity: 0.35 !important;
      transition: opacity 0.15s ease-in-out !important;
    }
    #nt-overlay:hover, #nt-overlay:focus-within {
      opacity: 1 !important;
    }
    #nt-overlay > button {
      border: none !important;
      background: transparent !important;
      box-shadow: none !important;
      padding: 0 1px !important;
      margin: 0 !important;
      border-radius: 0 !important;
      cursor: pointer !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      height: 100% !important;
      line-height: 1 !important;
      vertical-align: middle !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

/** Take our style sheets off a page that no longer shows the timer or button. */
export function removeThemeStyles() {
  document.getElementById('nt-theme-styles')?.remove();
  document.getElementById('nt-overlay-custom-overrides')?.remove();
}

const LAYOUT: Record<string, string> = {
  display: 'flex', 'flex-direction': 'row', 'align-items': 'center', 'justify-content': 'space-between', gap: '4px',
  padding: '0 6px', 'box-sizing': 'border-box', 'white-space': 'nowrap', height: '22px', width: 'auto',
  'min-width': 'unset', 'min-height': 'unset', 'line-height': '1',
};

function style(el: HTMLElement, styles: Record<string, string>) {
  for (const [name, value] of Object.entries(styles)) el.style.setProperty(name, value, 'important');
}

const CORNERS: Record<string, Record<string, string>> = {
  'top-left': { top: '16px', left: '16px' },
  'top-right': { top: '16px', right: '16px' },
  'bottom-left': { bottom: '16px', left: '16px' },
  'bottom-right': { bottom: '16px', right: '16px' },
};

export interface ReadingOverlay {
  element: HTMLElement;
  /** Apply the configured corner and show or hide it. */
  update(cfg: TrackerConfig): void;
  dispose(): void;
}

export function createReadingOverlay(options: {
  timer: TimerEngine;
  cfg: TrackerConfig;
  /** "Hide until reload". */
  onHide: () => void;
  /** "Never on this site". */
  onNever: () => void;
}): ReadingOverlay {
  const { timer } = options;
  document.getElementById('nt-overlay')?.remove();

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, title = '', text = '') => {
    const el = document.createElement(tag);
    el.className = className;
    if (title) el.title = title;
    if (text) el.textContent = text;
    return el;
  };
  /** Page scripts can click elements in their own DOM: only the user's input acts. */
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void) =>
    el.addEventListener(type, (e) => {
      if (e.isTrusted) fn(e as HTMLElementEventMap[K]);
    });

  const overlay = make('div', '');
  overlay.id = 'nt-overlay';
  const handle = make('div', 'nt-handle', 'Drag to move', '⠿');
  const timeEl = make('span', 'nt-time', 'Click to edit', '0:00');
  const pauseBtn = make('button', 'nt-ctrl', 'Pause / Resume');
  const resetBtn = make('button', 'nt-ctrl', 'Reset timer', '↺');
  const closeBtn = make('button', 'nt-close', 'Hide', '×');
  const menu = make('div', 'nt-menu');
  const hide = make('button', '', '', 'Hide until reload');
  const never = make('button', '', '', 'Never on this site');
  menu.append(hide, never);
  menu.hidden = true;
  overlay.append(handle, timeEl, pauseBtn, resetBtn, closeBtn, menu);

  style(overlay, LAYOUT);
  style(handle, { 'touch-action': 'none', 'font-size': '10px', height: '100%', display: 'inline-flex', 'align-items': 'center' });
  style(timeEl, { display: 'inline-flex', 'align-items': 'center', 'font-variant-numeric': 'tabular-nums', 'font-size': '12px', height: '100%', margin: '0 2px 0 0' });
  style(resetBtn, { 'font-size': '11px' });
  style(closeBtn, { 'font-size': '12px' });

  const refresh = () => {
    // Pages that replace their body would take the overlay with them.
    if (!overlay.isConnected) document.body?.appendChild(overlay);
    injectOverlayOverrides();
    if (timeEl.isConnected) timeEl.textContent = fmt(timer.getTotal());
    const paused = timer.getIsPaused();
    const icon = paused ? '▶' : '⏸';
    if (pauseBtn.textContent === icon) return;
    pauseBtn.textContent = icon;
    pauseBtn.classList.toggle('active', paused);
    style(pauseBtn, paused ? { 'font-size': '10px', transform: 'none' } : { 'font-size': '13px', transform: 'translateY(-1px)' });
  };

  on(pauseBtn, 'click', () => {
    timer.pause(!timer.getIsPaused());
    refresh();
  });
  on(resetBtn, 'click', () => {
    timer.setMs(0);
    refresh();
  });
  on(timeEl, 'click', () => {
    const input = make('input', 'nt-edit');
    input.type = 'text';
    input.placeholder = 'M:SS';
    const initial = fmt(timer.getTotal());
    input.value = initial;
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      // An empty or unchanged field keeps the value.
      const ms = commit && input.value !== initial ? parseDuration(input.value) : null;
      if (ms !== null) timer.setMs(ms);
      input.replaceWith(timeEl);
      refresh();
    };
    on(input, 'blur', () => finish(true));
    on(input, 'keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    timeEl.replaceWith(input);
    input.focus();
    input.select();
  });

  on(closeBtn, 'click', (e) => {
    e.stopPropagation();
    const rect = overlay.getBoundingClientRect();
    menu.classList.toggle('up', rect.top > window.innerHeight / 2);
    menu.classList.toggle('left', rect.left < window.innerWidth / 2);
    menu.hidden = !menu.hidden;
  });
  on(hide, 'click', () => {
    menu.hidden = true;
    options.onHide();
  });
  on(never, 'click', () => {
    menu.hidden = true;
    options.onNever();
  });
  const outside = (e: Event) => {
    if (!menu.hidden && !e.composedPath().includes(overlay)) menu.hidden = true;
  };
  document.addEventListener('click', outside, true);
  // A click on a button leaves the focus on the page: space and page keys keep scrolling it.
  on(overlay, 'mousedown', (e) => {
    if ((e.target as Element).closest('button') && !overlay.querySelector('input:focus')) e.preventDefault();
  });

  // Dragging, kept inside the window.
  let corner = options.cfg.overlayPosition ?? 'top-right';
  let saved: OverlayPosition | null = null;
  let grab: { x: number; y: number } | null = null;

  const moveTo = (left: number, top: number) => {
    const clamp = (value: number, max: number) => Math.max(0, Math.min(value, Math.max(0, max)));
    const x = clamp(left, window.innerWidth - overlay.offsetWidth);
    const y = clamp(top, window.innerHeight - overlay.offsetHeight);
    style(overlay, { left: `${x}px`, top: `${y}px`, right: 'auto', bottom: 'auto' });
    return { left: x, top: y };
  };

  const place = () => {
    if (saved && saved.corner === corner) {
      moveTo(saved.left, saved.top);
      return;
    }
    for (const side of ['top', 'right', 'bottom', 'left']) overlay.style.removeProperty(side);
    style(overlay, CORNERS[corner] ?? CORNERS['top-right']);
  };

  on(handle, 'pointerdown', (e) => {
    if (e.button !== 0) return;
    const rect = overlay.getBoundingClientRect();
    grab = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    handle.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  on(handle, 'pointermove', (e) => {
    if (grab) saved = { ...moveTo(e.clientX - grab.x, e.clientY - grab.y), corner };
  });
  const drop = () => {
    if (!grab) return;
    grab = null;
    if (saved) void overlayPositionStorage.setValue(saved);
  };
  on(handle, 'pointerup', drop);
  on(handle, 'pointercancel', drop);
  const onResize = () => place();
  window.addEventListener('resize', onResize, { passive: true });

  const interval = setInterval(refresh, 200);
  refresh();
  void overlayPositionStorage.getValue().then((value) => {
    saved = value;
    place();
  });

  const update = (cfg: TrackerConfig) => {
    corner = cfg.overlayPosition ?? 'top-right';
    style(overlay, { display: corner === 'hidden' ? 'none' : 'flex' });
    if (corner !== 'hidden') place();
  };
  update(options.cfg);

  return {
    element: overlay,
    update,
    dispose() {
      clearInterval(interval);
      document.removeEventListener('click', outside, true);
      window.removeEventListener('resize', onResize);
      overlay.remove();
    },
  };
}
