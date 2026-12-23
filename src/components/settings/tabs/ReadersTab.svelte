<!--
  ── ReadersTab.svelte ────────────────────────────────────────────────────────
  Reader integration settings: tracking workflow, the supported readers and
  their sites, the timer and title rules. Saves on every change. The reader
  list comes from the registry (lib/reading/readers).
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { browser } from "wxt/browser";
  import { configStorage } from "@/lib/storage/config";
  import { patchConfig } from "@/lib/api/nihongotracker";
  import { bg } from "@/lib/messaging/client";
  import type { ConfigPatch } from "@/lib/messaging/protocol";
  import { DEFAULT_TITLE_REGEXES } from "@/lib/constants";
  import { READERS, findDescriptor, readerEnabled } from "@/lib/reading/readers";
  import { DEFAULT_CHARS_PER_HOUR } from "@/lib/reading/speed";
  import type { ReaderDescriptor } from "@/lib/reading/types";
  import type { TrackerConfig } from "@/lib/types";
  import { boundedInt, parseReaderHost, readerEnabledPatch } from "@/lib/ui/settings-values";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
    onConfirm: (title: string, msg: string) => Promise<boolean>;
  }
  let { onStatus, onConfirm }: Props = $props();

  const IDLE_DEFAULT = 5;

  let config = $state.raw<TrackerConfig>({});
  let hostDrafts = $state<Record<string, string>>({});
  let newDesc = $state("");
  let newRe = $state("");
  let regexOpen = $state(false);

  const readerAutoSave = $derived(config.readerAutoSave ?? config.ttuAutoSave ?? true);
  const readerDirectSend = $derived(config.readerDirectSend ?? config.ttuDirectSend ?? false);
  const regexes = $derived<Array<{ desc: string; re: string }>>(config.titleRegexes ?? [...DEFAULT_TITLE_REGEXES]);

  export async function load() {
    config = (await configStorage.getValue()) ?? {};
  }

  /* The popup can add reader sites while this tab is open. */
  const unwatch = configStorage.watch((value) => {
    config = value ?? {};
  });
  onDestroy(unwatch);

  async function save(patch: Record<string, unknown>, message: string) {
    try {
      await patchConfig(patch as ConfigPatch);
      onStatus(message);
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
    }
    await load();
  }

  /* ── Workflow ── */
  const setAutoSave = (on: boolean) =>
    save({ readerAutoSave: on, ttuAutoSave: on }, "✓ Tracking Settings Saved");
  const setDirectSend = (on: boolean) =>
    save({ readerDirectSend: on, ttuDirectSend: on }, "✓ Tracking Settings Saved");

  /* ── Readers and their sites ── */
  const sitesOf = (reader: ReaderDescriptor) =>
    (config.readerSites ?? []).filter((site) => site.readerId === reader.id).map((site) => site.host);

  function toggleReader(reader: ReaderDescriptor, on: boolean) {
    return save(readerEnabledPatch(reader, on, config), `✓ ${reader.name} tracking ${on ? "enabled" : "disabled"}`);
  }

  async function addSite(reader: ReaderDescriptor) {
    const host = parseReaderHost(hostDrafts[reader.id] ?? "");
    if (!host) {
      onStatus("⚠ Enter a site address, for example reader.example.com", true);
      return;
    }
    const previous = (config.readerSites ?? []).find((site) => site.host === host);
    const reply = await bg({ action: "READER_SITE_SET", host, readerId: reader.id });
    if (!reply.ok) {
      onStatus(`⚠ ${reply.error}`, true);
      return;
    }
    hostDrafts[reader.id] = "";
    const moved = previous && previous.readerId !== reader.id ? findDescriptor(previous.readerId) : undefined;
    onStatus(moved ? `✓ ${host} moved from ${moved.name}` : `✓ ${host} added. Reload its open pages.`);
    await load();
  }

  async function removeSite(host: string) {
    const reply = await bg({ action: "READER_SITE_SET", host, readerId: null });
    if (!reply.ok) onStatus(`⚠ ${reply.error}`, true);
    else onStatus(`✓ ${host} removed`);
    await load();
  }

  /* Reading local files needs the browser's permission, in Chrome and in Firefox 153+. */
  let fileAccess = $state<boolean>();
  const checkFileAccess = async () => {
    try {
      fileAccess = await browser.extension?.isAllowedFileSchemeAccess?.();
    } catch {
      fileAccess = undefined;
    }
  };
  void checkFileAccess();
  window.addEventListener("focus", checkFileAccess);
  onDestroy(() => window.removeEventListener("focus", checkFileAccess));

  const ALLOW_FILES =
    import.meta.env.BROWSER === "firefox"
      ? "open about:addons, choose NihongoAutoTracker, then Permissions and data, and allow access to local files"
      : "open chrome://extensions, choose Details for NihongoAutoTracker, and turn on \"Allow access to file URLs\"";

  function siteHint(reader: ReaderDescriptor): string {
    if (reader.id === "mokuro-html") {
      const local =
        fileAccess === false
          ? `Local .html volumes need file access: ${ALLOW_FILES}.`
          : "Local .html volumes are found on their own.";
      return `${local} Add copies served by a website here.`;
    }
    return reader.hosts.length ? "Running your own copy? Add its address." : "Add the address of your server.";
  }

  /* ── Timer ── */
  async function setNumber(event: Event, key: "readingIdlePauseMinutes" | "readingSpeedCharsPerHour", max: number, fallback: number) {
    const input = event.currentTarget as HTMLInputElement;
    const value = boundedInt(input.value, 0, max, fallback);
    input.value = key === "readingSpeedCharsPerHour" && value === 0 ? "" : String(value);
    await save({ [key]: value }, "✓ Saved");
  }

  /* ── Title rules ── */
  const storedRules = async () => [...((await configStorage.getValue()).titleRegexes ?? DEFAULT_TITLE_REGEXES)];

  function isValidRegex(source: string): boolean {
    try {
      new RegExp(source);
      return true;
    } catch {
      onStatus("⚠ Invalid Regex Pattern", true);
      return false;
    }
  }

  async function addRegex() {
    if (!newDesc.trim() || !newRe.trim() || !isValidRegex(newRe.trim())) return;
    const rules = await storedRules();
    await save({ titleRegexes: [...rules, { desc: newDesc.trim(), re: newRe.trim() }] }, "✓ Regex Rule Added");
    newDesc = "";
    newRe = "";
  }

  async function removeRegex(idx: number) {
    const rules = await storedRules();
    const rule = rules[idx];
    if (!rule) return;
    if (!(await onConfirm("Delete rule", `Delete the title rule "${rule.desc}"?`))) return;
    await save({ titleRegexes: rules.filter((_, i) => i !== idx) }, "✓ Regex Rule Removed");
  }

  async function moveRegex(idx: number, dir: number) {
    const rules = await storedRules();
    if (idx + dir < 0 || idx + dir >= rules.length) return;
    [rules[idx], rules[idx + dir]] = [rules[idx + dir], rules[idx]];
    await save({ titleRegexes: rules }, "✓ Regex Rules Reordered");
  }

  async function editRegex(event: Event, idx: number, field: "desc" | "re") {
    const input = event.currentTarget as HTMLInputElement;
    const rules = await storedRules();
    if (!rules[idx]) return;
    if (field === "re" && !isValidRegex(input.value)) {
      input.value = rules[idx].re;
      return;
    }
    rules[idx] = { ...rules[idx], [field]: input.value };
    await save({ titleRegexes: rules }, "✓ Regex Rule Updated");
  }

  async function reset() {
    const ok = await onConfirm(
      "Revert to Default",
      "Restore the default reader settings and title rules? Your own title rules are deleted. Reader sites you added are kept.",
    );
    if (!ok) return;
    await save(
      {
        readerAutoSave: true,
        ttuAutoSave: true,
        readerDirectSend: false,
        ttuDirectSend: false,
        hideUnavailableActions: false,
        ttuEnabled: true,
        yatsuEnabled: true,
        yomiyasuEnabled: true,
        readersEnabled: null,
        readingIdlePauseMinutes: null,
        readingSpeedCharsPerHour: null,
        titleRegexes: [...DEFAULT_TITLE_REGEXES],
      },
      "✓ Default Reader Settings Restored",
    );
  }

  load();
