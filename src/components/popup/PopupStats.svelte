<script lang="ts">
  import { onMount } from "svelte";
  import { storage } from "wxt/utils/storage";
  import { ACTIVE_SETTINGS_TAB_KEY, LAST_LOG_SUBMITTED_AT_KEY } from "@/lib/constants";
  import { configStorage } from "@/lib/storage/config";
  import { formatMinutesToHoursStr, goalProgress, parsePopupSummary } from "@/lib/utils/stats-parser";
  import { refreshUserStats, resolveUsername } from "@/lib/api/nihongotracker";
  import { browser } from "wxt/browser";

  let statsData = $state<any>(null);
  let hasKey = $state(true);
  let goalMinutes = $state(0);
  let error = $state("");
  let parsed = $derived(parsePopupSummary(statsData));
  let goal = $derived(goalProgress(parsed.todayMins, goalMinutes));

  async function loadStats(force = false) {
    const config = await configStorage.getValue();
    hasKey = !!config.apiKey;
    goalMinutes = Number(config.dailyGoalMinutes) || 0;
    if (!hasKey) return;
    error = "";
    statsData ??= await storage.getItem('local:userStats');
    try {
      const username = await resolveUsername();
      if (!username) {
        error = "Could not check your API key with NihongoTracker.";
        return;
      }
      const result = await refreshUserStats(username, force);
      if (result.stats) statsData = result.stats;
      error = result.error ?? "";
    } catch (err: any) {
      /* Offline or API down: keep showing the cached stats loaded above. */
      error = err.message;
    }
  }

  onMount(() => {
    loadStats();
    const unwatch = storage.watch<any>('local:userStats', (newVal) => {
      statsData = newVal;
      if (newVal) error = "";
    });
    const unwatchConfig = configStorage.watch((config) => {
      hasKey = !!config?.apiKey;
      goalMinutes = Number(config?.dailyGoalMinutes) || 0;
    });
    // The API client stamps this key after every successful log submission. Force a
    // fresh fetch (bypassing the 5-min cache) so the popup stats reflect the new log
    // immediately instead of showing stale numbers. [FIX]
    const unwatchInvalidation = storage.watch<number>(LAST_LOG_SUBMITTED_AT_KEY, () => {
      loadStats(true);
    });
    return () => {
      unwatch();
      unwatchConfig();
      unwatchInvalidation();
    };
  });

  async function openSettingsTab(tab: "dashboard" | "api") {
    // Store the target tab in case the settings page needs to open fresh
    await storage.setItem(ACTIVE_SETTINGS_TAB_KEY, tab);
    // Route through the background script which handles:
    // 1. Finding and focusing an existing settings tab
    // 2. Sending SWITCH_SETTINGS_TAB to switch to it
    // 3. Opening a new settings tab if none exists
    if (browser?.runtime?.sendMessage) {
      browser.runtime.sendMessage({ action: "OPEN_SETTINGS", tab }).catch(() => {});
    }
  }
</script>

<div class="stats">
  {#if !hasKey}
    <div class="notices">
      <button class="link" onclick={() => openSettingsTab("api")}>Add your API key to see your stats</button>
    </div>
  {:else if !statsData}
    <div class="notices">
      {#if error}
        <span class="error" title={error}>Stats unavailable</span>
        <button class="link" onclick={() => loadStats(true)}>Retry</button>
      {:else}
        <span>Loading stats…</span>
      {/if}
    </div>
  {:else}
    <span class="streak" title="Longest streak: {parsed.longestStreak} days">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>
      </svg>
      <strong>{parsed.currentStreak}</strong>
      <span class="streak-unit">day streak</span>
    </span>

    {#if error}
      <button class="stale" title="Could not refresh: {error}. Click to retry." aria-label="Stats may be out of date. Retry" onclick={() => loadStats(true)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>
        </svg>
      </button>
    {/if}

    <dl class="figures">
      <div>
        <dt>Today</dt>
        <dd>{parsed.todayHoursStr}</dd>
        {#if goal}
          <dd class="goal" class:done={goal.done} title="{goal.percent}% of your daily goal of {formatMinutesToHoursStr(goal.goal)} h">
            <svg viewBox="0 0 36 36" role="img" aria-label="{goal.percent}% of daily goal">
              <circle class="track" cx="18" cy="18" r="15.9155" />
              <circle class="fill" cx="18" cy="18" r="15.9155" stroke-dasharray="{goal.percent}, 100" />
            </svg>
          </dd>
        {/if}
      </div>
      <div><dt>Week</dt><dd>{parsed.weekHoursStr}</dd></div>
      <div><dt>Month</dt><dd>{parsed.monthHoursStr}</dd></div>
    </dl>
  {/if}

  <button class="dashboard-link" title="Open dashboard" aria-label="Open dashboard" onclick={() => openSettingsTab("dashboard")}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>
    </svg>
  </button>
</div>

<style>
  .stats {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 12px;
    font-size: 11px;
    flex-shrink: 0;
  }

  .streak {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--color-accent);
    white-space: nowrap;
    cursor: default;
  }
  .streak svg {
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }
  .streak strong {
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  .streak-unit {
    color: var(--color-text-muted);
  }

  .figures {
    display: flex;
    justify-content: flex-end;
    gap: 12px;
    flex: 1;
    min-width: 0;
  }
  .figures div {
    display: flex;
    align-items: baseline;
    gap: 4px;
    white-space: nowrap;
  }
  .figures dt {
    color: var(--color-text-muted);
  }
  .figures dd {
    color: var(--color-text);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .notices {
    display: flex;
    gap: 8px;
    flex: 1;
    min-width: 0;
    color: var(--color-text-muted);
    white-space: nowrap;
  }
  .notices .error {
    color: var(--color-error);
  }
  .link {
    background: none;
    border: none;
    padding: 0;
    color: inherit;
    font-size: inherit;
    cursor: pointer;
    text-decoration: underline;
  }
  .link:hover {
    color: var(--color-accent);
  }

  .stale {
    display: inline-flex;
    flex-shrink: 0;
    background: none;
    border: none;
    padding: 0;
    color: var(--color-error);
    cursor: pointer;
  }
  .stale svg {
    width: 12px;
    height: 12px;
  }

  .figures .goal {
    align-self: center;
  }
  .goal svg {
    display: block;
    width: 12px;
    height: 12px;
    transform: rotate(-90deg);
  }
  .goal circle {
    fill: none;
    stroke-width: 6;
  }
  .goal .track {
    stroke: color-mix(in srgb, var(--color-text) 15%, transparent);
  }
  .goal .fill {
    stroke: var(--color-accent);
  }
  .goal.done .fill {
    stroke: var(--color-api-green, var(--color-accent));
  }

  .dashboard-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    background: none;
    border: none;
    border-radius: var(--rounded-btn, 4px);
    color: var(--color-text-muted);
    cursor: pointer;
    transition: color 0.15s, background-color 0.15s;
  }
  .dashboard-link:hover {
    color: var(--color-accent);
    background: color-mix(in srgb, var(--color-text) 7%, transparent);
  }
  .dashboard-link svg {
    width: 13px;
    height: 13px;
  }
</style>
