// @vitest-environment jsdom
/** Thresholds, the language / music rules, channel rules, the badge and the manual log form. */
import { describe, expect, it, vi } from 'vitest';
import { defaultLogMinutes, fullVideoMinutes, parseMinutes } from '@/components/video/log-form';
import { badgeStatus, BADGE_ID, isBadgeHidden } from '@/lib/ui/video-badge';
import { BadgeRenderer, badgeLabel } from '@/lib/utils/badge-renderer';
import { cleanUrl } from '@/lib/utils/url';
import { hasReachedThreshold } from '@/lib/utils/video-thresholds';
import {
  channelKeyOf,
  channelRuleFor,
  isJapaneseContent,
  isMusicContent,
  notTrackedReason,
  type VideoClassification,
  type VideoFacts,
} from '@/lib/utils/youtube-classification';

const facts = (over: Partial<VideoFacts>): VideoFacts => ({
  title: '',
  author: '',
  description: '',
  keywords: '',
  category: '',
  isLiveNow: false,
  spokenLanguage: 'unknown',
  songs: [],
  uploadedCaptionLanguages: [],
  ...over,
});

const onPosition = { isLive: false, minutes: 1 };

describe('watch thresholds', () => {
  it('counts a video shorter than the time threshold once it was watched through', () => {
    const oneMinute = { type: 'time', value: 1 } as const;
    expect(hasReachedThreshold(oneMinute, 43, 45, onPosition)).toBe(false);
    expect(hasReachedThreshold(oneMinute, 44, 45, onPosition)).toBe(true);
    expect(hasReachedThreshold(oneMinute, 59, 600, onPosition)).toBe(false);
    expect(hasReachedThreshold(oneMinute, 60, 600, onPosition)).toBe(true);
  });

  it('measures percentages on the position, not on the logged time', () => {
    const half = { type: 'percent', value: 50 } as const;
    expect(hasReachedThreshold(half, 150, 600, onPosition, 300)).toBe(true);
    expect(hasReachedThreshold(half, 300, 600, onPosition, 299)).toBe(false);
  });

  it('uses minutes for live streams', () => {
    const percent = { type: 'percent', value: 90 } as const;
    expect(hasReachedThreshold(percent, 299, Infinity, { isLive: false, minutes: 5 })).toBe(false);
    expect(hasReachedThreshold(percent, 300, 5000, { isLive: true, minutes: 5 })).toBe(true);
  });
});

describe('Japanese detection', () => {
  it('does not take kaomoji or Chinese titles for Japanese', () => {
    expect(isJapaneseContent(facts({ title: 'Funniest cat moments ツ' }))).toBe(false);
    expect(isJapaneseContent(facts({ title: 'How to bake bread (っ◔◡◔)っ' }))).toBe(false);
    expect(isJapaneseContent(facts({ title: '超好吃の牛肉麵在台北', author: '美食頻道' }))).toBe(false);
  });

  it('still recognises Japanese titles', () => {
    expect(isJapaneseContent(facts({ title: '日本語の勉強をしよう' }))).toBe(true);
    expect(isJapaneseContent(facts({ title: 'ツッコミがすごい' }))).toBe(true);
    expect(isJapaneseContent(facts({ title: '東京散歩' }))).toBe(true);
  });
});

describe('music detection', () => {
  it('does not take talk about a music video or an opening for one', () => {
    for (const title of ['番組のOP映像を解説します', '新曲MVの反応配信まとめ', 'Japanese grammar: the m/v of verbs']) {
      expect(isMusicContent(facts({ title })), title).toBe(false);
    }
  });

  it('recognises releases by their brackets or ending', () => {
    for (const title of [
      '【MV】夜に駆ける',
      'アイドル MV',
      'YOASOBI「アイドル」 Official Music Video',
      'TVアニメ「呪術廻戦」ノンクレジットOP映像',
      'アニメ「葬送のフリーレン」OP映像｜公式',
      '晴る (M/V)',
    ]) {
      expect(isMusicContent(facts({ title })), title).toBe(true);
    }
  });
});

