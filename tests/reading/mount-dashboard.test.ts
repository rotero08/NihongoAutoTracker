// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountReaderDashboard } from '@/lib/reading/mount-dashboard';
import type { ReaderController } from '@/lib/reading/types';

/* The test config compiles no Svelte: the dashboard is filled in by hand. */
vi.mock('svelte', () => ({ mount: () => ({}), unmount: async () => {} }));
vi.mock('@/components/reader/ReaderDashboard.svelte', () => ({ default: {} }));

function mounted() {
  let root!: ShadowRoot;
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
    return (root = attach.call(this, init));
  });
  const handle = mountReaderDashboard({ readerId: 'ttsu' } as ReaderController, { insert: null });
  root.innerHTML = '<button type="button"><svg></svg></button><input type="text">';
  return { handle, button: root.querySelector('button')!, icon: root.querySelector('svg')!, input: root.querySelector('input')! };
}

/** The keys that get out of the dashboard, to the reader's own handlers. */
function reaching(target: Element, keys: string[]): string[] {
  const seen: string[] = [];
  const listen = (e: Event) => seen.push((e as KeyboardEvent).key);
  window.addEventListener('keydown', listen);
  for (const key of keys) target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
  window.removeEventListener('keydown', listen);
  return seen;
}

const press = (target: Element) => {
  const event = new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('reader dashboard host', () => {
  it('lets page keys pressed on its buttons reach the reader, not the ones it uses', () => {
    const { button } = mounted();
    expect(reaching(button, ['PageDown', 'ArrowLeft', 'b', 'Enter', ' ', 'Escape'])).toEqual(['PageDown', 'ArrowLeft', 'b']);
  });

  it('keeps everything typed into its fields', () => {
    const { input } = mounted();
    expect(reaching(input, ['PageDown', 'b', 'r', '1'])).toEqual([]);
  });

  it('keeps the focus in the reader when a button is clicked, unless a field is being edited', () => {
    const { button, icon, input } = mounted();
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    expect(press(icon)).toBe(true);
    input.focus();
    expect(press(button)).toBe(false); // the field blurs, and so keeps its value
    input.blur();
    focused.mockReturnValue(false);
    expect(press(button)).toBe(false); // a frame takes the focus for its page keys
  });

  it('keeps clicks from the reader', () => {
    const { button } = mounted();
    const clicked = vi.fn();
    document.body.addEventListener('click', clicked);
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(clicked).not.toHaveBeenCalled();
    document.body.removeEventListener('click', clicked);
  });
});
