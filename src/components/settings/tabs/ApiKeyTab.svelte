<!--
  ── ApiKeyTab.svelte ─────────────────────────────────────────────────────────
  Settings tab for the NihongoTracker API key: save it, see which account it
  belongs to, test the connection, or disconnect.
-->
<script lang="ts">
  import { configStorage } from "@/lib/storage/config";
  import { connectApiKey, fetchAndCacheUserStats } from "@/lib/api/nihongotracker";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
  }
  let { onStatus }: Props = $props();

  let apiKey = $state("");
  let savedKey = $state("");
  let username = $state("");
  let error = $state("");
  let showKey = $state(false);
  let checkingKey = $state<string | null>(null);
  let confirmingDisconnect = $state(false);

  export async function load() {
    const cfg = await configStorage.getValue();
    apiKey = savedKey = cfg.apiKey ?? "";
    username = cfg.username ?? "";
    // A key saved while NihongoTracker was unreachable is checked now.
    if (savedKey && !username) await connect(savedKey);
  }

  /** Save the key (when it changed) and check which account it belongs to. */
  async function connect(key: string) {
    if (checkingKey === key) return;
    checkingKey = key;
    error = "";
    if (key !== savedKey) username = "";
    savedKey = key;
    try {
      const result = await connectApiKey(key);
      // A newer key was entered while this one was being checked.
      if (savedKey !== key) return;
      username = result.username ?? "";
      error = result.error ?? "";
      if (result.error) onStatus(result.error, true);
      else if (result.username) {
        onStatus(`✓ Connected as @${result.username}`);
        fetchAndCacheUserStats(result.username);
      }
    } catch (err: any) {
      error = err.message;
      onStatus(err.message, true);
    } finally {
      if (checkingKey === key) checkingKey = null;
    }
  }

  const save = () => connect(apiKey.trim());

  async function disconnect() {
    if (!confirmingDisconnect) {
      confirmingDisconnect = true;
      setTimeout(() => (confirmingDisconnect = false), 4000);
      return;
    }
    confirmingDisconnect = false;
    apiKey = "";
    await connect("");
    if (!error) onStatus("✓ API key removed");
  }

  load();
</script>

<div class="tab-head">
  <h2>API Key</h2>
</div>

<p class="hint">
  Get this from your NihongoTracker account
  <a
    href="https://nihongotracker.app/settings"
    target="_blank"
    rel="noopener noreferrer"
    style="color: var(--color-accent); text-decoration: underline; transition: opacity 0.2s;"
    >settings</a
  > page.
</p>

<div class="field">
  <label class="label" for="api-key">API Key</label>
  <div class="row-inline">
    <input
      type={showKey ? "text" : "password"}
      id="api-key"
      class="input"
      placeholder="Paste your key here…"
      autocomplete="off"
      bind:value={apiKey}
      onchange={save}
    />
    <button
      id="toggle-key"
      class="btn btn-ghost btn-icon"
      onclick={() => (showKey = !showKey)}
      aria-label="Toggle API Key Visibility"
      title="Toggle Visibility"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        ><ellipse cx="8" cy="8" rx="6" ry="4" /><circle
          cx="8"
          cy="8"
          r="1.5"
          fill="currentColor"
          stroke="none"
        /></svg
      >
    </button>
  </div>
  <div
    id="api-status"
    class="api-status"
    class:ok={!!username && checkingKey === null}
    class:err={checkingKey === null && (!!error || !savedKey)}
    aria-live="polite"
  >
    {#if checkingKey !== null}
      Checking…
    {:else if error}
      ✕ {error}
    {:else if username}
      ● Connected as @{username}
    {:else if savedKey}
      ● Key saved, not checked yet
    {:else}
      ○ No key set
    {/if}
  </div>
</div>

<div class="actions">
  <button id="save-api-btn" class="btn btn-amber" onclick={save}>Save API Key</button>
  <button class="btn btn-ghost" onclick={() => connect(savedKey)} disabled={!savedKey || checkingKey !== null}>
    Test connection
  </button>
  <button class="btn btn-ghost" onclick={disconnect} disabled={!savedKey}>
    {confirmingDisconnect ? "Click again to disconnect" : "Disconnect"}
  </button>
</div>

<p class="hint note">Disconnecting removes the key and the cached stats. Queued logs are kept.</p>

<style>
  .api-status.ok {
    color: var(--color-api-green) !important;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .note {
    margin-top: 12px;
    font-size: 12px;
  }
</style>
