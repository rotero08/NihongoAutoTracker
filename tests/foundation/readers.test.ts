// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { findReader, findReaderByUrl, readerEnabled, suggestReader, type ReaderLocation } from '@/lib/reading/readers';

const at = (url: string): ReaderLocation => {
  const u = new URL(url);
  return { protocol: u.protocol, hostname: u.hostname, host: u.host, pathname: u.pathname, search: u.search, hash: u.hash };
};
const byUrl = (url: string, cfg = {}) => findReaderByUrl(url, cfg)?.id ?? null;
const inPage = (url: string, html = '', cfg = {}) => {
  document.body.innerHTML = html;
  return findReader(at(url), document, cfg, true)?.id ?? null;
};

describe('reader registry', () => {
  it('matches hosts exactly, never look-alikes', () => {
    expect(byUrl('https://reader.ttsu.app/b?id=1')).toBe('ttsu');
    expect(byUrl('https://reader.ttsu.app.evil.example/b?id=1')).toBeNull();
    expect(byUrl('https://evil.example/reader.ttsu.app')).toBeNull();
    expect(byUrl('https://ncode.syosetu.com/n9669bk/1/')).toBe('syosetu');
    expect(byUrl('https://xncode.syosetu.com/n9669bk/1/')).toBeNull();
    expect(byUrl('not a url')).toBeNull();
  });

  it('reads only chapter pages of content sites', () => {
    expect(byUrl('https://kakuyomu.jp/works/1/episodes/2')).toBe('kakuyomu');
    expect(byUrl('https://kakuyomu.jp/works/1')).toBeNull();
    expect(byUrl('https://www.pixiv.net/novel/show.php?id=1')).toBe('pixiv');
    expect(byUrl('https://www.pixiv.net/artworks/1')).toBeNull();
    expect(inPage('https://ncode.syosetu.com/n9669bk/', '<div class="p-eplist"></div>')).toBeNull();
    expect(inPage('https://ncode.syosetu.com/n9669bk/1/', '<div class="p-novel__body">本文</div>')).toBe('syosetu');
  });

  it('turns self-hosted readers on only where the user said', () => {
    const cfg = { readerSites: [{ host: 'localhost:5173', readerId: 'ttsu' as const }] };
    expect(byUrl('http://localhost:5173/b?id=1', cfg)).toBe('ttsu');
    expect(byUrl('http://localhost:3000/b?id=1', cfg)).toBeNull();
    const mokuro = '<div id="pagesContainer"></div><div id="pageIdxDisplay"></div>';
    expect(inPage('file:///home/a/manga.html', mokuro)).toBe('mokuro-html');
    expect(inPage('https://example.org/manga.html', mokuro)).toBeNull();
  });

  it('suggests a reader for pages that look like one', () => {
    expect(suggestReader('http://192.168.1.2/b', '本 | ッツ Ebook Reader', {})?.id).toBe('ttsu');
    expect(suggestReader('http://host/#/reader/a/b', 'Mokuro', {})?.id).toBe('mokuro');
    expect(suggestReader('https://reader.ttsu.app/b', '本 | ッツ Ebook Reader', {})).toBeNull();
    expect(suggestReader('https://example.org/', 'News', {})).toBeNull();
  });

  it('can be switched off per reader', () => {
    const ttsu = findReaderByUrl('https://reader.ttsu.app/b', {})!;
    expect(readerEnabled(ttsu, {})).toBe(true);
    expect(readerEnabled(ttsu, { ttuEnabled: false })).toBe(false);
    const kakuyomu = findReaderByUrl('https://kakuyomu.jp/works/1/episodes/2', {})!;
    expect(readerEnabled(kakuyomu, { readersEnabled: { kakuyomu: false } })).toBe(false);
  });
});