</script>

<div class="tab-head"><h2>Reading Apps Configuration</h2></div>
<p class="hint">
  Configure tracking behavior and sync workflows for supported reading
  applications. All settings auto-save.
</p>

<fieldset class="workflow">
  <legend class="label">Synchronisation Workflow</legend>
  <label class="workflow-card" class:selected={readerAutoSave}>
    <input type="radio" name="sync-workflow-mode" checked={readerAutoSave} onchange={() => setAutoSave(true)} />
    <span>
      <strong>Background Auto-Sync</strong>
      <span class="workflow-desc">
        Automatically record reading sessions to your local pending queue in the
        background. Because session progress is tracked automatically, the
        manual Save &amp; Queue button is disabled on your reader dashboard.
      </span>
    </span>
  </label>
  <label class="workflow-card" class:selected={!readerAutoSave}>
    <input type="radio" name="sync-workflow-mode" checked={!readerAutoSave} onchange={() => setAutoSave(false)} />
    <span>
      <strong>Manual Sync Only</strong>
      <span class="workflow-desc">
        Background tracking is completely disabled. Progression is only recorded
        and added to your pending queue when you click the Save &amp; Queue
        button on your reader dashboard.
      </span>
    </span>
  </label>
</fieldset>

<div class="sub-head"><h3>Dashboard Actions &amp; Shortcuts</h3></div>
<p class="hint">Customise the behavior of the manual shortcuts in your reader dashboard.</p>

