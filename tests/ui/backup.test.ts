import { describe, expect, it } from 'vitest';
import { BACKUP_APP, backupPatch, createBackup, parseBackup } from '@/lib/ui/backup';
import type { TrackerConfig } from '@/lib/types';

const SECRETS = {
  apiKey: 'secret-key',
  username: 'someone',
  traktClientSecret: 'secret-client',
  traktAccessToken: 'secret-access',
  traktRefreshToken: 'secret-refresh',
  // Long, unlikely numbers: a timestamp in the file must not contain them by chance.
  traktExpiresAt: 918_273_645_001,
  traktRefreshBackoffUntil: 918_273_645_002,
};

const file = (settings: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ app: BACKUP_APP, version: 1, exportedAt: '2026-12-23T00:00:00.000Z', settings, ...extra });

const config: TrackerConfig = {
  ...SECRETS,
  autoSend: true,
  thresholdValue: 40,
  theme: 'custom_1',
  customThemes: [{ id: 'custom_1', name: 'Mine', colors: { accent: '#ff0000' } }],
  channelRules: { UC1: { rule: 'never', name: 'News' } },
  readerSites: [{ host: 'books.example', readerId: 'ttsu' }],
  titleRegexes: [{ desc: 'Volume', re: '^(.*) (\\d+)$' }],
  siteListsVersion: 2,
  skipSites: ['example.com'],
  allowSites: ['example.jp'],
  stremioActivatedAt: '2026-01-01T00:00:00.000Z',
};

describe('backup export', () => {
  it('never carries the API key, the account or Trakt credentials', () => {
    const backup = createBackup(config, new Date('2026-01-01T00:00:00.000Z'));
    const json = JSON.stringify(backup);
    for (const value of Object.values(SECRETS)) expect(json).not.toContain(String(value));
    for (const key of Object.keys(SECRETS)) expect(backup.settings).not.toHaveProperty(key);
    expect(backup.settings).not.toHaveProperty('stremioActivatedAt');
  });

  it('carries settings, lists, themes and rules', () => {
    const { settings } = createBackup(config);
    expect(settings).toMatchObject({
      autoSend: true,
      thresholdValue: 40,
      customThemes: config.customThemes,
      channelRules: config.channelRules,
      readerSites: config.readerSites,
      titleRegexes: config.titleRegexes,
      skipSites: ['example.com'],
      allowSites: ['example.jp'],
    });
  });

  it('writes the lists of older configs in the current form', () => {
    const { settings } = createBackup({ allowSites: ['nhk.or.jp', 'reader.ttsu.app', 'mine.jp'], skipSites: ['youtube.com'] });
    expect(settings.siteListsVersion).toBe(2);
    expect(settings.allowSites).toEqual(['mine.jp']);
  });

  it('round-trips through import', () => {
    const backup = createBackup(config);
    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.settings).toEqual(backup.settings);
    expect(parsed.skipped).toEqual([]);
  });
});

describe('backup import', () => {
  it('refuses files that are not backups', () => {
    expect(() => parseBackup('nope')).toThrow('valid JSON');
    expect(() => parseBackup('{"settings":{}}')).toThrow('not a NihongoAutoTracker backup');
    expect(() => parseBackup(file({}, { version: 2 }))).toThrow('newer version');
  });

  it('drops secrets and unknown keys someone added by hand', () => {
    const parsed = parseBackup(file({ ...SECRETS, stremioActivatedAt: 'x', somethingElse: 1, autoSend: false }));
    expect(parsed.settings).toEqual({ autoSend: false });
    expect(parsed.skipped).toEqual(expect.arrayContaining(Object.keys(SECRETS)));
    expect(parsed.skipped).toContain('somethingElse');
  });

  it('drops values of the wrong type', () => {
    const parsed = parseBackup(file({
      autoSend: 'yes',
      thresholdValue: '40',
      dailyGoalMinutes: -1,
      videoTimeMode: 'fast',
      skipSites: 'example.com',
      theme: 'dark amber;}',
      channelRules: [],
    }));
    expect(parsed.settings).toEqual({});
  });

  it('keeps only safe colours, working regexes and known readers', () => {
    const { settings } = parseBackup(file({
      customColors: { accent: '#fff', text: 'red; } body { display: none', surface: 'url(https://evil.example)' },
      customThemes: [{ id: 'custom_2', name: 'x'.repeat(100), colors: { accent: 'expression(alert(1))', text: 'blue' } }, { id: 'bad id', colors: {} }],
      titleRegexes: [{ desc: 'broken', re: '(' }, { desc: 'ok', re: '^a$' }],
      readerSites: [{ host: 'a.example', readerId: 'syosetu' }, { host: 'bad host', readerId: 'ttsu' }, { host: 'b.example', readerId: 'mokuro' }],
      channelRules: { UC1: { rule: 'maybe' }, UC2: { rule: 'always', name: 5 } },
      readersEnabled: { syosetu: false, nobody: false },
    }));
    expect(settings.customColors).toEqual({ accent: '#fff' });
    expect(settings.customThemes).toEqual([{ id: 'custom_2', name: 'x'.repeat(32), colors: { text: 'blue' } }]);
    expect(settings.titleRegexes).toEqual([{ desc: 'ok', re: '^a$' }]);
    expect(settings.readerSites).toEqual([{ host: 'b.example', readerId: 'mokuro' }]);
    expect(settings.channelRules).toEqual({ UC2: { rule: 'always' } });
    expect(settings.readersEnabled).toEqual({ syosetu: false });
  });
});

describe('restoring a backup', () => {
  it('adds to the lists without deleting what is here', () => {
    const current: TrackerConfig = {
      customThemes: [{ id: 'custom_9', name: 'Here', colors: {} }, { id: 'custom_1', name: 'Old', colors: {} }],
      channelRules: { UC9: { rule: 'always' } },
      readerSites: [{ host: 'here.example', readerId: 'yomiyasu' }],
      titleRegexes: [{ desc: 'here', re: '^h$' }],
      siteListsVersion: 2,
      skipSites: ['here.com', 'example.jp'],
      allowSites: [],
    };
    const patch = backupPatch(current, createBackup(config).settings);
    expect((patch.customThemes as Array<{ name: string }>).map((t) => t.name)).toEqual(['Here', 'Mine']);
    expect(patch.channelRules).toEqual({ UC9: { rule: 'always' }, UC1: { rule: 'never', name: 'News' } });
    expect(patch.readerSites).toEqual([...current.readerSites!, ...config.readerSites!]);
    expect(patch.titleRegexes).toEqual([...config.titleRegexes!, ...current.titleRegexes!]);
    expect(patch.skipSites).toEqual(['here.com', 'example.com']);
    expect(patch.allowSites).toEqual(['example.jp']);
  });

  it('drops theme names that are built into every object', () => {
    const { settings } = parseBackup(file({ theme: 'constructor', selectedThemeId: '__proto__' }));
    expect(settings).not.toHaveProperty('theme');
    expect(Object.keys(settings)).not.toContain('selectedThemeId');
  });

  it('clears the old theme selection when the backup uses a built-in one', () => {
    const patch = backupPatch({}, { theme: 'dark-amber', ttuThemeOverride: 'global' });
    expect(patch).toMatchObject({ selectedThemeId: null, customColors: null, ttuThemeOverrideId: null, ttuCustomColors: null });
  });

  it('touches nothing that the backup does not have', () => {
    expect(backupPatch(config, { autoSend: false })).toEqual({ autoSend: false });
  });
});
