<!-- StremioTab.svelte -->
<script lang="ts">
  /**
   * ── Stremio Tab Settings ────────────────────────────────────────────────────
   * Connects and synchronises Stremio watched history using Trakt synchronization.
   * Every change is saved as it is made.
   */

  import { onDestroy, onMount } from "svelte";
  import { configStorage } from "@/lib/storage/config";
  import { patchConfig } from "@/lib/api/nihongotracker";
  import {
    cancelTraktDeviceAuth,
    disconnectTrakt,
    getPendingTraktAuth,
    pollTraktDeviceAuth,
    startTraktDeviceAuth,
    type PendingTraktAuth,
    type StremioImportResult,
  } from "@/lib/api/trakt";
  import { bg } from "@/lib/messaging/client";
  import type { TrackerConfig } from "@/lib/types";
  import { stepValue } from "@/lib/utils/math";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
  }

  let { onStatus }: Props = $props();

  let enabled = $state(false);
  let clientId = $state("");
  let clientSecret = $state("");
  let tokenSet = $state(false);
  let queueMode = $state<"queue" | "auto">("queue");
  let pollMinutes = $state(5);
  let japaneseOnly = $state(true);
  let pending = $state<PendingTraktAuth | null>(null);
  let isImporting = $state(false);
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  const isConnected = $derived(enabled && tokenSet);

  function apply(cfg: TrackerConfig) {
    enabled = cfg.stremioEnabled === true;
    clientId = cfg.traktClientId || "";
    clientSecret = cfg.traktClientSecret || "";
    tokenSet = Boolean(cfg.traktAccessToken);
    queueMode = cfg.stremioQueueMode || "queue";
    pollMinutes = Number(cfg.stremioPollMinutes ?? 5);
    japaneseOnly = cfg.stremioJapaneseOnly !== false;
  }

  async function load() {
    apply(await configStorage.getValue());
    // A sign-in started before the tab was closed is picked up again.
    const waiting = await getPendingTraktAuth();
    if (waiting) {
      resume(waiting);
      await checkAuth();
    }
  }

  async function save(announce = true) {
    const cfg = await configStorage.getValue();
    const id = clientId.trim();
    // Tokens belong to the Trakt app that issued them.
    if (id !== (cfg.traktClientId ?? "")) {
      finishAuth();
      await disconnectTrakt();
      tokenSet = false;
    }
    const activatedAt =
      enabled && (cfg.stremioEnabled !== true || !cfg.stremioActivatedAt)
        ? new Date().toISOString()
        : cfg.stremioActivatedAt;
    await patchConfig({
      stremioEnabled: enabled,
      traktClientId: id || null,
      // Saved as typed: emptying the field removes the secret.
      traktClientSecret: clientSecret.trim() || null,
      stremioQueueMode: queueMode,
      stremioPollMinutes: Math.max(1, Math.round(Number(pollMinutes) || 5)),
      stremioJapaneseOnly: japaneseOnly,
      stremioActivatedAt: activatedAt ?? null,
    });
    if (announce) onStatus("✓ Stremio settings saved");
  }

  const saveNow = () => save().catch((error) => onStatus(error.message, true));

  function stepPoll(direction: "up" | "down") {
    pollMinutes = stepValue(pollMinutes, direction);
    saveNow();
  }

  function resume(auth: PendingTraktAuth) {
    clearInterval(pollTimer);
    pending = auth;
    pollTimer = setInterval(checkAuth, Math.max(5, auth.interval) * 1000);
  }

  function finishAuth() {
    clearInterval(pollTimer);
    pending = null;
  }

  async function startAuth() {
    try {
      await save(false);
      resume(await startTraktDeviceAuth());
      onStatus("✓ Trakt code created");
    } catch (error: any) {
      onStatus(error.message, true);
    }
  }

  async function checkAuth() {
    const auth = pending;
    if (!auth || checking) return;
    checking = true;
    try {
      if (Date.now() >= auth.expiresAt) {
        finishAuth();
        await cancelTraktDeviceAuth();
        onStatus("The Trakt code expired. Authorize Trakt again.", true);
      } else if ((await pollTraktDeviceAuth(auth.deviceCode)) === "authorized") {
        finishAuth();
        tokenSet = true;
        onStatus("✓ Trakt authorized");
      }
    } catch (error: any) {
      finishAuth();
      // Another settings tab may have completed this sign-in first.
      if ((await configStorage.getValue()).traktAccessToken) tokenSet = true;
      else onStatus(error.message, true);
    } finally {
      checking = false;
    }
  }

  async function cancelAuth() {
    finishAuth();
    await cancelTraktDeviceAuth();
  }

  async function disconnect() {
    finishAuth();
    try {
      await disconnectTrakt();
      tokenSet = false;
      onStatus("✓ Trakt disconnected");
    } catch (error: any) {
      onStatus(error.message, true);
    }
  }

  function importSummary(result: StremioImportResult): string {
    const parts = [`Checked ${result.checked}`, `${result.imported} new`, `${result.filteredOut} filtered`];
    if (result.sent) parts.push(`${result.sent} sent`);
    if (result.failed) parts.push(`${result.failed} failed (kept in the queue)`);
    if (result.unresolved) parts.push(`${result.unresolved} not looked up yet (will retry)`);
    return `✓ ${parts.join(", ")}`;
  }

  async function importNow() {
    isImporting = true;
    try {
      await save(false);
      // Run by the background; an explicit import downloads the history even if nothing looks new.
      const reply = await bg({ action: "TRAKT_IMPORT" });
      if (!reply.ok) throw new Error(reply.error);
      onStatus(importSummary(reply.result));
    } catch (error: any) {
      onStatus(error.message, true);
    } finally {
      isImporting = false;
    }
  }

  let unwatch: (() => void) | undefined;
  onMount(() => {
    load().catch((error) => onStatus(error.message, true));
    // The background drops tokens Trakt no longer accepts.
    unwatch = configStorage.watch((cfg) => (tokenSet = Boolean(cfg?.traktAccessToken)));
  });
  onDestroy(() => {
    clearInterval(pollTimer);
    unwatch?.();
  });
