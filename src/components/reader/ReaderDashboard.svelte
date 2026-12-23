<!--
  In-reader tracker button and menu, mounted in a closed shadow root. It shows
  what the controller counts and the book's history, and changes stored data
  only through the background.
-->
<svelte:options css="injected" />

<script lang="ts">
    import { onMount, untrack } from "svelte";
    import { browser } from "wxt/browser";
    import type { MediaSearchResult } from "@/lib/api/nihongotracker";
    import { bg } from "@/lib/messaging/client";
    import type { NtHistoryLog } from "@/lib/nt/reads";
    import type { ReaderController } from "@/lib/reading/types";
    import { configStorage } from "@/lib/storage/config";
    import { readingQueueStorage } from "@/lib/storage/queues";
    import { ttuHistoryStorage, ttuLinkStorage } from "@/lib/storage/ttu";
    import {
        autoSaveEnabled,
        directSendEnabled,
        type QueuedReadingLog,
        type TrackerConfig,
        type TTUHistorySession,
        type TTULinkedBook,
    } from "@/lib/types";
    import { fmt } from "@/lib/utils/time";
    import BookLinker from "./BookLinker.svelte";
    import HistoryList from "./HistoryList.svelte";
    import {
        charsPerHour,
        groupByVolume,
        localRows,
        parseCount,
        parseDuration,
        pendingRows,
        serverRows,
        withSession,
        type HistoryRow,
    } from "./history";

    /** What this extension's controllers add to the shared interface. */
    type Controller = ReaderController & Partial<{
        sessionId(): string;
        legacyKeys(): string[];
        setVolume(volume: number): void;
        canUndoReset(): boolean;
        undoReset(): void;
    }>;

    let { controller }: { controller: Controller } = $props();

    let view = $state(untrack(() => controller.state()));
    let book = $state(untrack(() => controller.book()));
    let sessionId = $state<string | null>(untrack(() => controller.sessionId?.() ?? null));
    let canUndoReset = $state(false);

    let open = $state(false);
    let alignRight = $state(false);
    let editing = $state<"time" | "chars" | null>(null);
    let editText = $state("");
    let editInitial = "";
    let busy = $state(false);
    let message = $state<{ text: string; error: boolean } | null>(null);
    let undoToken = $state<string | null>(null);

    let cfg = $state.raw<TrackerConfig>({} as TrackerConfig);
    let links = $state.raw<Record<string, TTULinkedBook>>({});
    let localHistory = $state.raw<Record<string, TTUHistorySession[]>>({});
    let queue = $state.raw<QueuedReadingLog[]>([]);
    let server = $state.raw<{ mediaId: string; logs: NtHistoryLog[]; stale: boolean } | null>(null);
    let serverError = $state("");
    let loadingFor = $state<string | null>(null);

    let root: HTMLElement;
    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    let messageTimer: ReturnType<typeof setTimeout> | undefined;

    const keys = $derived(book.key ? [book.key, ...(controller.legacyKeys?.() ?? [])] : []);
    const link = $derived(book.key ? (links[book.key] ?? null) : null);
    const mediaId = $derived(link?.mediaId ? String(link.mediaId) : null);
    const volume = $derived(link ? Math.max(1, Number(link.volume) || 1) : book.volume);

    // NihongoTracker's logs for a linked book, or the local history without them.
    const serverLogs = $derived(server && server.mediaId === mediaId ? server.logs : null);
    const useServer = $derived(!!mediaId && (serverLogs !== null || !serverError));
    const rows = $derived(
        useServer
            ? [...serverRows(serverLogs ?? []), ...pendingRows(queue, keys, mediaId)]
            : localRows(localHistory, keys, volume),
    );
    const groups = $derived(groupByVolume(rows, volume));
    const totals = $derived(withSession(rows, { id: sessionId, chars: view.chars, timeMs: view.timeMs }));
    const historyNotice = $derived(
        !mediaId ? "" : serverError ? serverError : server?.stale ? "Offline: the last history loaded" : "",
    );

    const autoSave = $derived(autoSaveEnabled(cfg));
    const directSend = $derived(directSendEnabled(cfg));
    const hideUnavailable = $derived(cfg.hideUnavailableActions === true);
    const canSave = $derived(!autoSave);
    const canDirectSend = $derived(directSend && !!link);
    /** Jiten is laying the page out and the estimate would be wrong. */
    const blocked = $derived(view.note === "syncing" && !view.running);

    /** Under a minute a speed says nothing. */
    const speed = (chars: number, minutes: number) => (minutes >= 1 ? `${charsPerHour(chars, minutes)}/h` : "–");

    function sync() {
        const next = controller.book();
        if (next.key !== book.key) {
            message = null;
            undoToken = null;
            editing = null;
            serverError = "";
        }
        book = next;
        view = controller.state();
        sessionId = controller.sessionId?.() ?? null;
        canUndoReset = controller.canUndoReset?.() ?? false;
    }

    async function loadServer(force: boolean) {
        const id = mediaId;
        if (!id || loadingFor === id) return;
        loadingFor = id;
        const reply = await bg({ action: "NT_MEDIA_HISTORY", mediaId: id, force });
        if (loadingFor !== id) return;
        loadingFor = null;
        if (reply.ok) {
            server = { mediaId: id, logs: reply.logs, stale: !!reply.stale };
            serverError = "";
        } else {
            serverError = reply.code === "auth" ? "Check your API key: showing local history" : "Offline: showing local history";
        }
    }

    $effect(() => {
        const id = mediaId;
        if (open && id) untrack(() => {
            if (server?.mediaId !== id) void loadServer(false);
        });
    });

    function setQueue(next: QueuedReadingLog[]) {
        const before = pendingRows(queue, keys, mediaId);
        queue = next;
        if (!open || !mediaId) return;
        const after = new Set(pendingRows(next, keys, mediaId).map((row) => row.id));
        // Sent meanwhile: fetch it back from the server.
        if (before.some((row) => !after.has(row.id))) void loadServer(true);
    }

    function show(text: string, error = false) {
        clearTimeout(messageTimer);
        message = { text, error };
        messageTimer = setTimeout(() => (message = null), 8000);
    }

    onMount(() => {
        const host = (root.getRootNode() as ShadowRoot).host ?? root;
        const outside = (e: Event) => {
            if (!e.composedPath().includes(host)) open = false;
        };
        document.addEventListener("click", outside, true);

        const off = controller.subscribe(sync);
        sync();

        const unwatch = [
            configStorage.watch((value) => (cfg = value ?? ({} as TrackerConfig))),
            ttuLinkStorage.watch((value) => (links = value ?? {})),
            ttuHistoryStorage.watch((value) => (localHistory = value ?? {})),
            readingQueueStorage.watch((value) => setQueue(value ?? [])),
        ];
        void configStorage.getValue().then((value) => (cfg = value ?? ({} as TrackerConfig)));
        void ttuLinkStorage.getValue().then((value) => (links = value ?? {}));
        void ttuHistoryStorage.getValue().then((value) => (localHistory = value ?? {}));
        void readingQueueStorage.getValue().then((value) => (queue = value ?? []));

        return () => {
            off();
            for (const stop of unwatch) stop();
            document.removeEventListener("click", outside, true);
            clearTimeout(clickTimer);
            clearTimeout(messageTimer);
        };
    });

    function setOpen(next: boolean) {
        open = next;
        if (next) {
            alignRight = root.getBoundingClientRect().left + 290 > window.innerWidth;
            sync();
        } else {
            editing = null;
        }
    }

    function onButtonClick(e: MouseEvent) {
        if (!e.isTrusted || blocked) return;
        // The keyboard cannot double-click: open at once.
        if (e.detail === 0) return setOpen(!open);
        if (clickTimer) {
            clearTimeout(clickTimer);
            clickTimer = undefined;
            return; // The double click handles it.
        }
        clickTimer = setTimeout(() => {
            clickTimer = undefined;
            setOpen(!open);
        }, 200);
    }

    function onButtonDblClick(e: MouseEvent) {
        if (!e.isTrusted) return;
        e.preventDefault();
        clearTimeout(clickTimer);
        clickTimer = undefined;
        if (!blocked) controller.setRunning(!view.running);
    }

    function toggle(e: Event) {
        if (!e.isTrusted || blocked) return;
        message = null;
        controller.setRunning(!view.running);
    }

    async function reset(e: Event) {
        if (!e.isTrusted) return;
        message = null;
        await controller.reset();
        sync();
    }

    function undoReset(e: Event) {
        if (!e.isTrusted) return;
        controller.undoReset?.();
        sync();
    }

    async function save(e: Event) {
        if (!e.isTrusted || busy) return;
        busy = true;
        const result = await controller.save();
        busy = false;
        show(result.ok ? "Session queued!" : (result.error ?? "Could not save"), !result.ok);
        sync();
    }

    async function send(e: Event) {
        if (!e.isTrusted || busy) return;
        busy = true;
        show("Sending...");
        const result = await controller.directSend();
        busy = false;
        show(result.ok ? "Logged on NihongoTracker!" : (result.error ?? "Could not send"), !result.ok);
        sync();
        if (result.ok) void loadServer(true);
    }

    function openSettings(e: Event) {
        if (!e.isTrusted) return;
        const url = (browser.runtime.getURL as (path: string) => string)("/settings.html?tab=readers#readers");
        browser.runtime
            .sendMessage({ action: "OPEN_SETTINGS", tab: "readers", hash: "#readers" })
            .catch(() => window.open(url, "_blank"));
    }

    function edit(e: Event, field: "time" | "chars") {
        if (!e.isTrusted) return;
        editInitial = editText = field === "time" ? fmt(view.timeMs) : String(view.chars);
        editing = field;
    }

    /** An empty or unchanged field keeps the value (the timer may have moved on). */
    function commitEdit(e: Event) {
        if (!e.isTrusted || !editing) return;
        const field = editing;
        editing = null;
        if (editText === editInitial) return;
        const value = field === "time" ? parseDuration(editText) : parseCount(editText);
        if (value === null) return;
        if (field === "time") controller.setTimeMs(value);
        else controller.setChars(value);
        sync();
    }

    function editKey(e: KeyboardEvent) {
        if (!e.isTrusted) return;
        if (e.key === "Enter") commitEdit(e);
        else if (e.key === "Escape") editing = null;
        else return;
        e.preventDefault();
    }

    function autofocus(node: HTMLInputElement) {
        node.focus();
        node.select();
    }

    async function request(reply: Promise<{ ok: boolean; error?: string }>) {
        const result = await reply;
        if (!result.ok) show(result.error ?? "Something went wrong", true);
    }

    const linkMedia = (media: MediaSearchResult, vol: number) =>
        request(bg({ action: "BOOK_LINK", bookKey: book.key, media, volume: vol }));
    const unlinkMedia = () => request(bg({ action: "BOOK_UNLINK", bookKey: book.key }));
    function setVolume(next: number) {
        controller.setVolume?.(next);
        void request(bg({ action: "BOOK_SET_VOLUME", bookKey: book.key, volume: next }));
    }

    async function deleteRow(row: HistoryRow) {
        const reply = await bg({ action: "HISTORY_DELETE", bookKey: row.bookKey ?? book.key, sessionId: row.id });
        if (reply.ok) undoToken = reply.undoToken;
        else show(reply.error, true);
    }

    async function undoDelete(e: Event) {
        if (!e.isTrusted || !undoToken) return;
        const token = undoToken;
        undoToken = null;
        await request(bg({ action: "QUEUE_UNDO", token }));
    }

    function onDropdownKey(e: KeyboardEvent) {
        if (e.isTrusted && e.key === "Escape" && !e.defaultPrevented) setOpen(false);
    }
