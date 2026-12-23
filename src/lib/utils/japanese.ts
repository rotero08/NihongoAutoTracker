/**
 * ── Japanese Language Detection Utilities ─────────────────────────────────────
 *
 * Whether a page should get the reading overlay.
 */

import { detectJapanese } from '../sites/detect';
import { overlayVerdict } from '../sites/verdict';
import type { TrackerConfig } from '../types';
import { sleep } from './net';

/**
 * Site rules first; otherwise look at the visible text, once more after 1.5 s
 * for pages that are still loading.
 *
 * @param config - Current tracker configuration
 * @param _allowSitesDefault - Unused: the built-in lists live in lib/sites
 */
export async function isJapanesePage(
  config: TrackerConfig,
  _allowSitesDefault?: readonly string[],
): Promise<boolean> {
  const verdict = overlayVerdict(window.location, config);
  if (verdict === 'forced') return true;
  if (verdict !== 'detect') return false;

  if (detectJapanese(document)) return true;
  await sleep(1500);
  return detectJapanese(document);
}
