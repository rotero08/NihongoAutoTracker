/**
 * ── Editable Field Action ────────────────────────────────────────────────────
 *
 * The one editing rule of the queue cards: what you type is saved when the field
 * loses focus (or on Enter) and Escape puts the old value back. A value that did
 * not change is not saved.
 */

export interface EditableOptions {
  /** Save a changed value. A rejected promise puts the old one back. */
  commit: (value: string) => unknown;
  /** False discards the value (an empty number, a half typed date). */
  accept?: (value: string) => boolean;
  /** The old value is back in the field. */
  revert?: (original: string) => void;
  /** The field lost focus; `saved` says whether `commit` ran. */
  done?: (saved: boolean) => void;
  onError?: (error: unknown) => void;
  /** Keys handled elsewhere first, such as a list of search results. */
  onKey?: (event: KeyboardEvent) => boolean;
}

interface State {
  start: string;
  /* Kept apart from the field: an update from storage may rewrite it mid-edit. */
  draft: string;
  dirty: boolean;
}

const states = new WeakMap<HTMLInputElement, State>();

/** Forget the typed value, which something else (a picked search result) replaces. */
export function cancelEdit(node: HTMLInputElement | undefined): void {
  const state = node && states.get(node);
  if (state) state.dirty = false;
}

export function editable(node: HTMLInputElement, options: EditableOptions) {
  let current = options;
  const state: State = { start: node.value, draft: node.value, dirty: false };
  states.set(node, state);

  function begin() {
    state.start = node.value;
    state.draft = node.value;
    state.dirty = false;
  }

  function restore(original: string) {
    node.value = original;
    current.revert?.(original);
  }

  /** Save what was typed, if anything changed. Synchronous, so a click that follows sees it queued. */
  function save(): boolean {
    if (!state.dirty) return false;
    state.dirty = false;
    const { start, draft } = state;
    if (draft === start) return false;
    if (current.accept && !current.accept(draft)) {
      restore(start);
      return false;
    }
    state.start = draft;
    const fail = (error: unknown) => {
      state.start = start;
      restore(start);
      current.onError?.(error);
    };
    try {
      Promise.resolve(current.commit(draft)).catch(fail);
    } catch (error) {
      fail(error);
    }
    return true;
  }

  function onInput() {
    state.draft = node.value;
    state.dirty = true;
  }

  function onKeydown(event: KeyboardEvent) {
    // Enter and Escape also confirm and cancel an input method (Japanese typing).
    if (event.isComposing || event.keyCode === 229) return;
    if (current.onKey?.(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      node.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      state.dirty = false;
      restore(state.start);
      node.blur();
    }
  }

  function onBlur() {
    /* Not `done?.(save())`: without a `done` that would skip the save. */
    const saved = save();
    current.done?.(saved);
  }

  /* Scrolling over a focused number field would silently change it. */
  function onWheel() {
    if (node.type === 'number' && document.activeElement === node) node.blur();
  }

  /* The popup closes without a blur; save what is in the focused field. */
  function onPageHide() {
    if (document.activeElement === node) save();
  }

  node.addEventListener('focus', begin);
  node.addEventListener('input', onInput);
  node.addEventListener('keydown', onKeydown);
  node.addEventListener('blur', onBlur);
  node.addEventListener('wheel', onWheel, { passive: true });
  window.addEventListener('pagehide', onPageHide);

  return {
    update(next: EditableOptions) {
      current = next;
    },
    destroy() {
      node.removeEventListener('focus', begin);
      node.removeEventListener('input', onInput);
      node.removeEventListener('keydown', onKeydown);
      node.removeEventListener('blur', onBlur);
      node.removeEventListener('wheel', onWheel);
      window.removeEventListener('pagehide', onPageHide);
      states.delete(node);
    },
  };
}
