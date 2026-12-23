/**
 * ── Player Tracker Engine ────────────────────────────────────────────────────
 *
 * Counts the time watched of the video in the player and keeps its queue session
 * in step with the background, which alone writes the queue. There is one session
 * per video: it survives navigation (miniplayer, the same video again) until
 * another video takes over. When the session was sent or deleted meanwhile the
 * background answers `sealed` or `removed`, and counting goes on from there.
 */

import { bg } from '@/lib/messaging/client';
import type { VideoSessionInput } from '@/lib/messaging/protocol';
import { addDebugLog } from '@/lib/storage/debug';
import { videoQueueStorage } from '@/lib/storage/queues';
import type { QueuedVideoLog, TrackerConfig } from '@/lib/types';
import { newId } from '@/lib/utils/ids';
import { stripVideoTitle } from '@/lib/utils/text-parsing';
import { cleanUrl } from '@/lib/utils/url';
import {
    getAutoSendThreshold,
    getQueueThreshold,
    hasReachedThreshold,
    isAutoSendEnabled,
} from '@/lib/utils/video-thresholds';
import { notTrackedReason, type VideoClassification } from '@/lib/utils/youtube-classification';
import { WEB_VIDEO_ID } from '@/lib/utils/youtube-extraction';

export type { VideoClassification };

/** Seconds of new watch time between two writes of a queued session. */
const SYNC_INTERVAL_SECS = 10;
/** Longest uninterrupted stretch accepted from the wall clock (it keeps running through system sleep). */
const MAX_WALL_CLOCK_SEGMENT_SECS = 7200;
/** A video already counted once only needs this much more (or the queue threshold, if lower). */
const CONTINUATION_SECS = 60;
/** A video logged by hand counts again when it starts over after getting this far. */
const RESTARTED_AFTER_SECS = 10;
const RESTART_POSITION_SECS = 5;
/** Position changes beyond these without a seek event are jumps. */
const FORWARD_JUMP_SECS = 10;
const BACKWARD_JUMP_SECS = 3;

export interface VideoMeta {
    title: string;
    channelName: string;
    channelId: string | null;
}

export interface ManualLog {
    title: string;
    minutes: number;
    date: string;
    /** Also drop the earlier queued sessions of this video. */
    clearEarlier: boolean;
}

/** What the badge and the manual log show about the current session. */
export interface SessionView {
    id: string;
    url: string;
    saved: boolean;
    logged: boolean;
    secs: number;
    earlierSecs: number;
    duration: number;
    meta: VideoMeta;
}

export interface EngineHooks {
    /** `fresh` bypasses any caching: used right before a queue/send decision. */
    classify(fresh: boolean): VideoClassification;
    config(): TrackerConfig;
    onUpdate?(currentSecs: number, totalSecs: number): void;
    /** A finished video was sent in direct mode. */
    onSent?(title: string): void;
}

interface Amount {
    /** Seconds of the video played. */
    position: number;
    /** Time spent playing them: the video seconds divided by the playback rate. */
    real: number;
}

const NOTHING: Amount = { position: 0, real: 0 };

interface Session extends Amount {
    id: string;
    readonly url: string;
    readonly meta: VideoMeta;
    duration: number;
    /** The queue holds it. */
    saved: boolean;
    /** Watched seconds of the last write, so unchanged sessions are not written again. */
    sentSecs: number;
    /** Watched seconds at the last periodic check. */
    checkedSecs: number;
    /** Watched seconds when its end was reported. */
    endedSecs: number;
    /** Some of this video was counted already: the remainder needs less. */
    continued: boolean;
    /** Logged by hand: neither queued nor sent until another video, or a restart. */
    logged: boolean;
    /** Verdict while it was the video on screen. */
    tracked: boolean;
    blocked: boolean;
    /** Furthest position reached. */
    maxPosition: number;
    /** Writes and ends, in order. */
    pending: Promise<void>;
}

