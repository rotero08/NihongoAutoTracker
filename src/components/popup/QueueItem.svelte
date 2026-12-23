<!-- QueueItem.svelte -->
<script lang="ts">
  /**
   * ── QueueItem.svelte ──────────────────────────────────────────────────────
   * A single queued immersion entry within the popup list view.
   */

  import { toLocalDT } from "@/lib/utils/time";
  import QueueItemSessions from "./QueueItemSessions.svelte";
  import SearchDropdown from "./SearchDropdown.svelte";
  import MediaTypeSelect from "@/components/common/MediaTypeSelect.svelte";
  import SendFailure from "@/components/common/SendFailure.svelte";
  import { cancelEdit, editable } from "@/components/common/editable";
  import type { MediaSearchResult } from "@/lib/api/nihongotracker";
  import { bg } from "@/lib/messaging/client";
  import { configStorage } from "@/lib/storage/config";
  import { readingQueueStorage, stremioQueueStorage, videoQueueStorage } from "@/lib/storage/queues";
  import type { WatchLogType } from "@/lib/types";
  import {
    isCount,
    canMoveToYesterday,
    parseDateInput,
    readingKindLabel,
    readingLogType,
    retryTargets,
    sendView,
    toCount,
    yesterdayAt,
  } from "@/lib/ui/queue-view";
  import { normalizeLogType, toSearchType } from "@/lib/utils/media-type";
  import {
    buildMatchFields,
    changeStremioLogType,
    editQueueSession,
    getQueueItemSource,
    getQueueItemTitle,
    handleUnlink,
    isQueueItemLinked,
    persistField,
    persistFields,
    removeQueueItem,
    removeSessionFromQueue,
    sendSessionFromQueue,
    submitQueueItem,
    type QueueType,
  } from "@/lib/utils/queue-actions";

  let {
    item,
    type,
    locked = false,
    onStatusMessage,
    onConfirm,
    onRefresh,
    onUndoable,
  }: {
    item: any;
    type: QueueType;
    /** "Send all" is running. */
    locked?: boolean;
    onStatusMessage: (msg: string, err?: boolean) => void;
    onConfirm: (title: string, msg: string, warnKey?: string) => Promise<boolean>;
    onRefresh: () => void;
    onUndoable: (token: string | undefined, label: string) => void;
  } = $props();

  const QUEUE_STORES = { video: videoQueueStorage, reading: readingQueueStorage, stremio: stremioQueueStorage };

  let sending = $state(false);
  let titleValue = $state("");
  let titleInputEl = $state<HTMLInputElement | undefined>(undefined);
  let searchOpen = $state(false);
  let activeResultId = $state<string | undefined>(undefined);
  /** The title field has the focus, so an update must not overwrite what is typed. */
  let editingTitle = false;

  $effect(() => {
    const title = getQueueItemTitle(item, type);
    if (!editingTitle) titleValue = title;
  });

  const isRead = $derived(type === "reading");
  const isStremio = $derived(type === "stremio");
  const isSearchable = $derived(isRead || isStremio);

  const displayMins = $derived(
    isRead ? Math.max(1, Math.round((item.time || 0) / 60)) : item.time || 0,
  );
  const isLinked = $derived(isQueueItemLinked(item, type));
  /* A matched title is the catalogue's: typing in it only searches for another match. */
  const titleIsSearch = $derived(isSearchable && isLinked);

  const send = $derived(sendView(item.send));
  const busy = $derived(sending || send.busy);
  const frozen = $derived(busy || locked);

  const source = $derived(getQueueItemSource(item, type));
  /** Videos are keyed by their URL, which is of no use as text but makes a good link. */
  const videoUrl = $derived(
    type === "video" && /^https?:\/\//.test(item.contentTitleEnglish || "") ? item.contentTitleEnglish : "",
  );
  const sourceText = $derived(type === "video" ? source.label : `${source.label} ${source.detail}`.trim());

  const sessions = $derived(item.sessions ?? []);
  const logType = $derived(normalizeLogType(item.logType));
  const searchType = $derived(isStremio ? toSearchType(item.logType) : "reading");
  const defaultDateStr = $derived(
    sessions.length > 0 ? sessions[0].date : item.date || new Date().toISOString(),
  );
  const sendsWhenFinished = $derived(sessions.some((s: any) => s.autoSend));

  const displaySeason = $derived(
    Math.max(1, Number(item.season || (sessions[0]?.season) || 1))
  );
  const displayEpisode = $derived(
    Math.max(1, Number(item.episode || (sessions[0]?.episode) || 1))
  );

  const charsLength = $derived(String(item.chars || 0).length);
  const minsLength = $derived(String(displayMins || 0).length);
  const pagesLength = $derived(String(item.pages || 0).length);
  const volLength = $derived(String(Math.max(1, Number(item.volume || 1))).length);

  let searchDropdown: SearchDropdown | undefined = $state(undefined);
  let debounceTimer: any;

  /* ── Saving ───────────────────────────────────────────────────────────────── */

  /* Changes are sent one after another, so a send never overtakes an edit. */
  let saving: Promise<unknown> = Promise.resolve();

  function save<T>(task: () => Promise<T>): Promise<T> {
    const run = saving.then(task);
    saving = run.catch(() => {});
    return run;
  }

  const report = (err: unknown) => onStatusMessage(`⚠ ${err instanceof Error ? err.message : err}`, true);

  const readItem = async (): Promise<any> => (await QUEUE_STORES[type].getValue()).find((x: any) => x.id === item.id);

  const countField = (field: string, min: number, stored: (n: number) => number = (n) => n) => ({
    accept: (value: string) => isCount(value, min),
    commit: (value: string) => save(() => persistField(item.id, type, field, stored(toCount(value)), onRefresh)),
    onError: report,
  });

  const dateField = {
    accept: (value: string) => parseDateInput(value) !== null,
    commit: (value: string) => save(() => persistField(item.id, type, "date", parseDateInput(value), onRefresh)),
    onError: report,
  };

  function setYesterday() {
    save(() => persistField(item.id, type, "date", yesterdayAt(defaultDateStr), onRefresh)).catch(report);
  }

  /* ── Title and matching ───────────────────────────────────────────────────── */

  function handleTitleInput(e: Event) {
    const val = (e.target as HTMLInputElement).value;
    titleValue = val;

    if (isSearchable) {
      clearTimeout(debounceTimer);
      if (val.trim().length < 2) {
        searchDropdown?.close();
        return;
      }
      debounceTimer = setTimeout(() => searchDropdown?.search(val.trim()), 500);
    }
  }

  function handleTitleFocus() {
    editingTitle = true;
    if (isSearchable && titleValue.trim().length >= 2) {
      searchDropdown?.search(titleValue.trim());
    }
  }

  function handleTitleDone(saved: boolean) {
    editingTitle = false;
    clearTimeout(debounceTimer);
    searchDropdown?.close();
    if (!saved) titleValue = getQueueItemTitle(item, type);
  }

  async function handleSearchSelect(result: MediaSearchResult) {
    const fields = buildMatchFields(item, type, result);
    cancelEdit(titleInputEl);
    titleInputEl?.blur();
    titleValue = fields.description;
    try {
      await save(() => persistFields(item.id, type, fields, onRefresh));
    } catch (err) {
      titleValue = getQueueItemTitle(item, type);
      report(err);
    }
  }

  /** Switch what a Stremio item is logged as, then search the matching catalogue. */
  async function handleLogTypeChange(next: WatchLogType) {
    try {
      await save(() => changeStremioLogType(item, next, onRefresh));
    } catch (err) {
      report(err);
      return;
    }
    titleInputEl?.focus();
    if (titleValue.trim().length >= 2) {
      searchDropdown?.search(titleValue.trim(), toSearchType(next));
    }
  }

  /* ── Sending and removing ─────────────────────────────────────────────────── */

  async function whileSending(task: () => Promise<void>) {
    if (frozen) return;
    sending = true;
    try {
      await saving;
      await task();
    } catch (err) {
      report(err);
    } finally {
      sending = false;
    }
  }

  function handleSend() {
    return whileSending(async () => {
      // Send what is stored, not the copy this card was rendered from.
      const current = await readItem();
      if (!current) return;

      if (type === "reading" && !isQueueItemLinked(current, type) && (await configStorage.getValue()).warnUnmatched !== false) {
        const proceed = await onConfirm(
          "Unmatched Media Warning",
          "This reading log is not linked to any AniList entry and will be logged as unmatched. Are you sure you want to proceed?",
          "warnUnmatched"
        );
        if (!proceed) return;
      }

      await submitQueueItem(current, type);
      onRefresh();
    });
  }

  function handleRetry() {
    return whileSending(async () => {
      const reply = await bg({ action: "QUEUE_SEND", targets: retryTargets(item, type) });
      onRefresh();
      if (!reply.ok) onStatusMessage(`⚠ Failed: ${reply.error}`, true);
      else if (reply.failed > 0) onStatusMessage(`⚠ Failed: ${reply.errors[0]}`, true);
      else if (reply.sent > 0) onStatusMessage("✓ Log sent to NihongoTracker!");
    });
  }

  function handleSendSession(sessionIdx: number) {
    return whileSending(() => sendSessionFromQueue(item, sessionIdx, type, onRefresh, onStatusMessage));
  }

  async function handleDelete() {
    if (frozen) return;
    const proceed = await onConfirm("Delete Log", "Are you sure you want to delete this pending log?");
    if (!proceed) return;

    try {
      onUndoable(await removeQueueItem(type, item.id), "Log removed");
    } catch (err) {
      report(err);
    }
    onRefresh();
  }

  async function handleRemoveSession(sessionId: string) {
    const proceed = await onConfirm("Delete Session", "Are you sure you want to delete this session?");
    if (!proceed) return;

    try {
      onUndoable(await removeSessionFromQueue(item.id, sessionId, type, onRefresh), "Session removed");
    } catch (err) {
      report(err);
    }
  }

  function handleSessionChange(sessionIdx: number, field: "chars" | "mins" | "date", val: string) {
    return save(() => editQueueSession(item.id, type, sessionIdx, field, val, onRefresh));
  }

  function stepEpisodes(delta: number) {
    save(async () => {
      const current = await readItem();
      if (current) {
        await persistField(item.id, type, "episodes", Math.max(1, Number(current.episodes || 1) + delta), onRefresh);
      }
    }).catch(report);
  }
