<!--
  ── ConfirmModal.svelte ──────────────────────────────────────────────────────
  A reusable confirmation dialog with optional "Don't warn me again" checkbox.
  Used for destructive actions: delete, clear all, send all.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { patchConfig } from "@/lib/api/nihongotracker";
  import type { ConfigPatch } from "@/lib/messaging/protocol";
  import { configStorage } from "@/lib/storage/config";

  /** Whether the modal is open */
  let open = $state(false);
  /** Dialog title */
  let title = $state("");
  /** Dialog description */
  let desc = $state("");
  /** Config key for "don't warn" persistence (null to hide checkbox) */
  let warnKey: string | null = $state(null);
  /** "Don't warn" checkbox state */
  let dontWarn = $state(false);
  /** Promise resolver */
  let resolver: ((val: boolean) => void) | null = null;
  let box = $state<HTMLDivElement | undefined>(undefined);
  /** Where the keyboard was, to give it back on close. */
  let returnFocus: HTMLElement | null = null;

  /**
   * Show the confirm modal and return a promise that resolves
   * to true (proceed) or false (cancel).
   */
  export function confirm(
    t: string,
    msg: string,
    key: string | null = null,
  ): Promise<boolean> {
    if (key) {
      return configStorage.getValue().then((cfg: any) => {
        if (cfg && cfg[key] === false) {
          return true;
        }
        return showModal(t, msg, key);
      });
    }
    return showModal(t, msg, key);
  }

  function showModal(t: string, msg: string, key: string | null): Promise<boolean> {
    resolver?.(false);
    title = t;
    desc = msg;
    warnKey = key;
    dontWarn = false;
    if (!open) returnFocus = document.activeElement as HTMLElement | null;
    open = true;
    /* Cancel first: Enter must not destroy anything by accident. */
    tick().then(() => box?.querySelector<HTMLButtonElement>("button")?.focus());
    return new Promise<boolean>((resolve) => {
      resolver = resolve;
    });
  }

  async function close(result: boolean) {
    open = false;
    const resolve = resolver;
    resolver = null;
    returnFocus?.focus();
    returnFocus = null;
    if (result && warnKey && dontWarn) {
      try {
        await patchConfig({ [warnKey]: false } as ConfigPatch);
      } catch {
        /* Not saved: the warning just shows again next time. */
      }
    }
    resolve?.(result);
  }

  function onKeydown(event: KeyboardEvent) {
    if (!open || !box) return;
    if (event.key === "Escape") {
      /* Also keeps the popup from closing. */
      event.preventDefault();
      event.stopPropagation();
      close(false);
    } else if (event.key === "Tab") {
      const focusable = [...box.querySelectorAll<HTMLElement>("button, input")];
      const index = focusable.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? index - 1 : index + 1;
      if (index === -1 || next < 0 || next >= focusable.length) {
        event.preventDefault();
        focusable[event.shiftKey ? focusable.length - 1 : 0]?.focus();
      }
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="modal-overlay open" onclick={(e) => e.target === e.currentTarget && close(false)}>
    <div
      class="modal-box"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-desc"
      bind:this={box}
    >
      <h3 id="confirm-title">{title}</h3>
      <p id="confirm-desc">{desc}</p>

      {#if warnKey}
        <label class="warn-toggle">
          <input type="checkbox" bind:checked={dontWarn} />
          Don't warn me again
        </label>
      {/if}

      <div class="modal-actions">
        <button type="button" class="btn btn-ghost btn-sm" onclick={() => close(false)}>Cancel</button>
        <button type="button" class="btn btn-amber btn-sm" onclick={() => close(true)}>Proceed</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.7);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000000;
  }
  .modal-box {
    background: var(--color-surface, #0f0f1a);
    border: 1px solid var(--color-border-hover, #242d42);
    border-radius: 8px;
    padding: 24px;
    max-width: 320px;
    width: 100%;
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.8);
  }
  .modal-box h3 {
    color: var(--color-accent, #f0b429);
    font-size: 14px;
    margin-bottom: 12px;
    font-weight: bold;
    font-family: var(--font-mono, monospace);
  }
  .modal-box p {
    color: var(--color-text, #dde4f0);
    font-size: 13px;
    margin-bottom: 16px;
    line-height: 1.6;
  }
  .warn-toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    color: var(--color-text, #dde4f0);
    font-size: 13px;
    margin-top: 10px;
  }
  .warn-toggle input {
    accent-color: var(--color-accent, #f0b429);
  }
  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    margin-top: 20px;
  }
  .btn-ghost {
    font-family: var(--font-mono, monospace);
    font-size: 12px;
    font-weight: bold;
    padding: 6px 12px;
    border-radius: 3px;
    cursor: pointer;
    background: none;
    color: var(--color-text-muted, #5a6a85);
    border: 1px solid var(--color-border-hover, #242d42);
    transition: opacity 0.15s;
  }
  .btn-ghost:hover {
    opacity: 0.7;
  }
  .btn-amber {
    font-family: var(--font-mono, monospace);
    font-size: 12px;
    font-weight: bold;
    padding: 6px 12px;
    border-radius: 3px;
    cursor: pointer;
    background: var(--color-accent, #f0b429);
    color: var(--color-background, #09090f);
    border: 1px solid var(--color-accent, #f0b429);
    transition: opacity 0.15s;
  }
  .btn-amber:hover {
    opacity: 0.7;
  }
  .btn-ghost:focus-visible,
  .btn-amber:focus-visible,
  .warn-toggle input:focus-visible {
    outline: 2px solid var(--color-text, #dde4f0);
    outline-offset: 2px;
  }
</style>