const createSession = (url: string): Session => ({
    id: newId(),
    url,
    position: 0,
    real: 0,
    meta: { title: '', channelName: '', channelId: null },
    duration: NaN,
    saved: false,
    sentSecs: 0,
    checkedSecs: 0,
    endedSecs: 0,
    continued: false,
    logged: false,
    tracked: false,
    blocked: false,
    maxPosition: 0,
    pending: Promise.resolve(),
});

/** A new session id for the same video. */
function renew(s: Session): void {
    s.id = newId();
    s.saved = false;
    s.sentSecs = 0;
    s.checkedSecs = 0;
    s.endedSecs = 0;
}

const realChannelId = (id: string | null): string | undefined => (id && id !== WEB_VIDEO_ID ? id : undefined);

export class PlayerTrackerEngine {
    private session: Session | null = null;
    /** Queued time of the current video in other sessions, for the total. */
    private earlierSecs = 0;
    private activeVid: HTMLVideoElement | null = null;
    private isUserSeeking = false;

    /*
     * The play clock measures the stretch being watched right now.
     * `playClockStart` is -1 while stopped. While running it is either a video
     * position (`isUsingVideoTime`) or a `performance.now()` timestamp — never
     * compare one against the other: the two bases differ by the age of the tab.
     */
    private playClockStart = -1;
    private isUsingVideoTime = false;
    private lastKnownVideoTime = -1;
    /** Playback rate of the running stretch. */
    private clockRate = 1;

    constructor(private readonly hooks: EngineHooks) { }

    public getPlayClockStart(): number {
        return this.playClockStart;
    }

    public getIsUserSeeking(): boolean {
        return this.isUserSeeking;
    }

    public view(): SessionView | null {
        const s = this.session;
        if (!s) return null;
        return {
            id: s.id,
            url: s.url,
            saved: s.saved,
            logged: s.logged,
            secs: this.getLiveWatched(),
            earlierSecs: this.earlierSecs,
            duration: s.duration,
            meta: { ...s.meta },
        };
    }

    /* ── Sessions ─────────────────────────────────────────────────────────── */

    /** Track `url` in `vid`. The same video resumes its session; another one ends it. */
    public open(url: string, vid: HTMLVideoElement): 'new' | 'resumed' {
        const key = cleanUrl(url);
        if (this.session?.url === key) {
            this.activeVid = vid;
            return 'resumed';
        }
        // The element may hold the new video already: only what was seen of the old one counts.
        this.interruptPlayback();
        const previous = this.session;
        this.session = createSession(key);
        this.activeVid = vid;
        this.earlierSecs = 0;
        if (previous) void this.finish(previous);
        void this.refreshEarlier();
        return 'new';
    }

    /**
     * Stop following the element (navigation, a page without the video). The
     * session stays: the same video may come back.
     */
    public detach(): void {
        this.flushPlayClock();
        void this.sync();
        this.activeVid = null;
        this.lastKnownVideoTime = -1;
        this.isUserSeeking = false;
    }

    /** Write the session now: pause, a hidden or closing page, navigation. */
    public sync(): Promise<void> {
        const s = this.session;
        if (!s) return Promise.resolve();
        this.bank();
        return this.finalSync(s);
    }

    /** Playback reached the end. */
    public async ended(): Promise<void> {
        const s = this.session;
        if (!s) return;
        this.flushPlayClock();
        await this.finalSync(s);
        if (isAutoSendEnabled(this.hooks.config())) return this.end(s);
        // Queue mode: watching it again is a new session.
        if (s === this.session && s.saved) this.startOver(s);
    }

    /** A video logged by hand counts again once it starts over. */
    public handleRestart(vid: HTMLVideoElement): void {
        const s = this.session;
        if (!s?.logged || vid.currentTime >= RESTART_POSITION_SECS || s.maxPosition < RESTARTED_AFTER_SECS) return;
        this.startOver(s);
    }