</script>

<div class="nt-root" bind:this={root}>
    <button
        type="button"
        id="nt-ttu-chrono-btn"
        class:nt-btn-suspended={blocked}
        onclick={onButtonClick}
        ondblclick={onButtonDblClick}
        title={blocked ? "" : "Click to open Tracker Menu or Double Click to toggle Tracker"}
        aria-label="NihongoTracker reading tracker"
        aria-expanded={open}
    >
        <svg viewBox="0 0 24 24"><path d={view.running ? "M6 19h4V5H6v14zm8-14v14h4V5h-4z" : "M8 5v14l11-7z"} /></svg>
    </button>
    {#if view.note === "syncing" && !open}
        <div class="nt-chrono-tooltip">
            {view.running
                ? "Waiting for Jiten to finish processing layout... Double-click to pause."
                : "Waiting for Jiten to finish processing layout..."}
        </div>
    {/if}

    <div id="nt-ttu-dropdown" class:open class:right={alignRight} role="dialog" aria-label="Reading tracker" tabindex="-1" onkeydown={onDropdownKey}>
        <div class="nt-ttu-dd-section">
            <div class="nt-ttu-dd-title">Current Session</div>
            <div class="nt-ttu-stats-row">
                <div class="nt-ttu-stat">
                    <span class="nt-ttu-stat-label">Time</span>
                    {#if editing === "time"}
                        <input type="text" class="nt-ttu-inline-input" aria-label="Time" bind:value={editText} onblur={commitEdit} onkeydown={editKey} use:autofocus />
                    {:else}
                        <button type="button" class="nt-ttu-btn-text nt-ttu-stat-val" onclick={(e) => edit(e, "time")} title="Edit">{fmt(view.timeMs)}</button>
                    {/if}
                </div>
                <div class="nt-ttu-stat">
                    <span class="nt-ttu-stat-label">Chars</span>
                    {#if editing === "chars"}
                        <input type="text" inputmode="numeric" class="nt-ttu-inline-input" aria-label="Characters" bind:value={editText} onblur={commitEdit} onkeydown={editKey} use:autofocus />
                    {:else}
                        <button type="button" class="nt-ttu-btn-text nt-ttu-stat-val nt-ttu-accent" onclick={(e) => edit(e, "chars")} title="Edit">{view.chars}</button>
                    {/if}
                </div>
                {#if book.mediaType === "manga"}
                    <div class="nt-ttu-stat">
                        <span class="nt-ttu-stat-label">Pages</span>
                        <span class="nt-ttu-stat-val no-hover">{view.pages}</span>
                    </div>
                {/if}
                <div class="nt-ttu-stat">
                    <span class="nt-ttu-stat-label">Speed</span>
                    <span class="nt-ttu-stat-val no-hover">{speed(view.chars, view.timeMs / 60000)}</span>
                </div>
            </div>

            <div class="nt-ttu-controls">
                <button type="button" class="nt-ttu-btn-icon primary" onclick={toggle} disabled={blocked} title={view.running ? "Pause Timer" : "Start Timer"}>
                    <svg viewBox="0 0 24 24"><path d={view.running ? "M6 19h4V5H6v14zm8-14v14h4V5h-4z" : "M8 5v14l11-7z"} /></svg>
                </button>
                <button type="button" class="nt-ttu-btn-icon" onclick={reset} title="Reset Session">
                    <svg viewBox="0 0 24 24"><path d="M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" /></svg>
                </button>
                {#if !hideUnavailable || canSave}
                    <button
                        type="button"
                        class="nt-ttu-btn-icon primary"
                        onclick={save}
                        disabled={!canSave || busy}
                        title={canSave ? "Save & Queue" : "Auto-sync is enabled (Sends automatically via Settings Queue)"}
                    >
                        <svg viewBox="0 0 24 24"><path d="M17 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14c1.1 0 2-.9 2-2V7l-4-4zm-5 16c-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3-1.34 3-3 3zm3-10H5V5h10v4z" /></svg>
                    </button>
                {/if}
                {#if !hideUnavailable || canDirectSend}
                    <button
                        type="button"
                        class="nt-ttu-btn-icon primary"
                        onclick={send}
                        disabled={!canDirectSend || busy}
                        title={canDirectSend
                            ? "Send session to NT directly"
                            : !directSend
                              ? "Direct send disabled in settings"
                              : "Link the book first to enable Direct Send"}
                    >
                        <svg class="nt-small" viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" /></svg>
                    </button>
                {/if}
                <button type="button" class="nt-ttu-btn-icon" onclick={openSettings} title="Open Tracker Settings">
                    <svg class="nt-small" viewBox="0 0 24 24"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.44-.17-.47-.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6s3.6 1.62 3.6 3.6s-1.62 3.6-3.6 3.6z" /></svg>
                </button>
            </div>

            {#if view.note === "syncing"}
                <div class="nt-ttu-sync-status">
                    <svg class="nt-ttu-spinner" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,0.12)"></circle><path d="M12 2a10 10 0 0 1 10 10"></path></svg>
                    <span>Synced with Reader — Waiting for Jiten to process layout...</span>
                </div>
            {:else if view.note === "skip-stopped"}
                <div class="nt-ttu-sync-status">
                    <span>Tracking stopped because you scrolled past a page before it could be counted. Press play when you want to continue.</span>
                </div>
            {:else if view.note === "jump-ignored"}
                <div class="nt-ttu-note">Jump not counted.</div>
            {:else if view.note === "idle-paused"}
                <div class="nt-ttu-note">Paused: no activity. Turn a page to continue.</div>
            {/if}

            {#if canUndoReset}
                <div class="nt-ttu-note">
                    Session reset. <button type="button" class="nt-ttu-undo" onclick={undoReset}>Undo</button>
                </div>
            {/if}
            {#if undoToken}
                <div class="nt-ttu-note">
                    Session deleted. <button type="button" class="nt-ttu-undo" onclick={undoDelete}>Undo</button>
                </div>
            {/if}
            {#if message}
                <div class="nt-ttu-note" class:error={message.error} role="status">{message.text}</div>
            {/if}

            {#if book.key}
                {#key book.key}
                    <BookLinker
                        {link}
                        {volume}
                        suggestion={book.title}
                        mediaType={book.mediaType}
                        onlink={linkMedia}
                        onunlink={unlinkMedia}
                        onvolume={setVolume}
                    />
                {/key}
            {/if}
        </div>

        <div class="nt-ttu-dd-section nt-ttu-totals">
            <div class="nt-ttu-dd-title">Total Book Progress</div>
            <div class="nt-ttu-stats-row nt-last">
                <div class="nt-ttu-stat">
                    <span class="nt-ttu-stat-label">Total Time</span>
                    <span class="nt-ttu-stat-val no-hover nt-ttu-accent">{Math.floor(totals.minutes)}m</span>
                </div>
                <div class="nt-ttu-stat">
                    <span class="nt-ttu-stat-label">Total Chars</span>
                    <span class="nt-ttu-stat-val no-hover nt-ttu-accent">{totals.chars}</span>
                </div>
                <div class="nt-ttu-stat">
                    <span class="nt-ttu-stat-label">Avg Speed</span>
                    <span class="nt-ttu-stat-val no-hover nt-ttu-accent">{speed(totals.chars, totals.minutes)}</span>
                </div>
            </div>
        </div>

        <HistoryList
            {groups}
            linked={!!link}
            loading={!!mediaId && loadingFor === mediaId}
            notice={historyNotice}
            ondelete={deleteRow}
            onrefresh={() => loadServer(true)}
        />
    </div>
</div>

<style>
    @keyframes -global-nt-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
    }
    @keyframes -global-nt-fade-pulse {
        0%, 100% { opacity: 0.4; }
        50% { opacity: 1; }
    }

    /* Everything is inside the closed shadow root: page styles cannot reach it. */
    .nt-root {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        font-family: var(--font-mono, var(--nt-font, sans-serif));
        font-size: 12px;
        font-weight: normal;
        letter-spacing: normal;
        line-height: normal;
        writing-mode: horizontal-tb;
        direction: ltr;
        text-align: left;
    }
    :global(.nt-root *) {
        box-sizing: border-box;
    }
    :global(.nt-root button),
    :global(.nt-root input) {
        font: inherit;
        color: inherit;
        line-height: normal;
    }
    :global(.nt-root svg) {
        display: block;
        fill: currentColor;
    }
    :global(.nt-root button:focus-visible),
    :global(.nt-root summary:focus-visible) {
        outline: 2px solid var(--color-accent, var(--nt-accent, #f0b429));
        outline-offset: 1px;
    }

    #nt-ttu-chrono-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        padding: 0;
        background: transparent;
        border: none;
        cursor: pointer;
        user-select: none;
        color: var(--color-accent, var(--nt-accent, #f0b429));
        transition: opacity 0.15s ease;
    }
    #nt-ttu-chrono-btn:hover {
        opacity: 0.7;
        color: var(--color-accent-hover, var(--nt-accentHover, #ffd060));
    }
    #nt-ttu-chrono-btn:active {
        transform: scale(0.92);
    }
    :global(#nt-ttu-chrono-btn svg) {
        width: 28px;
        height: 28px;
    }
    #nt-ttu-chrono-btn.nt-btn-suspended {
        opacity: 0.6;
        cursor: help;
    }

    .nt-chrono-tooltip {
        position: absolute;
        bottom: 38px;
        left: 0;
        z-index: 10000;
        padding: 6px 12px;
        white-space: nowrap;
        font-size: 11px;
        color: var(--color-accent, var(--nt-accent, #f5a623));
        background: rgba(20, 20, 25, 0.95);
        border: 1px solid color-mix(in srgb, var(--color-accent, var(--nt-accent, #f5a623)) 30%, transparent);
        border-radius: 4px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.6);
        pointer-events: none;
        opacity: 0;
        transform: translateY(5px);
        transition: opacity 0.2s ease, transform 0.2s ease;
    }
    #nt-ttu-chrono-btn:hover + .nt-chrono-tooltip {
        opacity: 1;
        transform: translateY(0);
    }

    #nt-ttu-dropdown {
        position: absolute;
        bottom: 100%;
        left: 0;
        z-index: 59;
        display: none;
        flex-direction: column;
        width: 280px;
        max-height: calc(100vh - 60px);
        margin-bottom: 8px;
        overflow-y: auto;
        cursor: default;
        color: var(--color-text, var(--nt-text, #fff));
        background: var(--color-surface, var(--nt-surface, #252525));
        border: 1px solid var(--color-border, var(--nt-border, #3a3a3a));
        border-radius: var(--rounded-box, var(--nt-rounded-box, 6px));
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.8);
    }
    #nt-ttu-dropdown.open {
        display: flex;
    }
    #nt-ttu-dropdown.right {
        left: auto;
        right: 0;
    }

    :global(.nt-ttu-dd-section) {
        padding: 12px;
        text-align: center;
    }
    :global(.nt-ttu-totals) {
        border-top: 1px solid var(--color-border, var(--nt-border, #3a3a3a));
        background: rgba(0, 0, 0, 0.2);
    }
    :global(.nt-ttu-dd-title) {
        font-size: 11px;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
        text-transform: uppercase;
        letter-spacing: 0.5px;
        margin-bottom: 12px;
    }
    :global(.nt-ttu-stats-row) {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 12px;
        gap: 8px;
    }
    :global(.nt-ttu-stats-row.nt-last) {
        margin-bottom: 0;
    }
    :global(.nt-ttu-stat) {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        flex: 1;
    }
    :global(.nt-ttu-stat-label) {
        font-size: 10px;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-root .nt-ttu-stat-val) {
        font-family: var(--font-mono, var(--nt-font-mono, monospace));
        font-size: 14px;
        color: var(--color-text, var(--nt-text, #fff));
        cursor: pointer;
        padding: 2px 6px;
        border-radius: 4px;
        border: 1px solid transparent;
        transition: background 0.2s;
        text-align: center;
    }
    :global(.nt-root .nt-ttu-stat-val:hover) {
        background: var(--color-surface-alt, var(--nt-surfaceAlt, #13131f));
        border-color: var(--color-border-hover, var(--nt-borderHover, #555));
    }
    :global(.nt-root .nt-ttu-accent),
    :global(.nt-ttu-chars-value) {
        color: var(--color-accent, var(--nt-accent, #f0b429));
    }
    :global(.nt-root .nt-ttu-stat-val.no-hover),
    :global(.nt-root .nt-ttu-stat-val.no-hover:hover) {
        cursor: default;
        background: transparent;
        border-color: transparent;
    }
    :global(.nt-ttu-inline-input) {
        width: 70px;
        padding: 2px 4px;
        font-size: 14px;
        text-align: center;
        background: var(--color-surface, var(--nt-surface, #1a1a1a));
        border: 1px solid var(--color-border, var(--nt-border, #555));
        border-radius: 4px;
    }
    :global(.nt-root .nt-ttu-btn-text) {
        display: inline-flex;
        align-items: center;
        margin: 0;
        padding: 0;
        background: transparent;
        border: none;
        cursor: pointer;
        text-align: inherit;
    }
    /* Editable values are as tall as the others, so the labels line up. */
    :global(.nt-root .nt-ttu-btn-text.nt-ttu-stat-val) {
        padding: 2px 6px;
        border: 1px solid transparent;
    }
    :global(.nt-root .nt-ttu-btn-text.nt-ttu-stat-val:hover) {
        border-color: var(--color-border-hover, var(--nt-borderHover, #555));
    }

    :global(.nt-ttu-controls) {
        display: flex;
        gap: 8px;
        justify-content: center;
    }
    :global(.nt-root .nt-ttu-btn-icon) {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 8px;
        background: transparent;
        border: none;
        border-radius: 50%;
        cursor: pointer;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
        transition: all 0.2s;
    }
    :global(.nt-root .nt-ttu-btn-icon.primary) {
        color: var(--color-accent, var(--nt-accent, #f0b429));
    }
    :global(.nt-root .nt-ttu-btn-icon:hover:not(:disabled)) {
        background: var(--color-surface-alt, var(--nt-surfaceAlt, #13131f));
        color: var(--color-text, var(--nt-text, #fff));
    }
    :global(.nt-root .nt-ttu-btn-icon.primary:hover:not(:disabled)) {
        color: var(--color-accent-hover, var(--nt-accentHover, #ffd060));
    }
    :global(.nt-root .nt-ttu-btn-icon:disabled) {
        opacity: 0.3;
        cursor: not-allowed;
    }
    :global(.nt-ttu-btn-icon svg) {
        width: 18px;
        height: 18px;
    }
    :global(.nt-ttu-btn-icon svg.nt-small) {
        width: 15px;
        height: 15px;
    }

    :global(.nt-ttu-sync-status) {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        margin-top: 8px;
        font-size: 10px;
        text-align: center;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
        animation: nt-fade-pulse 1.8s ease-in-out infinite;
    }
    :global(.nt-root .nt-ttu-spinner) {
        flex-shrink: 0;
        width: 12px;
        height: 12px;
        fill: none;
        stroke: currentColor;
        stroke-width: 2.5;
        stroke-linecap: round;
        animation: nt-spin 0.8s linear infinite;
    }
    :global(.nt-ttu-note) {
        margin-top: 8px;
        font-size: 10px;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-ttu-note.error) {
        color: var(--color-error, var(--nt-error, #f0706a));
    }
    :global(.nt-root .nt-ttu-undo),
    :global(.nt-root .nt-ttu-history-refresh),
    :global(.nt-root .nt-ttu-history-keep) {
        padding: 0 4px;
        background: none;
        border: none;
        cursor: pointer;
        text-decoration: underline;
        color: var(--color-accent, var(--nt-accent, #f0b429));
    }

    :global(.nt-ttu-linker) {
        margin-top: 12px;
        padding-top: 12px;
        border-top: 1px solid var(--color-border, var(--nt-border, #3a3a3a));
    }
    :global(.nt-ttu-link-compact) {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 2px 4px;
        font-size: 11px;
        border-radius: 4px;
        color: var(--color-success, var(--nt-success, #3ddc84));
        background: color-mix(in srgb, var(--color-success, var(--nt-success, #3ddc84)) 8%, var(--color-surface, #252525));
        border: 1px solid color-mix(in srgb, var(--color-success, var(--nt-success, #3ddc84)) 22%, transparent);
    }
    :global(.nt-root .nt-ttu-link-compact-inner) {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 1;
        min-width: 0;
    }
    :global(.nt-ttu-link-compact-inner span) {
        flex: 1;
        min-width: 0;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
        text-align: center;
        line-height: 1.4;
    }
    :global(.nt-ttu-link-compact-inner svg),
    :global(.nt-ttu-link-wrap svg),
    :global(.nt-ttu-unlink-btn svg) {
        flex-shrink: 0;
        width: 12px;
        height: 12px;
    }
    :global(.nt-root .nt-ttu-link-compact-inner svg),
    :global(.nt-root .nt-ttu-link-wrap svg),
    :global(.nt-root .nt-ttu-unlink-btn svg) {
        fill: none;
        stroke: currentColor;
        stroke-width: 2.5;
        stroke-linecap: round;
        stroke-linejoin: round;
    }
    :global(.nt-root .nt-ttu-link-wrap svg) {
        stroke: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-root .nt-ttu-unlink-btn) {
        display: flex;
        align-items: center;
        padding: 2px;
        background: none;
        border: none;
        cursor: pointer;
        opacity: 0.6;
    }
    :global(.nt-root .nt-ttu-unlink-btn:hover) {
        opacity: 1;
        color: var(--color-error, var(--nt-error, #f0706a));
    }
    :global(.nt-root .nt-ttu-vol-pill) {
        padding: 0 6px;
        background: transparent;
        border: none;
        cursor: pointer;
        white-space: nowrap;
        font-size: 11px;
        color: var(--color-accent, var(--nt-accent, #f0b429));
    }
    :global(.nt-root .nt-ttu-vol-input) {
        width: 36px;
        padding: 0 2px;
        font-size: 11px;
        text-align: right;
        background: transparent;
        border: none;
        border-bottom: 1px solid var(--color-accent, var(--nt-accent, #f0b429));
        outline: none;
        color: var(--color-accent, var(--nt-accent, #f0b429));
    }
    :global(.nt-ttu-link-edit) {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    :global(.nt-ttu-link-edit-row) {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    :global(.nt-ttu-link-wrap) {
        display: flex;
        align-items: center;
        flex: 1;
        min-width: 0;
        height: 26px;
        padding: 0 6px;
        border-radius: 4px;
        background: var(--color-surface-alt, var(--nt-surfaceAlt, #13131f));
        border: 1px solid var(--color-border, var(--nt-border, #3a3a3a));
    }
    :global(.nt-ttu-link-wrap:focus-within) {
        border-color: var(--color-accent, var(--nt-accent, #f0b429));
    }
    :global(.nt-root .nt-ttu-link-input) {
        flex: 1;
        min-width: 0;
        height: 100%;
        padding: 4px 6px;
        font-size: 11px;
        background: transparent;
        border: none;
        outline: none;
    }
    :global(.nt-ttu-link-results) {
        display: flex;
        flex-direction: column;
        gap: 4px;
        max-height: 140px;
        overflow-y: auto;
        margin-top: 4px;
    }
    :global(.nt-ttu-link-status) {
        padding: 4px;
        font-size: 10px;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-root .nt-ttu-link-item) {
        display: flex;
        align-items: center;
        flex-shrink: 0;
        gap: 8px;
        width: 100%;
        padding: 6px;
        border-radius: 4px;
    }
    :global(.nt-root .nt-ttu-link-item:hover) {
        background: var(--color-surface-alt, var(--nt-surfaceAlt, #13131f));
        color: var(--color-accent, var(--nt-accent, #f0b429));
    }
    :global(.nt-ttu-link-cover) {
        flex-shrink: 0;
        width: 20px;
        height: 30px;
        object-fit: cover;
        border-radius: 2px;
    }
    :global(.nt-ttu-link-nocover) {
        background: #444;
    }
    :global(.nt-ttu-link-t) {
        flex: 1;
        min-width: 0;
        font-size: 10px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    :global(.nt-ttu-history) {
        font-size: 12px;
        border-top: 1px solid var(--color-border, var(--nt-border, #3a3a3a));
    }
    :global(.nt-ttu-history summary) {
        /* Our own triangle: Firefox loads a font for the native one, and ttu
           then miscounts the next page turn. */
        display: block;
        list-style: none;
        padding: 10px 12px;
        cursor: pointer;
        user-select: none;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-ttu-history summary::-webkit-details-marker) {
        display: none;
    }
    :global(.nt-ttu-history summary::before) {
        content: "";
        display: inline-block;
        margin-right: 8px;
        border-left: 6px solid currentColor;
        border-top: 4px solid transparent;
        border-bottom: 4px solid transparent;
    }
    :global(.nt-ttu-history[open] summary::before) {
        transform: rotate(90deg);
    }
    :global(.nt-ttu-history summary:hover) {
        background: var(--color-surface-alt, var(--nt-surfaceAlt, #13131f));
        color: var(--color-text, var(--nt-text, #fff));
    }
    :global(.nt-ttu-history-list) {
        display: flex;
        flex-direction: column;
        gap: 4px;
        max-height: 180px;
        overflow-y: auto;
        padding: 0 12px 12px;
    }
    :global(.nt-ttu-history-hint) {
        display: flex;
        justify-content: space-between;
        gap: 6px;
        font-size: 10px;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-ttu-history-empty) {
        padding: 12px;
        text-align: center;
        color: var(--color-text-muted, var(--nt-muted, #777));
    }
    :global(.nt-ttu-history-volume) {
        display: flex;
        justify-content: space-between;
        margin-top: 4px;
        font-size: 10px;
        text-transform: uppercase;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-ttu-history-item) {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 4px;
        background: var(--color-surface-alt, var(--nt-surfaceAlt, #13131f));
    }
    :global(.nt-ttu-history-speed),
    :global(.nt-ttu-history-pending) {
        font-size: 10px;
        color: var(--color-text-muted, var(--nt-muted, #aaa));
    }
    :global(.nt-root .nt-ttu-history-del) {
        padding: 0 2px;
        background: none;
        border: none;
        cursor: pointer;
        opacity: 0.75;
        color: var(--color-error, var(--nt-error, #f0706a));
    }
    :global(.nt-root .nt-ttu-history-del:hover) {
        opacity: 1;
    }
</style>
