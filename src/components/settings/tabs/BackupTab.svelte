<!--
  ── BackupTab.svelte ─────────────────────────────────────────────────────────
  Save the settings to a file and read them back (lib/ui/backup).
-->
<script lang="ts">
  import { configStorage } from "@/lib/storage/config";
  import { patchConfig } from "@/lib/api/nihongotracker";
  import type { ConfigPatch } from "@/lib/messaging/protocol";
  import { BACKUP_MAX_BYTES, backupPatch, createBackup, parseBackup } from "@/lib/ui/backup";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
    onConfirm: (title: string, msg: string) => Promise<boolean>;
  }
  let { onStatus, onConfirm }: Props = $props();

  let fileInput = $state<HTMLInputElement | undefined>(undefined);
  let skipped = $state<string[]>([]);

  async function exportSettings() {
    const backup = createBackup(await configStorage.getValue());
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `nihongo-auto-tracker-settings-${backup.exportedAt.slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    onStatus("✓ Settings exported");
  }

  async function importSettings(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    skipped = [];
    try {
      if (file.size > BACKUP_MAX_BYTES) throw new Error("The file is too large to be a settings backup.");
      const backup = parseBackup(await file.text());
      const count = Object.keys(backup.settings).length;
      const from = backup.exportedAt ? ` from ${backup.exportedAt.slice(0, 10)}` : "";
      const ok = await onConfirm(
        "Import settings",
        `Import ${count} settings${from}? They replace your current values. Your sites, themes and rules are kept, and the backup's are added to them.`,
      );
      if (!ok) return;
      await patchConfig(backupPatch(await configStorage.getValue(), backup.settings) as ConfigPatch);
      skipped = backup.skipped;
      onStatus("✓ Settings imported");
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
    }
  }
</script>

<div class="tab-head"><h2>Backup</h2></div>
<p class="hint">
  Settings, site lists, themes, channel rules, reader sites and title rules as a JSON file. The
  NihongoTracker API key, your account and the Trakt secret and tokens are never included, so
  enter them again after restoring on another browser. Queued logs are not part of a backup.
</p>

<div class="actions">
  <button type="button" class="btn btn-amber" onclick={exportSettings}>Export settings</button>
  <button type="button" class="btn btn-ghost" onclick={() => fileInput?.click()}>Import settings…</button>
  <input bind:this={fileInput} type="file" accept=".json,application/json" hidden onchange={importSettings} />
</div>

{#if skipped.length}
  <p class="hint">Not imported (unknown or invalid): {skipped.join(", ")}</p>
{/if}

<style>
  .actions {
    display: flex;
    gap: 10px;
    margin-bottom: 16px;
  }
</style>
