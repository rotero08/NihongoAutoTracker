<!--
  ── UndoBar.svelte ───────────────────────────────────────────────────────────
  Offers to take back the last removal or clearing of queued logs. The
  background keeps the removed entries for a few minutes (`QUEUE_UNDO`).
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { undoQueueChange } from "@/lib/utils/queue-actions";

  interface Props {
    onUndone: () => void;
    onStatus: (msg: string, err?: boolean) => void;
  }
  let { onUndone, onStatus }: Props = $props();

  const VISIBLE_MS = 30_000;

  let entry = $state<{ token: string; label: string } | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  export function offer(token: string | undefined, label: string) {
    clearTimeout(timer);
    entry = token ? { token, label } : null;
    if (entry) timer = setTimeout(() => (entry = null), VISIBLE_MS);
  }

  async function undo() {
    if (!entry) return;
    const { token } = entry;
    entry = null;
    try {
      await undoQueueChange(token);
      onStatus("✓ Restored");
    } catch (err) {
      onStatus(`⚠ ${err instanceof Error ? err.message : err}`, true);
    }
    onUndone();
  }

  onDestroy(() => clearTimeout(timer));
</script>

{#if entry}
  <div class="undo-bar" role="status">
    <span class="label">{entry.label}</span>
    <button type="button" class="undo" onclick={undo}>Undo</button>
    <button type="button" class="dismiss" aria-label="Dismiss" onclick={() => (entry = null)}>×</button>
  </div>
{/if}

<style>
  .undo-bar {
    position: fixed;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: calc(100% - 24px);
    padding: 8px 10px 8px 14px;
    background: var(--color-surface, #0e0e18);
    border: 1px solid var(--color-border-hover, #242d42);
    border-radius: 6px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.5);
    font-size: 12px;
    color: var(--color-text, #dde4f0);
    white-space: nowrap;
    z-index: 9000;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .undo {
    background: none;
    border: none;
    color: var(--color-accent, #f0b429);
    font-family: inherit;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
  }
  .dismiss {
    background: none;
    border: none;
    color: var(--color-text-muted, #7a8ca5);
    font-size: 14px;
    cursor: pointer;
    padding: 0 2px;
  }
</style>
