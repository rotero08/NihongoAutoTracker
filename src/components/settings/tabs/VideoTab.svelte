<!-- VideoTab.svelte -->
<script lang="ts">
  /**
   * ── Video Tab Settings ──────────────────────────────────────────────────────
   * Configures automatic logging thresholds and display rules on video hosts.
   */

  import { onDestroy } from "svelte";
  import { configStorage } from "@/lib/storage/config";
  import { patchConfig } from "@/lib/api/nihongotracker";
  import { bg } from "@/lib/messaging/client";
  import type { ConfigPatch } from "@/lib/messaging/protocol";
  import type { ChannelRule } from "@/lib/types";
  import { channelKeyOf } from "@/lib/utils/youtube-classification";
  import CustomSelect from "@/components/common/CustomSelect.svelte";
  import { stepValue } from "@/lib/utils/math";
  import {
    clampThresholdValue,
    getAutoSendThreshold,
    getQueueThreshold,
    isAutoSendEnabled,
    QUEUE_THRESHOLD_DEFAULTS,
    SEND_THRESHOLD_DEFAULTS,
    THRESHOLD_LIMITS,
  } from "@/lib/utils/video-thresholds";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
    onConfirm: (title: string, msg: string) => Promise<boolean>;
  }
  let { onStatus, onConfirm }: Props = $props();

  let autoSend = $state(false);
  let threshType = $state("time");
  let threshPct = $state(95);
  let threshMin = $state(30);
  let queueThreshType = $state("time");
  let queueThreshPct = $state(5);
  let queueThreshMin = $state(1);
  let hideButtons = $state(false);
  let hideIfNotJp = $state(false);
  let hideMusic = $state(false);
  let logMusicVideos = $state(false);
  let logSubtitledVideos = $state(false);
  let enablePlaylist = $state(true);
  let playlistHideNonJp = $state(true);
  let hidePlaylistBadgeIcon = $state(false);
  let showTotal = $state("total");
  let timeMode = $state<"video" | "real">("video");
  let channelRules = $state.raw<Record<string, ChannelRule>>({});
  let newChannel = $state("");
  let newChannelRule = $state<ChannelRule["rule"]>("always");

  const channels = $derived(
    Object.entries(channelRules)
      .map(([key, value]) => ({ key, rule: value.rule, name: value.name || key.replace(/^name:/, "") }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );

  const badgeDisplayOptions = [
    { value: "session", label: "This session only" },
    { value: "total", label: "This session / total queued for the video" },
  ];

  export async function load() {
    const cfg = (await configStorage.getValue()) as any;
    // Resolved by the same helpers the tracker enforces, so this tab can never
    // show a threshold other than the one in effect.
    const send = getAutoSendThreshold(cfg);
    const queue = getQueueThreshold(cfg);
    autoSend = isAutoSendEnabled(cfg);
    threshType = send.type;
    threshPct = send.type === "percent" ? send.value : SEND_THRESHOLD_DEFAULTS.percent;
    threshMin = send.type === "time" ? send.value : SEND_THRESHOLD_DEFAULTS.time;
    queueThreshType = queue.type;
    queueThreshPct = queue.type === "percent" ? queue.value : QUEUE_THRESHOLD_DEFAULTS.percent;
    queueThreshMin = queue.type === "time" ? queue.value : QUEUE_THRESHOLD_DEFAULTS.time;
    hideButtons = cfg.hideButtons ?? false;
    hideIfNotJp = cfg.hideIfNotJapanese ?? false;
    hideMusic = cfg.hideMusic ?? false;
    logMusicVideos = cfg.logMusicVideos ?? false;
    logSubtitledVideos = cfg.logSubtitledVideos ?? false;
    enablePlaylist = cfg.enablePlaylistLogger ?? true;
    playlistHideNonJp = cfg.playlistHideNonJapanese ?? true;
    hidePlaylistBadgeIcon = cfg.hidePlaylistBadgeIcon ?? false;
    showTotal = (cfg.showTotalInBadge ?? true) ? "total" : "session";
    timeMode = cfg.videoTimeMode === "real" ? "real" : "video";
    channelRules = cfg.channelRules ?? {};
  }

  /* The player and the playlist logger add channel rules while this tab is open. */
  const unwatch = configStorage.watch((value) => {
    channelRules = value?.channelRules ?? {};
  });
  onDestroy(unwatch);

  async function save(patch: ConfigPatch, message: string) {
    try {
      await patchConfig(patch);
      onStatus(message);
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
    }
  }

  async function setChannelRule(channelKey: string, rule: ChannelRule["rule"] | null, name?: string) {
    const reply = await bg({ action: "CHANNEL_RULE_SET", channelKey, name, rule });
    if (!reply.ok) onStatus(`⚠ ${reply.error}`, true);
    else onStatus(rule === null ? "✓ Channel rule removed" : "✓ Channel rule saved");
    channelRules = (await configStorage.getValue()).channelRules ?? {};
  }

  async function addChannel() {
    const text = newChannel.trim();
    const isId = /^UC[\w-]{22}$/.test(text);
    const key = channelKeyOf(isId ? text : null, text);
    if (!key) return;
    await setChannelRule(key, newChannelRule, isId ? undefined : text);
    newChannel = "";
  }

  async function persist() {
    // Bring typed values back into range (a cleared field or a 0 would otherwise
    // be stored as "queue everything immediately").
    threshPct = clampThresholdValue("percent", threshPct, SEND_THRESHOLD_DEFAULTS.percent);
    threshMin = clampThresholdValue("time", threshMin, SEND_THRESHOLD_DEFAULTS.time);
    queueThreshPct = clampThresholdValue("percent", queueThreshPct, QUEUE_THRESHOLD_DEFAULTS.percent);
    queueThreshMin = clampThresholdValue("time", queueThreshMin, QUEUE_THRESHOLD_DEFAULTS.time);
    await save(
      {
        autoSend,
        logMode: autoSend ? "auto" : "manual",
        thresholdType: threshType as "time" | "percent",
        thresholdValue: threshType === "percent" ? threshPct : threshMin,
        queueThresholdType: queueThreshType as "time" | "percent",
        queueThresholdValue: queueThreshType === "percent" ? queueThreshPct : queueThreshMin,
        hideButtons,
        hideIfNotJapanese: hideIfNotJp,
        hideMusic,
        logMusicVideos,
        logSubtitledVideos,
        videoTimeMode: timeMode,
        enablePlaylistLogger: enablePlaylist,
        playlistHideNonJapanese: playlistHideNonJp,
        hidePlaylistBadgeIcon,
        showTotalInBadge: showTotal === "total",
      },
      "✓ Saved",
    );
  }

  async function reset() {
    const ok = await onConfirm(
      "Reset video settings",
      "Restore the default video settings? Your channel rules are kept.",
    );
    if (!ok) return;
    await save(
      {
        autoSend: false,
        logMode: "manual",
        thresholdType: "time",
        thresholdValue: SEND_THRESHOLD_DEFAULTS.time,
        queueThresholdType: "time",
        queueThresholdValue: QUEUE_THRESHOLD_DEFAULTS.time,
        hideButtons: false,
        hideIfNotJapanese: false,
        hideMusic: false,
        logMusicVideos: false,
        logSubtitledVideos: false,
        videoTimeMode: "video",
        enablePlaylistLogger: true,
        playlistHideNonJapanese: true,
        hidePlaylistBadgeIcon: false,
        showTotalInBadge: true,
      },
      "✓ Video settings reset",
    );
    await load();
  }

  load();
</script>

<div class="tab-head"><h2>Video</h2></div>
<p class="hint">How YouTube videos are tracked. Changes are saved as you make them.</p>

<div class="field">
  <span class="label">Add a video to the queue after
    <span class="label-val">{queueThreshType === "percent" ? queueThreshPct + "%" : queueThreshMin + " min"}</span>
  </span>
  <div class="thresh-row">
    <label class="thresh-opt">
      <input type="radio" name="queue-thresh-type" value="time" bind:group={queueThreshType} onchange={persist} /> Minutes watched
    </label>
    <label class="thresh-opt">
      <input type="radio" name="queue-thresh-type" value="percent" bind:group={queueThreshType} onchange={persist} /> Percentage watched
    </label>
  </div>
  <div class="thresh-value">
  {#if queueThreshType === "percent"}
    <input type="range" id="queue-thresh-pct-range" class="slider" min={THRESHOLD_LIMITS.percent.min} max={THRESHOLD_LIMITS.percent.max} step="1" bind:value={queueThreshPct} onchange={persist} aria-label="Queue threshold percentage" />
    <div class="slider-ticks"><span>{THRESHOLD_LIMITS.percent.min}%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
  {:else}
    <div class="thresh-spinner">
      <input type="number" id="queue-thresh-min" class="input" min={THRESHOLD_LIMITS.time.min} bind:value={queueThreshMin} onchange={persist} />
      <div class="thresh-spin-btns">
        <button type="button" class="thresh-spin-up" onclick={() => { queueThreshMin = stepValue(queueThreshMin, 'up'); persist(); }} aria-label="Increase queue threshold" title="Increase">
          <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,5 5,1 9,5" /></svg>
        </button>
        <button type="button" class="thresh-spin-dn" onclick={() => { queueThreshMin = stepValue(queueThreshMin, 'down'); persist(); }} aria-label="Decrease queue threshold" title="Decrease">
          <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,1 5,5 9,1" /></svg>
        </button>
      </div>
    </div>
  {/if}
  </div>
</div>

<div class="field">
  <span class="label">Time that gets logged</span>
  <div class="thresh-row">
    <label class="thresh-opt">
      <input type="radio" name="time-mode" value="video" bind:group={timeMode} onchange={persist} /> Video time
    </label>
    <label class="thresh-opt">
      <input type="radio" name="time-mode" value="real" bind:group={timeMode} onchange={persist} /> Time spent watching
    </label>
  </div>
  <p class="hint">At 2x speed, 20 minutes of video are logged as 20 minutes of video time, or as 10 minutes of watching.</p>
</div>

<div class="field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={autoSend} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Send straight to NihongoTracker, skipping the queue
      <span class="toggle-desc">You lose the chance to review or edit a log before it is sent.</span>
    </span>
  </label>
</div>

<div id="auto-config" class:dim-block={!autoSend}>
  <div class="field">
    <span class="label">Send the log after
      <span class="label-val">{threshType === "percent" ? threshPct + "%" : threshMin + " min"}</span>
    </span>
    <div class="thresh-row">
      <label class="thresh-opt">
        <input type="radio" name="thresh-type" value="time" bind:group={threshType} onchange={persist} /> Minutes watched
      </label>
      <label class="thresh-opt">
        <input type="radio" name="thresh-type" value="percent" bind:group={threshType} onchange={persist} /> Percentage watched
      </label>
    </div>
    <div class="thresh-value">
    {#if threshType === "percent"}
      <input type="range" id="thresh-pct-range" class="slider" min={THRESHOLD_LIMITS.percent.min} max={THRESHOLD_LIMITS.percent.max} step="1" bind:value={threshPct} onchange={persist} aria-label="Send threshold percentage" />
    <div class="slider-ticks"><span>{THRESHOLD_LIMITS.percent.min}%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
    {:else}
      <div class="thresh-spinner">
      <input type="number" id="thresh-min" class="input" min={THRESHOLD_LIMITS.time.min} bind:value={threshMin} onchange={persist} />
      <div class="thresh-spin-btns">
        <button type="button" class="thresh-spin-up" onclick={() => { threshMin = stepValue(threshMin, 'up'); persist(); }} aria-label="Increase send threshold" title="Increase">
          <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,5 5,1 9,5" /></svg>
        </button>
        <button type="button" class="thresh-spin-dn" onclick={() => { threshMin = stepValue(threshMin, 'down'); persist(); }} aria-label="Decrease send threshold" title="Decrease">
          <svg viewBox="0 0 10 6" aria-hidden="true"><polyline points="1,1 5,5 9,1" /></svg>
        </button>
      </div>
    </div>
    {/if}
    </div>
  </div>
</div>

<div class="sub-head"><h3>What gets logged</h3></div>
<p class="hint">Only videos with Japanese audio are tracked. Detection is best-effort: when a video cannot be told apart, it is logged rather than dropped.</p>

<div class="field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={logMusicVideos} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Log music videos
      <span class="toggle-desc">Off by default. Includes lyric videos, covers and karaoke tracks.</span>
    </span>
  </label>
</div>
<div class="field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={logSubtitledVideos} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Log videos subtitled in another language
      <span class="toggle-desc">Off by default. Covers translated clips and uploads marked as subbed (EN Sub, Sub Español…), since reading along is not listening practice.</span>
    </span>
  </label>
</div>

<div class="sub-head"><h3>Channels</h3></div>
<p class="hint">Channels always or never tracked, whatever the language detection says.</p>

<div class="field">
  {#if channels.length}
    <div class="site-list">
      {#each channels as channel (channel.key)}
        <div class="site-item">
          <span class="site-item-host channel-name" title={channel.name}>{channel.name}</span>
          <select
            class="channel-rule"
            aria-label="Rule for {channel.name}"
            value={channel.rule}
            onchange={(e) => setChannelRule(channel.key, e.currentTarget.value as ChannelRule["rule"], channelRules[channel.key]?.name)}
          >
            <option value="always">Always</option>
            <option value="never">Never</option>
          </select>
          <button type="button" class="channel-remove" onclick={() => setChannelRule(channel.key, null)} aria-label="Remove the rule for {channel.name}">×</button>
        </div>
      {/each}
    </div>
  {/if}
  <div class="add-site-row">
    <input
      type="text"
      class="input"
      placeholder="Channel name, exactly as YouTube shows it"
      aria-label="Channel name or ID"
      bind:value={newChannel}
      onkeydown={(e) => e.key === "Enter" && !e.isComposing && addChannel()}
    />
    <select class="channel-rule" aria-label="Rule for the new channel" bind:value={newChannelRule}>
      <option value="always">Always</option>
      <option value="never">Never</option>
    </select>
    <button type="button" class="btn btn-ghost btn-sm" onclick={addChannel}>Add</button>
  </div>
</div>

<div class="sub-head"><h3>Player badge</h3></div>

<div class="field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={hideButtons} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Hide the badge on the player
      <span class="toggle-desc">Tracking continues; only manual logging from the player is unavailable.</span>
    </span>
  </label>
</div>
<div class="field" class:dim-block={hideButtons} id="hide-jp-field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={hideIfNotJp} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Only show the badge on Japanese videos
    </span>
  </label>
</div>
<div class="field" class:dim-block={hideButtons} id="hide-music-field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={hideMusic} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Hide the badge on music videos
    </span>
  </label>
</div>
<div class="field" class:dim-block={hideButtons} id="show-total-field">
  <CustomSelect
    label="Time shown on the badge"
    options={badgeDisplayOptions}
    value={showTotal}
    onChange={(val: string) => {
      showTotal = val;
      persist();
    }}
  />
</div>

<div class="sub-head"><h3>Playlists</h3></div>

<div class="field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={enablePlaylist} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Enable the playlist logger
      <span class="toggle-desc">Log several videos of a YouTube playlist at once.</span>
    </span>
  </label>
</div>
<div class="field" class:dim-block={!enablePlaylist}>
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={hidePlaylistBadgeIcon} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Hide its button on playlist pages
    </span>
  </label>
</div>
<div class="field" class:dim-block={!enablePlaylist}>
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" bind:checked={playlistHideNonJp} onchange={persist} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Leave non-Japanese videos out of the list
    </span>
  </label>
</div>

<div class="settings-footer">
  <button class="btn btn-ghost" onclick={reset}>Reset video settings</button>
</div>

<style>
  .channel-name {
    cursor: default;
  }
  .channel-rule {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 4px;
    color: var(--color-text);
    font-family: inherit;
    font-size: 11px;
    padding: 2px 4px;
  }
  .channel-remove {
    background: none;
    border: none;
    padding: 0 4px;
    color: var(--color-text-muted);
    font-size: 14px;
    cursor: pointer;
  }
  .channel-remove:hover {
    color: var(--color-error);
  }
</style>
