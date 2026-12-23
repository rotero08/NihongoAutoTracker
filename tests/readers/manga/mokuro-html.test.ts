// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findReader } from '@/lib/reading/readers';
import mokuroHtml from '@/lib/reading/sources/mokuro-html';
import type { ReadingSnapshot, ReadingSource } from '@/lib/reading/types';

/* Pages hold 8, 10, 7, 14 and 3 characters (punctuation is not counted). */
const fixture = readFileSync(resolve(__dirname, 'fixtures/mokuro-volume.html'), 'utf8');

const parse = () => new DOMParser().parseFromString(fixture, 'text/html');
const at = (pathname: string) => ({ pathname, protocol: 'file:', hostname: '', host: '', search: '', hash: '' }) as Location;
const file = (series: string, volume: string) =>
  at(`/home/a/manga/${encodeURIComponent(series)}/${encodeURIComponent(volume)}.html`);
/** What mokuro's updatePage writes. */
const show = (doc: Document, pages: string) => {
  doc.getElementById('pageIdxDisplay')!.innerHTML = `${pages}/5`;
};
const read = (source: ReadingSource) => source.read() as ReadingSnapshot | null;
const open = (doc = parse(), loc = file('テストの本', 'テストの本　０３')) => mokuroHtml.create(loc, doc)!;

afterEach(() => {
  document.title = '';
  document.body.innerHTML = '';
});

describe('mokuro HTML volumes', () => {
  it('only reads pages with the mokuro layout', () => {
    document.body.innerHTML = '<div id="pagesContainer"></div>';
    expect(mokuroHtml.create(at('/x.html'), document)).toBeNull();
    expect(mokuroHtml.id).toBe('mokuro-html');
  });

  it('counts the pages on screen and those before them', () => {
    const doc = parse();
    const source = open(doc);
    expect(read(source)).toBeNull(); // the script has not shown a page yet

    show(doc, '2');
    expect(read(source)).toEqual({
      workKey: 'mokuro-html:テストの本',
      workTitle: 'テストの本',
      unitKey: 'mokuro-html:テストの本/テストの本 03',
      unitTitle: 'テストの本　０３',
      volume: 3,
      start: 8,
      pageStart: 1,
      position: 18,
      page: 2,
      unitLength: 42,
    });
  });

  it('keeps where it was opened while pages turn, spreads included', () => {
    const doc = parse();
    const source = open(doc);
    show(doc, '2');
    read(source);
    show(doc, '3,4'); // a right-to-left spread
    expect(read(source)).toMatchObject({ start: 8, pageStart: 1, position: 39, page: 4 });
    show(doc, '1');
    expect(read(source)).toMatchObject({ start: 8, position: 8, page: 1 });
    show(doc, '5');
    expect(read(source)).toMatchObject({ position: 42, page: 5 });
  });

  it('reads a spread at opening as not yet read', () => {
    const doc = parse();
    show(doc, '3,2');
    expect(read(open(doc))).toMatchObject({ start: 8, pageStart: 1, position: 25, page: 3 });
  });

  it('leaves out furigana that other tools add', () => {
    const doc = parse();
    doc.querySelector('#page2 .textBox:last-child p')!.innerHTML = '<ruby>ねこ<rt>ネコ</rt></ruby>が寝ている。';
    show(doc, '3');
    expect(read(open(doc))).toMatchObject({ position: 25 });
  });

  it('files a volume without a number as the first', () => {
    const doc = parse();
    doc.title = '読み切り | mokuro';
    show(doc, '1');
    expect(read(open(doc, file('manga', '読み切り')))).toMatchObject({ workTitle: '読み切り', volume: 1 });
  });

  it('ignores a counter it cannot read', () => {
    const doc = parse();
    for (const text of ['', 'loading', '9/5']) {
      doc.getElementById('pageIdxDisplay')!.textContent = text;
      expect(read(open(doc))).toBeNull();
    }
  });

  it('takes the series from the folder for volumes named by number only', () => {
    const doc = parse();
    doc.title = '03 | mokuro';
    show(doc, '1');
    expect(read(open(doc, file('テストの本', '03')))).toMatchObject({
      workKey: 'mokuro-html:テストの本',
      workTitle: 'テストの本',
      unitTitle: '03',
      volume: 3,
    });
  });

  it('reports page changes', async () => {
    const doc = parse();
    const source = open(doc);
    const changed = vi.fn();
    const stop = source.watch!(changed);
    show(doc, '2');
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    show(doc, '3');
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('is found on local files and on user hosts', () => {
    const doc = parse();
    expect(findReader(file('a', 'b'), doc, {}, true)?.id).toBe('mokuro-html');
  });
});

describe("YomiYasu's manga frame", () => {
  function frame(title: string) {
    document.title = title;
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.documentElement.innerHTML = parse().documentElement.innerHTML;
    return doc;
  }
  const served = at('/api/static/mangas/%E3%83%86%E3%82%B9%E3%83%88/v02.html');

  it('names the volume as YomiYasu does and counts inside the frame', async () => {
    const doc = frame('テスト 第2巻 · YomiYasu');
    const source = mokuroHtml.create(served, doc)!;
    const changed = vi.fn();
    source.watch!(changed);
    show(doc, '1,2');
    await Promise.resolve();
    expect(changed).toHaveBeenCalled();
    expect(read(source)).toMatchObject({
      workKey: 'mokuro-html:テスト',
      workTitle: 'テスト',
      volume: 2,
      start: 0,
      position: 18,
      page: 2,
    });
  });

  it('falls back to the file while YomiYasu is still loading', () => {
    const doc = frame('Lector · YomiYasu');
    show(doc, '1');
    expect(read(mokuroHtml.create(served, doc)!)).toMatchObject({ workTitle: 'テストの本', volume: 3 });
  });

  it('is found in the frame of a YomiYasu host', () => {
    const doc = frame('テスト · YomiYasu');
    const loc = { ...served, protocol: 'http:', hostname: 'yomi.lan', host: 'yomi.lan:8080' } as Location;
    const cfg = { readerSites: [{ host: 'yomi.lan:8080', readerId: 'yomiyasu' as const }] };
    expect(findReader(loc, doc, cfg, false)?.id).toBe('mokuro-html');
  });
});
