/**
 * ── Backup ───────────────────────────────────────────────────────────────────
 *
 * Export and import of the settings as JSON. Only the keys listed here travel,
 * so the API key, the account and the Trakt tokens never leave or enter through
 * a backup. An imported file can come from anywhere: every value is checked.
 */

import { findDescriptor } from '../reading/readers';
import { readSiteLists, type SiteLists } from '../sites/rules';
import type { ChannelRule, CustomTheme, ReaderSiteRule, TrackerConfig } from '../types';
import { sanitizeColors } from '../utils/color';
import { THEME_NAME_MAX } from './themes';

export const BACKUP_APP = 'NihongoAutoTracker';
const BACKUP_VERSION = 1;
/** Larger files are not settings. */
export const BACKUP_MAX_BYTES = 1_000_000;

export interface Backup {
  app: typeof BACKUP_APP;
  version: number;
  exportedAt: string;
  settings: Record<string, unknown>;
}

type TitleRule = { desc: string; re: string };

/** The clean value, or undefined to leave it out. */
type Check = (value: unknown) => unknown;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const bool: Check = (v) => (typeof v === 'boolean' ? v : undefined);
const numberIn = (min: number, max: number): Check => (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
const oneOf = (...values: string[]): Check => (v) => (typeof v === 'string' && values.includes(v) ? v : undefined);
const text = (max: number): Check => (v) => (typeof v === 'string' && v.length <= max ? v : undefined);
// Theme ids key plain objects: "constructor" and the like are not themes.
const themeId: Check = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) && !(v in Object.prototype) ? v : undefined);
const colors: Check = (v) => (isRecord(v) ? sanitizeColors(v) : undefined);

const list = <T>(item: (value: unknown) => T | undefined, max: number): Check => (v) =>
  Array.isArray(v)
    ? v
        .slice(0, max)
        .map(item)
        .filter((x): x is T => x !== undefined)
    : undefined;

const siteHost = (v: unknown) =>
  typeof v === 'string' && /^[a-z0-9.\-_[\]:]{1,255}$/.test(v) ? v : undefined;

function titleRule(v: unknown): TitleRule | undefined {
  if (!isRecord(v) || typeof v.desc !== 'string' || typeof v.re !== 'string') return undefined;
  if (!v.re || v.re.length > 500) return undefined;
  try {
    new RegExp(v.re);
  } catch {
    return undefined;
  }
  return { desc: v.desc.slice(0, 200), re: v.re };
}

function customTheme(v: unknown): CustomTheme | undefined {
  if (!isRecord(v) || !themeId(v.id) || !isRecord(v.colors)) return undefined;
  const name = typeof v.name === 'string' ? v.name.slice(0, THEME_NAME_MAX) : 'Imported theme';
  return { id: v.id as string, name, colors: sanitizeColors(v.colors) };
}

function readerSite(v: unknown): ReaderSiteRule | undefined {
  if (!isRecord(v) || !siteHost(v.host)) return undefined;
  const reader = findDescriptor(v.readerId as ReaderSiteRule['readerId']);
  return reader?.selfHosted ? { host: v.host as string, readerId: reader.id } : undefined;
}

const channelRules: Check = (v) => {
  if (!isRecord(v)) return undefined;
  const rules: Array<[string, ChannelRule]> = [];
  for (const [key, entry] of Object.entries(v).slice(0, 2000)) {
    if (!key || key.length > 200 || key === '__proto__' || !isRecord(entry)) continue;
    if (entry.rule !== 'always' && entry.rule !== 'never') continue;
    const name = typeof entry.name === 'string' ? entry.name.slice(0, 200) : undefined;
    rules.push([key, name === undefined ? { rule: entry.rule } : { rule: entry.rule, name }]);
  }
  return Object.fromEntries(rules);
};

const readersEnabled: Check = (v) => {
  if (!isRecord(v)) return undefined;
  return Object.fromEntries(
    Object.entries(v).filter(([id, on]) => typeof on === 'boolean' && findDescriptor(id as ReaderSiteRule['readerId'])),
  );
};

