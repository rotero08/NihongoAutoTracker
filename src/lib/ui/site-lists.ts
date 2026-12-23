/**
 * ── Site List Editing ────────────────────────────────────────────────────────
 *
 * The config patches behind the site lists of the overlay settings. Deciding
 * what a list means stays in lib/sites.
 */

import { readSiteLists, setDefaultDisabled, setSiteRule, type SiteLists } from '../sites/rules';
import type { TrackerConfig } from '../types';
import { normalizeSite } from '../utils/hosts';

export type UserList = 'allow' | 'skip' | 'auto';

const FIELD = { allow: 'userAllow', skip: 'userSkip', auto: 'userAuto' } as const;

function listsPatch(lists: SiteLists): Partial<TrackerConfig> {
  return {
    siteListsVersion: 2,
    allowSites: lists.userAllow,
    skipSites: lists.userSkip,
    autoSites: lists.userAuto,
    disabledDefaultSites: lists.disabledDefaults,
  };
}

/** Take one entry off a user list, so the built-in lists apply to it again. */
export function removeUserSite(cfg: TrackerConfig, list: UserList, entry: string): Partial<TrackerConfig> {
  const lists = readSiteLists(cfg);
  return listsPatch({ ...lists, [FIELD[list]]: lists[FIELD[list]].filter((site) => site !== entry) });
}

export type SiteEdit =
  | { ok: true; host: string; patch: Partial<TrackerConfig>; movedFrom?: UserList }
  | { ok: false; error: string };

/**
 * Add what the user typed to the "always" or "never" list, or rename the entry
 * `replacing` to it. A host is on one list only.
 */
export function addUserSite(cfg: TrackerConfig, list: 'allow' | 'skip', input: string, replacing?: string): SiteEdit {
  const typed = normalizeSite(input);
  const valid = !!typed && /^[a-z0-9.\-_[\]:]+$/.test(typed) && (typed.includes('.') || typed === 'localhost');
  if (!valid) return { ok: false, error: 'Enter a domain, for example example.jp' };
  if (typed === replacing) return { ok: true, host: replacing, patch: {} };

  const base = replacing ? { ...cfg, ...removeUserSite(cfg, list, replacing) } : cfg;
  const before = readSiteLists(base);
  const patch = setSiteRule(base, input, list);
  const target = (list === 'allow' ? patch.allowSites : patch.skipSites) ?? [];
  const host = target[target.length - 1];
  if (!host) return { ok: false, error: 'Enter a domain, for example example.jp' };
  if (before[FIELD[list]].includes(host)) return { ok: false, error: `${host} is already on the list` };

  const movedFrom = (['allow', 'skip', 'auto'] as const).find((other) => before[FIELD[other]].includes(host));
  return { ok: true, host, patch, movedFrom };
}

/** Switch several built-in entries off or back on. */
export function setDefaultsDisabled(
  cfg: TrackerConfig,
  entries: readonly string[],
  disabled: boolean,
): Partial<TrackerConfig> {
  return entries.reduce<Partial<TrackerConfig>>(
    (patch, entry) => setDefaultDisabled({ ...cfg, ...patch }, entry, disabled),
    {},
  );
}

/** Empty user lists and every built-in entry back on. */
export const clearedSiteLists = (): Partial<TrackerConfig> =>
  listsPatch({ userAllow: [], userSkip: [], userAuto: [], disabledDefaults: [] });
