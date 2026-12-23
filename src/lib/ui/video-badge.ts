/**
 * ── Video Badge Configuration ───────────────────────────────────────────────
 *
 * The NT status badge in the YouTube player shows watched time, says why a video
 * is not tracked, and opens the manual log modal. Its DOM is built by
 * `utils/badge-renderer`; this module decides what it says and when it hides.
 */

import type { NotTrackedReason, VideoClassification } from '@/lib/utils/youtube-classification';

/* ── CSS class constants (prevent magic strings in content script) ── */
export const BADGE_ID = 'nt-status-badge';
export const BADGE_TIME_CLASS = 'nt-time-label';
export const BADGE_LOGO_CLASS = 'nt-badge-logo';
export const BADGE_NOT_TRACKED_CLASS = 'nt-not-tracked';
export const BADGE_AUTO_SEND_CLASS = 'nt-auto-send';

/** Configuration for badge visibility based on user settings */
export interface BadgeVisibilityConfig {
  hideButtons?: boolean;
  hideIfNotJapanese?: boolean;
  hideMusic?: boolean;
  logSubtitledVideos?: boolean;
}

export type BadgeStatus = 'tracking' | 'queued' | 'auto-send' | 'logged' | NotTrackedReason;

/**
 * Determine whether the badge should be visible based on user settings
 * and the current page context.
 *
 * @param cfg - User's visibility preferences from config storage
 * @param isJapanese - Whether the current video is likely Japanese
 * @param isMusicVideo - Whether the current video is a music video
 * @returns true if the badge should be hidden
 */
export function shouldHideBadge(
  cfg: BadgeVisibilityConfig,
  isJapanese: boolean,
  isMusicVideo: boolean,
): boolean {
  return !!cfg.hideButtons
    || (!!cfg.hideIfNotJapanese && !isJapanese)
    || (!!cfg.hideMusic && isMusicVideo);
}

/**
 * The same for a classified video. A channel rule overrides the language and
 * music options, so a channel set to "never" stays visible to be changed back.
 */
export function isBadgeHidden(cfg: BadgeVisibilityConfig, video: VideoClassification): boolean {
  const ruled = video.channelRule !== undefined;
  // A clip subtitled in another language counts as non-Japanese unless opted in.
  const japanese = ruled || (video.isJapanese && (cfg.logSubtitledVideos === true || !video.isForeignSubtitled));
  return shouldHideBadge(cfg, japanese, !ruled && video.isMusic);
}

export function badgeStatus(
  session: { saved: boolean; logged: boolean } | null,
  reason: NotTrackedReason | null,
  autoSend: boolean,
): BadgeStatus {
  if (session?.logged) return 'logged';
  if (reason) return reason;
  if (!session?.saved) return 'tracking';
  return autoSend ? 'auto-send' : 'queued';
}

export const isNotTrackedStatus = (status: BadgeStatus): boolean =>
  status !== 'tracking' && status !== 'queued' && status !== 'auto-send';

const TOOLTIPS: Record<BadgeStatus, string> = {
  tracking: 'Log this video manually',
  queued: 'Queued. Click to log manually',
  'auto-send': 'Will be sent when the video ends. Click to log manually',
  logged: 'Logged manually: not tracked again until another video or a restart',
  channel: 'Not tracked: you chose never to track this channel. Click to change',
  'not-japanese': 'Not tracked: does not look Japanese. Click to log or change',
  music: 'Not tracked: music video. Click to log or change',
  subtitled: 'Not tracked: subtitled in another language. Click to log or change',
};

export const badgeTooltip = (status: BadgeStatus): string => TOOLTIPS[status];
