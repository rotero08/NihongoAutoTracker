<!-- SettingsQueueItem.svelte -->

<script lang="ts">
  /**
   * ── SettingsQueueItem.svelte ────────────────────────────────────────────────
   * A single queued immersion entry inside the advanced dashboard settings list.
   * Restores the exact original inline collapsible sessions markup and layout.
   */

  import {
    videoQueueStorage,
    readingQueueStorage,
    stremioQueueStorage,
  } from "@/lib/storage/queues";
  import type { MediaSearchResult } from "@/lib/api/nihongotracker";
  import { parseTitleForUI } from "@/lib/utils/text-parsing";
  import { toLocalDT } from "@/lib/utils/time";
  import SearchDropdown from "@/components/popup/SearchDropdown.svelte";
  import MediaTypeSelect from "@/components/common/MediaTypeSelect.svelte";
  import SendFailure from "@/components/common/SendFailure.svelte";
  import { cancelEdit, editable } from "@/components/common/editable";
  import { bg } from "@/lib/messaging/client";
  import { storage } from "wxt/utils/storage";
  import { onMount, onDestroy } from "svelte";
  import { configStorage } from "@/lib/storage/config";
  import { addDebugLog } from "@/lib/storage/debug";
  import { SESS_CLOSED_PREFIX } from "@/lib/constants";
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
  import { getLogTypeLabel, normalizeLogType, toSearchType } from "@/lib/utils/media-type";
  import {
    buildMatchFields,
    changeStremioLogType,
    editQueueSession,
    getQueueItemSource,
    getQueueItemTitle,
    handleUnlink as unlinkQueueMedia,
    isQueueItemLinked,
    persistField,
    persistFields,
    removeQueueItem,
    removeSessionFromQueue,
    sendSessionFromQueue,
    submitQueueItem,
    type QueueType,
  } from "@/lib/utils/queue-actions";

  interface Props {
    item: any;
    type: QueueType;
    /** "Send all" is running. */
    locked?: boolean;
    onStatus: (msg: string, err?: boolean) => void;
    onConfirm: (
      title: string,
      msg: string,
      warnKey?: string,
    ) => Promise<boolean>;
    onRefresh: () => void;
    onUndoable: (token: string | undefined, label: string) => void;
  }

  let { item, type, locked = false, onStatus, onConfirm, onRefresh, onUndoable }: Props = $props();

  const QUEUE_STORES = { video: videoQueueStorage, reading: readingQueueStorage, stremio: stremioQueueStorage };

  const isRead = $derived(type === "reading");
  const isStremio = $derived(type === "stremio");
  const isSearchable = $derived(isRead || isStremio);
  let sending = $state(false);
  let isUnlinkHovered = $state(false);
  let searchDropdown = $state<SearchDropdown | undefined>(undefined);
  let titleInputEl = $state<HTMLInputElement | undefined>(undefined);
  let searchOpen = $state(false);
  let activeResultId = $state<string | undefined>(undefined);

  /* ── State for Title & Inline Volume Input ────────────────────── */
  let titleValue = $state("");
  /** The title field has the focus, so an update must not overwrite what is typed. */
  let editingTitle = false;
  $effect(() => {
    const title = getQueueItemTitle(item, type);
    if (!editingTitle) titleValue = title;
  });

  let volumeVal = $derived(Math.max(1, Number(item.volume || 1)));
  let isEditingVol = $state(false);

  /* ── Derived display values ──────────────────────────────────── */
  const displayMins = $derived(
    isRead ? Math.max(1, Math.round((item.time || 0) / 60)) : item.time || 0,
  );

  const sessions = $derived(item.sessions ?? []);
  const logType = $derived(normalizeLogType(item.logType));
  const searchType = $derived(isStremio ? toSearchType(item.logType) : "reading");
  const searchPlaceholder = $derived(
    isRead ? "Search AniList..." : isStremio ? `Search ${getLogTypeLabel(logType)}...` : "Video Title",
  );
  const defaultDateStr = $derived(
    sessions.length > 0
      ? sessions[0].date
      : item.date || new Date().toISOString(),
  );

  const displaySeason = $derived(
    Math.max(1, Number(item.season || (sessions[0]?.season) || 1))
  );
  const displayEpisode = $derived(
    Math.max(1, Number(item.episode || (sessions[0]?.episode) || 1))
  );

  const isLinked = $derived(isQueueItemLinked(item, type));
  /* A matched title is the catalogue's: typing in it only searches for another match. */
  const titleIsSearch = $derived(isSearchable && isLinked);
  const source = $derived(getQueueItemSource(item, type));
  /** Videos are keyed by their URL, which is of no use as text but makes a good link. */
  const videoUrl = $derived(
    type === "video" && /^https?:\/\//.test(item.contentTitleEnglish || "") ? item.contentTitleEnglish : "",
  );

  const send = $derived(sendView(item.send));
  const busy = $derived(sending || send.busy);
  const frozen = $derived(busy || locked);
  const sendsWhenFinished = $derived(sessions.some((s: any) => s.autoSend));

  let isSessionsOpen = $state(true);

  onMount(async () => {
    const val = await storage.getItem(`${SESS_CLOSED_PREFIX}${item.id}`);
    isSessionsOpen = val !== "1";
  });

  onDestroy(() => {
    clearTimeout(debounceTimer);
  });

  async function toggleSessionsOpen() {
    isSessionsOpen = !isSessionsOpen;
    await storage.setItem(
      `${SESS_CLOSED_PREFIX}${item.id}`,
      isSessionsOpen ? "0" : "1",
    );
  }

  /* Custom actions helper to handle dynamic focus state */
  function autofocus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  /* ── Saving ──────────────────────────────────────────────────── */

  /* Changes are sent one after another, so a send never overtakes an edit. */
  let saving: Promise<unknown> = Promise.resolve();

  function save<T>(task: () => Promise<T>): Promise<T> {
    const run = saving.then(task);
    saving = run.catch(() => {});
    return run;
  }

  const report = (err: unknown) => onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);

  const readItem = async (): Promise<any> => (await QUEUE_STORES[type].getValue()).find((x: any) => x.id === item.id);

  const countField = (field: string, min: number, stored: (n: number) => number = (n) => n) => ({
    accept: (value: string) => isCount(value, min),
    commit: (value: string) => save(() => persistField(item.id, type, field, stored(toCount(value)), onRefresh)),
    onError: report,
  });

  /** Add to a total as stored, so a value typed just before the click counts. */
  function step(field: "chars" | "time" | "episodes", delta: number, min: number) {
    save(async () => {
      const current = await readItem();
      if (!current) return;
      const inMinutes = field === "time" && isRead;
      const shown = inMinutes ? Math.round((current.time || 0) / 60) : Number(current[field] || 0);
      const next = Math.max(min, shown + delta);
      await persistField(item.id, type, field, inMinutes ? next * 60 : next, onRefresh);
    }).catch(report);
  }

  const dateField = {
    accept: (value: string) => parseDateInput(value) !== null,
    commit: (value: string) => save(() => persistField(item.id, type, "date", parseDateInput(value), onRefresh)),
    onError: report,
  };

  function setYesterday() {
    save(() => persistField(item.id, type, "date", yesterdayAt(defaultDateStr), onRefresh)).catch(report);
  }

  /* ── Title and matching ──────────────────────────────────────── */
  let debounceTimer: any;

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

    if (isRead) {
      const { volume: parsedVolume } = parseTitleForUI(fields.description);
      fields.volume = Math.max(1, item.volume || parsedVolume || 1);
    }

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

  async function handleUnlink(e: Event) {
    e.preventDefault();
    e.stopPropagation();
    await unlinkQueueMedia(item.id, type, onRefresh, onStatus);
  }

  /* Session editing */
  const sessionField = (index: number, field: "chars" | "mins", min: number) => ({
    accept: (value: string) => isCount(value, min),
    commit: (value: string) => save(() => editQueueSession(item.id, type, index, field, value, onRefresh)),
    onError: report,
  });

  const sessionDateField = (index: number) => ({
    accept: (value: string) => parseDateInput(value) !== null,
    commit: (value: string) => save(() => editQueueSession(item.id, type, index, "date", parseDateInput(value), onRefresh)),
    onError: report,
  });

  async function handleRemoveSession(sessionId: string) {
    const ok = await onConfirm(
      "Delete Session",
      "Are you sure you want to delete this session?",
    );
    if (!ok) return;

    try {
      onUndoable(await removeSessionFromQueue(item.id, sessionId, type, onRefresh), "Session removed");
    } catch (err) {
      report(err);
    }
  }

  /* ── Log Send / Delete Actions ──────────────────────────────── */
  async function whileSending(task: () => Promise<void>) {
    if (frozen) return;
    sending = true;
    try {
      await saving;
      await task();
    } catch (e: any) {
      onStatus(`⚠ Error: ${e.message || e}`, true);
      await addDebugLog(
        "ERROR",
        "SettingsQueueItem",
        `Exception during manual send for ${item.description}`,
        e,
      );
    } finally {
      sending = false;
    }
  }

  function handleSendSession(sessionIdx: number) {
    return whileSending(() => sendSessionFromQueue(item, sessionIdx, type, onRefresh, onStatus));
  }

  function handleSend() {
    return whileSending(async () => {
      // Send what is stored, not the copy this card was rendered from.
      const current = await readItem();
      if (!current) return;

      if (isRead && !isQueueItemLinked(current, type)) {
        const cfg = await configStorage.getValue();
        if (cfg.warnUnmatched !== false) {
          const ok = await onConfirm(
            "Unmatched Media Warning",
            "This reading log is not linked to any AniList entry and will be logged as unmatched. Are you sure you want to proceed?",
            "warnUnmatched",
          );
          if (!ok) return;
        }
      }

      const result = await submitQueueItem(current, type, { silent: true });
      onRefresh();
      if (!result.ok) {
        onStatus(
          result.status ? `⚠ Failed [${result.status}]: ${result.error}` : `⚠ Failed: ${result.error}`,
          true,
        );
      } else if (result.sent > 0) {
        onStatus("✓ Log sent to NihongoTracker!");
      }
    });
  }

  function handleRetry() {
    return whileSending(async () => {
      const reply = await bg({ action: "QUEUE_SEND", targets: retryTargets(item, type) });
      onRefresh();
      if (!reply.ok) onStatus(`⚠ Failed: ${reply.error}`, true);
      else if (reply.failed > 0) onStatus(`⚠ Failed: ${reply.errors[0]}`, true);
      else if (reply.sent > 0) onStatus("✓ Log sent to NihongoTracker!");
    });
  }

  async function handleRemove() {
    if (frozen) return;
    const ok = await onConfirm(
      "Delete Log",
      "Are you sure you want to delete this log?",
    );
    if (!ok) return;

    try {
      onUndoable(await removeQueueItem(type, item.id), "Log removed");
    } catch (err) {
      report(err);
    }
    onRefresh();
  }

  /* Dynamically synchronize input box sizing columns to matching values */
  let maxCharsLen = $derived(
    sessions.reduce((max: number, s: any) => Math.max(max, String(s.chars || 0).length), 1)
  );
  let maxMinsLen = $derived(
    sessions.reduce((max: number, s: any) => Math.max(max, String(Math.max(1, Math.round(s.secs / 60))).length), 1)
  );
