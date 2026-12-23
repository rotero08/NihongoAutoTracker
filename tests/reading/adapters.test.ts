// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { getActiveReaderAdapter, readerAdapter, setActiveReader } from '@/lib/adapters/readers';
import { findReaderInsertPoint, floatingButtonOffset } from '@/lib/adapters/readers/insert';
import { ReaderPosition } from '@/lib/adapters/readers/position';
import { getActiveThemeName } from '@/lib/ui/text-tracker-theme-manager';
import { collectTextUnits } from '@/lib/utils/reader-char-extractor';
import { disposeTtuLive, readTtuLiveExplored } from '@/lib/utils/ttu-live';

afterEach(() => {
  setActiveReader(undefined);
  disposeTtuLive();
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-nt-ttu-explored');
});

describe('reader titles', () => {
  const [ttsu, yatsu, yomiyasu] = ['ttsu', 'yatsu', 'yomiyasu'].map((id) => readerAdapter(id as 'ttsu')!);

  it('keeps the keys older versions used', () => {
    expect(ttsu.getTitle('狼と香辛料 2 | ッツ Ebook Reader')).toBe('狼と香辛料 2');
    expect(yatsu.getTitle('狼と香辛料 2 | Yatsu Reader')).toBe('狼と香辛料 2');
    expect(ttsu.isPlaceholderTitle(ttsu.getTitle('ッツ Ebook Reader'))).toBe(true);
  });

  it('strips the YomiYasu suffix and offers the older key', () => {
    expect(yomiyasu.getTitle('狼と香辛料 2 · YomiYasu')).toBe('狼と香辛料 2');
    expect(yomiyasu.legacyTitles!('狼と香辛料 2 · YomiYasu')).toEqual(['狼と香辛料 2 · YomiYasu']);
    expect(yomiyasu.legacyTitles!('狼と香辛料 2 | YomiYasu Reader')).toEqual([]);
    expect(yomiyasu.isPlaceholderTitle(yomiyasu.getTitle('Lector de novelas · YomiYasu'))).toBe(true);
  });

  it('runs the reader the settings chose, else only on its own host', () => {
    expect(getActiveReaderAdapter()).toBeNull();
    setActiveReader('yomiyasu');
    expect(getActiveReaderAdapter()?.id).toBe('yomiyasu');
    const cfg = { theme: 'nihongo', yomiyasuThemeOverride: 'sakura', ttuThemeOverride: 'matcha' };
    expect(getActiveThemeName(cfg)).toBe('sakura');
    setActiveReader('ttsu');
    expect(getActiveThemeName(cfg)).toBe('matcha');
    setActiveReader(null);
    expect(getActiveThemeName(cfg)).toBe('nihongo');
  });
});

describe('button placement', () => {
  it('goes to the end of the footer’s left group', () => {
    document.body.innerHTML = `<div id="ttu-page-footer"><div class="flex" id="left"></div>
      <div class="flex fixed"></div></div>`;
    expect(findReaderInsertPoint('ttsu', document)).toEqual({ el: document.getElementById('left'), pos: 'beforeend' });
  });

  it('floats when there is no footer, and on YomiYasu beside its own button', () => {
    expect(findReaderInsertPoint('yatsu', document)).toBeNull();
    expect(floatingButtonOffset('yomiyasu', document)).toBe(false);
    document.body.innerHTML = '<button title="Click to open Tracker Menu or Double Click to toggle Tracker"></button>';
    expect(floatingButtonOffset('yomiyasu', document)).toBe(true);
    expect(floatingButtonOffset('ttsu', document)).toBe(false);
  });
});

describe('text units', () => {
  it('counts every character once, in paragraphs, plain divs and nested blocks', () => {
    document.body.innerHTML = `<div id="book">
      <div>明日は<ruby>雨<rt>あめ</rt></ruby>。</div>
      <section><p>晴れ<span>です</span></p><ul><li>猫<img class="gaiji" src="x"></li></ul></section>
      <nav>もくじ</nav><div id="nt-ttu-chrono-wrapper">追跡</div>
    </div>`;
    const units = collectTextUnits(document.getElementById('book')!);
    expect(units.map((u) => u.chars)).toEqual([4, 4, 2]);
  });
});

describe('exact position', () => {
  it('stays on ttu’s count while popups and highlights change the page', () => {
    document.body.innerHTML = '<div class="book-content"><div class="book-content-container"><p>本文です</p></div></div>';
    document.documentElement.setAttribute('data-nt-ttu-explored', '3031');
    const position = new ReaderPosition();
    const read = () => {
      const sample = position.sample(true);
      return sample && { frame: sample.frame, from: sample.from, at: sample.at() };
    };
    expect(read()).toEqual({ frame: 'exact', from: 'live', at: 3031 });
    document.body.appendChild(document.createElement('div')).textContent = 'dictionary popup';
    document.querySelector('p')!.appendChild(document.createElement('span')).textContent = '語';
    expect(read()).toEqual({ frame: 'exact', from: 'live', at: 3031 });
  });

  it('forgets the live value when the book changes', () => {
    document.body.innerHTML = '<div class="book-content-container"><p>本文</p></div>';
    document.documentElement.setAttribute('data-nt-ttu-explored', '500');
    expect(readTtuLiveExplored()).toBe(500);
    new ReaderPosition().reset();
    expect(readTtuLiveExplored()).toBeNull();
  });
});
