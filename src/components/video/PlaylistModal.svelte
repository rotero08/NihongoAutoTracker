<!-- PlaylistModal.svelte -->
<script lang="ts">
  /**
   * ── Playlist Modal ──────────────────────────────────────────────────────────
   * Declarative list view displaying current tracks of a playlist for bulk logging.
   */

  import { DYNAMIC_LOGO_SVG } from "@/lib/ui/themes";
  import type { PlaylistRow } from "@/lib/adapters/video/youtube-playlist";

  let {
    videos,
    truncated = false,
    hideNonJp = true,
    onCancel,
    onStop,
    onSubmit,
  }: {
    videos: PlaylistRow[];
    truncated?: boolean;
    hideNonJp?: boolean;
    onCancel: () => void;
    onStop: () => void;
    onSubmit: (videos: PlaylistRow[], onProgress: (done: number, total: number) => void) => Promise<void>;
  } = $props();

  let selected = $state<Record<string, boolean>>({});
  let showOnlyJapanese = $state(true);
  let showConfirmation = $state(false);
  let progress = $state<{ done: number; total: number } | null>(null);
  let stopping = $state(false);

  $effect(() => {
    showOnlyJapanese = hideNonJp;
  });

  let visibleVideos = $derived(videos.filter((v) => !showOnlyJapanese || v.isJp));
  // Hidden rows are never logged.
  let checkedVideos = $derived(visibleVideos.filter((v) => selected[v.id]));
  // "Select All" leaves channels set to "never track" alone.
  let selectable = $derived(visibleVideos.filter((v) => !v.blocked));
  let allSelected = $derived(selectable.length > 0 && selectable.every((v) => selected[v.id]));
  let checkedMinutes = $derived(checkedVideos.reduce((total, v) => total + (v.minutes ?? 0), 0));
  let numberOf = $derived(new Map(videos.map((v, i) => [v.id, i + 1])));

  function toggleSelectAll(e: Event) {
    if (!e.isTrusted) return;
    const next = !allSelected;
    for (const v of selectable) selected[v.id] = next;
  }

  function toggleJpFilter() {
    showOnlyJapanese = !showOnlyJapanese;
    if (!showOnlyJapanese) return;
    for (const v of videos) if (!v.isJp) delete selected[v.id];
  }

  async function handleConfirmSubmit(e: Event) {
    if (!e.isTrusted || progress || checkedVideos.length === 0) return;
    progress = { done: 0, total: checkedVideos.length };
    await onSubmit($state.snapshot(checkedVideos) as PlaylistRow[], (done, total) => (progress = { done, total }));
  }

  function stop(e: Event) {
    if (!e.isTrusted) return;
    stopping = true;
    onStop();
  }

  /** Fades the edges of a title that scrolls sideways. */
  function fadeOverflow(node: HTMLElement) {
    const update = () => {
      const room = node.scrollWidth - node.clientWidth;
      let mask = "none";
      if (room > 0) {
        const left = node.scrollLeft <= 2 ? "black 0%" : "transparent 0%, black 15%";
        const right = node.scrollLeft >= room - 2 ? "black 100%" : "black 85%, transparent 100%";
        mask = `linear-gradient(to right, ${left}, ${right})`;
      }
      node.style.maskImage = mask;
      node.style.webkitMaskImage = mask;
    };
    const observer = new ResizeObserver(update);
    observer.observe(node);
    node.addEventListener("scroll", update, { passive: true });
    return {
      destroy() {
        observer.disconnect();
        node.removeEventListener("scroll", update);
      },
    };
  }
</script>