    /** Log the current video by hand. It is then neither queued nor sent. */
    public async logManually(entry: ManualLog) {
        const s = this.session;
        if (!s) return { ok: false as const, error: 'No video is being tracked' };
        this.bank();
        // The popup may have sent this session meanwhile: the log needs a new key then.
        if (s.saved) await this.upsert(s, true);
        const wasLogged = s.logged;
        s.logged = true;
        const reply = await bg({
            action: 'LOG_DIRECT',
            log: {
                kind: 'video',
                url: s.url,
                title: entry.title,
                channelName: s.meta.channelName,
                channelId: realChannelId(s.meta.channelId),
                minutes: entry.minutes,
                date: entry.date,
            },
            key: `nat:${s.id}`,
            consume: { queue: 'video', sessionIds: [s.id], itemKey: s.url, clearItem: entry.clearEarlier },
        });
        if (!reply.ok) {
            s.logged = wasLogged;
            return reply;
        }
        renew(s);
        s.position = s.real = 0;
        s.continued = false;
        if (s === this.session && this.playClockStart >= 0) this.anchorNow();
        void this.refreshEarlier();
        return reply;
    }

    public setMeta(meta: Partial<VideoMeta>): void {
        const s = this.session;
        if (!s) return;
        if (meta.title) s.meta.title = meta.title;
        if (meta.channelName) s.meta.channelName = meta.channelName;
        if (meta.channelId) s.meta.channelId = meta.channelId;
    }

    /** Settings or channel rules changed. */
    public reclassify(): void {
        const s = this.session;
        if (!s) return;
        s.checkedSecs = 0;
        const wasBlocked = s.blocked;
        this.judge(s, true);
        // A queued session of a channel now set to "never" must not be sent on its own.
        if (s.saved && !s.logged && s.blocked !== wasBlocked) void this.upsert(s, true);
    }

    /** Periodic write while playing; call about once a second. */
    public tick(): void {
        const s = this.session;
        if (!s || s.logged) return;
        const secs = this.getLiveWatched();
        if (secs - s.checkedSecs < SYNC_INTERVAL_SECS) return;
        if (!s.saved && !this.eligible(s)) return;
        s.checkedSecs = secs;
        this.judge(s, true);
        if (s.tracked) void this.upsert(s);
    }

    /** The queue changed (popup, another tab, a send): learn what happened to this session. */
    public onQueueChanged(queue: QueuedVideoLog[]): void {
        const s = this.session;
        if (!s) return;
        this.countEarlier(s, queue);
        if (!s.saved || s.logged) return;
        const mine = queue.flatMap((item) => item.sessions ?? []).find((x) => x.id === s.id);
        if (!mine || mine.sealed) void this.upsert(s, true);
    }

    /** Re-read the queue for this video's earlier sessions, then repaint. */
    public async refreshEarlier(): Promise<void> {
        const s = this.session;
        if (!s) return;
        try {
            this.countEarlier(s, (await videoQueueStorage.getValue()) ?? []);
        } catch (err) {
            this.reportError('Failed to read queued sessions', err);
            return;
        }
        if (s === this.session) {
            const live = this.getLiveWatched();
            this.hooks.onUpdate?.(live, this.getTotal(live));
        }
    }

    private countEarlier(s: Session, queue: QueuedVideoLog[]): void {
        if (s !== this.session) return;
        this.earlierSecs = queue
            .filter((item) => item.contentTitleEnglish === s.url)
            .flatMap((item) => item.sessions ?? [])
            .filter((x) => x.id !== s.id)
            .reduce((total, x) => total + (Number(x.secs) || 0), 0);
    }

    /* ── Writing ──────────────────────────────────────────────────────────── */

    /** Ask about the video on screen; a session that left it keeps its last verdict. */
    private judge(s: Session, fresh: boolean): void {
        if (s !== this.session || !this.activeVid) return;
        const reason = notTrackedReason(this.hooks.classify(fresh), this.hooks.config());
        s.tracked = reason === null;
        s.blocked = reason === 'channel';
    }