describe('what is tracked', () => {
  const video: VideoClassification = { isJapanese: true, isMusic: false, isForeignSubtitled: false, isLive: false };

  it('says why a video is left out, unless a channel rule decides', () => {
    expect(notTrackedReason(video, {})).toBeNull();
    expect(notTrackedReason({ ...video, isJapanese: false }, {})).toBe('not-japanese');
    expect(notTrackedReason({ ...video, isMusic: true }, {})).toBe('music');
    expect(notTrackedReason({ ...video, isMusic: true }, { logMusicVideos: true })).toBeNull();
    expect(notTrackedReason({ ...video, isForeignSubtitled: true }, {})).toBe('subtitled');
    expect(notTrackedReason({ ...video, channelRule: 'never' }, {})).toBe('channel');
    expect(notTrackedReason({ ...video, isJapanese: false, channelRule: 'always' }, {})).toBeNull();
  });

  it('finds channel rules by id or name', () => {
    const rules = { UC1: { rule: 'never' as const, name: 'One' }, 'name:Two': { rule: 'always' as const, name: 'Two' } };
    expect(channelRuleFor(rules, 'UC1', 'renamed')).toBe('never');
    expect(channelRuleFor(rules, null, 'One')).toBe('never');
    expect(channelRuleFor(rules, 'UC9', 'Two')).toBe('always');
    expect(channelRuleFor(rules, 'UC9', 'One')).toBeUndefined();
    expect(channelRuleFor(rules, null, 'constructor')).toBeUndefined();
    expect(channelKeyOf('web-video', 'Two')).toBe('name:Two');
    expect(channelKeyOf(null, ' ')).toBeNull();
  });

  it('keeps a ruled channel badge visible so the rule can be changed', () => {
    const cfg = { hideIfNotJapanese: true, hideMusic: true };
    expect(isBadgeHidden(cfg, { ...video, isJapanese: false })).toBe(true);
    expect(isBadgeHidden(cfg, { ...video, isJapanese: false, channelRule: 'never' })).toBe(false);
    expect(badgeStatus({ saved: true, logged: false }, null, true)).toBe('auto-send');
    expect(badgeStatus({ saved: true, logged: false }, 'music', true)).toBe('music');
    expect(badgeStatus({ saved: false, logged: true }, 'music', false)).toBe('logged');
  });
});

describe('the player badge', () => {
  it('shows the total only when earlier sessions add to it', () => {
    expect(badgeLabel(63, 64, true)).toBe(badgeLabel(63, 63, true));
    expect(badgeLabel(63, 600, true)).toContain(' / ');
    expect(badgeLabel(63, 600, false)).not.toContain(' / ');
  });

  it('ignores clicks made by page scripts', () => {
    const container = document.body.appendChild(document.createElement('div'));
    const open = vi.fn();
    const renderer = new BadgeRenderer(() => container, () => ({ hidden: false, status: 'music' }));
    renderer.ensureCounter(65, 65, {}, document.createElement('video'), open);

    const badge = document.getElementById(BADGE_ID)!;
    expect(badge.title).toContain('music');
    badge.click();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('manual log form', () => {
  it('offers the watched time, at least one minute', () => {
    expect(defaultLogMinutes(20, 0, true)).toBe(1);
    expect(defaultLogMinutes(600, 300, true)).toBe(15);
    expect(defaultLogMinutes(600, 300, false)).toBe(10);
    expect(fullVideoMinutes(754, false)).toBe(13);
    expect(fullVideoMinutes(754, true)).toBeNull();
    expect(fullVideoMinutes(Infinity, false)).toBeNull();
    expect(parseMinutes('12')).toBe(12);
    expect(parseMinutes(0)).toBeNull();
    expect(parseMinutes('')).toBeNull();
  });
});

describe('video URLs', () => {
  it('normalises only real YouTube hosts', () => {
    expect(cleanUrl('https://m.youtube.com/watch?v=abc&list=x')).toBe('https://www.youtube.com/watch?v=abc');
    expect(cleanUrl('https://notyoutube.com/watch?v=abc')).toBe('https://notyoutube.com/watch');
  });
});
