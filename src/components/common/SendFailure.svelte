<!--
  ── SendFailure.svelte ───────────────────────────────────────────────────────
  Why the last attempt to send a queued log failed, with a Retry button.
-->
<script lang="ts">
  import type { SendView } from "@/lib/ui/queue-view";

  interface Props {
    view: SendView;
    disabled?: boolean;
    onRetry: () => void;
  }
  let { view, disabled = false, onRetry }: Props = $props();

  const retryTime = $derived(
    view.retryAt ? new Date(view.retryAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
  );
</script>

{#if view.failure}
  <div class="send-failure" role="status">
    <span class="reason" title={view.failure}>Not sent: {view.failure}</span>
    {#if retryTime}
      <span class="later">retries at {retryTime}</span>
    {/if}
    <button type="button" class="retry" onclick={onRetry} {disabled}>Retry</button>
  </div>
{/if}

<style>
  .send-failure {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--color-error, #f0706a);
    min-width: 0;
  }
  .reason {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .later {
    flex-shrink: 0;
    color: var(--color-text-muted, #7a8ca5);
  }
  .retry {
    flex-shrink: 0;
    padding: 2px 8px;
    background: none;
    border: 1px solid color-mix(in srgb, var(--color-error, #f0706a) 45%, transparent);
    border-radius: var(--rounded-btn, 4px);
    color: var(--color-error, #f0706a);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .retry:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