    /** Whether enough was watched for the video to be queued. */
    private eligible(s: Session): boolean {
        const cfg = this.hooks.config();
        const secs = this.secsOf(s);
        if (secs < 1) return false;
        if (s.continued) return secs >= this.continuationSecs(s, cfg);
        const direct = isAutoSendEnabled(cfg);
        return hasReachedThreshold(
            direct ? getAutoSendThreshold(cfg) : getQueueThreshold(cfg),
            secs,
            s.duration,
            { isLive: s === this.session && this.hooks.classify(false).isLive, minutes: direct ? 5 : 1 },
            this.watched(s, 'position'),
        );
    }

    private continuationSecs(s: Session, cfg: TrackerConfig): number {
        const queue = getQueueThreshold(cfg);
        const required = queue.type === 'time' ? queue.value * 60 : (s.duration * queue.value) / 100;
        return Number.isFinite(required) ? Math.max(1, Math.min(CONTINUATION_SECS, required)) : CONTINUATION_SECS;
    }

    /** Write at a natural break, if the session is queued already or qualifies now. */
    private finalSync(s: Session): Promise<void> {
        if (s.logged) return s.pending;
        if (!s.tracked && this.eligible(s)) this.judge(s, true);
        if (s.blocked || !(s.saved || (s.tracked && this.eligible(s)))) return s.pending;
        return this.upsert(s);
    }

    private upsert(s: Session, force = false): Promise<void> {
        s.pending = s.pending
            .then(() => this.write(s, force))
            .catch((err) => this.reportError('Failed to update the queue', err));
        return s.pending;
    }

    private async write(s: Session, force: boolean): Promise<void> {
        const secs = this.secsOf(s);
        if (secs < 1 || (!force && (s.logged || secs === s.sentSecs))) return;
        const id = s.id;
        const reply = await bg({ action: 'QUEUE_UPSERT', queue: 'video', session: this.toInput(s, secs) });
        // Logged or restarted meanwhile.
        if (s.id !== id) return;
        if (!reply.ok) {
            this.reportError(`Failed to queue: ${s.meta.title}`, reply.error);
            return;
        }
        if (reply.status === 'saved') {
            if (!s.saved) void addDebugLog('INFO', 'VideoTracker', `Queued video: ${stripVideoTitle(s.meta.title)}`);
            s.saved = true;
            s.sentSecs = secs;
        } else {
            this.rotate(s, reply.status === 'sealed' ? reply.counted.secs : null);
            // The rest of a video that is not playing anymore is written now or never.
            if (s !== this.session && s.continued && !s.blocked && this.eligible(s)) await this.write(s, false);
        }
        void this.refreshEarlier();
    }

    private toInput(s: Session, secs: number): VideoSessionInput {
        const channelId = realChannelId(s.meta.channelId);
        return {
            sessionId: s.id,
            secs,
            date: new Date().toISOString(),
            url: s.url,
            title: stripVideoTitle(s.meta.title),
            channelName: s.meta.channelName,
            channelId,
            mediaData: channelId ? { channelId, channelTitle: s.meta.channelName } : undefined,
            autoSend: isAutoSendEnabled(this.hooks.config()) && !s.blocked,
        };
    }

    /** The background counted `counted` seconds of this session elsewhere (null: removed it). */
    private rotate(s: Session, counted: number | null): void {
        if (s === this.session) this.bank();
        const total = s[this.timeKind()];
        const keep = counted === null ? 0 : Math.max(0, total - counted);
        const share = total > 0 ? keep / total : 0;
        s.position *= share;
        s.real *= share;
        renew(s);
        s.continued = counted !== null;
    }

    /** Count the same video again from zero, in a new session. */
    private startOver(s: Session): void {
        renew(s);
        s.position = s.real = 0;
        s.continued = false;
        s.logged = false;
        s.maxPosition = 0;
        void this.refreshEarlier();
    }