</script>

<div class="qi" class:sending={busy} data-type={type}>
  <!-- Top row (title + spinners/volume) -->
  <div class="qi-row top-row">
    <div class="qi-search-wrap">
      {#if isSearchable}
        <svg class="qi-search-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
      {/if}
      <input
        bind:this={titleInputEl}
        class="qi-desc"
        class:searchable={isSearchable}
        type="text"
        value={titleValue}
        placeholder={searchPlaceholder}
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
      {#if isLinked}
        {#if isSearchable}
          <button
            type="button"
            class="qi-link-status"
            title="Unlink match"
            aria-label="Unlink match"
            disabled={frozen}
            onclick={handleUnlink}
            onmouseenter={() => (isUnlinkHovered = true)}
            onmouseleave={() => (isUnlinkHovered = false)}
            style={isUnlinkHovered ? "color: var(--color-error, #f0706a) !important;" : "color: var(--color-success, #3ddc84) !important;"}
          >
            {#if isUnlinkHovered}
              <svg style="width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round;" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 17H7A5 5 0 0 1 7 7h2"/>
                <path d="M15 7h2a5 5 0 1 1 0 10h-2"/>
                <line x1="8" y1="12" x2="16" y2="12"/>
                <line x1="2" y1="2" x2="22" y2="22"/>
              </svg>
            {:else}
              <svg style="width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round;" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 17H7A5 5 0 0 1 7 7h2"/>
                <path d="M15 7h2a5 5 0 1 1 0 10h-2"/>
                <line x1="8" y1="12" x2="16" y2="12"/>
              </svg>
            {/if}
          </button>
        {:else}
          <span
            class="qi-link-status video-matched"
            title="Matched"
            style="cursor:default; color:var(--color-success, #3ddc84) !important; position:absolute; right:8px; top:50%; transform:translateY(-50%)"
          >
            <svg style="width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round;" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 17H7A5 5 0 0 1 7 7h2"/>
              <path d="M15 7h2a5 5 0 1 1 0 10h-2"/>
              <line x1="8" y1="12" x2="16" y2="12"/>
            </svg>
          </span>
        {/if}
      {/if}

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

    <!-- Spinners and volume pill -->
    <div style="display:flex; gap:6px;">
      {#if isRead}
        <!-- Volume Pill button or edit input -->
        {#if isEditingVol}
          <input
            type="text"
            inputmode="numeric"
            class="qi-vol-input"
            value={volumeVal}
            use:editable={{ ...countField("volume", 1), done: () => (isEditingVol = false) }}
            use:autofocus
            aria-label="Volume number"
          />
        {:else}
          <button
            type="button"
            class="qi-vol-pill"
            title="Volume"
            disabled={frozen}
            onclick={() => (isEditingVol = true)}
          >
            Vol {volumeVal}
          </button>
        {/if}

        <!-- Chars Spinner Group -->
        <div class="qi-spin-group">
          <input
            class="qi-chars"
            type="number"
            value={item.chars || 0}
            min="0"
            readonly={frozen}
            style="--chars-len: {String(item.chars || 0).length};"
            use:editable={countField("chars", 0)}
            aria-label="Character count"
          />
          <span
            style="font-size:10px; color:var(--color-text-muted); padding-right:2px;"
            >chars</span
          >
          <div class="qi-spin-nav">
            <button
              type="button"
              class="chars-up"
              disabled={frozen}
              onclick={() => step("chars", 100, 0)}
              aria-label="Increment characters"
            >
              <svg viewBox="0 0 10 6" aria-hidden="true"
                ><polyline points="1,5 5,1 9,5" /></svg
              >
            </button>
            <button
              type="button"
              class="chars-dn"
              disabled={frozen}
              onclick={() => step("chars", -100, 0)}
              aria-label="Decrement characters"
            >
              <svg viewBox="0 0 10 6" aria-hidden="true"
                ><polyline points="1,1 5,5 9,1" /></svg
              >
            </button>
          </div>
        </div>
        {#if item.pages > 0}
          <div class="qi-spin-group">
            <input
              class="qi-pages"
              type="number"
              value={item.pages}
              min="1"
              readonly={frozen}
              use:editable={countField("pages", 1)}
              aria-label="Page count"
            />
            <span style="font-size:10px; color:var(--color-text-muted); padding-right:2px;">pages</span>
          </div>
        {/if}
      {/if}

      <!-- Minutes Spinner Group -->
      <div class="qi-spin-group">
        <input
          class="qi-mins"
          type="number"
          value={displayMins}
          min="1"
          readonly={frozen}
          use:editable={countField("time", 1, (n) => (isRead ? n * 60 : n))}
          aria-label="Minutes duration"
        />
        <span
          style="font-size:10px; color:var(--color-text-muted); padding-right:2px;"
          >min</span
        >
        <div class="qi-spin-nav">
          <button
            type="button"
            class="mins-up"
            disabled={frozen}
            onclick={() => step("time", 1, 1)}
            aria-label="Increment minutes"
          >
            <svg viewBox="0 0 10 6" aria-hidden="true"
              ><polyline points="1,5 5,1 9,5" /></svg
            >
          </button>
          <button
            type="button"
            class="mins-dn"
            disabled={frozen}
            onclick={() => step("time", -1, 1)}
            aria-label="Decrement minutes"
          >
            <svg viewBox="0 0 10 6" aria-hidden="true"
              ><polyline points="1,1 5,5 9,1" /></svg
            >
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Mid row (channel/reader metadata name & date input) -->
  <div class="qi-row mid-row">
    <span class="qi-meta" title={videoUrl ? source.label : `${source.label} ${source.detail}`.trim()}>
      {#if isRead}<span class="qi-kind">{readingKindLabel(item)}</span>{/if}
      {#if videoUrl}
        {source.label}
        <a class="qi-open" href={videoUrl} target="_blank" rel="noreferrer">Open video</a>
      {:else}
        {source.label}
        {source.detail}
      {/if}
    </span>
    {#if canMoveToYesterday([defaultDateStr, ...sessions.map((s: any) => s.date)])}
      <button type="button" class="qi-yesterday" title="Move to yesterday, at the same time" disabled={frozen} onclick={setYesterday}>
        Yesterday
      </button>
    {/if}
    <input
      type="datetime-local"
      class="qi-date-input"
      value={toLocalDT(defaultDateStr)}
      readonly={frozen}
      use:editable={dateField}
      aria-label="Log date"
    />
  </div>

  {#if isStremio}
    <div class="stremio-ep-meta">
      <MediaTypeSelect value={logType} onChange={handleLogTypeChange} disabled={frozen} />
      {#if logType !== "movie"}
      <span class="unit-lbl-sep">·</span>
      <span class="unit-lbl">Season {displaySeason}</span>
      {#if !((item.episodes > 1) || (sessions.length > 1))}
        <span class="unit-lbl-sep">·</span>
        <span class="unit-lbl">Ep {displayEpisode}</span>
      {/if}
      <span class="unit-lbl-sep">·</span>
      <div class="qi-stremio-stepper" style="display: flex; align-items: center; gap: 4px;">
        <input
          class="qi-stremio-num"
          type="number"
          min="1"
          value={Math.max(1, Number(item.episodes || 1))}
          readonly={frozen}
          use:editable={countField("episodes", 1)}
          aria-label="Episodes count"
        />
        <span class="unit-lbl">episodes watched</span>
        <div class="stepper-buttons">
          <button type="button" class="step-btn" disabled={frozen} onclick={() => step("episodes", 1, 1)} aria-label="Increment episodes"><svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,5 5,1 9,5" /></svg></button>
          <button type="button" class="step-btn" disabled={frozen} onclick={() => step("episodes", -1, 1)} aria-label="Decrement episodes"><svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,1 5,5 9,1" /></svg></button>
        </div>
      </div>
      {/if}
    </div>
  {/if}

  <!-- Collapsible Episodes list -->
  {#if sessions.length > 1}
    <div class="qi-sessions">
      <button
        type="button"
        class="session-summary"
        aria-expanded={isSessionsOpen}
        onclick={toggleSessionsOpen}
        style="list-style: none; background: none; border: none; text-align: left; width: 100%; padding: 0; cursor: pointer; display: block;"
      >
        {isSessionsOpen ? "▾" : "▸"} {isStremio ? "Episodes" : "Sessions"} ({sessions.length})
      </button>

      {#if isSessionsOpen}
        <div class="session-list">
          {#each sessions as session, i (session.id)}
            {@const label = isStremio ? `Episode ${i + 1}` : `Session ${i + 1}`}
            <div class="qi-session">
              <span class="qi-session-num" title={session.autoSend ? "Sends by itself when the video ends" : undefined}
                >{isStremio ? i + 1 : `s${i + 1}`}{session.autoSend ? "*" : ""}</span
              >

              {#if isStremio}
                <span class="stremio-static-meta">Season {session.season || 1} · Ep {session.episode || 1}</span>
                <span style="font-family: var(--font-mono, monospace) !important; font-size: 10px !important; color: var(--color-text-muted, #7a8ca5) !important; margin-left: 2px !important; margin-right: 4px !important;">·</span>
              {/if}

              {#if isRead}
                <input
                  class="qi-session-chars"
                  type="number"
                  min="0"
                  value={session.chars || 0}
                  readonly={frozen}
                  use:editable={sessionField(i, "chars", 0)}
                  aria-label={`${label} characters`}
                  style="width: {Math.min(6, maxCharsLen)}ch;"
                />
                <span style="font-size:10px; color:var(--color-text-muted);"
                  >chars</span
                >
              {/if}

              <input
                class="qi-session-mins"
                type="number"
                value={Math.max(1, Math.round(session.secs / 60))}
                min="1"
                readonly={frozen}
                use:editable={sessionField(i, "mins", 1)}
                aria-label={`${label} minutes`}
                style="width: {Math.min(4, maxMinsLen)}ch;"
              />
              <span style="font-size:10px; color:var(--color-text-muted);">min</span>

              <button
                type="button"
                class="qi-session-remove send-sess-btn"
                style="color: var(--color-accent) !important; padding: 0 4px !important; margin-left: 2px;"
                title={isStremio ? "Log episode individually" : "Log session individually"}
                aria-label={`Send ${label.toLowerCase()}`}
                disabled={frozen}
                onclick={() => handleSendSession(i)}
              >
                <svg style="width: 10px; height: 10px; fill: currentColor !important;" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
                </svg>
              </button>

              <input
                type="datetime-local"
                class="qi-session-date-input"
                style="flex: unset; width: 145px; margin-left: auto;"
                value={toLocalDT(session.date)}
                readonly={frozen}
                use:editable={sessionDateField(i)}
                aria-label={`${label} date`}
              />

              <button
                type="button"
                class="qi-session-remove"
                title="Remove"
                aria-label={`Remove ${label.toLowerCase()}`}
                disabled={frozen}
                onclick={() => handleRemoveSession(session.id)}>×</button
              >
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <SendFailure view={send} disabled={frozen} onRetry={handleRetry} />
  {#if sendsWhenFinished && !send.failure}
    <div class="qi-note">Sends by itself when the video ends</div>
  {/if}

  <!-- Bottom row (Send / Remove buttons) -->
  <div class="qi-row bot-row">
    <button type="button" class="btn btn-amber btn-sm" onclick={handleSend} disabled={frozen}
      >{busy ? "Sending…" : "Send"}</button
    >
    <button
      type="button"
      class="btn btn-ghost btn-sm"
      onclick={handleRemove}
      disabled={frozen}>Remove</button
    >
  </div>
</div>

<style>
  .qi-session-remove {
    background: none !important;
    border: none !important;
    color: var(--red, #f0706a) !important;
    cursor: pointer;
    padding: 0 4px !important;
    font-size: 12px !important;
    font-family: var(--font-mono);
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-shadow: none !important;
  }
  .qi-session-remove:hover {
    color: var(--color-error) !important;
    background: rgba(240, 112, 106, 0.08) !important;
  }
  .qi-kind {
    margin-right: 6px;
    font-size: 10px;
    color: var(--color-accent, #f0b429);
  }
  .qi-note {
    font-size: 11px;
    color: var(--color-text-muted, #7a8ca5);
  }
  .qi-yesterday {
    background: none;
    border: none;
    color: var(--color-text-muted, #7a8ca5);
    font-family: var(--font-mono, monospace);
    font-size: 11px;
    cursor: pointer;
  }
  .qi-yesterday:hover:not(:disabled) {
    color: var(--color-text, #dde4f0);
  }
  .qi-yesterday:disabled,
  .qi-session-remove:disabled,
  .step-btn:disabled,
  .qi-spin-nav button:disabled {
    opacity: 0.35 !important;
    cursor: not-allowed !important;
  }
  .qi-pages {
    width: 36px !important;
  }
  .qi-link-status {
    background: none;
    border: none;
    color: var(--color-success, #3ddc84) !important;
    font-size: 12px;
    cursor: pointer;
    margin-left: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    transition: color .15s;
    font-weight: bold;
  }
  .qi-link-status:hover {
    color: var(--color-error, #f0706a) !important;
  }
  .stremio-ep-meta {
    display: flex;
    align-items: center;
    justify-content: flex-start !important; /* Forces selectors entirely to the left */
    gap: 6px;
    margin-top: -5px !important;
    margin-bottom: -1px !important;
    padding-top: 0px !important;
    padding-bottom: 0px !important;
  }
  .stremio-ep-meta .unit-lbl {
    font-family: var(--font-mono, monospace) !important;
    font-size: 10px !important;
    color: var(--color-text-muted, #7a8ca5) !important;
  }
  .stremio-ep-meta .unit-lbl-sep {
    font-family: var(--font-mono, monospace) !important;
    font-size: 10px !important;
    color: var(--color-text-dimmed, #7a8ca5) !important;
    font-weight: bold;
  }
  .qi-stremio-num {
    text-align: center !important;
    font-size: 10px !important;
    font-family: var(--font-mono, monospace) !important;
    font-weight: bold !important;
    color: var(--color-accent, #f0b429) !important;
    background: none !important;
    border: none !important;
    outline: none !important;
    width: 14px !important;
    height: 12px !important;
    line-height: 1 !important;
    padding: 0 !important;
    margin: 0 !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    appearance: textfield !important;
    -moz-appearance: textfield !important;
  }
  .qi-stremio-num:focus-visible {
    outline: 1px solid var(--color-accent) !important;
  }
  .qi-stremio-num::-webkit-outer-spin-button,
  .qi-stremio-num::-webkit-inner-spin-button {
    -webkit-appearance: none !important;
    margin: 0 !important;
  }
  .qi-sessions {
    margin-top: 2px !important;
    padding-top: 4px !important;
    border-top: 1px solid var(--color-border, #1c2333) !important;
  }
  .qi-session-num {
    width: auto !important;
    min-width: unset !important;
    margin-right: 1px !important;
  }
  .stremio-static-meta {
    font-family: var(--font-mono, monospace) !important;
    font-size: 10px !important;
    color: var(--color-text-muted, #7a8ca5) !important;
    margin-left: 0px !important;
    margin-right: 4px !important;
  }
  .session-summary {
    font-size: 11.5px !important;
    padding-bottom: 5px !important;
    margin-bottom: 2px !important;
  }
  .stepper-buttons {
    display: flex;
    flex-direction: column;
    justify-content: center;
    height: 12px;
    margin-left: 2px;
    gap: 0px;
  }
  .stepper-buttons .step-btn {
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
    outline: none !important;
    box-shadow: none !important;
  }
  .stepper-buttons .step-btn:focus-visible {
    outline: 2px solid var(--color-accent) !important;
  }
  .stepper-buttons .step-btn:hover {
    color: var(--color-accent, #f0b429) !important;
  }
  .stepper-buttons svg {
    width: 6px !important;
    height: 3px !important;
    stroke: currentColor !important;
    stroke-width: 2.5 !important;
    fill: none !important;
    stroke-linecap: round !important;
    stroke-linejoin: round !important;
  }
  .send-sess-btn {
    background: none !important;
    border: none !important;
    color: var(--color-accent, #f0b429) !important;
    cursor: pointer !important;
    padding: 0 4px !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    opacity: 0.8 !important;
    transition: opacity 0.15s, transform 0.1s !important;
    margin-left: 2px !important;
    box-shadow: none !important;
  }
  .send-sess-btn:hover {
    opacity: 1 !important;
    background: none !important;
  }
  .send-sess-btn:active {
    transform: scale(0.9) !important;
  }
  .send-sess-btn svg {
    width: 10px !important;
    height: 10px !important;
    fill: currentColor !important;
  }
</style>
