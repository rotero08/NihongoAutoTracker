// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import aozora from '@/lib/reading/sources/aozora';
import { at, fakeLayout, firstRead, loadFixture } from './helpers';

const PAGE = 'https://www.aozora.gr.jp/cards/000999/files/12_345.html';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('aozora bunko', () => {
  it('reads the work, its image glyphs, but not the notes or ruby', async () => {
    loadFixture('aozora.html');
    fakeLayout(() => [document.querySelector('.main_text')!]);
    const snapshot = await firstRead(aozora.create(at(PAGE), document)!);
    expect(snapshot).toEqual({
      workKey: 'aozora:12',
      workTitle: '物語',
      unitKey: 'aozora:000999/12_345',
      unitTitle: '上巻',
      start: 0,
      position: 18,
      unitLength: 18,
    });
  });

  it('keeps a file name without a card number as its own work', async () => {
    loadFixture('aozora.html');
    fakeLayout(() => [document.querySelector('.main_text')!]);
    const snapshot = await firstRead(aozora.create(at('https://www.aozora.gr.jp/cards/000999/files/abc.html'), document)!);
    expect(snapshot?.workKey).toBe('aozora:abc');
    expect(aozora.create(at('https://www.aozora.gr.jp/cards/000999/card12.html'), document)).toBeNull();
  });
});
