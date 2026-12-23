/**
 * ── Background Client ────────────────────────────────────────────────────────
 *
 * `bg(request)` sends a protocol request to the background and returns its
 * reply. It never throws: a reloaded extension or a stopped worker is an
 * `ok: false` reply. Inside the background it calls the handler directly.
 */

import { browser } from 'wxt/browser';
import type { ReplyFor, Request } from './protocol';

export interface MessageHost {
  handle(request: Request): Promise<any>;
}

export async function bg<R extends Request>(request: R): Promise<ReplyFor<R>> {
  try {
    // A plain copy: Svelte 5 $state proxies cannot be structured-cloned.
    const copy = JSON.parse(JSON.stringify(request)) as R;
    const host = (globalThis as any).__NAT_QUEUE_HOST__ as MessageHost | undefined;
    const reply = host ? await host.handle(copy) : await browser.runtime.sendMessage(copy);
    if (reply && typeof reply === 'object' && typeof (reply as { ok?: unknown }).ok === 'boolean') {
      return reply as ReplyFor<R>;
    }
    return { ok: false, error: 'No answer from the extension background' } as ReplyFor<R>;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) } as ReplyFor<R>;
  }
}