</script>

<div class="qi" class:sending={busy} data-type={type}>
  <div class="qi-title-row">
    <div class="qi-search-wrap">
      {#if isSearchable}
        <svg class="qi-search-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
      {/if}
      <input
        bind:this={titleInputEl}
        class="ghost-input qi-title"
        class:searchable={isSearchable}
        type="text"
        value={titleValue}
        title={item.description || item.contentTitleNative}
        readonly={frozen}
        autocomplete="off"
        oninput={handleTitleInput}
        onfocus={handleTitleFocus}
        use:editable={{
          accept: (value) => !titleIsSearch && value.trim() !== "",
          commit: (value) => save(() => persistField(item.id, type, "title", value.trim(), onRefresh)),
          revert: (original) => (titleValue = original),
          done: handleTitleDone,
          onError: report,
          onKey: (e) => searchDropdown?.handleKey(e) ?? false,
        }}
        role={isSearchable ? "combobox" : undefined}
        aria-label={isSearchable ? "Title, or search for a match" : "Item title"}
        aria-autocomplete={isSearchable ? "list" : undefined}
        aria-expanded={isSearchable ? searchOpen : undefined}
        aria-controls={isSearchable ? `matches-${item.id}` : undefined}
        aria-activedescendant={activeResultId}
      />
      {#if isSearchable}
        <SearchDropdown
          bind:this={searchDropdown}
          bind:expanded={searchOpen}
          bind:activeId={activeResultId}
          id={`matches-${item.id}`}
          {searchType}
          mediaType={readingLogType(item)}
          hint={titleIsSearch ? "Pick a result to change the match, or unlink to type your own title." : ""}
          onSelect={handleSearchSelect}
        />
      {/if}
    </div>
    {#if videoUrl}
      <a class="qi-action" href={videoUrl} target="_blank" rel="noreferrer" title="Open video" aria-label="Open video">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          <polyline points="15 3 21 3 21 9" />
          <line x1="10" y1="14" x2="21" y2="3" />
        </svg>
      </a>
    {:else if isLinked && isSearchable}
      <button
        type="button"
        class="qi-action qi-link-status"
        title="Matched — click to unlink"
        aria-label="Unlink match"
        disabled={frozen}
        onclick={() => handleUnlink(item.id, type, onRefresh, onStatusMessage)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 17H7A5 5 0 0 1 7 7h2" />
          <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
          <line x1="8" y1="12" x2="16" y2="12" />
        </svg>
      </button>
    {/if}
    <button type="button" class="qi-action qi-del" title="Remove from queue" aria-label="Remove from queue" disabled={frozen} onclick={handleDelete}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    </button>
  </div>

  <div class="qi-meta-row">
    {#if isRead}
      <input
        class="ghost-num qi-chars-num"
        type="number"
        min="0"
        value={item.chars || 0}
        readonly={frozen}
        style="width: {charsLength + 0.5}ch !important;"
        use:editable={countField("chars", 0)}
        aria-label="Character count"
      />
      <span class="unit-lbl">chars</span>
    {/if}
    <input
      class="ghost-num qi-time-num"
      type="number"
      min="1"
      value={displayMins}
      title="Total minutes"
      readonly={frozen}
      style="width: {minsLength + 0.5}ch !important;"
      use:editable={countField("time", 1, (n) => (isRead ? n * 60 : n))}
      aria-label="Duration in minutes"
    />
    <span class="unit-lbl">min</span>
    {#if isRead && item.pages > 0}
      <input
        class="ghost-num qi-pages-num"
        type="number"
        min="1"
        value={item.pages}
        readonly={frozen}
        style="width: {pagesLength + 0.5}ch !important;"
        use:editable={countField("pages", 1)}
        aria-label="Page count"
      />
      <span class="unit-lbl">pages</span>
    {/if}
    {#if isRead}
      <input
        class="ghost-num num-vol qi-vol"
        type="number"
        min="1"
        value={Math.max(1, Number(item.volume || 1))}
        title="Volume"
        readonly={frozen}
        style="width: {volLength + 0.5}ch !important;"
        use:editable={countField("volume", 1)}
        aria-label="Volume number"
      />
      <span class="unit-lbl">vol</span>
    {/if}
    <span class="qi-meta-sep">·</span>
    <div class="qi-mid">
      {#if isRead}<span class="qi-kind">{readingKindLabel(item)}</span>{/if}
      <span class="qi-channel" title={sourceText}>{sourceText}</span>
    </div>
    {#if isStremio}
      <div style="flex-basis: 100%; height: 0;"></div>
      <div class="stremio-meta-row">
        <MediaTypeSelect value={logType} onChange={handleLogTypeChange} disabled={frozen} />
      </div>
    {/if}
    {#if isStremio && logType !== "movie"}
      <div style="flex-basis: 100%; height: 0;"></div>
      <div class="stremio-meta-row">
        <span>Season {displaySeason}</span>
        {#if !((item.episodes > 1) || (sessions.length > 1))}
          <span>·</span>
          <span>Ep {displayEpisode}</span>
        {/if}
        <span>·</span>
        <div class="qi-stremio-stepper" style="display: flex; align-items: center; gap: 4px;">
          <input
            class="qi-episodes-num"
            type="number"
            min="1"
            value={Math.max(1, Number(item.episodes || 1))}
            readonly={frozen}
            use:editable={countField("episodes", 1)}
            aria-label="Episodes count"
          />
          <span>episodes watched</span>
          <div class="stepper-nav">
            <button type="button" onclick={() => stepEpisodes(1)} disabled={frozen} aria-label="Increment episodes">
              <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,5 5,1 9,5" /></svg>
            </button>
            <button type="button" onclick={() => stepEpisodes(-1)} disabled={frozen} aria-label="Decrement episodes">
              <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,1 5,5 9,1" /></svg>
            </button>
          </div>
        </div>
      </div>
    {/if}
  </div>

  <SendFailure view={send} disabled={frozen} onRetry={handleRetry} />
  {#if sendsWhenFinished && !send.failure}
    <div class="qi-note">Sends by itself when the video ends</div>
  {/if}

  <div class="qi-foot">
    <input
      class="ghost-date qi-date"
      type="datetime-local"
      value={toLocalDT(defaultDateStr)}
      readonly={frozen}
      use:editable={dateField}
      aria-label="Log date"
    />
    {#if canMoveToYesterday([defaultDateStr, ...sessions.map((s: any) => s.date)])}
      <button type="button" class="qi-yesterday" title="Move to yesterday, at the same time" disabled={frozen} onclick={setYesterday}>
        Yesterday
      </button>
    {/if}
    <button type="button" class="qi-send" onclick={handleSend} disabled={frozen}>{busy ? "Sending…" : "Send"}</button>
  </div>

  <QueueItemSessions
    {sessions}
    itemId={item.id}
    isReading={isRead}
    isStremio={isStremio}
    {frozen}
    onRemoveSession={handleRemoveSession}
    onSessionChange={handleSessionChange}
    onSendSession={handleSendSession}
    onError={report}
  />
</div>

<style>
  .ghost-num {
    padding: 0 !important;
    margin: 0 !important;
    border: none !important;
    outline: none !important;
    background: none !important;
    min-width: unset !important;
    box-shadow: none !important;
  }
  .ghost-num:focus-visible,
  .qi-episodes-num:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--color-accent) 70%, transparent) !important;
    outline-offset: 1px;
  }
  .qi-kind {
    flex-shrink: 0;
    margin-right: 5px;
    font-size: 10px;
    color: var(--color-accent, #f0b429);
    opacity: 0.85;
  }
  .qi-note {
    margin-top: 4px;
    font-size: 11px;
    color: var(--color-text-muted, #7a8ca5);
  }
  .qi-yesterday {
    margin-right: auto;
    padding: 2px 4px;
    background: none;
    border: none;
    border-radius: 3px;
    color: var(--color-text-muted, #7a8ca5);
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  .qi-yesterday:hover:not(:disabled) {
    color: var(--color-text, #dde4f0);
    background: color-mix(in srgb, var(--color-text) 7%, transparent);
  }
  .qi-action:disabled,
  .qi-yesterday:disabled,
  .stepper-nav button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .stremio-meta-row {
    display: flex;
    align-items: center;
    font-family: var(--font-mono, monospace) !important;
    font-size: 11px !important;
    color: var(--color-text-muted, #7a8ca5) !important;
    gap: 4px;
    margin-top: 6px;
  }
  .stremio-meta-row span {
    font-family: var(--font-mono, monospace) !important;
    font-size: 11px !important;
    color: var(--color-text-dimmed, #7a8ca5) !important;
  }
  .qi-episodes-num {
    width: 14px;
    font-family: var(--font-mono, monospace) !important;
    font-size: 11px !important;
    font-weight: bold !important;
    color: var(--color-accent, #f0b429) !important;
    background: none !important;
    border: none !important;
    outline: none !important;
    text-align: right !important;
    padding: 0 !important;
    margin: 0 !important;
    appearance: textfield !important;
    -moz-appearance: textfield !important;
  }
  .qi-episodes-num::-webkit-outer-spin-button,
  .qi-episodes-num::-webkit-inner-spin-button {
    -webkit-appearance: none !important;
    margin: 0 !important;
  }
  .stepper-nav {
    display: flex;
    flex-direction: column;
    justify-content: center;
    height: 12px;
    margin-left: 2px;
    gap: 0px;
  }
  .stepper-nav button {
    background: none !important;
    border: none !important;
    padding: 0 !important;
    color: var(--color-text-dimmed, #7a8ca5) !important;
    cursor: pointer !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    height: 5px !important;
    width: 10px !important;
    transition: color 0.15s;
    line-height: 1 !important;
    box-shadow: none !important;
  }
  .stepper-nav button:hover {
    color: var(--color-accent, #f0b429) !important;
  }
  .stepper-nav svg {
    width: 6px !important;
    height: 3px !important;
    stroke: currentColor !important;
    stroke-width: 2.5 !important;
    fill: none !important;
    stroke-linecap: round !important;
    stroke-linejoin: round !important;
  }
</style>
