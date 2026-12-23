<!--
  ── OverlayTab.svelte ────────────────────────────────────────────────────────
  Reading timer settings: position, track time, and the sites it shows on (the
  user's own lists on top of the built-in ones). Saves on every change.
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { configStorage } from "@/lib/storage/config";
  import { patchConfig } from "@/lib/api/nihongotracker";
  import type { ConfigPatch } from "@/lib/messaging/protocol";
  import { DEFAULT_ALLOW, DEFAULT_SKIP_GROUPS, SKIP_GROUP_LABELS, type SkipGroupId } from "@/lib/sites/defaults";
  import { readSiteLists } from "@/lib/sites/rules";
  import type { TrackerConfig } from "@/lib/types";
  import { addUserSite, clearedSiteLists, removeUserSite, setDefaultsDisabled, type UserList } from "@/lib/ui/site-lists";
  import { editable } from "@/components/common/editable";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
    onConfirm: (title: string, msg: string) => Promise<boolean>;
  }
  let { onStatus, onConfirm }: Props = $props();

  const POSITIONS = [
    { value: "top-left", label: "Top Left" },
    { value: "top-right", label: "Top Right" },
    { value: "bottom-left", label: "Bottom Left" },
    { value: "bottom-right", label: "Bottom Right" },
    { value: "hidden", label: "Hidden (no overlay)" },
  ];

  interface Group {
    id: string;
    kind: "allow" | "skip";
    label: string;
    entries: readonly string[];
  }
  const GROUPS: Group[] = [
    { id: "allow", kind: "allow", label: "Japanese sites", entries: DEFAULT_ALLOW },
    ...(Object.keys(DEFAULT_SKIP_GROUPS) as SkipGroupId[]).map((id) => ({
      id,
      kind: "skip" as const,
      label: SKIP_GROUP_LABELS[id],
      entries: DEFAULT_SKIP_GROUPS[id],
    })),
  ];

  let config = $state.raw<TrackerConfig>({});
  let drafts = $state({ allow: "", skip: "" });
  let open = $state<Record<string, boolean>>({});
  let editing = $state<{ list: "allow" | "skip"; entry: string } | null>(null);
  let query = $state("");

  const lists = $derived(readSiteLists(config));
  const trackTime = $derived(config.trackTime ?? false);
  const position = $derived(config.overlayPosition ?? "top-right");
  const allowListOnly = $derived(config.allowListOnly ?? false);
  const off = $derived(new Set(lists.disabledDefaults));
  const changedByUser = $derived(new Set([...lists.userAllow, ...lists.userSkip, ...lists.userAuto]));

  const userLists = $derived(
    [
      { id: "allow" as UserList, title: "Always show on", entries: lists.userAllow },
      { id: "skip" as UserList, title: "Never show on", entries: lists.userSkip },
      /* Built-in sites the user set back to automatic, from the popup. */
      { id: "auto" as UserList, title: "Check the page on", entries: lists.userAuto },
    ].filter((list) => list.id !== "auto" || list.entries.length > 0),
  );

  const search = $derived(query.trim().toLowerCase());
  const groups = $derived(
    GROUPS.map((group) => ({
      ...group,
      shown: search ? group.entries.filter((entry) => entry.includes(search)) : group.entries,
      enabled: group.entries.filter((entry) => !off.has(entry)).length,
    })).filter((group) => group.shown.length > 0),
  );

  export async function load() {
    config = (await configStorage.getValue()) ?? {};
  }

  /* The popup can change these lists while this tab is open. */
  const unwatch = configStorage.watch((value) => {
    config = value ?? {};
  });
  onDestroy(unwatch);

  async function save(patch: Partial<TrackerConfig>, message = "✓ Saved") {
    try {
      await patchConfig(patch as ConfigPatch);
      config = { ...config, ...patch };
      onStatus(message);
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
      await load();
    }
  }

  /* ── The user's lists ── */
  const listName = (list: UserList) => ({ allow: "always", skip: "never", auto: "automatic" })[list];

  async function addSite(list: "allow" | "skip", input: string, replacing?: string) {
    const result = addUserSite(await configStorage.getValue(), list, input, replacing);
    if (!result.ok) {
      onStatus(`⚠ ${result.error}`, true);
      return;
    }
    if (!replacing) drafts[list] = "";
    if (!Object.keys(result.patch).length) return;
    const moved = result.movedFrom ? `, moved from "${listName(result.movedFrom)}"` : "";
    await save(result.patch, `✓ ${result.host} added to "${listName(list)}"${moved}`);
  }

  async function removeSite(list: UserList, entry: string) {
    await save(removeUserSite(await configStorage.getValue(), list, entry), `✓ ${entry} removed`);
  }

  function focusOnMount(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  /* ── Built-in lists ── */
  async function setBuiltIn(entries: readonly string[], on: boolean) {
    await save(setDefaultsDisabled(await configStorage.getValue(), entries, !on));
  }

  async function reset() {
    const ok = await onConfirm(
      "Reset overlay settings",
      "Restore the position and the built-in site lists, and remove every site you added?",
    );
    if (!ok) return;
    await save({ allowListOnly: false, overlayPosition: "top-right", ...clearedSiteLists() }, "✓ Overlay settings reset");
  }

  load();
</script>

<div class="tab-head"><h2>Reading overlay</h2></div>
<p class="hint">
  The floating timer that counts reading time and characters on Japanese pages.
</p>

<div class="field">
  <label class="toggle">
    <input
      type="checkbox"
      class="toggle-chk"
      checked={trackTime}
      onchange={(e) => save({ trackTime: e.currentTarget.checked })}
    />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    Add the time spent reading to logs made from the right-click menu
  </label>
</div>

<fieldset class="field positions">
  <legend class="label">Position</legend>
  <div class="pos-grid">
    {#each POSITIONS as option (option.value)}
      <label class="pos-opt" class:pos-wide={option.value === "hidden"}>
        <input
          type="radio"
          name="overlay-pos"
          value={option.value}
          checked={position === option.value}
          onchange={() => save({ overlayPosition: option.value })}
        />
        {option.label}
      </label>
    {/each}
  </div>
</fieldset>

<div class="sub-head"><h3>Where the overlay appears</h3></div>
<p class="hint">
  The overlay shows up on pages that contain Japanese text. Sites on the "always" list get it
  without that check; sites on the "never" list do not get it at all. Click a site to edit it.
</p>

<div class="field">
  <label class="toggle">
    <input
      type="checkbox"
      class="toggle-chk"
      checked={allowListOnly}
      onchange={(e) => save({ allowListOnly: e.currentTarget.checked })}
    />
    <span class="toggle-track"><span class="toggle-thumb"></span></span>
    Only show the overlay on the "always" lists, without checking pages for Japanese
  </label>
</div>

{#each userLists as list (list.id)}
  <div class="sites-group">
    <button
      type="button"
      class="sites-toggle-head"
      class:open={open[list.id]}
      aria-expanded={!!open[list.id]}
      onclick={() => (open[list.id] = !open[list.id])}
    >
      <span class="sites-head-left">
        <span class="sites-head-label" class:allow={list.id === "allow"} class:skip={list.id === "skip"}>{list.title}</span>
        <span class="sites-head-count">{list.entries.length}</span>
      </span>
      <span class="sites-chevron"><svg viewBox="0 0 12 8" aria-hidden="true"><polyline points="1,1 6,7 11,1" /></svg></span>
    </button>
    {#if open[list.id]}
      <div class="sites-body open">
        <div class="site-list">
          {#each list.entries as entry (entry)}
            <div class="site-item">
              {#if list.id !== "auto" && editing?.list === list.id && editing.entry === entry}
                <input
                  type="text"
                  class="site-item-edit-input"
                  value={entry}
                  aria-label="Edit {entry}"
                  use:editable={{
                    commit: (value) => addSite(list.id as "allow" | "skip", value, entry),
                    done: () => (editing = null),
                  }}
                  use:focusOnMount
                />
              {:else if list.id === "auto"}
                <span class="site-item-host">{entry}</span>
              {:else}
                <button
                  type="button"
                  class="site-item-host"
                  title="Edit"
                  onclick={() => (editing = { list: list.id as "allow" | "skip", entry })}
                >
                  {entry}
                </button>
              {/if}
              <button type="button" class="site-remove" onclick={() => removeSite(list.id, entry)} aria-label="Remove {entry}" title="Remove site">
                <svg viewBox="0 0 10 10" aria-hidden="true"><line x1="2" y1="2" x2="8" y2="8" /><line x1="8" y1="2" x2="2" y2="8" /></svg>
              </button>
            </div>
          {/each}
        </div>
        {#if list.id !== "auto"}
          <div class="add-site-row">
            <input
              type="text"
              class="input"
              placeholder={list.id === "allow" ? "e.g. example.jp" : "e.g. example.com"}
              aria-label={`Add a site to "${list.title}"`}
              bind:value={drafts[list.id as "allow" | "skip"]}
              onkeydown={(e) => e.key === "Enter" && !e.isComposing && addSite(list.id as "allow" | "skip", drafts[list.id as "allow" | "skip"])}
            />
            <button type="button" class="btn btn-amber btn-sm" onclick={() => addSite(list.id as "allow" | "skip", drafts[list.id as "allow" | "skip"])}>
              Add Domain
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
{/each}

<div class="sub-head"><h3>Built-in sites</h3></div>
<p class="hint">Common sites the timer shows on or stays off. Switch off any entry you disagree with.</p>
<input type="search" class="input builtin-search" placeholder="Search built-in sites" aria-label="Search built-in sites" bind:value={query} />

{#each groups as group, index (group.id)}
  {#if index === 0 || groups[index - 1].kind !== group.kind}
    <div class="builtin-kind">{group.kind === "allow" ? "Always show" : "Never show"}</div>
  {/if}
  {@const expanded = !!search || !!open[`builtin-${group.id}`]}
  <div class="sites-group">
    <button
      type="button"
      class="sites-toggle-head"
      class:open={expanded}
      aria-expanded={expanded}
      onclick={() => (open[`builtin-${group.id}`] = !open[`builtin-${group.id}`])}
    >
      <span class="sites-head-left">
        <span class="sites-head-label">{group.label}</span>
        <span class="sites-head-count">{group.enabled}/{group.entries.length}</span>
      </span>
      <span class="sites-chevron"><svg viewBox="0 0 12 8" aria-hidden="true"><polyline points="1,1 6,7 11,1" /></svg></span>
    </button>
    {#if expanded}
      <div class="sites-body open">
        {#if !search}
          <button type="button" class="link" onclick={() => setBuiltIn(group.entries, group.enabled === 0)}>
            {group.enabled === 0 ? "Turn all on" : "Turn all off"}
          </button>
        {/if}
        <div class="builtin-list">
          {#each group.shown as entry (entry)}
            <label class="builtin-entry">
              <input type="checkbox" checked={!off.has(entry)} onchange={(e) => setBuiltIn([entry], e.currentTarget.checked)} />
              <span>{entry}</span>
              {#if changedByUser.has(entry)}<em>on your lists</em>{/if}
            </label>
          {/each}
        </div>
      </div>
    {/if}
  </div>
{:else}
  <p class="hint">No built-in site matches.</p>
{/each}

<div class="settings-footer">
  <button type="button" class="btn btn-ghost" onclick={reset}>Reset overlay settings</button>
</div>

<style>
  .positions {
    border: none;
    padding: 0;
    margin-left: 0;
    margin-right: 0;
  }
  .positions legend {
    padding: 0;
  }
  button.site-item-host {
    background: none;
    border: none;
    font-family: inherit;
    font-size: inherit;
    text-align: left;
  }
  .site-item-edit-input {
    flex: 1;
    min-width: 0;
    background: var(--color-surface);
    border: 1px solid var(--color-accent);
    border-radius: 3px;
    color: var(--color-text);
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 1px 4px;
  }
  .site-remove {
    display: flex;
    background: none;
    border: none;
    padding: 2px;
    color: var(--color-text-muted);
    cursor: pointer;
  }
  .site-remove:hover {
    color: var(--color-error);
  }
  .site-remove svg {
    width: 10px;
    height: 10px;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
  }
  .builtin-search {
    margin-bottom: 4px;
  }
  .builtin-kind {
    margin-top: 14px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    color: var(--color-text-muted);
  }
  .builtin-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 4px 12px;
    margin-top: 8px;
  }
  .builtin-entry {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    cursor: pointer;
  }
  .builtin-entry input {
    accent-color: var(--color-accent);
  }
  .builtin-entry span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .builtin-entry em {
    color: var(--color-text-muted);
    font-size: 10px;
    white-space: nowrap;
  }
  .link {
    background: none;
    border: none;
    padding: 0;
    color: var(--color-accent);
    font-family: inherit;
    font-size: 11px;
    text-decoration: underline;
    cursor: pointer;
  }
</style>
