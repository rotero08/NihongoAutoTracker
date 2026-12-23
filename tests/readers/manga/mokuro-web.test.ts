// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import mokuroWeb, {
  createMokuroWebSource,
  parseReaderRoute,
  readVolumeMetadata,
  type VolumeMetadata,
} from '@/lib/reading/sources/mokuro-web';

/* The pages of a volume: 0 (cover), 40, 60, 0, 90 and 70 characters. */
const COUNTS = [0, 40, 100, 100, 190, 260];
const row: VolumeMetadata = { series_title: 'よつばと！', volume_title: 'よつばと！　０３', page_char_counts: COUNTS };
const database = () => vi.fn(async (id: string) => (id === 'v1' ? row : { ...row, volume_title: '04' }));

/** `localStorage.volumes` as mokuro-reader writes it: zeros are left out. */
function store(volumes: Record<string, Record<string, unknown>>) {
  localStorage.setItem('volumes', JSON.stringify(volumes));
}
const entry = (progress: number, chars: number, extra: Record<string, unknown> = {}) => ({
  ...(progress ? { progress } : {}),
  ...(chars ? { chars } : {}),
  lastProgressUpdate: '2026-12-20T10:00:00.000Z',
  series_uuid: 's1',
  series_title: 'よつばと！',
  volume_title: 'よつばと！　０３',
  ...extra,
});

/** The reader's page counter, as its markup has it: characters, then pages. */
function counter(pages: string) {
  document.body.innerHTML =
    `<button class="reader-hud" id="page-num"><p class="text-left">100 / 260</p><p class="text-left">${pages}</p></button>`;
}

const loc = { hash: '#/reader/s1/v1' } as Location;

beforeEach(() => {
  loc.hash = '#/reader/s1/v1';
  localStorage.clear();
  document.body.innerHTML = '';
});
afterEach(() => vi.useRealTimers());

describe('mokuro-reader addresses', () => {
  it('reads them as the reader does', () => {
    expect(parseReaderRoute('#/reader/s1/v1')).toEqual({ series: 's1', volume: 'v1' });
    expect(parseReaderRoute('#/reader/s1/v1/text')).toEqual({ series: 's1', volume: 'v1' });
    expect(parseReaderRoute('#reader/a%20b/v?page=2')).toEqual({ series: 'a b', volume: 'v' });
    for (const hash of ['', '#/catalog', '#/series/s1', '#/reader/s1', '#/reader/%E0%A4%A/v']) {
      expect(parseReaderRoute(hash)).toBeNull();
    }
  });
});

