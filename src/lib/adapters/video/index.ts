import type { VideoSiteAdapter } from '@/lib/types';
import { hostMatches } from '@/lib/utils/hosts';
import { youtubeAdapter } from './youtube';

export const VIDEO_ADAPTERS: VideoSiteAdapter[] = [
    youtubeAdapter
];

/** "*://*.youtube.com/*" → "youtube.com". */
const patternHost = (pattern: string) => pattern.replace(/^[^:]*:\/\//, '').split('/')[0].replace(/^\*\./, '');

export function getActiveVideoAdapter(): VideoSiteAdapter | null {
    const currentHostname = window.location.hostname;
    return VIDEO_ADAPTERS.find(adapter =>
        adapter.matchPatterns.some(pattern => hostMatches(currentHostname, patternHost(pattern)))
    ) || null;
}
