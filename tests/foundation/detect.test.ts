// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { detectJapanese, looksJapanese } from '@/lib/sites/detect';

const japanese = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。';
const chinese = '自然语言处理是计算机科学领域与人工智能领域中的一个重要方向。它研究能实现人与计算机之间用自然语言进行有效通信的各种理论和方法。';
const english = 'The quick brown fox jumps over the lazy dog. Reading every day helps you learn a language faster than you think. ';

describe('Japanese detection', () => {
  it('tells Japanese from Chinese and from pages quoting it', () => {
    expect(looksJapanese(japanese, 'ja')).toBe(true);
    expect(looksJapanese(japanese, '')).toBe(true);
    expect(looksJapanese(japanese, 'en-US')).toBe(true);
    expect(looksJapanese(chinese, 'zh-CN')).toBe(false);
    expect(looksJapanese(chinese, 'ja')).toBe(true);
    expect(looksJapanese(chinese, '')).toBe(false);
    expect(looksJapanese(english.repeat(5) + 'こんにちは世界', 'en')).toBe(false);
  });

  afterEach(() => { document.documentElement.innerHTML = '<head></head><body></body>'; });

  it('reads visible text only', () => {
    document.body.innerHTML = `<main><p>${english.repeat(8)}</p><div hidden>${japanese}</div>
      <div aria-hidden="true">${japanese}</div><script>const s = '${japanese}';</script></main>`;
    expect(detectJapanese(document)).toBe(false);
    document.body.innerHTML = `<nav>${english}</nav><main><p>${japanese.repeat(8)}</p></main>`;
    expect(detectJapanese(document)).toBe(true);
  });
});
