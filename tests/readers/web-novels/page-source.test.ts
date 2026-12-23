// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnitProgress } from '@/lib/reading/engine';
import syosetu from '@/lib/reading/sources/syosetu';
import { createPageSource, SETTLE_MS } from '@/lib/reading/sources/web/page-source';
import { at, fakeLayout, firstRead, LINE, loadFixture, paragraphs, screen } from './helpers';

const EPISODE = 'https://ncode.syosetu.com/n1234ab/2/';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** An episode of `count` paragraphs of ten characters after the four of the fixture. */
function longEpisode(count: number) {
  loadFixture('syosetu-episode.html');
  const body = document.querySelector('.p-novel__text:not(.p-novel__text--preface)')!;
  for (let i = 0; i < count; i++) body.insertAdjacentHTML('beforeend', '<p>あいうえおかきくけこ</p>');
  fakeLayout(paragraphs('.p-novel__body p'));
  return syosetu.create(at(EPISODE), document)!;
}

describe('web novel pages', () => {
  it('waits for the page to load and settle', async () => {
    const source = longEpisode(3);
    const readyState = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(source.read()).toBeNull();
    readyState.mockReturnValue('complete');
    expect(source.read()).not.toBeNull();
    readyState.mockRestore();
  });

  it('reads a page that never finishes loading after a while', async () => {
    const source = longEpisode(3);
    const readyState = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    await vi.advanceTimersByTimeAsync(3000);
    expect(source.read()).not.toBeNull();
    readyState.mockRestore();
  });

  it('follows the scroll', async () => {
    const source = longEpisode(20);
    // The window shows 7 lines: the preface, the four of the fixture (25) and two more.
    expect(await firstRead(source)).toMatchObject({ start: 0, position: 45, unitLength: 225 });
    screen.scroll = LINE * 5;
    expect(source.read()).toMatchObject({ start: 0, position: 95 });
  });

  it('starts from the screen it was opened on', async () => {
    const source = longEpisode(20);
    screen.scroll = LINE * 10; // restored by the browser
    expect(await firstRead(source)).toMatchObject({ start: 75, position: 145 });
  });

  it('counts the text passed at reading speed, never the preface or twice', async () => {
    const source = longEpisode(20);
    const unit = new UnitProgress((await firstRead(source))!);
    unit.move((await source.read())!, true);
    let counted = unit.credit(60);
    for (let scroll = 0; scroll <= LINE * 25; scroll += LINE * 3) {
      screen.scroll = scroll;
      unit.move((await source.read())!, true);
      counted += unit.credit(60);
    }
    screen.scroll = 0;
    unit.move((await source.read())!, true);
    counted += unit.credit(60);
    expect(counted).toBe(225);
  });

  it('indexes the text again when it changes', async () => {
    const source = longEpisode(1);
    await firstRead(source);
    document.querySelector('#L4')!.insertAdjacentHTML('afterend', '<p>追加の行</p>');
    await Promise.resolve(); // mutation records are delivered
    expect(source.read()).toMatchObject({ unitLength: 25 + 4 + 10 });
  });

  it('reads nothing that is not on the page', async () => {
    const source = longEpisode(1);
    fakeLayout(() => []); // not displayed
    expect(await firstRead(source)).toBeNull();
  });

  it('allows longer steps on wide pages', async () => {
    const source = longEpisode(1);
    expect(source.jumpLimit).toBeUndefined();
    await firstRead(source);
    expect(source.jumpLimit).toEqual({ chars: 2000 });
    screen.width = 8000; // no column, as on Aozora: a screen holds thousands of characters
    expect(source.jumpLimit!.chars).toBeGreaterThan(5000);
  });

  it('stops reading once disposed', async () => {
    const source = longEpisode(1);
    await firstRead(source);
    source.dispose!();
    expect(source.read()).toBeNull();
  });
});

describe('vertical text in a sideways box', () => {
  const box = () => document.getElementById('box') as HTMLElement;
  const scrolled = (left: number) => Object.defineProperty(box(), 'scrollLeft', { value: left, configurable: true });

  function open(scrollWidth = 1000) {
    document.body.innerHTML =
      `<div id="box" style="overflow-x: auto; writing-mode: vertical-rl"><p>${'あ'.repeat(1000)}</p></div>`;
    fakeLayout(() => [box()]);
    Object.defineProperty(box(), 'scrollWidth', { value: scrollWidth, configurable: true });
    Object.defineProperty(box(), 'clientWidth', { value: 400, configurable: true });
    box().querySelector('p')!.style.writingMode = 'vertical-rl';
    scrolled(0);
    return createPageSource(document, () => ({
      workKey: 'w', workTitle: 'w', unitKey: 'w', container: box().querySelector('p')!,
    }));
  }

  it('follows how far the box is scrolled, while it is on screen', async () => {
    const source = open();
    screen.scroll = -10 * LINE; // the box is below the window
    expect(await firstRead(source)).toMatchObject({ start: 0, position: 0 });
    screen.scroll = 0;
    expect(source.read()).toMatchObject({ position: 400 });
    scrolled(-300); // right to left boxes scroll into negative values
    expect(source.read()).toMatchObject({ position: 700 });
    scrolled(-600);
    expect(source.read()).toMatchObject({ position: 1000 });
    // A screen of the box is within reach of one step.
    expect(source.jumpLimit).toEqual({ chars: 2000 });
  });

  it('counts a short text only once its box is on screen', async () => {
    const source = open(400); // everything fits: nothing to scroll
    screen.scroll = -10 * LINE;
    expect(await firstRead(source)).toMatchObject({ position: 0, unitLength: 1000 });
    screen.scroll = 0;
    expect(source.read()).toMatchObject({ position: 1000 });
  });
});
