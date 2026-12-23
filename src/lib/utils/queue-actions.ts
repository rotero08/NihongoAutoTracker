/**
 * ── Queue Actions ────────────────────────────────────────────────────────────
 *
 * What the popup, the settings page and the Trakt import do to a queued item.
 * Every change and send goes through the background (`bg`), which is the only
 * writer of the queues and the only sender.
 */

import type { MediaSearchResult } from '@/lib/api/nihongotracker';
import { bg } from '@/lib/messaging/client';
import type { ItemPatch } from '@/lib/messaging/protocol';
import { readingQueueStorage, stremioQueueStorage, videoQueueStorage } from '@/lib/storage/queues';
import type { ReadingMediaType, WatchLogType } from '@/lib/types';
import { getLogTypeLabel, normalizeLogType } from '@/lib/utils/media-type';
import { stripVideoTitle } from '@/lib/utils/text-parsing';
import { notify } from '@/lib/utils/toast';

export type QueueType = "video" | "reading" | "stremio";

const UNMATCHED_READING_ID = "web-reading";

/** Throw the background's reason when a change was refused. */
function unwrap<T extends { ok: boolean; error?: string }>(reply: T): T {
  if (!reply.ok) throw new Error(reply.error || "The change could not be saved");
  return reply;
}

/** ISO form of a date value, or null when it is not a date. */
export function toIsoDate(value: unknown): string | null {
  const date = new Date(value as any);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/* ── Describing an item ───────────────────────────────────────────────────── */

/** Title shown (and edited) for a queue item. */
export function getQueueItemTitle(item: any, type: QueueType): string {
  const rawTitle = item.description || item.contentTitleNative || "Unknown Title";
  const untagged = rawTitle.replace(/^(Trakt|Stremio):\s*/, "");
  if (type === "stremio") {
    return item.contentTitleNative || item.contentTitleRomaji || item.contentTitleEnglish || untagged;
  }
  return type === "video" ? stripVideoTitle(rawTitle) : untagged;
}

/** Whether the item is tied to a NihongoTracker catalogue entry. */
export function isQueueItemLinked(item: any, type: QueueType): boolean {
  if (type === "reading") return !!(item.mediaId && item.mediaId !== UNMATCHED_READING_ID);
  if (type === "stremio") return !!(item.mediaId || item.mediaData?.contentId);
  return true;
}

/** Where the item came from, as the secondary line of a queue card. */
export function getQueueItemSource(item: any, type: QueueType): { label: string; detail: string } {
  if (type === "reading") {
    return {
      label: `${item.readerName || "Reader"} • ${item.originalTitle || item.description || item.contentTitleNative || ""}`,
      detail: "",
    };
  }
  if (type === "stremio") {
    return {
      label: `Stremio • ${item.logType ? getLogTypeLabel(item.logType) : "Trakt"}`,
      detail: `• ${item.contentTitleEnglish || item.traktType || ""}`,
    };
  }
  return {
    label: item.channelTitle || item.contentTitleNative || "YouTube",
    detail: `• ${item.contentTitleEnglish || item.channelId || ""}`,
  };
}

/* ── Editing an item ──────────────────────────────────────────────────────── */

/** Remove an item; returns the token for `undoQueueChange`. */
export async function removeQueueItem(type: QueueType, id: string): Promise<string | undefined> {
  const reply = await bg({ action: "QUEUE_REMOVE_ITEMS", items: [{ queue: type, itemId: id }] });
  unwrap(reply);
  return reply.ok ? reply.undoToken : undefined;
}

/** Empty whole queues; returns the token for `undoQueueChange`. */
export async function clearQueues(queues: QueueType[]): Promise<string | undefined> {
  const reply = await bg({ action: "QUEUE_CLEAR", queues });
  unwrap(reply);
  return reply.ok ? reply.undoToken : undefined;
}

export async function undoQueueChange(token: string): Promise<void> {
  unwrap(await bg({ action: "QUEUE_UNDO", token }));
}

const LINK_FIELDS = ["mediaId", "mediaData"];
const PATCH_FIELDS = ["title", "description", "contentTitleNative", "time", "chars", "pages", "volume", "episodes", "date"];

/**
 * Persists field changes of an item. Fields of a catalogue match go together as
 * one link or unlink; a field set to `undefined` is removed only there.
 */
export async function persistFields(
  id: string,
  type: QueueType,
  fields: Record<string, any>,
  onRefresh: () => void
) {
  if (LINK_FIELDS.some((key) => key in fields)) {
    const unlinking = fields.mediaData === undefined
      && (fields.mediaId === undefined || fields.mediaId === UNMATCHED_READING_ID);
    unwrap(await bg(unlinking
      ? { action: "QUEUE_UNLINK", queue: type, itemId: id }
      : { action: "QUEUE_LINK", queue: type, itemId: id, fields }));
  } else {
    if ("logType" in fields) {
      unwrap(await bg({ action: "QUEUE_SET_LOG_TYPE", itemId: id, logType: fields.logType }));
    }
    const patch: Record<string, unknown> = {};
    for (const key of PATCH_FIELDS) {
      if (fields[key] !== undefined) patch[key] = fields[key];
    }
    if (Object.keys(patch).length > 0) {
      unwrap(await bg({ action: "QUEUE_EDIT_ITEM", queue: type, itemId: id, patch: patch as ItemPatch }));
    }
  }
  onRefresh();
}

/**
 * Persists a field update atomically to the database.
 */
export function persistField(
  id: string,
  type: QueueType,
  field: string,
  value: any,
  onRefresh: () => void
) {
  return persistFields(id, type, { [field]: value }, onRefresh);
}

/**
 * Unlinks the matched catalogue entry from a queued log.
 */
export async function handleUnlink(
  id: string,
  type: QueueType,
  onRefresh: () => void,
  onStatusMessage: (msg: string, err?: boolean) => void
) {
  const reply = await bg({ action: "QUEUE_UNLINK", queue: type, itemId: id });
  onRefresh();
  if (reply.ok) onStatusMessage("✓ Match unlinked");
  else onStatusMessage(`⚠ ${reply.error}`, true);
}

/** A reading match keeps the kind of the picked entry, else the item's. */
function readingMatchType(item: any, result: MediaSearchResult): ReadingMediaType {
  const picked = String(result.type ?? "").toLowerCase();
  if (picked === "manga" || picked === "light-novel" || picked === "vn") return picked;
  const current = item.mediaType;
  return current && current !== "reading" ? current : "light-novel";
}

/**
 * Queue fields that tie an item to the catalogue entry picked in the search dropdown.
 */
export function buildMatchFields(item: any, type: QueueType, result: MediaSearchResult): Record<string, any> {
  const title = result.contentTitleNative || result.contentTitleEnglish || result.contentTitleRomaji || "Unknown";

  const mediaData: Record<string, any> = {
    contentId: result.contentId,
    contentTitleNative: title,
    contentTitleEnglish: result.contentTitleEnglish || undefined,
    contentTitleRomaji: result.contentTitleRomaji || undefined,
    contentImage: result.contentImage || undefined,
    coverImage: result.coverImage || undefined,
    chapters: result.chapters || undefined,
    volumes: result.volumes || undefined,
  };

  const fields: Record<string, any> = {
    description: title,
    contentTitleNative: title,
    contentTitleEnglish: result.contentTitleEnglish || item.contentTitleEnglish,
    contentTitleRomaji: result.contentTitleRomaji || item.contentTitleRomaji,
    mediaId: String(result.contentId),
    mediaData,
  };

  if (type === "reading") {
    mediaData.type = readingMatchType(item, result);
  }

  if (type === "stremio") {
    // The picked entry decides the log type: choosing a movie makes this a movie log.
    const logType = normalizeLogType(result.type, normalizeLogType(item.logType));
    fields.logType = logType;
    Object.assign(mediaData, {
      type: logType,
      episodes: result.episodes || undefined,
      episodeDuration: result.episodeDuration || undefined,
      runtime: result.runtime || undefined,
      isAdult: result.isAdult,
    });
  }

  return fields;
}

/**
 * Change what kind of media a Stremio item is logged as. A match made under
 * another type points at the wrong catalogue, so it is dropped.
 */
export async function changeStremioLogType(item: any, logType: WatchLogType, onRefresh: () => void) {
  unwrap(await bg({ action: "QUEUE_SET_LOG_TYPE", itemId: item.id, logType }));
  onRefresh();
}

const queueStores = {
  video: videoQueueStorage,
  reading: readingQueueStorage,
  stremio: stremioQueueStorage,
};

/** Edit one session of an item; its totals follow. */
export async function editQueueSession(
  itemId: string,
  type: QueueType,
  sessionIdx: number,
  field: "chars" | "mins" | "date",
  value: unknown,
  onRefresh: () => void,
) {
  const items: any[] = (await queueStores[type].getValue()) ?? [];
  const session = items.find((x) => x.id === itemId)?.sessions?.[sessionIdx];
  if (!session) return;

  const patch: { mins?: number; chars?: number; date?: string } = {};
  if (field === "chars") patch.chars = Math.max(0, Number(value) || 0);
  else if (field === "mins") patch.mins = Math.max(1, Number(value) || 1);
  else patch.date = toIsoDate(value) ?? undefined;

  unwrap(await bg({ action: "QUEUE_EDIT_SESSION", queue: type, itemId, sessionId: session.id, patch }));
  onRefresh();
}

/**
 * Remove sessions from a queue entry; the entry goes with its last session.
 * Returns the token for `undoQueueChange`.
 */
export async function removeSessionsFromQueue(itemId: string, sessionIds: string[], type: QueueType): Promise<string | undefined> {
  const reply = await bg({ action: "QUEUE_REMOVE_SESSIONS", queue: type, itemId, sessionIds });
  unwrap(reply);
  return reply.ok ? reply.undoToken : undefined;
}

/**
 * Centralized transactional helper to delete single sessions from a queue entry.
 */
export async function removeSessionFromQueue(
  itemId: string,
  sessionId: string,
  type: QueueType,
  onRefresh: () => void
) {
  const token = await removeSessionsFromQueue(itemId, [sessionId], type);
  onRefresh();
  return token;
}

/* ── Sending ──────────────────────────────────────────────────────────────── */

export interface QueueSubmitResult {
  /** Every log of the item was accepted. */
  ok: boolean;
  sent: number;
  failed: number;
  error?: string;
  status?: number;
}

/**
 * Send an item. The background removes what was accepted, so retrying can never
 * log the same session twice.
 *
 * @param options.title - Title typed in the card but not saved yet
 * @param options.auto - Retried later when the server cannot be reached
 */
export async function submitQueueItem(
  item: any,
  type: QueueType,
  options: { title?: string; silent?: boolean; auto?: boolean } = {},
): Promise<QueueSubmitResult> {
  const fail = (error: string, status?: number): QueueSubmitResult => {
    if (!options.silent) notify("Error", `Log failed: ${error.slice(0, 100)}`);
    return { ok: false, sent: 0, failed: 1, error, status };
  };

  const title = options.title?.trim();
  if (title && title !== getQueueItemTitle(item, type) && title !== item.description) {
    const edit = await bg({ action: "QUEUE_EDIT_ITEM", queue: type, itemId: item.id, patch: { title } });
    if (!edit.ok) return fail(edit.error);
  }

  const reply = await bg({ action: "QUEUE_SEND", targets: [{ queue: type, itemId: item.id }], auto: options.auto });
  if (!reply.ok) return fail(reply.error, reply.status);

  const result: QueueSubmitResult = {
    ok: reply.failed === 0,
    sent: reply.sent,
    failed: reply.failed,
    error: reply.errors[0],
    status: reply.status,
  };
  if (!options.silent) {
    if (result.failed > 0) notify("Error", `Log failed: ${(result.error ?? "").slice(0, 100)}`);
    else if (result.sent > 0) notify("Success", "Log sent to NihongoTracker!");
  }
  return result;
}

/** Send every item of the given queues in one batch. */
export async function sendAllQueued(
  queues: { reading: any[]; video: any[]; stremio: any[] },
): Promise<{ sent: number; failed: number }> {
  const targets = (["reading", "video", "stremio"] as const)
    .flatMap((queue) => queues[queue].map((item) => ({ queue, itemId: item.id as string })));
  if (targets.length === 0) return { sent: 0, failed: 0 };
  const reply = await bg({ action: "QUEUE_SEND", targets });
  return reply.ok ? { sent: reply.sent, failed: reply.failed } : { sent: 0, failed: targets.length };
}

/**
 * Submit a single session of a queue entry.
 */
export async function sendSessionFromQueue(
  item: any,
  sessionIdx: number,
  type: QueueType,
  onRefresh: () => void,
  onStatusMessage: (msg: string, err?: boolean) => void
) {
  const session = item.sessions?.[sessionIdx];
  if (!session) return;

  const reply = await bg({ action: "QUEUE_SEND", targets: [{ queue: type, itemId: item.id, sessionId: session.id }] });
  onRefresh();
  if (reply.ok && reply.failed === 0) onStatusMessage("✓ Session logged successfully");
  else onStatusMessage(`⚠ Failed: ${(reply.ok ? reply.errors[0] : reply.error) || "Unknown error"}`, true);
}
