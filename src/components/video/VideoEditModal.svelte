<!-- VideoEditModal.svelte -->
<script lang="ts">
  /**
   * ── Video Edit Modal ────────────────────────────────────────────────────────
   * Renders the modal to configure manual video logging details.
   */

  import { localTodayISODate, dateInputToISO } from "@/lib/utils/time";
  import { DYNAMIC_LOGO_SVG } from "@/lib/ui/themes";
  import type { VideoModalActions, VideoModalData } from "@/lib/ui/video-modal";
  import { defaultLogMinutes, fullVideoMinutes, parseMinutes } from "./log-form";

  // Reactive svelte 5 properties
  let {
    data,
    actions,
    onClose,
  }: {
    data: VideoModalData;
    actions: VideoModalActions;
    onClose: (submitted: boolean) => void;
  } = $props();

  let videoTitle = $state("");
  let minutes = $state<number | null>(1);
  /** The field was changed by hand: it no longer follows the checkbox. */
  let edited = $state(false);
  let todayDate = $state(localTodayISODate());
  let clearEarlier = $state(true);
  let showTotal = $state(true);
  let rule = $state<VideoModalData["channelRule"]>(undefined);
  let isLogging = $state(false);

  let fullMinutes = $derived(fullVideoMinutes(data.durationSecs, data.isLive));
  let validMinutes = $derived(parseMinutes(minutes));

  // Sync prop initial values cleanly inside an effect closure to eliminate compiler warnings
  $effect(() => {
    videoTitle = data.videoTitle;
    showTotal = data.showTotal;
    rule = data.channelRule;
  });

  $effect(() => {
    if (!edited) minutes = defaultLogMinutes(data.sessionSecs, data.earlierSecs, clearEarlier);
  });

  function setMinutes(value: number) {
    edited = true;
    minutes = Math.max(1, value);
  }

  function useFullVideo(e: Event) {
    if (e.isTrusted && fullMinutes !== null) setMinutes(fullMinutes);
  }

  function setShowTotal(e: Event, value: boolean) {
    if (!e.isTrusted) return;
    showTotal = value;
    actions.onToggleShowTotal(value);
  }

  async function setRule(e: Event, value: "always" | "never") {
    if (!e.isTrusted || !actions.onChannelRule) return;
    const next = rule === value ? undefined : value;
    if (await actions.onChannelRule(next ?? null)) rule = next;
  }

  async function handleSubmit(e: Event) {
    if (!e.isTrusted || isLogging || validMinutes === null) return;
    isLogging = true;
    const done = await actions.onConfirm({
      title: videoTitle.trim() || data.videoTitle,
      minutes: validMinutes,
      date: todayDate ? dateInputToISO(todayDate) : new Date().toISOString(),
      clearEarlier: data.earlierSecs > 0 && clearEarlier,
    });
    if (done) onClose(true);
    else isLogging = false;
  }
</script>

<div class="nt-modal">
  <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:16px;">
    <div class="nt-modal-header" style="display:flex; align-items:center; gap:12px;">
      <div class="nt-logo-sq" style="border:none; display:flex; align-items:center; justify-content:center; width:32px; height:32px;">
        {@html DYNAMIC_LOGO_SVG}
      </div>
      <div class="nt-title-area" style="display:flex; flex-direction:column; gap:4px;">
        <span class="nt-brand-name" style="font-weight:bold; font-size:13px; letter-spacing:.5px;">NihongoAutoTracker</span>
        <span class="nt-badge">MANUAL LOG</span>
      </div>
    </div>
  </div>

  <div class="nt-link-row">
    <span>DISPLAY:</span>
    <button type="button" class="nt-link-btn" class:active={!showTotal} aria-pressed={!showTotal} onclick={(e) => setShowTotal(e, false)}>Session Only</button>
    <span style="color:var(--color-border-hover);">|</span>
    <button type="button" class="nt-link-btn" class:active={showTotal} aria-pressed={showTotal} onclick={(e) => setShowTotal(e, true)}>Session / Total</button>
  </div>

  {#if data.channelName && actions.onChannelRule}
    <div class="nt-link-row">
      <span>CHANNEL:</span>
      <button type="button" class="nt-link-btn" class:active={rule === "always"} aria-pressed={rule === "always"} onclick={(e) => setRule(e, "always")}>Always track</button>
      <span style="color:var(--color-border-hover);">|</span>
      <button type="button" class="nt-link-btn" class:active={rule === "never"} aria-pressed={rule === "never"} onclick={(e) => setRule(e, "never")}>Never track</button>
    </div>
  {/if}

  <div class="nt-form-group">
    <div style="display:flex; justify-content:space-between; align-items:flex-end;">
      <label for="nt-desc-input">VIDEO TITLE</label>
      <span style="font-size:9px; color:#8A8A9A; max-width:140px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title={data.channelName}>
        {data.channelName}
      </span>
    </div>
    <input type="text" id="nt-desc-input" bind:value={videoTitle} />
  </div>

  <div class="nt-form-row">
    <div class="nt-form-group">
      <label for="nt-time-input">MINUTES</label>
      <div class="nt-number-wrapper">
        <input type="number" id="nt-time-input" bind:value={minutes} min="1" oninput={() => (edited = true)} />
        <div class="nt-spin-btns">
          <button type="button" id="nt-spin-up" onclick={() => setMinutes((validMinutes ?? 0) + 1)} aria-label="Increment minutes">
            <svg width="10" height="6" viewBox="0 0 10 6" fill="none"><path d="M1 5L5 1L9 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <button type="button" id="nt-spin-down" onclick={() => setMinutes((validMinutes ?? 2) - 1)} aria-label="Decrement minutes">
            <svg width="10" height="6" viewBox="0 0 10 6" fill="none"><path d="M1 1L5 5L9 1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </div>
      </div>
      {#if fullMinutes !== null}
        <button type="button" class="nt-link-btn" style="align-self:flex-start;" onclick={useFullVideo}>Full video ({fullMinutes} min)</button>
      {/if}
    </div>
    <div class="nt-form-group">
      <label for="nt-date-input">DATE</label>
      <input type="date" id="nt-date-input" bind:value={todayDate} />
    </div>
  </div>

  {#if data.earlierSecs > 0}
    <div class="nt-modal-opt">
      <input
        type="checkbox"
        id="nt-clear-sessions"
        class="nt-pl-chk"
        checked={clearEarlier}
        onchange={(e) => { if (e.isTrusted) clearEarlier = e.currentTarget.checked; }}
      />
      <label for="nt-clear-sessions">Also clear earlier sessions ({defaultLogMinutes(data.earlierSecs, 0, false)} min)</label>
    </div>
  {/if}

  <div class="nt-modal-footer">
    <button type="button" id="nt-modal-cancel" onclick={() => onClose(false)} disabled={isLogging}>Cancel</button>
    <button type="button" id="nt-modal-submit" class="nt-btn-amber" onclick={handleSubmit} disabled={isLogging || validMinutes === null}>
      {isLogging ? 'Logging...' : 'Log Video'}
    </button>
  </div>
</div>
