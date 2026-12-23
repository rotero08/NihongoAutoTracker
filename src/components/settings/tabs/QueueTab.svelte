<!--
  ── QueueTab.svelte ──────────────────────────────────────────────────────────
  Full queue management in settings. Uses SettingsQueueItem component for individual
  items to support 1:1 visual match with original layout, interactive volume, chars,
  minutes, dates, dropdown matching, and auto-sum persistence.
-->
<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { videoQueueStorage, readingQueueStorage, stremioQueueStorage } from "@/lib/storage/queues";
  import { configStorage } from "@/lib/storage/config";
  import SettingsQueueItem from "./SettingsQueueItem.svelte";
  import UndoBar from "@/components/common/UndoBar.svelte";
  import { patchConfig } from "@/lib/api/nihongotracker";
  import { addTotals, formatTotals, pendingTotals } from "@/lib/ui/queue-view";
  import { clearQueues, sendAllQueued, type QueueType } from "@/lib/utils/queue-actions";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
    onQueueCountChange: (count: number) => void;
    onConfirm: (
      title: string,
      msg: string,
      warnKey?: string,
    ) => Promise<boolean>;
    onTabChange?: (tab: string) => void;
  }
  let { onStatus, onQueueCountChange, onConfirm, onTabChange }: Props =
    $props();

  let videoQueue: any[] = $state([]);
  let readingQueue: any[] = $state([]);
  let stremioQueue: any[] = $state([]);
  type QueueFilter = "all" | QueueType;
  let currentFilter = $state<QueueFilter>("all");
  let autoSendEOD = $state(false);
  let showQueueCount = $state(true);
  /** A confirmation was turned off with "Don't warn me again". */
  let warningsOff = $state(false);
  let isSendingAll = $state(false);
  let undoBar = $state<UndoBar | undefined>(undefined);

  const filteredReading = $derived(
    currentFilter === "all" || currentFilter === "reading" ? readingQueue : [],
  );
  const filteredVideo = $derived(
    currentFilter === "all" || currentFilter === "video" ? videoQueue : [],
  );
  const filteredStremio = $derived(
    currentFilter === "all" || currentFilter === "stremio" ? stremioQueue : [],
  );
  const total = $derived(videoQueue.length + readingQueue.length + stremioQueue.length);
  const pending = $derived(
    formatTotals(
      addTotals(
        pendingTotals(filteredReading, "reading"),
        pendingTotals(filteredVideo, "video"),
        pendingTotals(filteredStremio, "stremio"),
      ),
    ),
  );

  /** A tab per queue that has something in it; "All" only earns its place next to two of them. */
  const tabs = $derived.by(() => {
    const perType: Array<{ id: QueueFilter; label: string; count: number }> = [
      { id: "reading", label: "Reading", count: readingQueue.length },
      { id: "video", label: "Video", count: videoQueue.length },
      { id: "stremio", label: "Stremio", count: stremioQueue.length },
    ];
    const nonEmpty = perType.filter((tab) => tab.count > 0);
    return nonEmpty.length > 1
      ? [{ id: "all" as QueueFilter, label: "All", count: total }, ...nonEmpty]
      : [];
  });

  // The filtered queue can empty out (sent, cleared) while its tab is selected.
  $effect(() => {
    if (currentFilter !== "all" && !tabs.some((tab) => tab.id === currentFilter)) {
      currentFilter = "all";
    }
  });

  const filterLabel = $derived(tabs.find((tab) => tab.id === currentFilter)?.label.toLowerCase() ?? "all");
  const scopeText = $derived(currentFilter === "all" ? "all pending logs" : `all pending ${filterLabel} logs`);

  export async function load() {
    const [video, reading, stremio, cfg] = await Promise.all([
      videoQueueStorage.getValue(),
      readingQueueStorage.getValue(),
      stremioQueueStorage.getValue(),
      configStorage.getValue(),
    ]);

    videoQueue = video;
    readingQueue = reading;
    stremioQueue = stremio;
    autoSendEOD = cfg.autoSendEndOfDay ?? false;
    showQueueCount = (cfg.showQueueCountOnIcon ?? cfg.showTotalInBadge) !== false;
    warningsOff = cfg.warnSendAll === false || cfg.warnUnmatched === false;
    /* Not `total`: the tab may be gone by now, and its derived values with it. */
    onQueueCountChange(video.length + reading.length + stremio.length);
  }

  async function saveSetting(patch: Record<string, boolean>, message: string) {
    try {
      await patchConfig(patch);
      onStatus(message);
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
      await load();
    }
  }

  function toggleEOD() {
    return saveSetting(
      { autoSendEndOfDay: autoSendEOD },
      autoSendEOD ? "✓ End-of-day sending on" : "✓ End-of-day sending off",
    );
  }

  async function restoreWarnings() {
    try {
      await patchConfig({ warnSendAll: null, warnUnmatched: null });
      onStatus("✓ Warnings restored");
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
    }
    await load();
  }

  function toggleQueueCount() {
    return saveSetting(
      { showQueueCountOnIcon: showQueueCount },
      showQueueCount ? "✓ Icon count on" : "✓ Icon count off",
    );
  }

  async function sendAll() {
    const cfg = await configStorage.getValue();
    // Captured up front: the selected tab falls back to "All" as soon as its
    // queue empties, which must not widen what is being sent.
    const inScope = (type: QueueType) => currentFilter === "all" || currentFilter === type;
    const queues = {
      reading: inScope("reading") ? readingQueue : [],
      video: inScope("video") ? videoQueue : [],
      stremio: inScope("stremio") ? stremioQueue : [],
    };

    if (cfg.warnSendAll !== false) {
      const ok = await onConfirm("Send all", `Send ${scopeText} to NihongoTracker?`, "warnSendAll");
      if (!ok) return;
    }

    const hasUnmatched = queues.reading.some(
      (item) => !item.mediaId || item.mediaId === "web-reading",
    );
    if (hasUnmatched && cfg.warnUnmatched !== false) {
      const ok = await onConfirm(
        "Unmatched Media Warning",
        "There are unmatched reading logs in the queue that are not linked to any AniList entry. They will be logged as unmatched. Do you want to proceed?",
        "warnUnmatched",
      );
      if (!ok) return;
    }

    isSendingAll = true;
    try {
      const { sent, failed } = await sendAllQueued(queues);

      if (failed > 0) {
        onStatus(sent > 0 ? `⚠ Sent ${sent} logs, but ${failed} failed` : "⚠ Failed to send logs", true);
      } else if (sent > 0) {
        onStatus(`✓ Sent ${sent} ${sent === 1 ? "log" : "logs"}`);
      }
    } finally {
      isSendingAll = false;
      await load();
    }
  }

  async function clearAll() {
    const filter = currentFilter;
    const ok = await onConfirm(
      filter === "all" ? "Clear queue" : `Clear ${filterLabel} queue`,
      `Delete ${scopeText} without sending them?`,
    );
    if (!ok) return;
    const queues = (["video", "reading", "stremio"] as QueueType[]).filter(
      (type) => filter === "all" || filter === type,
    );
    try {
      const token = await clearQueues(queues);
      undoBar?.offer(token, "Queue cleared");
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
    }
    await load();
  }

  let unwatches: (() => void)[] = [];
  /** A change arrived while a field was being edited. */
  let stale = false;

  const isTyping = () => {
    const el = document.activeElement;
    return el instanceof HTMLInputElement && !["checkbox", "radio", "button"].includes(el.type);
  };

  // Reload on outside changes, but never under the user's cursor mid-edit.
  function reloadUnlessEditing() {
    if (isTyping()) stale = true;
    else load();
  }

  function reloadAfterEditing() {
    if (!stale) return;
    setTimeout(() => {
      if (!stale || isTyping()) return;
      stale = false;
      load();
    });
  }

  onMount(() => {
    load();
    unwatches = [readingQueueStorage, videoQueueStorage, stremioQueueStorage].map((queue) =>
      queue.watch(reloadUnlessEditing),
    );
    document.addEventListener("focusout", reloadAfterEditing);
  });

  onDestroy(() => {
    unwatches.forEach((unwatch) => unwatch());
    document.removeEventListener("focusout", reloadAfterEditing);
  });