<div class="nt-modal">
  {#if progress}
    <div id="nt-playlist-progress" style="display:flex; flex-direction:column; align-items:center; gap:12px; padding:10px 0; text-align:center;">
      <div style="font-size:12px; color:var(--color-text);">
        Logging {Math.min(progress.done + 1, progress.total)}/{progress.total}...
      </div>
      <progress max={progress.total} value={progress.done} style="width:100%; accent-color:var(--color-accent);"></progress>
    </div>
    <div class="nt-modal-footer" style="margin-top: 4px;">
      <button type="button" class="nt-btn-ghost" onclick={stop} disabled={stopping}>{stopping ? "Stopping..." : "Stop"}</button>
    </div>
  {:else if !showConfirmation}
    <div class="nt-modal-header" style="margin-bottom:12px; display:flex; justify-content:space-between; align-items:center;">
      <div style="display:flex; gap:12px; align-items:center;">
        <div class="nt-logo-sq" style="border:none; display:flex; align-items:center; justify-content:center;">
          {@html DYNAMIC_LOGO_SVG}
        </div>
        <div class="nt-title-area">
          <span class="nt-brand-name">Log Playlist Videos</span>
        </div>
      </div>
      <div id="pl-top-actions" style="display:flex; gap:10px;">
        <button type="button" id="pl-toggle-jp" onclick={toggleJpFilter} style="background:none; border:none; color:var(--color-text-muted); font-size:10px; cursor:pointer; font-weight:bold; font-family:inherit;">
          {showOnlyJapanese ? "Show Non-JP" : "Hide Non-JP"}
        </button>
        <button type="button" id="pl-toggle-all" onclick={toggleSelectAll} style="background:none; border:none; color:var(--color-accent); font-size:10px; cursor:pointer; font-weight:bold; font-family:inherit;">
          {allSelected ? "Unselect All" : "Select All"}
        </button>
      </div>
    </div>

    <div id="nt-playlist-modal-list" style="max-height:300px; overflow-y:auto; overflow-x:hidden; margin-bottom:8px; display:flex; flex-direction:column; gap:4px; flex-shrink:1;">
      {#each visibleVideos as v (v.id)}
        <label class="pl-vid-row" style="display:flex; gap:4px; align-items:center; font-size:11px; cursor:pointer; padding:3px 0; width:100%; box-sizing:border-box;">
          <input
            type="checkbox"
            class="nt-pl-chk pl-vid-chk"
            checked={!!selected[v.id]}
            onchange={(e) => { if (e.isTrusted) selected[v.id] = e.currentTarget.checked; }}
            style="margin: 0 !important; padding: 0 !important; box-sizing: border-box; width: 16px !important; height: 16px !important; flex-shrink: 0; align-self: center;"
          />
          <span style="font-family:ui-monospace,SFMono-Regular,monospace; color:#8A8A9A; width:14px; text-align:right; flex-shrink:0; font-size:10px; margin-right:2px;">{numberOf.get(v.id)}.</span>
          <div class="pl-scroll-title" use:fadeOverflow style="flex:1; overflow-x:auto; white-space:nowrap; padding: 2px 0; font-size:11px; scrollbar-width:none; -ms-overflow-style:none;">
            {v.title}
          </div>
          {#if v.blocked}
            <span style="color:var(--color-text-muted); font-size:9px; flex-shrink:0;" title="This channel is set to never track">never</span>
          {:else if v.inQueue}
            <span style="color:var(--color-text-muted); font-size:9px; flex-shrink:0;" title="Already queued: logging it replaces the queued time">queued</span>
          {/if}
          <span style="color:var(--color-accent); font-family:ui-monospace,SFMono-Regular,monospace; flex-shrink:0; text-align:right; font-weight:bold; font-size:10px; min-width:32px;">{v.minutes ?? "?"} min</span>
        </label>
      {/each}
      {#if visibleVideos.length === 0}
        <div style="color:var(--color-text-muted); font-size:11px; padding:6px 0;">No Japanese videos found. Use "Show Non-JP" to see all.</div>
      {/if}
    </div>
    {#if truncated}
      <div style="color:var(--color-text-muted); font-size:10px; margin-bottom:6px;">Only the first 200 videos are listed.</div>
    {/if}

    <div class="nt-modal-footer" id="pl-footer-main" style="margin-top: 4px;">
      <button type="button" id="pl-cancel" class="nt-btn-ghost" onclick={onCancel}>Cancel</button>
      <button type="button" id="pl-submit" class="nt-btn-amber" onclick={() => (showConfirmation = true)} disabled={checkedVideos.length === 0}>Log Selected</button>
    </div>
  {:else}
    <div id="nt-playlist-confirm-layer" style="display:flex; flex-direction:column; align-items:center; gap:12px; margin-bottom:8px; padding:10px 0; text-align:center; flex-shrink:0;">
      <div style="font-size:14px; color:var(--color-text); font-weight:bold;">Confirm Logging</div>
      <div style="font-size:12px; color:var(--color-text-muted);">
        Are you sure you want to log <span id="pl-confirm-count" style="color:var(--color-accent); font-weight:bold;">{checkedVideos.length}</span> videos ({checkedMinutes} min) directly?
      </div>
    </div>

    <div class="nt-modal-footer" id="pl-footer-confirm" style="display:flex; margin-top: 4px; gap:12px;">
      <button type="button" id="pl-confirm-no" class="nt-btn-ghost" onclick={() => (showConfirmation = false)}>Go Back</button>
      <button type="button" id="pl-confirm-yes" class="nt-btn-amber" onclick={handleConfirmSubmit}>Yes, Log Them</button>
    </div>
  {/if}
</div>
