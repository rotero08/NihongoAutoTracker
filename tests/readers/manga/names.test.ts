import { describe, expect, it } from 'vitest';
import { nameInFolder, nameInSeries, parseVolumeName, workSlug } from '@/lib/reading/sources/mokuro-html';

describe('manga volume names', () => {
  const cases: Array<[string, string | undefined, number | undefined]> = [
    ['よつばと！ 01', 'よつばと！', 1],
    ['よつばと！　０２', 'よつばと！', 2],
    ['ワンピース（１０）', 'ワンピース', 10],
    ['[あずまきよひこ] よつばと！ 第03巻', 'よつばと！', 3],
    ['(一般コミック) [羽海野チカ] 3月のライオン 第１７巻', '3月のライオン', 17],
    ['ダンジョン飯 v14 [Digital]', 'ダンジョン飯', 14],
    ['Title [03]', 'Title', 3],
    ['Title - 01', 'Title', 1],
    ['Title, Vol. 3', 'Title', 3],
    ['Title #4', 'Title', 4],
    ['Title 01 (デジタル版)', 'Title', 1],
    ['Yotsuba&! v01 (2009) (Digital) (group)', 'Yotsuba&!', 1],
    ['(C97) [サークル] タイトル02（デジタル版）', 'タイトル', 2],
    ['01 (デジタル版)', undefined, 1],
    ['86 (エイティシックス)', '86 (エイティシックス)', undefined],
    ['ドラゴンボール (完全版)', 'ドラゴンボール (完全版)', undefined],
    ['NARUTO―ナルト― 01', 'NARUTO―ナルト―', 1],
    ['Title - Volume 2', 'Title', 2],
    ['20世紀少年 01', '20世紀少年', 1],
    ['3月のライオン', '3月のライオン', undefined],
    ['1Q84', '1Q84', undefined],
    ['01', undefined, 1],
    ['v07', undefined, 7],
    ['Vol.3', undefined, 3],
    ['第１２巻', undefined, 12],
    ['第5話', undefined, undefined],
    ['c012', undefined, undefined],
  ];

  it.each(cases)('%s', (name, series, volume) => {
    expect(parseVolumeName(name)).toEqual({ series, volume });
  });

  it('uses the folder when a volume is named by number or repeats it', () => {
    expect(nameInFolder('03', 'よつばと！')).toEqual({ series: 'よつばと！', volume: 3 });
    expect(nameInFolder('Yotsuba01', 'Yotsuba')).toEqual({ series: 'Yotsuba', volume: 1 });
    expect(nameInFolder('ch 12', '[group] Title')).toEqual({ series: 'Title', volume: undefined });
    expect(nameInFolder('よつばと！ 01', 'manga')).toEqual({ series: 'よつばと！', volume: 1 });
    expect(nameInFolder('読み切り', 'manga')).toEqual({ series: '読み切り', volume: undefined });
  });

  it('keeps a known series title', () => {
    expect(nameInSeries('よつばと！', 'よつばと！ 05')).toEqual({ series: 'よつばと！', volume: 5 });
    expect(nameInSeries('よつばと！', 'Yotsuba v02')).toEqual({ series: 'よつばと！', volume: 2 });
    expect(nameInSeries('[作者] Title', 'Title07')).toEqual({ series: 'Title', volume: 7 });
    expect(nameInSeries('Title 3', 'Title 3')).toEqual({ series: 'Title', volume: 3 });
    expect(nameInSeries('Title 2nd', 'Title 2nd 01')).toEqual({ series: 'Title 2nd', volume: 1 });
    expect(nameInSeries('読み切り', '')).toEqual({ series: '読み切り', volume: undefined });
  });

  it('keys a work the same however its title is spelled', () => {
    expect(workSlug('ＳＰＹ×ＦＡＭＩＬＹ  ')).toBe(workSlug('spy×family'));
  });
});