const THEME_KEYS: Record<string, Check> = Object.fromEntries(
  ['ttu', 'yatsu', 'yomiyasu'].flatMap((key) => [
    [`${key}ThemeOverride`, themeId],
    [`${key}ThemeOverrideId`, themeId],
    [`${key}CustomColors`, colors],
  ]),
);

/** Every setting a backup carries, with its check. */
const SCHEMA: Record<string, Check> = {
  /* Video */
  autoSend: bool,
  logMode: oneOf('auto', 'manual'),
  thresholdType: oneOf('time', 'percent'),
  thresholdValue: numberIn(0, 1_000_000),
  threshold: numberIn(0, 100),
  queueThresholdType: oneOf('time', 'percent'),
  queueThresholdValue: numberIn(0, 1_000_000),
  hideButtons: bool,
  hideIfNotJapanese: bool,
  hideMusic: bool,
  logMusicVideos: bool,
  logSubtitledVideos: bool,
  enablePlaylistLogger: bool,
  playlistHideNonJapanese: bool,
  hidePlaylistBadgeIcon: bool,
  showTotalInBadge: bool,
  videoTimeMode: oneOf('video', 'real'),
  channelRules,

  /* Appearance */
  theme: themeId,
  selectedThemeId: themeId,
  font: oneOf('sans', 'mono', 'serif'),
  customColors: colors,
  customThemes: list(customTheme, 100),
  ...THEME_KEYS,
  useStaticToolbarIcon: bool,
  useStaticInPageLogo: bool,
  syncPopupWithReaderTheme: bool,

  /* Reading timer and sites */
  trackTime: bool,
  overlayPosition: oneOf('top-left', 'top-right', 'bottom-left', 'bottom-right', 'hidden'),
  allowListOnly: bool,
  siteListsVersion: numberIn(2, 2),
  allowSites: list(siteHost, 5000),
  skipSites: list(siteHost, 5000),
  autoSites: list(siteHost, 5000),
  disabledDefaultSites: list(siteHost, 5000),

  /* Readers */
  readerAutoSave: bool,
  readerDirectSend: bool,
  ttuAutoSave: bool,
  ttuDirectSend: bool,
  hideUnavailableActions: bool,
  ttuEnabled: bool,
  yatsuEnabled: bool,
  yomiyasuEnabled: bool,
  readersEnabled,
  readerSites: list(readerSite, 500),
  readingIdlePauseMinutes: numberIn(0, 240),
  readingSpeedCharsPerHour: numberIn(0, 100_000),
  titleRegexes: list(titleRule, 200),

  /* Queue and general */
  autoSendEndOfDay: bool,
  warnSendAll: bool,
  warnUnmatched: bool,
  debugMode: bool,
  dailyGoalMinutes: numberIn(0, 1440),
  showQueueCountOnIcon: bool,

  /* Stremio (the client id is not a secret; tokens and the secret are left out) */
  stremioEnabled: bool,
  traktClientId: text(200),
  traktUserAgent: text(200),
  stremioQueueMode: oneOf('queue', 'auto'),
  stremioPollMinutes: numberIn(1, 10_000),
  stremioDaysBack: numberIn(0, 3650),
  stremioJapaneseOnly: bool,
};

const SITE_KEYS = ['siteListsVersion', 'allowSites', 'skipSites', 'autoSites', 'disabledDefaultSites'];

function checked(source: Record<string, unknown>): { settings: Record<string, unknown>; skipped: string[] } {
  const settings: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue;
    const clean = Object.prototype.hasOwnProperty.call(SCHEMA, key) ? SCHEMA[key](value) : undefined;
    if (clean === undefined) skipped.push(key);
    else settings[key] = clean;
  }
  return { settings, skipped };
}

const siteListSettings = (lists: SiteLists) => ({
  siteListsVersion: 2,
  allowSites: lists.userAllow,
  skipSites: lists.userSkip,
  autoSites: lists.userAuto,
  disabledDefaultSites: lists.disabledDefaults,
});