</script>

<div class="tab-head">
  <h2>Stremio</h2>
</div>

<p class="hint">
  Stremio support uses Trakt watched history. Nothing is imported unless this module is enabled, the browser is open and Trakt is connected.
</p>

<div class="stremio-status-card" class:is-connected={isConnected}>
  <div class="stremio-status-dot"></div>
  <div class="stremio-status-content">
    <div class="stremio-status-title">
      {isConnected ? "Trakt Active" : "Trakt Inactive"}
    </div>
    <div class="stremio-status-desc">
      {#if isConnected}
        Polling watched history every {Math.max(1, Number(pollMinutes || 5))}m
      {:else if pending}
        Waiting for the code to be entered on trakt.tv
      {:else if enabled}
        Enter your Client ID and click Authorize Trakt
      {:else}
        Enable Stremio integration above to begin
      {/if}
    </div>
  </div>
</div>

<div class="field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={enabled} onchange={saveNow} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    Enable Stremio via Trakt
  </label>
</div>

<div id="auto-config" style:opacity={enabled ? 1 : 0.55}>
  <div class="info-box">
    Create a Trakt API app at
    <a href="https://trakt.tv/oauth/applications/new" target="_blank" rel="noreferrer" style="color: var(--color-accent);">
      trakt.tv/oauth/applications/new
    </a>. Use redirect URI <code style="color: var(--color-text);">urn:ietf:wg:oauth:2.0:oob</code>, then paste the Client ID below.
    <br /><br />
    Trakt will show an "Insecure redirect URIs" warning for that value. It is safe to ignore: this extension signs in with a code you enter on trakt.tv and never uses a redirect.
    <br /><br />
    New Trakt apps show the client secret as "Not issued". That is expected: only the Client ID is needed.
  </div>

  <div class="field">
    <label for="trakt-client-id">Trakt Client ID</label>
    <input id="trakt-client-id" class="input" bind:value={clientId} onchange={saveNow} placeholder="Paste your Trakt client ID" />
  </div>
  <div class="field">
    <label for="trakt-client-secret">Trakt Client Secret (older apps only)</label>
    <input id="trakt-client-secret" class="input" type="password" bind:value={clientSecret} onchange={saveNow} placeholder={'Leave blank if Trakt shows "Not issued"'} />
  </div>

  <div class="field">
    <div style="font-size: 12px; font-weight: 700; margin-bottom: 8px;">When Trakt finds a watched episode</div>
    <div class="thresh-row">
      <label class="thresh-opt">
        <input type="radio" bind:group={queueMode} value="queue" onchange={saveNow} />
        Add to queue
      </label>
      <label class="thresh-opt">
        <input type="radio" bind:group={queueMode} value="auto" onchange={saveNow} />
        Send automatically
      </label>
    </div>
  </div>

  <div class="field" style="display:grid; grid-template-columns: 1fr 1fr; gap: 12px;">
    <div>
      <label for="stremio-poll-minutes">Poll every minutes</label>
      <div class="thresh-spinner">
        <input id="stremio-poll-minutes" class="input" type="number" min="1" bind:value={pollMinutes} onchange={saveNow} />
        <div class="thresh-spin-btns">
          <button type="button" class="thresh-spin-up" onclick={() => stepPoll('up')} aria-label="Increment poll minutes" title="Increment">
            <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,5 5,1 9,5" /></svg>
          </button>
          <button type="button" class="thresh-spin-dn" onclick={() => stepPoll('down')} aria-label="Decrement poll minutes" title="Decrement">
            <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,1 5,5 9,1" /></svg>
          </button>
        </div>
      </div>
    </div>
  </div>

  <div class="field">
    <label class="toggle">
      <input type="checkbox" class="toggle-chk" bind:checked={japaneseOnly} onchange={saveNow} />
      <span class="toggle-track"><span class="toggle-thumb"></span></span>
      Only import Japanese-original media
    </label>
  </div>

  <div class="field" style="display:flex; gap: 8px; align-items:center; flex-wrap:wrap;">
    <button class="btn btn-ghost btn-sm" onclick={startAuth} disabled={!clientId.trim()}>Authorize Trakt</button>
    <button class="btn btn-ghost btn-sm" onclick={importNow} disabled={isImporting || !isConnected}>
      {isImporting ? "Checking..." : "Import Now"}
    </button>
    {#if tokenSet}
      <button class="btn btn-ghost btn-sm" onclick={disconnect}>Disconnect Trakt</button>
    {/if}
    <span style="font-size:11px; color: var(--color-text-muted);">
      Trakt connection: {tokenSet ? "authorized" : "not authorized"}
    </span>
  </div>

  {#if pending}
    <div class="info-box">
      Open <a href={pending.verificationUrl} target="_blank" rel="noreferrer" style="color: var(--color-accent);">{pending.verificationUrl.replace(/^https?:\/\//, "")}</a> and enter <strong>{pending.userCode}</strong>.
      <button class="btn btn-ghost btn-sm" style="margin-left: 8px;" onclick={cancelAuth}>Cancel</button>
    </div>
  {/if}
</div>

<style>
  .stremio-status-card {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    border-radius: 6px;
    background: rgba(240, 112, 106, 0.06);
    border: 1px solid rgba(240, 112, 106, 0.15);
    margin-bottom: 16px;
  }
  .stremio-status-card.is-connected {
    background: rgba(61, 220, 132, 0.06);
    border-color: rgba(61, 220, 132, 0.15);
  }
  .stremio-status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--color-error, #f0706a);
  }
  .stremio-status-card.is-connected .stremio-status-dot {
    background: var(--color-success, #3ddc84);
  }
  .stremio-status-content {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .stremio-status-title {
    font-size: 12px;
    font-weight: bold;
    color: var(--color-text, #dde4f0);
  }
  .stremio-status-desc {
    font-size: 11px;
    color: var(--color-text-muted, #7a8ca5);
  }
</style>
