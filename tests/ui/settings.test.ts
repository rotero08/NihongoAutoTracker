import { describe, expect, it } from 'vitest';
import { READERS, readerEnabled } from '@/lib/reading/readers';
import { readSiteLists, siteRule } from '@/lib/sites/rules';
import type { TrackerConfig } from '@/lib/types';
import { boundedInt, parseReaderHost, readerEnabledPatch } from '@/lib/ui/settings-values';
import { addUserSite, clearedSiteLists, removeUserSite, setDefaultsDisabled } from '@/lib/ui/site-lists';

const apply = (cfg: TrackerConfig, patch: Partial<TrackerConfig>): TrackerConfig => ({ ...cfg, ...patch });
const added = (cfg: TrackerConfig, list: 'allow' | 'skip', input: string, replacing?: string) => {
  const result = addUserSite(cfg, list, input, replacing);
  if (!result.ok) throw new Error(result.error);
  return { ...result, cfg: apply(cfg, result.patch) };
};

describe('reader sites', () => {
  it('takes a host or a whole address', () => {
    expect(parseReaderHost(' Reader.Example.com ')).toBe('reader.example.com');
    expect(parseReaderHost('http://192.168.1.5:8080/books?id=1')).toBe('192.168.1.5:8080');
    expect(parseReaderHost('https://www.example.com/')).toBe('www.example.com');
    expect(parseReaderHost('')).toBeNull();
    expect(parseReaderHost('two words')).toBeNull();
    expect(parseReaderHost('ftp://example.com')).toBeNull();
  });

  it('switches every reader on and off', () => {
    for (const reader of READERS) {
      const off = apply({ readersEnabled: { pixiv: false } }, readerEnabledPatch(reader, false, { readersEnabled: { pixiv: false } }));
      expect(readerEnabled(reader, off)).toBe(false);
      expect(readerEnabled(reader, apply(off, readerEnabledPatch(reader, true, off)))).toBe(true);
    }
  });

  it('keeps timer numbers within bounds', () => {
    expect(boundedInt('', 0, 240, 5)).toBe(5);
    expect(boundedInt('abc', 0, 240, 5)).toBe(5);
    expect(boundedInt('999', 0, 240, 5)).toBe(240);
    expect(boundedInt('-2', 0, 240, 5)).toBe(0);
    expect(boundedInt('7.6', 0, 240, 5)).toBe(8);
  });
});

describe('editing the site lists', () => {
  it('adds what was typed as a host', () => {
    const { host, cfg } = added({}, 'skip', 'https://www.Example.com/page');
    expect(host).toBe('example.com');
    expect(readSiteLists(cfg).userSkip).toEqual(['example.com']);
  });

  it('refuses what is not a domain or already listed', () => {
    expect(addUserSite({}, 'skip', 'netflix')).toEqual({ ok: false, error: 'Enter a domain, for example example.jp' });
    expect(addUserSite({}, 'skip', 'not a site').ok).toBe(false);
    const { cfg } = added({}, 'allow', 'example.jp');
    expect(addUserSite(cfg, 'allow', 'www.example.jp')).toEqual({ ok: false, error: 'example.jp is already on the list' });
  });

  it('moves a host from the other list', () => {
    const { cfg } = added({}, 'allow', 'example.jp');
    const moved = added(cfg, 'skip', 'example.jp');
    expect(moved.movedFrom).toBe('allow');
    expect(readSiteLists(moved.cfg)).toMatchObject({ userAllow: [], userSkip: ['example.jp'] });
  });

  it('renames an entry', () => {
    let { cfg } = added({}, 'allow', 'old.jp');
    ({ cfg } = added(cfg, 'allow', 'other.jp'));
    expect(readSiteLists(added(cfg, 'allow', 'new.jp', 'old.jp').cfg).userAllow).toEqual(['other.jp', 'new.jp']);
    expect(added(cfg, 'allow', 'old.jp', 'old.jp').patch).toEqual({});
    expect(addUserSite(cfg, 'allow', 'other.jp', 'old.jp').ok).toBe(false);
  });

  it('removes an entry and leaves the built-in lists to decide', () => {
    const { cfg } = added({}, 'allow', 'youtube.com');
    expect(siteRule({ hostname: 'youtube.com' }, readSiteLists(cfg)).rule).toBe('allow');
    const removed = apply(cfg, removeUserSite(cfg, 'allow', 'youtube.com'));
    expect(siteRule({ hostname: 'youtube.com' }, readSiteLists(removed))).toMatchObject({ rule: 'skip', source: 'builtin' });
  });

  it('switches built-in entries off in bulk and back on when cleared', () => {
    const cfg = apply({}, setDefaultsDisabled({}, ['youtube.com', 'youtu.be'], true));
    expect(readSiteLists(cfg).disabledDefaults).toEqual(['youtube.com', 'youtu.be']);
    expect(siteRule({ hostname: 'youtube.com' }, readSiteLists(cfg)).rule).toBe('auto');
    expect(readSiteLists(apply(cfg, clearedSiteLists()))).toEqual({ userAllow: [], userSkip: [], userAuto: [], disabledDefaults: [] });
  });
});