export function createBackup(cfg: TrackerConfig, now = new Date()): Backup {
  const source = { ...(cfg as Record<string, unknown>), ...siteListSettings(readSiteLists(cfg)) };
  const known = Object.fromEntries(Object.entries(source).filter(([key]) => key in SCHEMA));
  return { app: BACKUP_APP, version: BACKUP_VERSION, exportedAt: now.toISOString(), settings: checked(known).settings };
}

export interface ParsedBackup {
  settings: Record<string, unknown>;
  /** Keys that were not imported: unknown, private or invalid. */
  skipped: string[];
  exportedAt?: string;
}

/** @throws Error with a message for the user when the file is not a backup. */
export function parseBackup(json: string): ParsedBackup {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!isRecord(data) || data.app !== BACKUP_APP || !isRecord(data.settings)) {
    throw new Error('This is not a NihongoAutoTracker backup.');
  }
  if (data.version !== BACKUP_VERSION) throw new Error('This backup is from a newer version of the extension.');
  const exportedAt = typeof data.exportedAt === 'string' ? data.exportedAt : undefined;
  return { ...checked(data.settings), exportedAt };
}

/** `incoming` over `current`, matched by `key`; what only `current` has stays. */
function mergeBy<T>(current: readonly T[], incoming: readonly T[], key: (item: T) => string): T[] {
  const replaced = new Set(incoming.map(key));
  return [...current.filter((item) => !replaced.has(key(item))), ...incoming];
}

function mergeSiteLists(current: SiteLists, incoming: SiteLists): SiteLists {
  const taken = new Set([...incoming.userAllow, ...incoming.userSkip, ...incoming.userAuto]);
  const keep = (sites: string[]) => sites.filter((site) => !taken.has(site));
  return {
    userAllow: [...keep(current.userAllow), ...incoming.userAllow],
    userSkip: [...keep(current.userSkip), ...incoming.userSkip],
    userAuto: [...keep(current.userAuto), ...incoming.userAuto],
    disabledDefaults: [...new Set([...current.disabledDefaults, ...incoming.disabledDefaults])],
  };
}

/**
 * The config patch restoring a backup: plain settings are taken over, lists are
 * merged so nothing the user has here is deleted. `null` removes a key.
 */
export function backupPatch(current: TrackerConfig, settings: Record<string, unknown>): Record<string, unknown> {
  const incoming = settings as TrackerConfig & Record<string, unknown>;
  const patch: Record<string, unknown> = { ...settings };

  if (SITE_KEYS.some((key) => key in settings)) {
    const lists = mergeSiteLists(readSiteLists(current), readSiteLists(incoming));
    Object.assign(patch, siteListSettings(lists));
  }
  if (incoming.customThemes) {
    patch.customThemes = mergeBy(current.customThemes ?? [], incoming.customThemes, (t) => t.id);
  }
  if (incoming.readerSites) {
    patch.readerSites = mergeBy(current.readerSites ?? [], incoming.readerSites, (s) => s.host);
  }
  if (incoming.titleRegexes) {
    /* Rule order matters: the backup's rules first, then the ones only here. */
    const known = new Set(incoming.titleRegexes.map((r) => r.re));
    patch.titleRegexes = [...incoming.titleRegexes, ...(current.titleRegexes ?? []).filter((r) => !known.has(r.re))];
  }
  if (incoming.channelRules) patch.channelRules = { ...current.channelRules, ...incoming.channelRules };
  if (incoming.readersEnabled) patch.readersEnabled = { ...current.readersEnabled, ...incoming.readersEnabled };

  /* A built-in theme has no id or colours: keep the old selection from winning. */
  if (incoming.theme) {
    patch.selectedThemeId = settings.selectedThemeId ?? null;
    patch.customColors = settings.customColors ?? null;
  }
  for (const key of ['ttu', 'yatsu', 'yomiyasu']) {
    if (!(`${key}ThemeOverride` in settings)) continue;
    patch[`${key}ThemeOverrideId`] = settings[`${key}ThemeOverrideId`] ?? null;
    patch[`${key}CustomColors`] = settings[`${key}CustomColors`] ?? null;
  }
  return patch;
}
