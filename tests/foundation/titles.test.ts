import { describe, expect, it } from 'vitest';
import { parseDocumentTitle } from '@/lib/utils/text-parsing';

describe('parseDocumentTitle', () => {
  const cases: Array<[string, string, number | undefined]> = [
    ['ソードアート・オンライン１', 'ソードアート・オンライン', 1],
    ['本好きの下剋上（３）', '本好きの下剋上', 3],
    ['本好きの下剋上 (3)', '本好きの下剋上', 3],
    ['涼宮ハルヒの憂鬱3巻', '涼宮ハルヒの憂鬱', 3],
    ['狼と香辛料　３', '狼と香辛料', 3],
    ['ゴブリンスレイヤー 第4巻', 'ゴブリンスレイヤー', 4],
    ['Re:ゼロから始める異世界生活１２', 'Re:ゼロから始める異世界生活', 12],
    ['かぐや様は告らせたい！3', 'かぐや様は告らせたい！', 3],
    ['三体2', '三体', 2],
    ['1Q84', '1Q84', undefined],
    ['１Ｑ８４', '１Ｑ８４', undefined],
    ['Steins;Gate0', 'Steins;Gate0', undefined],
    ['86―エイティシックス―', '86―エイティシックス―', undefined],
    ['薬屋のひとりごと (ヒーロー文庫)', '薬屋のひとりごと', undefined],
    ['Title 18 (MFブックス)', 'Title', 18],
    ['YomiYasu - Title 1', 'Title', 1],
    ['Title 2 · YomiYasu', 'Title', 2],
    ['Title 2 | YomiYasu', 'Title', 2],
    ['Kino | ッツ Ebook Reader', 'Kino', undefined],
    ['Title v2', 'Title', 2],
    ['Title vol.3', 'Title', 3],
    ['123', '123', undefined],
  ];

  it.each(cases)('%s', (raw, query, volume) => {
    expect(parseDocumentTitle(raw)).toEqual({ query, volume });
  });

  it('stays fast on very long titles', () => {
    const start = performance.now();
    parseDocumentTitle('a'.repeat(8000));
    parseDocumentTitle(`${'あ1'.repeat(4000)}x`);
    parseDocumentTitle(' '.repeat(8000) + 'x');
    expect(performance.now() - start).toBeLessThan(100);
  });

  it('keeps custom rules', () => {
    expect(parseDocumentTitle('Series - 07', [{ desc: 'x', re: '^(.*?) - (\\d+)$' }])).toEqual({ query: 'Series', volume: 7 });
  });
});
