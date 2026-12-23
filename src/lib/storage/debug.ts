/**
 * ── Debug Log Storage (RAM-Only Sliding Window) ──────────────────────────────
 *
 * Manages debug logs entirely in RAM to prevent disk write performance issues.
 * Capped at a maximum of 200 entries. Logs are managed centrally in the
 * background service worker context and accessed via message passing. Where
 * available, a copy lives in session storage (memory only) so that a restarted
 * worker keeps them.
 */

import { browser } from 'wxt/browser';
import type { DebugLogEntry } from '../types';

const SESSION_KEY = 'natDebugLogs';

// Global in-memory log buffer (only holds data in the active background runtime)
let ramLogs: DebugLogEntry[] = [];

export function getRamLogs(): DebugLogEntry[] {
  return ramLogs;
}

const sessionArea = () => (browser.storage as any)?.session as
  | { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> }
  | undefined;

let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** Copy to session storage, at most once a second. */
function persist(): void {
  if (saveTimer !== undefined) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    sessionArea()?.set({ [SESSION_KEY]: ramLogs }).catch(() => null);
  }, 1000);
}

/** Bring back the entries logged before this worker started. */
export async function restoreRamLogs(): Promise<void> {
  try {
    const stored = (await sessionArea()?.get(SESSION_KEY))?.[SESSION_KEY];
    if (Array.isArray(stored)) ramLogs = [...(stored as DebugLogEntry[]), ...ramLogs].slice(-200);
  } catch {
    /* No session storage: the logs start empty. */
  }
}

export function pushRamLog(entry: DebugLogEntry): void {
  ramLogs.push(entry);
  if (ramLogs.length > 200) {
    ramLogs.splice(0, ramLogs.length - 200);
  }
  persist();
}

export function clearRamLogs(): void {
  ramLogs = [];
  persist();
}

/**
 * Text form of whatever was attached to a log entry. Errors are the usual
 * attachment and have no enumerable fields, so `JSON.stringify` alone would
 * record every failure as "{}".
 */
function serializeLogData(data: unknown): string | undefined {
  if (!data) return undefined;
  if (typeof data === 'string') return data;
  if (data instanceof Error) {
    const status = (data as { status?: unknown }).status;
    return status ? `${data.message} (status ${status})` : data.message || data.name;
  }
  try {
    return JSON.stringify(data);
  } catch {
    /* Circular or otherwise unserialisable: fall back to its string form. */
    return String(data);
  }
}

/**
 * Add a debug log entry.
 * Redirects content script and panel logs to the background script's RAM buffer.
 *
 * @param level - Severity level: 'INFO', 'WARN', or 'ERROR'
 * @param source - Component that generated the log (e.g., 'VideoTracker')
 * @param message - Human-readable log message
 * @param data - Optional additional data
 */
export async function addDebugLog(
  level: DebugLogEntry['level'],
  source: string,
  message: string,
  data?: any,
): Promise<void> {
  const entry: DebugLogEntry = {
    level,
    source,
    message,
    data: serializeLogData(data),
    timestamp: new Date().toISOString(),
  };

  // If we are in the background page context, append directly to our RAM array
  if ((globalThis as any).__NT_APPEND_RAM_LOG__) {
    (globalThis as any).__NT_APPEND_RAM_LOG__(entry);
  } else {
    // Otherwise (content script, popup, settings tab), send a runtime message to background
    try {
      await browser.runtime.sendMessage({
        action: 'ADD_DEBUG_LOG',
        entry,
      });
    } catch {
      // Fail silently if context is invalidated or background is sleeping
    }
  }
}
