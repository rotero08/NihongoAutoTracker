// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pixiv, { createPixivSource, describePixiv, parsePixivNovel, pixivPageChars } from '@/lib/reading/sources/pixiv';
import { at, fakeLayout, firstRead, loadFixture, paragraphs } from './helpers';

const REPLY = JSON.parse(readFileSync('tests/readers/web-novels/fixtures/pixiv-novel.json', 'utf8'));
const novel = parsePixivNovel(REPLY)!;
const PAGE = 'https://www.pixiv.net/novel/show.php?id=4242#2';

const show = (id = '4242') => {
  loadFixture('pixiv-page.html');
  for (const marker of document.querySelectorAll('[data-novel-id]')) marker.setAttribute('data-novel-id', id);
  fakeLayout(paragraphs('main p, main h2'));
};

const reply = (body: unknown = REPLY) => new Response(JSON.stringify(body));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('pixiv novels', () => {
  it('counts the pages of the markup as shown', () => {
    expect(novel).toEqual({ title: '朝の物語', pages: [8, 15, 7], series: { id: '777', title: '連作' }, japanese: true });
    expect(pixivPageChars('[[rb:漢字 > かんじ]]と[b:[[rb:一 > いち]]]')).toEqual([4]);
  });

  it('takes no text from errors, logged-out replies or other languages', () => {
    expect(parsePixivNovel({ error: true, message: 'x', body: [] })).toBeNull();
    expect(parsePixivNovel({ error: false, body: { content: '' } })).toBeNull();
    expect(parsePixivNovel({ error: false, body: { content: '这是中文小说。' } })!.japanese).toBe(false);
  });

  it('places the page shown within the novel', async () => {
    show();
    const load = vi.fn(async () => novel);
    const source = createPixivSource(at(PAGE), document, load);
    await source.read();
    const snapshot = await firstRead(source);
    expect(snapshot).toEqual({
      workKey: 'pixiv:series-777',
      workTitle: '連作',
      unitKey: 'pixiv:4242',
      unitTitle: '朝の物語',
      start: 8,
      position: 8 + 15, // the hidden analytics values are not text
      unitLength: 30,
    });
    expect(load).toHaveBeenCalledExactlyOnceWith('4242');
  });

  it('waits for the marker of the novel in the address', async () => {
    show();
    const source = createPixivSource(at('https://www.pixiv.net/novel/show.php?id=999'), document, async () => novel);
    await source.read();
    expect(await firstRead(source)).toBeNull();
    expect(createPixivSource(at('https://www.pixiv.net/novel/show.php'), document, async () => novel).read()).toBeNull();
    expect(pixiv.create(at('https://www.pixiv.net/artworks/1'), document)).toBeNull();
  });

  it('asks nothing while the page shows no text', async () => {
    show();
    document.querySelector('main')!.remove(); // a login wall, or not rendered yet
    const load = vi.fn(async () => novel);
    const source = createPixivSource(at(PAGE), document, load);
    expect(await firstRead(source)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('skips a translation and another language', () => {
    show();
    expect(describePixiv(document, '4242', { ...novel, japanese: false })).toBeNull();
    document.querySelector('[data-current-page]')!.setAttribute('data-using-translator', '1');
    expect(describePixiv(document, '4242', novel)).toBeNull();
  });

  it('asks the site once, and again later when that failed', async () => {
    show();
    const fetched = vi.fn(async () => new Response('busy', { status: 503 }));
    vi.stubGlobal('fetch', fetched);
    const source = pixiv.create(at(PAGE), document)!;
    await source.read();
    await source.read();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0]).toEqual(['https://www.pixiv.net/ajax/novel/4242', { credentials: 'same-origin' }]);

    fetched.mockImplementation(async () => reply());
    await vi.advanceTimersByTimeAsync(31_000);
    await source.read();
    expect(source.read()).toMatchObject({ position: 23 });
    // The next page's source reuses the answer.
    const next = pixiv.create(at(PAGE), document)!;
    await next.read();
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('fetches as the page in Firefox', async () => {
    show('4243');
    const asPage = vi.fn(async () => reply({ ...REPLY, body: { ...REPLY.body, seriesNavData: null } }));
    vi.stubGlobal('content', { fetch: asPage });
    const source = createPixivSource(at('https://www.pixiv.net/novel/show.php?id=4243'), document);
    await source.read();
    expect(asPage).toHaveBeenCalledWith('https://www.pixiv.net/ajax/novel/4243', { credentials: 'same-origin' });
  });

  it('gives up on a request that does not answer', async () => {
    show('4244');
    const fetched = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetched);
    const source = createPixivSource(at('https://www.pixiv.net/novel/show.php?id=4244'), document);
    const read = source.read();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await read).toBeNull();
    expect(fetched).toHaveBeenCalledOnce();
  });
});