</script>

<div class="tab-head">
  <h2>Queue</h2>
  {#if total > 0}
    <div class="tab-actions" id="queue-actions">
      <button
        type="button"
        id="clear-all-btn"
        class="btn btn-ghost btn-sm"
        onclick={clearAll}
        disabled={isSendingAll}>{currentFilter === "all" ? "Clear" : `Clear ${filterLabel}`}</button
      >
      <button
        type="button"
        id="send-all-btn"
        class="btn btn-amber btn-sm"
        onclick={sendAll}
        disabled={isSendingAll}>{isSendingAll ? "Sending…" : currentFilter === "all" ? "Send all" : `Send all ${filterLabel}`}</button
      >
    </div>
  {/if}
</div>
<p class="hint">
  Logs wait here until you send them, so you can fix a title, a duration or a match first.
  A total follows its sessions; a number you type yourself is kept and sent as typed.
</p>

<div class="field">
  <label class="toggle">
    <input
      type="checkbox"
      id="auto-send-end-of-day"
      class="toggle-chk"
      bind:checked={autoSendEOD}
      onchange={toggleEOD}
    />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Send the queue automatically at the end of each day
      <span class="toggle-desc">
        Runs at 23:59. If the browser is closed then, earlier days are sent the next time it starts.
        Reading logs without a match are sent unmatched.
      </span>
    </span>
  </label>
</div>
<div class="field">
  <label class="toggle">
    <input
      type="checkbox"
      id="show-queue-count"
      class="toggle-chk"
      bind:checked={showQueueCount}
      onchange={toggleQueueCount}
    />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Show the number of queued logs on the toolbar icon</span>
  </label>
</div>
{#if warningsOff}
  <p class="hint">
    Some confirmations before sending are turned off.
    <button type="button" class="restore-warnings" onclick={restoreWarnings}>Restore warnings</button>
  </p>
{/if}

{#if tabs.length > 0}
  <div class="queue-tabs" role="tablist">
    {#each tabs as tab (tab.id)}
      <button
        type="button"
        class="q-tab"
        class:active={currentFilter === tab.id}
        role="tab"
        aria-selected={currentFilter === tab.id}
        onclick={() => (currentFilter = tab.id)}
      >
        {tab.label}<span class="q-count">{tab.count}</span>
      </button>
    {/each}
  </div>
{/if}
{#if total > 0}
  <p class="pending-totals">Waiting: {pending}</p>
{/if}

<div id="queue-list">
  {#if total === 0}
    <div class="empty-state">
      <strong>Nothing waiting to be sent</strong>
      <span>
        Japanese videos you watch and pages you read are collected here. What counts is set under
        <a
          href="#video"
          onclick={(e) => {
            e.preventDefault();
            onTabChange?.("video");
          }}>Video</a
        >.
      </span>
    </div>
  {:else}
    {#each filteredReading as item (item.id)}
      <SettingsQueueItem {item} type="reading" locked={isSendingAll} {onStatus} {onConfirm} onRefresh={load} onUndoable={(t, l) => undoBar?.offer(t, l)} />
    {/each}
    {#each filteredVideo as item (item.id)}
      <SettingsQueueItem {item} type="video" locked={isSendingAll} {onStatus} {onConfirm} onRefresh={load} onUndoable={(t, l) => undoBar?.offer(t, l)} />
    {/each}
    {#each filteredStremio as item (item.id)}
      <SettingsQueueItem {item} type="stremio" locked={isSendingAll} {onStatus} {onConfirm} onRefresh={load} onUndoable={(t, l) => undoBar?.offer(t, l)} />
    {/each}
  {/if}
</div>

<UndoBar bind:this={undoBar} {onStatus} onUndone={load} />

<style>
  .restore-warnings {
    background: none;
    border: none;
    padding: 0;
    font-family: inherit;
    font-size: inherit;
    color: var(--color-accent);
    text-decoration: underline;
    cursor: pointer;
  }
  .pending-totals {
    margin-bottom: 10px;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--color-text-muted);
    font-variant-numeric: tabular-nums;
  }
  #queue-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
</style>