    /** Direct mode: send the queued session, once for the same watched time. */
    private end(s: Session): Promise<void> {
        s.pending = s.pending
            .then(async () => {
                const secs = this.secsOf(s);
                if (!s.saved || s.logged || s.blocked || secs === s.endedSecs || !isAutoSendEnabled(this.hooks.config())) return;
                s.endedSecs = secs;
                const reply = await bg({ action: 'QUEUE_END_SESSION', queue: 'video', sessionId: s.id, send: true });
                if (!reply.ok) this.reportError(`Failed to send: ${s.meta.title}`, reply.error);
                else if (reply.sent) this.hooks.onSent?.(stripVideoTitle(s.meta.title));
            })
            .catch((err) => this.reportError('Failed to send the video', err));
        return s.pending;
    }

    /** The video is done with: write it and, in direct mode, send it. */
    private async finish(s: Session): Promise<void> {
        await this.finalSync(s);
        await this.end(s);
    }

    /* ── Play clock ───────────────────────────────────────────────────────── */

    private readVideoTime(): number {
        const time = this.activeVid?.currentTime;
        return typeof time === 'number' && Number.isFinite(time) ? time : NaN;
    }

    private rate(): number {
        const rate = this.activeVid?.playbackRate;
        return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : 1;
    }

    private anchorToVideoTime(start: number, current: number = start): void {
        this.isUsingVideoTime = true;
        this.playClockStart = start;
        this.lastKnownVideoTime = current;
        this.clockRate = this.rate();
    }

    /** Start counting at the current position. */
    private anchorNow(): void {
        const now = this.readVideoTime();
        if (!Number.isNaN(now)) {
            this.anchorToVideoTime(now);
        } else {
            this.isUsingVideoTime = false;
            this.playClockStart = performance.now();
            this.clockRate = this.rate();
        }
    }

    private stopClock(): void {
        this.playClockStart = -1;
        this.isUsingVideoTime = false;
    }

    /** End of the running stretch, in the clock's own base (video mode only). */
    private resolveVideoEnd(preferred: number): number {
        // While seeking, or once the element was handed another source (ad
        // break, next video), the live position is not part of this stretch.
        if (this.isUserSeeking || Number.isNaN(preferred) || preferred < this.playClockStart) {
            return this.lastKnownVideoTime;
        }
        return preferred;
    }

    /** The running stretch, measured up to `videoEnd` in video mode. */
    private measure(videoEnd: number = this.readVideoTime()): Amount {
        if (this.playClockStart < 0) return NOTHING;
        if (this.isUsingVideoTime) {
            const elapsed = this.resolveVideoEnd(videoEnd) - this.playClockStart;
            return elapsed > 0 ? { position: elapsed, real: elapsed / this.clockRate } : NOTHING;
        }
        const elapsed = (performance.now() - this.playClockStart) / 1000;
        return elapsed > 0 && elapsed < MAX_WALL_CLOCK_SEGMENT_SECS
            ? { position: elapsed * this.clockRate, real: elapsed }
            : NOTHING;
    }

    private add(amount: Amount): void {
        if (!this.session) return;
        this.session.position += amount.position;
        this.session.real += amount.real;
    }

    /** Add the running stretch to the session and keep counting from here. */
    private bank(): void {
        if (this.playClockStart < 0) return;
        this.add(this.measure());
        this.anchorNow();
    }

    /** Watched seconds of one kind, the running stretch included. */
    private watched(s: Session, kind: keyof Amount, currentVidTime?: number): number {
        const banked = s[kind];
        if (s !== this.session || this.playClockStart < 0) return Math.floor(banked);
        if (this.isUsingVideoTime && kind === 'position') {
            // Whole seconds of the video, so the badge ticks with the player's timestamp.
            const reference = this.resolveVideoEnd(currentVidTime ?? this.readVideoTime());
            const elapsed = Math.floor(reference) - Math.floor(this.playClockStart);
            return Math.floor(banked) + (elapsed > 0 ? elapsed : 0);
        }
        return Math.floor(banked + this.measure(currentVidTime)[kind]);
    }

    /** `real` logs the time spent; otherwise the length of video watched counts. */
    private timeKind(): keyof Amount {
        return this.hooks.config().videoTimeMode === 'real' ? 'real' : 'position';
    }

    private secsOf(s: Session): number {
        return this.watched(s, this.timeKind());
    }

