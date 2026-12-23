/**
 * ── Site Rules ───────────────────────────────────────────────────────────────
 *
 * Decides per host whether the reading timer is blocked, forced or left to
 * page detection, from the built-in lists and the user's changes to them.
 */

import type { TrackerConfig } from '../types';
import { hostMatches, normalizeSite } from '../utils/hosts';
import { ALLOW_PATH_EXCLUSIONS, DEFAULT_ALLOW, DEFAULT_SKIP, LEGACY_ALLOW, LEGACY_SKIP } from './defaults';

export type SiteRule = 'skip' | 'allow' | 'auto';

export interface SiteLists {
  userSkip: string[];
  userAllow: string[];
  /** Hosts the user set to detection although a built-in list names them. */
  userAuto: string[];
  disabledDefaults: string[];
}

export interface SiteDecision {
  rule: SiteRule;
  source: 'user' | 'builtin' | 'none';
  /** The list entry that decided. */
  entry?: string;
}

/**
 * The user's lists from either config shape. Before `siteListsVersion` 2 the
 * config held full lists (defaults included); only the differences are kept.
 */
export function readSiteLists(cfg: TrackerConfig): SiteLists {
  if (cfg.siteListsVersion === 2) {
    return {
      userSkip: cfg.skipSites ?? [],
      userAllow: cfg.allowSites ?? [],
      userAuto: cfg.autoSites ?? [],
      disabledDefaults: cfg.disabledDefaultSites ?? [],
    };
  }
  const added = (stored: string[] | undefined, legacy: readonly string[]) =>
    (stored ?? [])
      .filter((s) => !legacy.includes(s))
      .map(normalizeSite)
      .filter((s): s is string => !!s);
  return {
    userSkip: added(cfg.skipSites, LEGACY_SKIP),
    userAllow: added(cfg.allowSites, LEGACY_ALLOW),
    userAuto: [],
    // Removing a built-in "never" entry had no effect before (those were always
    // enforced), so only removals from the "always" list carry over.
    disabledDefaults: cfg.allowSites ? LEGACY_ALLOW.filter((s) => !cfg.allowSites!.includes(s)) : [],
  };
}

/** The most specific suffix of `host` found in one of the lists; earlier lists win a tie. */
function bestMatch(host: string, lists: ReadonlyArray<readonly [SiteRule, ReadonlySet<string>]>): { rule: SiteRule; entry: string } | null {
  const labels = host.split('.');
  for (let i = 0; i < labels.length; i++) {
    const suffix = labels.slice(i).join('.');
    for (const [rule, set] of lists) {
      if (set.has(suffix)) return { rule, entry: suffix };
    }
  }
  return null;
}

function isExcludedPath(host: string, pathname: string): boolean {
  const path = `${pathname || '/'}/`;
  return ALLOW_PATH_EXCLUSIONS.some((exclusion) => {
    const slash = exclusion.indexOf('/');
    return host === exclusion.slice(0, slash) && path.startsWith(exclusion.slice(slash));
  });
}

export function siteRule(
  location: { hostname: string; pathname?: string },
  lists: SiteLists,
): SiteDecision {
  const host = (location.hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return { rule: 'auto', source: 'none' }; // file:// pages

  const user = bestMatch(host, [
    ['skip', new Set(lists.userSkip)],
    ['allow', new Set(lists.userAllow)],
    ['auto', new Set(lists.userAuto)],
  ]);
  if (user) return { ...user, source: 'user' };

  // Entries saved by older versions without a dot ("netflix") matched by substring; keep them working.
  const labels = host.split('.');
  const bare = (list: string[]) => list.find((e) => !e.includes('.') && labels.includes(e));
  const bareSkip = bare(lists.userSkip);
  if (bareSkip) return { rule: 'skip', source: 'user', entry: bareSkip };
  const bareAllow = bare(lists.userAllow);
  if (bareAllow) return { rule: 'allow', source: 'user', entry: bareAllow };

  const off = new Set(lists.disabledDefaults);
  const enabled = (list: readonly string[]) => new Set(list.filter((d) => !off.has(d)));
  const allow = isExcludedPath(host, location.pathname ?? '/') ? new Set<string>() : enabled(DEFAULT_ALLOW);
  const builtin = bestMatch(host, [['skip', enabled(DEFAULT_SKIP)], ['allow', allow]]);
  return builtin ? { ...builtin, source: 'builtin' } : { rule: 'auto', source: 'none' };
}

/** The list entry for a host: without `www.`, unless a built-in entry distinguishes it. */
function ruleHost(hostname: string): string | null {
  const host = normalizeSite(hostname);
  if (!host) return null;
  const www = `www.${host}`;
  const raw = hostname.trim().toLowerCase();
  return raw.includes(www) && (DEFAULT_SKIP.includes(www) || DEFAULT_ALLOW.includes(www)) ? www : host;
}

function listsPatch(lists: SiteLists): Partial<TrackerConfig> {
  return {
    siteListsVersion: 2,
    skipSites: lists.userSkip,
    allowSites: lists.userAllow,
    autoSites: lists.userAuto,
    disabledDefaultSites: lists.disabledDefaults,
  };
}

/**
 * Config patch setting one host's rule. `auto` removes the user's entry and,
 * when a built-in or a parent entry still decides, records that the user wants
 * detection there.
 */
export function setSiteRule(cfg: TrackerConfig, hostname: string, rule: SiteRule): Partial<TrackerConfig> {
  const host = ruleHost(hostname);
  if (!host) return {};
  const lists = readSiteLists(cfg);
  const without = (list: string[]) => list.filter((e) => e !== host);
  const next: SiteLists = {
    userSkip: without(lists.userSkip),
    userAllow: without(lists.userAllow),
    userAuto: without(lists.userAuto),
    disabledDefaults: lists.disabledDefaults,
  };
  if (rule === 'skip') next.userSkip.push(host);
  else if (rule === 'allow') next.userAllow.push(host);
  else if (siteRule({ hostname: host }, next).rule !== 'auto') next.userAuto.push(host);
  return listsPatch(next);
}

/** Config patch switching one built-in entry off or back on. */
export function setDefaultDisabled(cfg: TrackerConfig, entry: string, disabled: boolean): Partial<TrackerConfig> {
  const lists = readSiteLists(cfg);
  const others = lists.disabledDefaults.filter((e) => e !== entry);
  return listsPatch({ ...lists, disabledDefaults: disabled ? [...others, entry] : others });
}

/** Whether `hostname` is covered by one of the entries (for UI listings). */
export const matchesAny = (hostname: string, entries: readonly string[]): boolean =>
  entries.some((entry) => hostMatches(hostname, entry));
