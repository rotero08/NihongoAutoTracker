// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelEdit, editable } from '@/components/common/editable';

let input: HTMLInputElement;

beforeEach(() => {
  document.body.innerHTML = '<input value="old">';
  input = document.querySelector('input')!;
});

const type = (value: string) => {
  input.focus();
  input.value = value;
  input.dispatchEvent(new Event('input'));
};
const press = (key: string, init: KeyboardEventInit = {}) =>
  input.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...init }));

describe('editable', () => {
  it('saves a changed value when the field loses focus', () => {
    const commit = vi.fn();
    const done = vi.fn();
    editable(input, { commit, done });
    type('new');
    input.blur();
    expect(commit).toHaveBeenCalledExactlyOnceWith('new');
    expect(done).toHaveBeenCalledWith(true);
  });

  it('saves nothing when the value did not change', () => {
    const commit = vi.fn();
    editable(input, { commit });
    input.focus();
    input.blur();
    type('other');
    type('old');
    input.blur();
    expect(commit).not.toHaveBeenCalled();
  });

  it('saves on Enter and puts the old value back on Escape', () => {
    const commit = vi.fn();
    editable(input, { commit });
    type('new');
    press('Enter');
    expect(commit).toHaveBeenCalledWith('new');

    type('newer');
    press('Escape');
    expect(input.value).toBe('new');
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('leaves Enter to the input method while composing Japanese', () => {
    const commit = vi.fn();
    editable(input, { commit });
    type('にほんご');
    press('Enter', { isComposing: true });
    expect(document.activeElement).toBe(input);
    expect(commit).not.toHaveBeenCalled();
  });

  it('discards values that are not accepted', () => {
    const commit = vi.fn();
    const revert = vi.fn();
    editable(input, { commit, accept: (v) => v !== '', revert });
    type('');
    input.blur();
    expect(input.value).toBe('old');
    expect(revert).toHaveBeenCalledWith('old');
    expect(commit).not.toHaveBeenCalled();
  });

  it('restores the old value when saving fails', async () => {
    const onError = vi.fn();
    editable(input, { commit: () => Promise.reject(new Error('busy')), onError });
    type('new');
    input.blur();
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect(input.value).toBe('old');
  });

  it('can drop what was typed when something else replaced it', () => {
    const commit = vi.fn();
    editable(input, { commit });
    type('new');
    cancelEdit(input);
    input.blur();
    expect(commit).not.toHaveBeenCalled();
  });

  it('saves the focused field when the popup closes', () => {
    const commit = vi.fn();
    const action = editable(input, { commit });
    type('new');
    window.dispatchEvent(new Event('pagehide'));
    expect(commit).toHaveBeenCalledWith('new');
    action.destroy();
  });
});
