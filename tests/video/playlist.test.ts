// @vitest-environment jsdom
/** Playlist lists from NihongoTracker and from the page, and logging them. */
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyRows,
  logPlaylistVideos,
  parseClockTime,
  parsePlaylistResponse,
  readPlaylistFromPage,
  type PlaylistVideo,
} from '@/lib/adapters/video/youtube-playlist';
import { createMessageHost, type HostExtras } from '@/lib/queue/host';
import type { PostResult } from '@/lib/queue/post';
import { videoQueueStorage } from '@/lib/storage/queues';
import { harness } from '../foundation/service-harness';

const CHANNEL = 'UCaaaaaaaaaaaaaaaaaaaaaa';

const apiVideo = (contentId: string, episodeDuration: number) => ({
  video: {
    contentId,
    title: { contentTitleNative: `動画 ${contentId}`, contentTitleEnglish: 'Video' },
    description: [{ description: 'ひらがなの説明', language: 'ja' }],
    type: 'video',
    episodeDuration,
  },
  channel: { contentId: CHANNEL, title: { contentTitleNative: 'チャンネル' } },
});

describe('playlist from NihongoTracker', () => {
  it('reads videos, their own channel and only real durations', () => {
    const playlist = parsePlaylistResponse({
      playlistTitle: '勉強',
      truncated: true,
      videos: [apiVideo('video000001', 12), apiVideo('video000002', 0), apiVideo('video000001', 12), apiVideo('bad id', 3)],
    })!;
    expect(playlist.title).toBe('勉強');
    expect(playlist.truncated).toBe(true);
    expect(playlist.videos.map((v) => [v.id, v.minutes, v.channelId])).toEqual([
      ['video000001', 12, CHANNEL],
      ['video000002', null, CHANNEL],
    ]);
    expect(parsePlaylistResponse({ videos: [] })).toBeNull();
    expect(parsePlaylistResponse(undefined)).toBeNull();
  });
});

describe('playlist from the page', () => {
  it('reads clock times only', () => {
    expect(parseClockTime('1:02:03')).toBe(3723);
    expect(parseClockTime(' 4:05 ')).toBe(245);
    for (const badge of ['LIVE', 'SHORTS', 'New', '12:60', '']) expect(parseClockTime(badge)).toBeNull();
  });

  const lockup = (id: string, title: string, badges: string[]) => `
    <yt-lockup-view-model>
      <a href="/watch?v=${id}&list=PL1&index=1">
        ${badges.map((b) => `<badge-shape><div class="yt-badge-shape__text">${b}</div></badge-shape>`).join('')}
      </a>
      <h3><a class="yt-lockup-metadata-view-model__title" href="/watch?v=${id}&list=PL1">${title}</a></h3>
      <div class="yt-content-metadata-view-model__metadata-row">
        <a href="/channel/${CHANNEL}">チャンネル</a>
      </div>
    </yt-lockup-view-model>`;

  it('reads the new row layout and leaves recommendations out', () => {
    document.body.innerHTML = `
      <ytd-browse>
        <yt-page-header-view-model><h1>わたしのリスト</h1></yt-page-header-view-model>
        <ytd-item-section-renderer>
          ${lockup('video000001', '一本目', ['New', '4:05'])}
          ${lockup('video000002', 'ライブ配信', ['LIVE'])}
        </ytd-item-section-renderer>
        <ytd-item-section-renderer>${lockup('video000009', 'おすすめ', ['3:00'])}</ytd-item-section-renderer>
      </ytd-browse>`;
    const playlist = readPlaylistFromPage(document, null, false)!;
    expect(playlist.title).toBe('わたしのリスト');
    expect(playlist.videos).toEqual([
      { id: 'video000001', title: '一本目', minutes: 4, channelName: 'チャンネル', channelId: CHANNEL },
      { id: 'video000002', title: 'ライブ配信', minutes: null, channelName: 'チャンネル', channelId: CHANNEL },
    ]);
  });

  it('ignores the hidden pages YouTube keeps around', () => {
    document.body.innerHTML = `
      <ytd-browse hidden><ytd-playlist-video-renderer><a href="/watch?v=video000001"></a></ytd-playlist-video-renderer></ytd-browse>
      <ytd-browse><ytd-playlist-video-renderer><a id="video-title" href="/watch?v=video000002">二本目</a></ytd-playlist-video-renderer></ytd-browse>`;
    expect(readPlaylistFromPage(document, null, false)!.videos.map((v) => v.id)).toEqual(['video000002']);
  });
});

describe('bulk logging', () => {
  afterEach(() => { delete (globalThis as any).__NAT_QUEUE_HOST__; });

  function connect(...answers: PostResult[]) {
    const h = harness();
    if (answers.length) h.answer(...answers);
    const host = createMessageHost(h.service, {} as HostExtras);
    (globalThis as any).__NAT_QUEUE_HOST__ = {
      handle: (request: any) => host.handle(request, { kind: 'content', tabId: 1 }),
    };
    return h;
  }

  const video = (id: string, over: Partial<PlaylistVideo> = {}): PlaylistVideo =>
    ({ id, title: `動画 ${id}`, minutes: 3, channelName: 'チャンネル', channelId: CHANNEL, ...over });

  it('logs each video with its own channel and skips unknown lengths', async () => {
    const h = connect();
    const result = await logPlaylistVideos(
      [video('video000001'), video('video000002', { minutes: null, channelId: undefined })],
      { playlistTitle: 'リスト', lookup: async () => null },
    );
    expect(result).toMatchObject({ logged: 1, skipped: 1, queued: 0, failed: 0 });
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0].payload).toMatchObject({ type: 'video', time: 3, mediaData: { channelId: CHANNEL } });
    expect(await videoQueueStorage.getValue()).toEqual([]);
  });

  it('keeps unsent videos queued and stops when the key is refused', async () => {
    const h = connect({ ok: false, status: 401, error: 'Unauthorized' });
    const result = await logPlaylistVideos(
      [video('video000001'), video('video000002')],
      { playlistTitle: 'リスト', lookup: async () => null },
    );
    expect(result).toMatchObject({ logged: 0, queued: 1, authFailed: true });
    expect(h.posts).toHaveLength(1);
    expect(await videoQueueStorage.getValue()).toHaveLength(1);
  });

  it('flags rows by language, channel rule and queue', () => {
    const rows = classifyRows(
      [video('video000001'), video('video000002', { title: 'My vlog', channelName: 'Bob', channelId: 'UCbbbbbbbbbbbbbbbbbbbbbb' })],
      { channelRules: { [CHANNEL]: { rule: 'never' } } },
      new Set(['https://www.youtube.com/watch?v=video000002']),
    );
    expect(rows.map((r) => [r.isJp, r.blocked, r.inQueue])).toEqual([[true, true, false], [false, false, true]]);
  });
});
