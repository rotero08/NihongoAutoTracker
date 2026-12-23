/**
 * ── Overlay Verdict ──────────────────────────────────────────────────────────
 */

import type { TrackerConfig } from '../types';
import { readSiteLists, siteRule } from './rules';

/**
 * - `blocked`: never show the reading timer here.
 * - `forced`: show it without looking at the page.
 * - `detect`: show it if the page is Japanese.
 * - `off`: "allow list only" is on and the site is not allowed.
 */
export type OverlayVerdict = 'blocked' | 'forced' | 'detect' | 'off';

export function overlayVerdict(location: { hostname: string; pathname?: string }, cfg: TrackerConfig): OverlayVerdict {
  const { rule } = siteRule(location, readSiteLists(cfg));
  if (rule === 'skip') return 'blocked';
  if (rule === 'allow') return 'forced';
  return cfg.allowListOnly ? 'off' : 'detect';
}
