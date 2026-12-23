// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import kakuyomu, { describeKakuyomu } from '@/lib/reading/sources/kakuyomu';
import { at, fakeLayout, firstRead, loadFixture, paragraphs } from './helpers';

const EPISODE = 'https://kakuyomu.jp/works/111/episodes/222';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('kakuyomu', () => {
  it('reads an episode without its ruby readings', async () => {
    loadFixture('kakuyomu-episode.html');
    fakeLayout(paragraphs('.js-episode-body p'));
    const snapshot = await firstRead(kakuyomu.create(at(EPISODE), document)!);
    expect(snapshot).toEqual({
      workKey: 'kakuyomu:111',
      workTitle: '作品の名前',
      unitKey: 'kakuyomu:111/222',
      unitTitle: '第2話　出会い',
      start: 0,
      position: 24,
      unitLength: 24,
    });
  });

  it('takes the work from the page title without the breadcrumbs', () => {
    loadFixture('kakuyomu-episode.html');
    document.getElementById('worksEpisodesEpisodeHeader')!.remove();
    expect(describeKakuyomu(at(EPISODE), document)!.workTitle).toBe('作品の名前');
  });

  it('skips the previous episode while the next one loads', () => {
    loadFixture('kakuyomu-episode.html');
    expect(describeKakuyomu(at('https://kakuyomu.jp/works/111/episodes/333'), document)).toBeNull();
    expect(kakuyomu.create(at('https://kakuyomu.jp/works/111'), document)).toBeNull();
  });
});
