// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import syosetu, { describeSyosetu } from '@/lib/reading/sources/syosetu';
import { at, fakeLayout, firstRead, loadFixture, paragraphs } from './helpers';

const EPISODE = 'https://ncode.syosetu.com/n1234ab/2/';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const open = (fixture: string, url: string) => {
  loadFixture(fixture);
  fakeLayout(paragraphs('.p-novel__body p'));
  return syosetu.create(at(url), document)!;
};

describe('syosetu', () => {
  it('reads an episode, without its preface, afterword and ruby', async () => {
    const snapshot = await firstRead(open('syosetu-episode.html', EPISODE));
    expect(snapshot).toEqual({
      workKey: 'syosetu:n1234ab',
      workTitle: '作品のテスト　- 長い題 -',
      unitKey: 'syosetu:n1234ab/2',
      unitTitle: '第二話「はじまり」',
      start: 0,
      position: 25,
      unitLength: 25,
    });
  });

  it('reads the adult site the same way', async () => {
    const snapshot = await firstRead(open('syosetu-episode.html', 'https://novel18.syosetu.com/N1234AB/2/'));
    expect(snapshot).toMatchObject({ workKey: 'syosetu:n1234ab', unitKey: 'syosetu:n1234ab/2', unitLength: 25 });
  });

  it('takes the title of a short story from its heading', async () => {
    const snapshot = await firstRead(open('syosetu-short.html', 'https://ncode.syosetu.com/n5678cd/'));
    expect(snapshot).toMatchObject({ workKey: 'syosetu:n5678cd', unitKey: 'syosetu:n5678cd', workTitle: '短い話 - 一夜', unitLength: 16 });
  });

  it('cuts the episode off the page title without the link to the work', () => {
    loadFixture('syosetu-episode.html');
    document.querySelector('.c-announce a')!.remove();
    expect(describeSyosetu(at(EPISODE), document)!.workTitle).toBe('作品のテスト　- 長い題 -');
  });

  it('reads nothing on a serial index or other pages', async () => {
    const source = open('syosetu-index.html', 'https://ncode.syosetu.com/n1234ab/');
    expect(await firstRead(source)).toBeNull();
    for (const path of ['/search/', '/n1234ab/2/edit/', '/novelreview/list/ncode/1/']) {
      expect(syosetu.create(at(`https://ncode.syosetu.com${path}`), document)).toBeNull();
    }
  });
});