<div class="field">
  <label class="toggle">
    <input type="checkbox" class="toggle-chk" checked={readerDirectSend} onchange={(e) => setDirectSend(e.currentTarget.checked)} />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Enable Direct Send shortcut button
      <span class="toggle-desc">
        Adds a Direct Send button (paper airplane icon) inside your reader
        dashboard. When a book is linked on AniList, click it to instantly send
        your session directly to NihongoTracker and clear it from your pending
        queue.
      </span>
    </span>
  </label>
</div>

<div class="field">
  <label class="toggle">
    <input
      type="checkbox"
      class="toggle-chk"
      checked={config.hideUnavailableActions ?? false}
      onchange={(e) => save({ hideUnavailableActions: e.currentTarget.checked }, "✓ Tracking Settings Saved")}
    />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    <span class="toggle-text">Hide unavailable dashboard actions
      <span class="toggle-desc">
        Hides the Save &amp; Queue or Direct Send buttons from your reader toolbar
        when they are unavailable, rather than showing them as disabled.
      </span>
    </span>
  </label>
</div>

<div class="sub-head"><h3>Supported Reading Platforms</h3></div>

{#each READERS as reader (reader.id)}
  {@const on = readerEnabled(reader, config)}
  <div class="reader-card">
    <div class="reader-head">
      <div class="reader-card-left">
        <span class="reader-card-name">{reader.name}</span>
        {#if reader.hosts.length}
          <span class="reader-card-url">{reader.hosts.join(", ")}</span>
        {/if}
      </div>
      <label class="toggle">
        <input
          type="checkbox"
          class="toggle-chk"
          checked={on}
          aria-label="Track {reader.name}"
          onchange={(e) => toggleReader(reader, e.currentTarget.checked)}
        />
        <span class="toggle-track"><span class="toggle-thumb"></span></span>
        <span class="reader-state" class:on>{on ? "Tracking" : "Ignored"}</span>
      </label>
    </div>

    {#if reader.selfHosted}
      <div class="reader-sites">
        {#each sitesOf(reader) as host (host)}
          <div class="site-item">
            <span class="site-item-host">{host}</span>
            <button type="button" class="site-remove" onclick={() => removeSite(host)} aria-label="Remove {host}">×</button>
          </div>
        {/each}
        <div class="add-site-row">
          <input
            type="text"
            class="input"
            placeholder="reader.example.com"
            aria-label="Add a site running {reader.name}"
            bind:value={hostDrafts[reader.id]}
            onkeydown={(e) => e.key === "Enter" && !e.isComposing && addSite(reader)}
          />
          <button type="button" class="btn btn-ghost btn-sm" onclick={() => addSite(reader)}>Add</button>
        </div>
        <span class="reader-hint">{siteHint(reader)}</span>
      </div>
    {/if}
  </div>
{/each}

<div class="sub-head"><h3>Reading Timer</h3></div>

<div class="field">
  <label class="label" for="reading-idle">Pause after minutes without input</label>
  <input
    id="reading-idle"
    class="input number"
    type="number"
    min="0"
    max="240"
    value={config.readingIdlePauseMinutes ?? IDLE_DEFAULT}
    onchange={(e) => setNumber(e, "readingIdlePauseMinutes", 240, IDLE_DEFAULT)}
  />
  <p class="hint">Scrolling, clicking or turning a page resumes it. 0 never pauses.</p>
</div>

<div class="field">
  <label class="label" for="reading-speed">Reading speed (characters per hour)</label>
  <input
    id="reading-speed"
    class="input number"
    type="number"
    min="0"
    max="100000"
    step="500"
    placeholder="Automatic"
    value={config.readingSpeedCharsPerHour || ""}
    onchange={(e) => setNumber(e, "readingSpeedCharsPerHour", 100000, 0)}
  />
  <p class="hint">
    Used to estimate reading time. Left empty, it comes from your last 30 days of
    stats, or {DEFAULT_CHARS_PER_HOUR.toLocaleString("en-US")} without any.
  </p>
</div>

<!-- Regex Rules -->
<div class="sites-group rules">
  <button
    type="button"
    class="sites-toggle-head"
    class:open={regexOpen}
    aria-expanded={regexOpen}
    onclick={() => (regexOpen = !regexOpen)}
  >
    <span class="sites-head-left">
      <span class="sites-head-label rules-label">Title/Volume Parsing Regex Rules</span>
    </span>
    <span class="sites-chevron"><svg viewBox="0 0 12 8" aria-hidden="true"><polyline points="1,1 6,7 11,1" /></svg></span>
  </button>
  {#if regexOpen}
    <div class="sites-body open">
      <p class="hint">
        <strong>Order Matters!</strong> Rules are evaluated from top to bottom. The
        first regex that successfully matches will be used. Put highly specific
        edge cases at the top, and broad generic cases at the bottom. Use capture
        group 1 <code>(.*?)</code> to extract the Title, and group 2
        <code>(\d+)</code> to extract the Volume.
      </p>
      <div class="site-list regex-list">
        {#each regexes as rule, i}
          <div class="regex-item">
            <div class="regex-arrows">
              <button type="button" class="arrow-btn" disabled={i === 0} onclick={() => moveRegex(i, -1)} aria-label="Move rule up">▲</button>
              <button type="button" class="arrow-btn" disabled={i === regexes.length - 1} onclick={() => moveRegex(i, 1)} aria-label="Move rule down">▼</button>
            </div>
            <div class="regex-body-inner">
              <div class="regex-row">
                <span class="regex-label">Desc</span>
                <input
                  type="text"
                  class="regex-input-val"
                  value={rule.desc}
                  onchange={(e) => editRegex(e, i, "desc")}
                  aria-label="Regex description"
                />
              </div>
              <div class="regex-row">
                <span class="regex-label">Regex</span>
                <input
                  type="text"
                  class="regex-input-val mono"
                  value={rule.re}
                  onchange={(e) => editRegex(e, i, "re")}
                  aria-label="Regex pattern"
                />
              </div>
            </div>
            <button type="button" class="regex-remove" onclick={() => removeRegex(i)} aria-label="Delete rule">×</button>
          </div>
        {/each}
      </div>
      <div class="regex-add">
        <input type="text" class="input" placeholder="Description (e.g., specific publisher or naming format)" aria-label="New rule description" bind:value={newDesc} />
        <div class="add-site-row">
          <input type="text" class="input" placeholder="Regex e.g. ^(.*?)\s+(\d+)$" aria-label="New rule pattern" bind:value={newRe} />
          <button type="button" class="btn btn-amber btn-sm" onclick={addRegex}>Add Rule</button>
        </div>
      </div>
    </div>
  {/if}
</div>

<div class="settings-footer">
  <button type="button" class="btn btn-ghost" onclick={reset}>Revert to Default</button>
</div>

<style>
  .workflow {
    border: none;
    padding: 0;
    margin: 0 0 24px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .workflow legend {
    padding: 0;
  }
  .workflow-card {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 14px 18px;
    background: var(--color-surface-alt);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    cursor: pointer;
  }
  .workflow-card.selected {
    border-color: color-mix(in srgb, var(--color-accent) 45%, transparent);
    background: color-mix(in srgb, var(--color-accent) 3%, transparent);
  }
  .workflow-card input {
    margin: 2px 0 0;
    accent-color: var(--color-accent);
  }
  .workflow-card strong {
    display: block;
    font-size: 13px;
    color: var(--color-text);
  }
  .workflow-desc {
    display: block;
    margin-top: 6px;
    font-size: 12px;
    line-height: 1.45;
    color: var(--color-text-muted);
  }

  .reader-card {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .reader-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .reader-state {
    min-width: 56px;
    font-size: 11px;
    color: var(--color-text-muted);
  }
  .reader-state.on {
    color: var(--color-success);
    font-weight: 600;
  }
  .reader-sites {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .reader-hint {
    font-size: 11px;
    color: var(--color-text-muted);
  }
  .site-remove {
    background: none;
    border: none;
    padding: 0 4px;
    color: var(--color-text-muted);
    font-size: 14px;
    cursor: pointer;
  }
  .site-remove:hover {
    color: var(--color-error);
  }
  .input.number {
    max-width: 180px;
  }

  .rules {
    margin-top: 24px;
  }
  .rules-label {
    color: var(--color-accent);
  }
  .rules .sites-body {
    padding: 12px;
  }
  .rules .hint {
    margin-bottom: 12px;
  }
  .rules .hint strong {
    color: var(--color-text);
  }
  .regex-list {
    gap: 12px;
    margin-bottom: 16px;
  }
  .regex-item {
    display: flex;
    align-items: stretch;
    padding: 4px 6px;
    background: var(--color-surface-alt);
    border: 1px solid var(--color-border);
    border-radius: 4px;
  }
  .regex-arrows {
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding-right: 8px;
    border-right: 1px dashed var(--color-border);
    margin-right: 8px;
    gap: 4px;
  }
  .arrow-btn {
    background: none;
    border: none;
    color: var(--color-text-muted);
    cursor: pointer;
    padding: 2px;
    font-size: 10px;
  }
  .arrow-btn:disabled {
    opacity: 0.2;
    cursor: default;
  }
  .regex-body-inner {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 4px 0;
  }
  .regex-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .regex-label {
    font-size: 10px;
    color: var(--color-text-muted);
    text-transform: uppercase;
    font-weight: 700;
    width: 45px;
  }
  .regex-input-val {
    background: transparent;
    border: 1px solid transparent;
    color: var(--color-text);
    font-family: var(--font-mono);
    font-size: 12px;
    padding: 2px 4px;
    border-radius: 3px;
    width: 100%;
    outline: none;
    transition:
      background 0.15s,
      border-color 0.15s;
  }
  .regex-input-val:hover {
    border-color: var(--color-border);
    background: rgba(255, 255, 255, 0.02);
  }
  .regex-input-val:focus {
    border-color: var(--color-accent);
  }
  .regex-input-val.mono {
    color: var(--color-accent);
  }
  .regex-remove {
    background: none;
    border: none;
    color: var(--color-error);
    cursor: pointer;
    font-size: 16px;
    padding: 8px;
    margin-left: 4px;
    border-left: 1px dashed var(--color-border);
    display: flex;
    align-items: center;
  }
  .regex-add {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-top: 1px solid var(--color-border);
    padding-top: 16px;
  }
</style>
