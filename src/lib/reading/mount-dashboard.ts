/**
 * ── Reader Dashboard Host ────────────────────────────────────────────────────
 *
 * Puts the tracker button into a reader page: a light-DOM host (so themes can
 * set their variables on it) with the dashboard in a closed shadow root, out of
 * reach of the page's styles and scripts.
 */

import { mount, unmount } from 'svelte';
import ReaderDashboard from '@/components/reader/ReaderDashboard.svelte';
import { floatingButtonOffset, type InsertPoint } from '../adapters/readers/insert';
import type { ReaderController } from './types';

const HOST_ID = 'nt-ttu-chrono-wrapper';

/** Clicks on the dashboard must not turn pages or toggle the reader's menus. */
const PRIVATE_EVENTS = [
  'click', 'dblclick', 'mousedown', 'mouseup',
  'pointerdown', 'pointerup', 'touchstart', 'touchend', 'wheel',
];
const KEY_EVENTS = ['keydown', 'keyup', 'keypress'];

/** Keys the dashboard itself uses; page keys pressed on its buttons still reach the reader. */
const usedByDashboard = (event: KeyboardEvent) =>
  (event.target as Element).matches('input, textarea') || ['Enter', ' ', 'Escape'].includes(event.key);

export interface ReaderDashboardHandle {
  host: HTMLElement;
  /** Into the reader's UI, or floating bottom-left with null. */
  move(insert: InsertPoint | null): void;
  dispose(): void;
}

function place(host: HTMLElement, styles: Record<string, string>) {
  // Property by property: themes keep their variables in the same attribute.
  for (const [name, value] of Object.entries(styles)) host.style.setProperty(name, value, 'important');
}

export function mountReaderDashboard(
  controller: ReaderController,
  options: { insert: InsertPoint | null },
): ReaderDashboardHandle {
  document.getElementById(HOST_ID)?.remove(); // left by an earlier script
  const host = document.createElement('div');
  host.id = HOST_ID;
  const keep = (event: Event) => event.stopPropagation();
  for (const type of PRIVATE_EVENTS) host.addEventListener(type, keep, { passive: true });
  const root = host.attachShadow({ mode: 'closed' });
  for (const type of KEY_EVENTS) {
    root.addEventListener(type, (event) => {
      if (usedByDashboard(event as KeyboardEvent)) event.stopPropagation();
    });
  }
  // A click on a button leaves the focus in the reader (unless a field is being
  // edited). A frame without the focus takes it, so page keys then reach it.
  root.addEventListener('mousedown', (event) => {
    if (!(event.target as Element).closest('button') || root.activeElement?.matches('input, textarea')) return;
    if (document.hasFocus()) event.preventDefault();
  });

  const move = (insert: InsertPoint | null) => {
    const shared = { display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0', width: '2rem' };
    if (insert) {
      place(host, { ...shared, position: 'relative', 'z-index': '40', height: '100%', left: 'auto', bottom: 'auto' });
      insert.el.insertAdjacentElement(insert.pos, host);
    } else {
      // Beside a tracker button the reader has itself.
      const left = floatingButtonOffset(controller.readerId, document) ? '2rem' : '0';
      place(host, { ...shared, position: 'fixed', 'z-index': '9999', height: '2rem', left, bottom: '0' });
      document.body.appendChild(host);
    }
  };

  move(options.insert);
  const app = mount(ReaderDashboard, { target: root, props: { controller } });

  return {
    host,
    move,
    dispose() {
      void unmount(app);
      host.remove();
    },
  };
}
