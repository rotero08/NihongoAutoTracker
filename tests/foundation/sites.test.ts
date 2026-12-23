import { describe, expect, it } from 'vitest';
import { LEGACY_ALLOW, LEGACY_SKIP } from '@/lib/sites/defaults';
import { readSiteLists, setDefaultDisabled, setSiteRule, siteRule, type SiteLists } from '@/lib/sites/rules';
import { overlayVerdict } from '@/lib/sites/verdict';
import { normalizeSite } from '@/lib/utils/hosts';

const none: SiteLists = { userSkip: [], userAllow: [], userAuto: [], disabledDefaults: [] };
const rule = (hostname: string, lists: SiteLists = none, pathname = '/') => siteRule({ hostname, pathname }, lists).rule;

describe('built-in site rules', () => {
  it.each([
    ['www.netflix.com', 'skip'], ['box.com', 'skip'], ['www.pixiv.net', 'allow'],
    ['www.amazon.com', 'skip'], ['www.amazon.co.jp', 'auto'], ['read.amazon.co.jp', 'auto'], ['read.amazon.com', 'auto'],
    ['news.yahoo.co.jp', 'allow'], ['www.yahoo.co.jp', 'auto'], ['es.yahoo.com', 'skip'],
    ['ja.wikipedia.org', 'allow'], ['ja.m.wikipedia.org', 'allow'], ['en.wikipedia.org', 'skip'], ['es.m.wikipedia.org', 'skip'],
    ['ja.stackoverflow.com', 'allow'], ['stackoverflow.com', 'skip'], ['www.google.com', 'skip'], ['news.google.com', 'auto'],
    ['www.google.co.jp', 'auto'], ['asia.nikkei.com', 'skip'], ['www.nikkei.com', 'allow'], ['japannews.yomiuri.co.jp', 'skip'],
    ['news.web.nhk', 'allow'], ['www.reuters.com', 'auto'], ['www.donga.com', 'auto'], ['www.bbc.com', 'auto'],
    ['reader.mokuro.app', 'auto'], ['localhost', 'auto'], ['www.unal.edu.co', 'skip'], ['www.dian.gov.co', 'skip'], ['', 'auto'],
    // Japanese immersion happens here: the page decides.
    ['x.com', 'auto'], ['twitter.com', 'auto'], ['www.reddit.com', 'auto'],
    ['netflix.com.example.org', 'auto'],
  ])('%s is %s', (host, expected) => {
    expect(rule(host)).toBe(expected);
  });

  it('leaves the English sections of allowed news sites to detection', () => {
    expect(rule('www3.nhk.or.jp', none, '/nhkworld/en/news/')).toBe('auto');
    expect(rule('www3.nhk.or.jp', none, '/news/')).toBe('allow');
    expect(rule('mainichi.jp', none, '/english')).toBe('auto');
  });
});

describe('user entries', () => {
  it('beat built-ins in both directions', () => {
    expect(rule('www.netflix.com', { ...none, userAllow: ['netflix.com'] })).toBe('allow');
    expect(rule('ja.wikipedia.org', { ...none, userSkip: ['wikipedia.org'] })).toBe('skip');
    expect(rule('en.wikipedia.org', { ...none, disabledDefaults: ['wikipedia.org'] })).toBe('auto');
    // Entries without a dot keep matching a label.
    expect(rule('www.netflix.com', { ...none, userSkip: ['netflix'] })).toBe('skip');
  });

  it('can turn a blocked built-in back to detection and back', () => {
    const auto = setSiteRule({}, 'www.netflix.com', 'auto');
    expect(siteRule({ hostname: 'netflix.com' }, readSiteLists(auto)).rule).toBe('auto');
    const reset = setSiteRule(auto, 'netflix.com', 'skip');
    expect(siteRule({ hostname: 'www.netflix.com' }, readSiteLists(reset)).rule).toBe('skip');
    expect(reset.autoSites).toEqual([]);

    const off = setDefaultDisabled({}, 'jisho.org', true);
    expect(siteRule({ hostname: 'jisho.org' }, readSiteLists(off)).rule).toBe('auto');
    expect(setDefaultDisabled(off, 'jisho.org', false).disabledDefaultSites).toEqual([]);
  });

  it('are kept from the old full lists, with removed "always" entries switched off', () => {
    const legacy = readSiteLists({
      skipSites: [...LEGACY_SKIP, 'crunchyroll.com', 'https://www.my-site.com/'],
      allowSites: ['nhk.or.jp', 'example.jp'],
    });
    expect(legacy.userSkip).toEqual(['crunchyroll.com', 'my-site.com']);
    expect(legacy.userAllow).toEqual(['example.jp']);
    expect(legacy.disabledDefaults).toContain('pixiv.net');
    expect(legacy.disabledDefaults).not.toContain('nhk.or.jp');
    expect(legacy.disabledDefaults).not.toContain('mail.proton.me');
    expect(readSiteLists({})).toEqual(none);
    expect(readSiteLists({ allowSites: [...LEGACY_ALLOW] }).disabledDefaults).toEqual([]);
  });

  it('are normalised', () => {
    expect(normalizeSite(' https://www.Netflix.com/browse?x=1 ')).toBe('netflix.com');
    expect(normalizeSite('*.example.jp')).toBe('example.jp');
    expect(normalizeSite('日本.jp')).toBe('xn--wgv71a.jp');
    expect(normalizeSite('exa mple.com')).toBeNull();
  });
});

describe('overlayVerdict', () => {
  it('honours "allow list only"', () => {
    expect(overlayVerdict({ hostname: 'www.netflix.com' }, {})).toBe('blocked');
    expect(overlayVerdict({ hostname: 'kakuyomu.jp' }, { allowListOnly: true })).toBe('forced');
    expect(overlayVerdict({ hostname: 'example.org' }, { allowListOnly: true })).toBe('off');
    expect(overlayVerdict({ hostname: 'example.org' }, {})).toBe('detect');
  });
});