    public getLiveWatched(currentVidTime?: number): number {
        return this.session ? this.watched(this.session, this.timeKind(), currentVidTime) : 0;
    }

    public getTotal(liveSecs: number = this.getLiveWatched()): number {
        return this.earlierSecs + liveSecs;
    }

    public flushPlayClock(): void {
        if (this.playClockStart < 0) return;
        const amount = this.measure();
        this.stopClock();
        this.add(amount);
    }

    /**
     * Something else took over the element (an ad break, a new source): bank the
     * content watched up to the last position seen and stop counting. Positions
     * reported from here on belong to different media, so the last known one is
     * forgotten rather than compared against.
     */
    public interruptPlayback(): void {
        if (this.playClockStart >= 0) {
            const amount = this.measure(this.lastKnownVideoTime);
            this.stopClock();
            this.add(amount);
        }
        this.lastKnownVideoTime = -1;
        this.isUserSeeking = false;
    }

    public startPlayClock(vid?: HTMLVideoElement | null): void {
        if (vid) {
            this.activeVid = vid;
        }
        if (this.playClockStart >= 0) {
            this.bank();
            return;
        }
        const now = this.readVideoTime();
        if (!Number.isNaN(now)) {
            // A session that starts within the opening seconds counts from zero.
            this.anchorToVideoTime(this.session?.position === 0 && now < 5.0 ? 0.0 : now, now);
        } else {
            this.anchorNow();
        }
    }

    /** The playback rate changed: what was played until now keeps the old one. */
    public handleRateChange(): void {
        if (this.playClockStart >= 0 && this.rate() !== this.clockRate) this.bank();
    }

    public updateBadgeLive(vid: HTMLVideoElement): void {
        const s = this.session;
        if (!s || this.isUserSeeking) {
            return;
        }
        if (this.playClockStart < 0 && !vid.paused && !vid.ended) {
            this.startPlayClock(vid);
        }
        if (vid.duration > 0) s.duration = vid.duration;

        const currentVidTime = this.readVideoTime();
        if (!Number.isNaN(currentVidTime)) {
            if (this.isUsingVideoTime && this.playClockStart >= 0 && this.lastKnownVideoTime >= 0) {
                // Jump without seek events (micro-seek, out-of-order timeupdate): bank
                // what was watched up to the jump and re-anchor. Only a running clock
                // is re-anchored — a stopped one stays stopped until playback resumes.
                const delta = currentVidTime - this.lastKnownVideoTime;
                if (delta > FORWARD_JUMP_SECS * Math.max(1, this.clockRate) || delta < -BACKWARD_JUMP_SECS) {
                    this.add(this.measure(this.lastKnownVideoTime));
                    this.anchorToVideoTime(currentVidTime);
                } else {
                    this.handleRateChange();
                }
            }
            this.lastKnownVideoTime = currentVidTime;
            s.maxPosition = Math.max(s.maxPosition, currentVidTime);
        }

        const liveSecs = this.getLiveWatched(currentVidTime);
        this.hooks.onUpdate?.(liveSecs, this.getTotal(liveSecs));
    }

    public handleSeeking(): void {
        if (this.playClockStart >= 0) {
            this.add(this.measure(this.lastKnownVideoTime));
        }
        this.stopClock();
        this.isUserSeeking = true;
    }

    public handleSeeked(vid: HTMLVideoElement): void {
        this.isUserSeeking = false;
        this.activeVid = vid;
        const now = this.readVideoTime();
        if (Number.isNaN(now)) return;

        if (vid.paused || vid.ended) {
            // Scrubbing while paused moves the position without resuming playback.
            this.stopClock();
            this.lastKnownVideoTime = now;
        } else {
            this.anchorToVideoTime(now);
        }
    }

    private reportError(message: string, err: unknown): void {
        void addDebugLog('ERROR', 'VideoTracker', message, err);
        if (import.meta.env.DEV) {
            console.error(`[NAT DEV - VideoTracker] ${message}`, err);
        }
    }
}