describe('mokuro-reader volumes', () => {
  it('counts from the page shown when a volume is resumed', async () => {
    store({ v1: entry(3, 100) });
    const source = createMokuroWebSource(loc, document, database());
    expect(await source.read()).toEqual({
      workKey: 'mokuro:s1',
      workTitle: 'よつばと！',
      unitKey: 'mokuro:v1',
      unitTitle: 'よつばと！　０３',
      volume: 3,
      start: 40,
      position: 100,
      unitLength: 260,
      page: 3,
      pageStart: 2,
    });

    store({ v1: entry(5, 190) }); // turned a spread
    expect(source.read()).toMatchObject({ start: 40, pageStart: 2, position: 190, page: 5 });
  });

  it('counts both pages of a double spread', async () => {
    store({ v1: entry(2, 40) }); // the reader saves the first page only
    counter('2,3 / 6');
    const source = createMokuroWebSource(loc, document, database());
    expect(await source.read()).toMatchObject({ start: 0, position: 100, pageStart: 1, page: 3 });

    store({ v1: entry(4, 100) });
    counter('4,5 / 6');
    expect(source.read()).toMatchObject({ position: 190, page: 5 });

    store({ v1: entry(5, 190) }); // the closing spread: the last page counts too
    counter('5,6 / 6');
    expect(source.read()).toMatchObject({ position: 260, page: 6 });

    counter('2,3 / 6'); // a counter that is not about the saved page
    expect(source.read()).toMatchObject({ position: 190, page: 5 });
    counter('5 / 6');
    expect(source.read()).toMatchObject({ position: 190, page: 5 });
  });

  it('opens again after leaving the reader', async () => {
    store({ v1: entry(3, 100) });
    const source = createMokuroWebSource(loc, document, database());
    await source.read();
    loc.hash = '#/series/s1';
    expect(source.read()).toBeNull();
    loc.hash = '#/reader/s1/v1/text';
    store({ v1: entry(5, 190) });
    expect(source.read()).toMatchObject({ start: 100, pageStart: 4, position: 190 });
  });

  it('starts a new volume at its first page', async () => {
    store({ v1: { lastProgressUpdate: '2026-12-20T10:00:00.000Z' } }); // not even titles yet
    const source = createMokuroWebSource(loc, document, database());
    expect(await source.read()).toMatchObject({
      workTitle: 'よつばと！',
      volume: 3,
      start: 0,
      pageStart: 0,
      position: 0,
      page: 1,
    });
    store({ v1: entry(3, 100) });
    expect(source.read()).toMatchObject({ start: 0, position: 100, page: 3 });
  });

  it('follows to the next volume', async () => {
    store({ v1: entry(6, 260), v2: entry(2, 40, { volume_title: '04' }) });
    const source = createMokuroWebSource(loc, document, database());
    await source.read();
    loc.hash = '#/reader/s1/v2';
    expect(await source.read()).toMatchObject({
      workKey: 'mokuro:s1',
      unitKey: 'mokuro:v2',
      volume: 4,
      start: 0,
      position: 40,
      page: 2,
    });
  });

  it('counts a restarted volume again', async () => {
    store({ v1: entry(6, 260) });
    const source = createMokuroWebSource(loc, document, database());
    await source.read();
    store({ v1: entry(2, 40, { archivedReads: [{ pages: 6, chars: 260, completed: true }] }) });
    expect(source.read()).toMatchObject({ unitKey: 'mokuro:v1:1', start: 0, position: 40 });
  });

  it('works without the database, leaving out the page shown at opening', async () => {
    store({ v1: entry(3, 100) });
    const source = createMokuroWebSource(loc, document, async () => null);
    expect(await source.read()).toMatchObject({
      workTitle: 'よつばと！',
      volume: 3,
      start: 100,
      pageStart: 3,
      position: 100,
      page: 3,
      unitLength: undefined,
    });
  });

  it('looks for a missing database row again later', async () => {
    vi.useFakeTimers({ now: 0 });
    store({ v1: entry(3, 100) });
    let found: VolumeMetadata | null = null;
    const lookup = vi.fn(async () => found);
    const source = createMokuroWebSource(loc, document, lookup);
    await source.read();
    found = row;
    await source.read();
    expect(lookup).toHaveBeenCalledTimes(1);
    vi.setSystemTime(31_000);
    await source.read();
    expect(source.read()).toMatchObject({ unitLength: 260 });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('reports nothing it cannot read', async () => {
    const source = createMokuroWebSource(loc, document, database());
    expect(await source.read()).toBeNull(); // not stored yet
    localStorage.setItem('volumes', '{broken');
    expect(source.read()).toBeNull();
    store({ other: entry(2, 40) });
    expect(source.read()).toBeNull();
    loc.hash = '#/reader/s1/constructor';
    expect(await source.read()).toBeNull();
  });

  it('works with the real page: its storage and no database', async () => {
    store({ v1: entry(1, 0) });
    window.location.hash = '#/reader/s1/v1';
    const source = mokuroWeb.create(window.location, document)!;
    expect(mokuroWeb.id).toBe('mokuro');
    expect(await source.read()).toMatchObject({ start: 0, position: 0, page: 1 });
    window.location.hash = '';
  });

  it('reports page changes once the reader has saved them', () => {
    vi.useFakeTimers();
    const source = createMokuroWebSource(loc, document, database());
    const changed = vi.fn();
    const stop = source.watch!(changed);
    document.dispatchEvent(new CustomEvent('mokuro-reader:page.change', { detail: {} }));
    document.dispatchEvent(new CustomEvent('mokuro-reader:page.change', { detail: {} }));
    vi.advanceTimersByTime(100);
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    document.dispatchEvent(new CustomEvent('mokuro-reader:page.change'));
    vi.advanceTimersByTime(100);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe("the reader's database", () => {
  afterEach(() => vi.unstubAllGlobals());

  type Request = Record<string, any>;
  function fakeIndexedDB(run: (request: Request) => void) {
    const request: Request = {};
    vi.stubGlobal('indexedDB', {
      open: (name: string) => {
        expect(name).toBe('mokuro_v3');
        queueMicrotask(() => run(request));
        return request;
      },
    });
  }

  it('reads the volume row and closes the database', async () => {
    const close = vi.fn();
    fakeIndexedDB((request) => {
      const get: Request = {};
      request.result = {
        transaction: () => ({ objectStore: () => ({ get: (id: string) => (queueMicrotask(() => {
          get.result = id === 'v1' ? row : undefined;
          get.onsuccess();
        }), get) }) }),
        close,
      };
      request.onsuccess();
    });
    expect(await readVolumeMetadata('v1')).toEqual(row);
    expect(close).toHaveBeenCalled();
  });

  it('never creates it', async () => {
    const abort = vi.fn();
    fakeIndexedDB((request) => {
      request.transaction = { abort };
      request.onupgradeneeded();
      request.onerror({ preventDefault: () => {} });
    });
    expect(await readVolumeMetadata('v1')).toBeNull();
    expect(abort).toHaveBeenCalled();
  });
});
