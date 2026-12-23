<!--
  ── SiteControl.svelte ───────────────────────────────────────────────────────
  What the reading timer does on the site of the current tab (Auto, Always or
  Never), which reader runs there, and an offer to enable a reader the page
  looks like. A mokuro volume opened from disk says whether it can be read.
-->
<script lang="ts">
  import { browser } from "wxt/browser";
  import { bg } from "@/lib/messaging/client";
  import { findDescriptor, findReaderByUrl, readerEnabled, suggestReader } from "@/lib/reading/readers";
  import { readSiteLists, siteRule, type SiteRule } from "@/lib/sites/rules";
  import type { TrackerConfig } from "@/lib/types";

  interface Props {
    url: string;
    title: string;
    config: TrackerConfig;
    onStatus: (msg: string, err?: boolean) => void;
    onOpenSettings: (tab: string) => void;
  }
  let { url, title, config, onStatus, onOpenSettings }: Props = $props();

  const page = $derived.by(() => {
    try {
      const parsed = new URL(url);
      return /^https?:$/.test(parsed.protocol) ? parsed : null;
    } catch {
      return null;
    }
  });
  /* Local files are only read when the browser lets the extension do so. */
  const localVolume = $derived(url.startsWith("file:") && /\|\s*mokuro\s*$/i.test(title));
  let fileAccess = $state<boolean>();
  $effect(() => {
    if (!localVolume) return;
    void Promise.resolve(browser.extension?.isAllowedFileSchemeAccess?.()).then(
      (allowed) => (fileAccess = allowed),
      () => (fileAccess = undefined),
    );
  });
  const reader = $derived(page ? findReaderByUrl(url, config) : null);
  const suggestion = $derived(page && !reader ? suggestReader(url, title, config) : null);
  const decision = $derived(
    page && !reader ? siteRule({ hostname: page.hostname, pathname: page.pathname }, readSiteLists(config)) : null,
  );

  const OPTIONS: Array<{ value: SiteRule; label: string }> = [
    { value: "auto", label: "Auto" },
    { value: "allow", label: "Always" },
    { value: "skip", label: "Never" },
  ];

  /* Why the timer may behave differently from the chosen rule. */
  const note = $derived.by(() => {
    if (!decision) return "";
    if (config.overlayPosition === "hidden") return "The timer is hidden in Overlay settings.";
    if (decision.rule === "auto") {
      return config.allowListOnly ? "Only sites set to Always show it." : "Shown when the page is Japanese.";
    }
    return decision.source === "builtin" ? "Set by the built-in list." : "Set by you.";
  });

  let enabledReader = $state("");

  async function setRule(rule: SiteRule) {
    if (!page) return;
    const reply = await bg({ action: "SITE_RULE_SET", hostname: page.hostname, rule });
    if (!reply.ok) onStatus(`⚠ ${reply.error}`, true);
  }

  async function enableReader() {
    if (!page || !suggestion) return;
    const name = suggestion.name;
    const reply = await bg({ action: "READER_SITE_SET", host: page.host, readerId: suggestion.id });
    if (!reply.ok) onStatus(`⚠ ${reply.error}`, true);
    else enabledReader = name;
  }
</script>

{#if localVolume}
  <div class="site-control">
    <span class="label">Mokuro volume</span>
    {#if !readerEnabled(findDescriptor("mokuro-html")!, config)}
      <span class="note">Tracking is turned off.</span>
    {:else if fileAccess === false}
      <span class="note">Allow access to local files to track it.</span>
    {:else}
      <span class="note">Reading here is tracked.</span>
    {/if}
    {#if fileAccess === false || !readerEnabled(findDescriptor("mokuro-html")!, config)}
      <button type="button" class="link" onclick={() => onOpenSettings("readers")}>Readers</button>
    {/if}
  </div>
  <div class="sep"></div>
{:else if page}
  <div class="site-control">
    {#if enabledReader}
      <span class="note">{enabledReader} enabled. Reload the page to start tracking.</span>
    {:else if reader}
      <span class="label">{reader.name}</span>
      {#if readerEnabled(reader, config)}
        <span class="note">Reading here is tracked.</span>
      {:else}
        <span class="note">Tracking is turned off.</span>
        <button type="button" class="link" onclick={() => onOpenSettings("readers")}>Readers</button>
      {/if}
    {:else if suggestion}
      <span class="note">This looks like {suggestion.name}.</span>
      <button type="button" class="link" onclick={enableReader}>Enable reader tracking here</button>
    {:else if decision}
      <div class="text">
        <span class="label" title={page.hostname}>Reading timer on {page.hostname}</span>
        <span class="note">{note}</span>
      </div>
      <div class="segmented" role="group" aria-label="Reading timer on this site">
        {#each OPTIONS as option (option.value)}
          <button
            type="button"
            class:active={decision.rule === option.value}
            aria-pressed={decision.rule === option.value}
            onclick={() => setRule(option.value)}
          >
            {option.label}
          </button>
        {/each}
      </div>
    {/if}
  </div>
  <div class="sep"></div>
{/if}

<style>
  .site-control {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    flex-shrink: 0;
    min-width: 0;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .label {
    font-size: 11px;
    font-weight: 600;
    color: var(--color-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    font-size: 10.5px;
    color: var(--color-text-muted);
  }
  .link {
    margin-left: auto;
    background: none;
    border: none;
    padding: 0;
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    color: var(--color-accent);
    text-decoration: underline;
    cursor: pointer;
  }
  .segmented {
    display: flex;
    flex-shrink: 0;
    border: 1px solid var(--color-border-hover);
    border-radius: var(--rounded-btn, 4px);
    overflow: hidden;
  }
  .segmented button {
    background: none;
    border: none;
    padding: 3px 8px;
    font-family: inherit;
    font-size: 11px;
    color: var(--color-text-muted);
    cursor: pointer;
  }
  .segmented button + button {
    border-left: 1px solid var(--color-border-hover);
  }
  .segmented button.active {
    background: color-mix(in srgb, var(--color-accent) 18%, transparent);
    color: var(--color-text);
    font-weight: 600;
  }
  .segmented button:focus-visible {
    outline-offset: -2px;
  }
</style>
