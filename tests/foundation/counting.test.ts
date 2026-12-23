// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { countJapanese, countReaderChars } from '@/lib/reading/count';
import { createTextProgress } from '@/lib/reading/text-walker';

describe('character counting', () => {
  it('counts Japanese letters only in selections', () => {
    expect(countJapanese('彼は「ＡＢＣ」と言った。 hello 123')).toBe(6);
    expect(countJapanese('時々・コーヒー')).toBe(6);
    expect(countJapanese('𠮷野家')).toBe(3);
    expect(countJapanese('안녕하세요 hello')).toBe(0);
    expect(countJapanese('')).toBe(0);
  });

  it('counts like ttu for reader totals', () => {
    expect(countReaderChars('「第1章」、Ａは…')).toBe(5);
  });
});

describe('text progress', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('counts the readable text of a container, without furigana', () => {
    document.body.innerHTML = `<div id="t"><p><ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>を読む。</p>
      <script>var x = 'ああああ';</script><p>次の行<img class="gaiji" alt=""></p></div>`;
    const progress = createTextProgress(document.getElementById('t')!);
    expect(progress.total()).toBe(countReaderChars('漢字を読む。次の行') + 1);
  });
});
