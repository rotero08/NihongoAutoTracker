/**
 * ── Posting a Log ────────────────────────────────────────────────────────────
 *
 * `POST /logs` with an idempotency key, so a repeat after a lost answer returns
 * the log already made instead of a second one. Linked logs carry `mediaId` and
 * `mediaData`, which is all the server needs to attach the media.
 */

import { fetchNHTApi } from '../api/nihongotracker';
import { configStorage } from '../storage/config';
import type { NtLogPayload } from '../types';

const TIMEOUT_MS = 30_000;

export type PostResult =
  | { ok: true; status: number; log?: { time?: number; chars?: number } }
  | { ok: false; status?: number; error: string; code?: 'auth' | 'network' };

export async function postLog(payload: NtLogPayload, key: string): Promise<PostResult> {
  const apiKey = (await configStorage.getValue())?.apiKey;
  if (!apiKey) return { ok: false, code: 'auth', error: 'Missing API key' };

  try {
    const response = await fetchNHTApi(
      '/logs',
      {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(payload),
      },
      TIMEOUT_MS,
    );
    const text = await response.text().catch(() => '');
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      /* Not JSON: keep the text for the error message. */
    }
    if (response.ok) return { ok: true, status: response.status, log: body };
    return {
      ok: false,
      status: response.status,
      error: String(body?.message || text.slice(0, 300) || `HTTP ${response.status}`),
      code: response.status === 401 || response.status === 403 ? 'auth' : undefined,
    };
  } catch (err) {
    // fetch reports a request that got no answer as a TypeError with a browser's own wording.
    const error = err instanceof TypeError ? 'No connection to NihongoTracker' : err instanceof Error ? err.message : String(err);
    return { ok: false, code: 'network', error };
  }
}
