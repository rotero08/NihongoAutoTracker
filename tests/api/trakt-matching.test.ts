/** Which catalogue entry and episode a watched item stands for. */
import { describe, expect, it } from 'vitest';
import { matchTraktEpisode, matchTraktMovie, namesSeason, normalizeTitle } from '@/lib/api/trakt-matching';
import { mockFetch, type Route } from './mocks';

type Entry = { id: number; episodes: number; sequel?: number };

/** AniList entries, anime search results and arm mappings. Unknown ids are 404s. */
function catalogue(entries: Entry[], search: object[] = [], arm: object[] = []): Route {
  return (url, init) => {
    if (url.host === 'arm.haglund.dev') return { body: arm };
    if (url.host === 'api.ani.zip') return { body: { episodes: {} } };
    if (url.pathname === '/api/media/anilist/search') return { body: search };
    if (url.host !== 'graphql.anilist.co') return undefined;
    const entry = entries.find((e) => e.id === JSON.parse(String(init.body)).variables.id);
    if (!entry) return undefined;
    const edges = entry.sequel
      ? [{ relationType: 'SEQUEL', node: { id: entry.sequel, type: 'ANIME', status: 'FINISHED', format: 'TV' } }]
      : [];
    return { body: { data: { Media: { id: entry.id, episodes: entry.episodes, status: 'FINISHED', relations: { edges } } } } };
  };
}

const watched = (season: number, number: number, over: object = {}, show: object = {}) => ({
  id: season * 100 + number,
  watched_at: `2026-12-19T1${number % 10}:00:00.000Z`,
  type: 'episode' as const,
  show: { title: 'Example Show', genres: ['anime'], ...show },
  episode: { season, number, ...over },
});

describe('titles', () => {
  it('recognises the ways a title names its season', () => {
    for (const title of ['Show Season 2', 'Show 2nd Season', 'Show Second Season', '作品 第2期', 'Show II', '作品 2', 'Show 2!']) {
      expect(namesSeason(title, 2), title).toBe(true);
    }
    for (const title of ['Show', 'Show Season 22', 'Show 12', 'Show III']) expect(namesSeason(title, 2), title).toBe(false);
  });

  it('compares Japanese titles without losing letters', () => {
    expect(normalizeTitle('が')).not.toBe(normalizeTitle('か'));
    expect(normalizeTitle('ぱ')).not.toBe(normalizeTitle('は'));
    expect(normalizeTitle('Re:ゼロ')).toBe(normalizeTitle('re ゼロ'));
    expect(normalizeTitle('Pokémon')).toBe('pokemon');
  });
});

describe('later seasons without an id mapping', () => {
  it('take the entry that names the season', async () => {
    mockFetch(catalogue([{ id: 101, episodes: 12 }], [
      { contentId: '100', title: { contentTitleRomaji: 'Example Show' } },
      { contentId: '101', title: { contentTitleRomaji: 'Example Show 2nd Season' } },
    ]));
    await expect(matchTraktEpisode(watched(2, 3))).resolves.toMatchObject({ logType: 'anime', episode: 3, mediaData: { contentId: '101' } });
  });

  it('stay unmatched rather than use the first season', async () => {
    mockFetch(catalogue([{ id: 100, episodes: 12 }], [{ contentId: '100', title: { contentTitleRomaji: 'Example Show' } }]));
    await expect(matchTraktEpisode(watched(2, 3))).resolves.toEqual({ logType: 'anime', episode: 3 });
  });
});

describe('recaps', () => {
  it('do not count as episodes', async () => {
    mockFetch(catalogue([{ id: 110, episodes: 12 }], [{ contentId: '110', title: { contentTitleRomaji: 'Example Show' } }]));
    const recap = { ...watched(1, 2, { title: 'Recap' }), watched_at: '2026-12-01T00:00:00.000Z' };
    const current = watched(1, 3);
    await expect(matchTraktEpisode(current, [recap, current])).resolves.toMatchObject({ episode: 2 });
  });

  it('of earlier seasons count for absolute numbers', async () => {
    mockFetch(catalogue(
      [{ id: 200, episodes: 24, sequel: 201 }, { id: 201, episodes: 12 }],
      [],
      [{ anilist: 200, media: 'TV', 'thetvdb-season': 1 }],
    ));
    const show = { ids: { tvdb: 500 } };
    const recap = { ...watched(1, 9, { title: '総集編' }, show), watched_at: '2026-12-01T00:00:00.000Z' };
    const current = watched(3, 5, { number_abs: 30 }, show);
    await expect(matchTraktEpisode(current, [recap, current])).resolves.toMatchObject({ episode: 5, mediaData: { contentId: '201' } });
  });
});

// Last: the mapping service stays marked as down for a few minutes.
describe('when the anime mapping is unreachable', () => {
  it('leaves animation for later instead of guessing', async () => {
    mockFetch((url) => (url.host === 'arm.haglund.dev' ? { status: 503, body: {} } : undefined));
    await expect(matchTraktEpisode(watched(1, 1, {}, { ids: { tvdb: 900 }, genres: ['animation'] }))).rejects.toThrow(/mapping unavailable/);
    await expect(matchTraktMovie({
      id: 1,
      watched_at: '2026-12-19T10:00:00.000Z',
      type: 'movie',
      movie: { title: 'Film', genres: ['anime'], ids: { imdb: 'tt900' } },
    })).rejects.toThrow(/mapping unavailable/);
  });
});
