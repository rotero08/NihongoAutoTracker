// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import satori from '@/lib/reading/sources/satori';
import { at, fakeLayout, firstRead, LINE, loadFixture, paragraphs, screen } from './helpers';

const ARTICLE = 'https://www.satorireader.com/articles/town-life-episode-3-edition-n';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const open = (fixture = 'satori-article.html', url = ARTICLE) => {
  loadFixture(fixture);
  fakeLayout(paragraphs('.paragraph'));
  return satori.create(at(url), document)!;
};

describe('satori reader', () => {
  it('counts the words once, without readings or the English', async () => {
    const snapshot = await firstRead(open());
    expect(snapshot).toEqual({
      workKey: 'satori:town-life',
      workTitle: 'Town Life',
      unitKey: 'satori:town-life-episode-3', // the edition is the same text
      unitTitle: 'Episode 3 Morning Market',
      start: 0,
      position: 16,
      unitLength: 16,
    });
  });

  it('measures the words, so hiding the kanji for kana changes nothing', async () => {
    const source = open();
    for (const kanji of document.querySelectorAll('.wpt')) kanji.getBoundingClientRect = () => ({ width: 0, height: 0 }) as DOMRect;
    expect(await firstRead(source)).toMatchObject({ position: 16, unitLength: 16 });
  });

  it('follows the scroll word by word', async () => {
    const source = open();
    screen.scroll = 0;
    Object.defineProperty(window, 'innerHeight', { value: LINE * 2, configurable: true });
    expect(await firstRead(source)).toMatchObject({ start: 0, position: 2 + 7 }); // headline and first line
    screen.scroll = LINE * 2;
    expect(source.read()).toMatchObject({ position: 16 });
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
  });

  it('reads nothing on a subscribers’ episode', async () => {
    const source = open('satori-locked.html', 'https://www.satorireader.com/articles/town-life-episode-4-edition-n');
    expect(await firstRead(source)).toBeNull();
    expect(satori.create(at('https://www.satorireader.com/series/town-life'), document)).toBeNull();
  });
});
