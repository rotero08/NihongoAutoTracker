<script lang="ts">
  import { onMount } from "svelte";
  import { storage } from "wxt/utils/storage";
  import { configStorage } from "@/lib/storage/config";
  import { LAST_LOG_SUBMITTED_AT_KEY } from "@/lib/constants";
  import {
    compileBaseLogs,
    generateHeatmapCells,
    getRecent7DaysData,
    getMonthlyOverviewData,
    formatMinutesToHoursStr,
    formatHoursToHMM,
    computeLevelFromXp,
    computeRecentReadingSpeed,
    formatMinutesToHuman,
    dayKeyOf,
    statsNow,
    recentMinutes,
    goalProgress
  } from "@/lib/utils/stats-parser";
  import { patchConfig, refreshUserStats, resolveUsername } from "@/lib/api/nihongotracker";

  interface Props {
    onStatus: (msg: string, err?: boolean) => void;
    onConfirm: (title: string, msg: string) => Promise<boolean>;
  }
  let { onStatus, onConfirm }: Props = $props();

  const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  // ── Reactive States ──
  let statsData = $state<any>(null);
  let config = $state<any>({});
  let loaded = $state(false);
  let heatmapContainer = $state<HTMLElement | null>(null);
  let isScrollable = $state(false);

  let heatmapYear = $state(new Date().getFullYear());
  let overviewYear = $state(new Date().getFullYear());
  let monthsExpanded = $state(false);
  let isDragging = $state(false);

  // ── Stats freshness tracking ──
  let lastFetchedAt = $state<number | null>(null);
  let refreshError = $state("");
  let isRefreshing = $state(false);
  /* Ticks every 30 seconds: keeps the "updated" label and today's date current. */
  let clock = $state(Date.now());

  /** Human-readable relative time string, e.g. "2 mins ago" */
  function formatRelativeTime(ts: number | null, now: number): string {
    if (!ts) return 'never';
    const diffSec = Math.floor((now - ts) / 1000);
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} min${diffMin === 1 ? '' : 's'} ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} hr${diffHr === 1 ? '' : 's'} ago`;
    return new Date(ts).toLocaleDateString();
  }

  let lastUpdatedLabel = $derived(formatRelativeTime(lastFetchedAt, clock));

  // ── Highly Optimized Decoupled Reactivity Derivations ──
  let todayKey = $derived(dayKeyOf(statsNow(statsData, new Date(clock))));

  // Base single-pass calculation runs ONLY when statsData or the day changes
  let baseLogs = $derived.by(() => {
    todayKey;
    return compileBaseLogs(statsData, overviewYear);
  });

  // Granular derivations isolate components; updates to one don't trigger recalculations of the other
  let heatmapCells = $derived(generateHeatmapCells(heatmapYear, baseLogs.logsByDayKey));

  let recent7DaysResult = $derived(getRecent7DaysData(baseLogs.logsByDayKey, statsNow(statsData)));
  let recent7Days = $derived(recent7DaysResult.days);
  let ceilingHours = $derived(recent7DaysResult.ceilingHours);
  let finalMonthlyOverview = $derived(getMonthlyOverviewData(overviewYear, baseLogs.logsByMonthKey));

  // Pace from what was actually logged over the last 7 and 30 days.
  let pace = $derived.by(() => {
    const now = statsNow(statsData);
    const week = recentMinutes(baseLogs.logsByDayKey, 7, now);
    return { daily: Math.round(week / 7), week, month: recentMinutes(baseLogs.logsByDayKey, 30, now) };
  });

  function formatHourTick(h: number) {
    if (h % 1 === 0) return `${h}h`;
    return `${h.toFixed(1).replace('.0', '')}h`;
  }

  let parsed = $derived.by(() => {
    const totals = baseLogs.totals;
    const readingHours = totals.readingHours || 0;
    const listeningHours = totals.listeningHours || 0;
    const totalChars = totals.totalChars || 0;
    const readingSpeed = computeRecentReadingSpeed(statsData);
    const allTimeHours = totals.totalTimeHours || 0;

    const totalXp = statsData?.userXp ?? totals.totalXp ?? 0;

    let userLevel = statsData?.userLevel;
    let xpInLevel = 0;
    let xpForNextLevel = 0;
    let xpPercent = 0;

    if (statsData?.userXp !== undefined && statsData?.userLevel !== undefined && statsData?.userXpToNextLevel !== undefined && statsData?.userXpToCurrentLevel !== undefined) {
      userLevel = statsData.userLevel;
      xpInLevel = statsData.userXp - statsData.userXpToCurrentLevel;
      xpForNextLevel = statsData.userXpToNextLevel - statsData.userXpToCurrentLevel;
      xpPercent = xpForNextLevel > 0 ? Math.min(100, Math.round((xpInLevel / xpForNextLevel) * 100)) : 0;
    } else {
      const levelInfo = computeLevelFromXp(totalXp);
      userLevel = levelInfo.level;
      xpInLevel = levelInfo.xpInLevel;
      xpForNextLevel = levelInfo.xpForNextLevel;
      xpPercent = levelInfo.xpPercent;
    }

    return {
      todayHours: baseLogs.todayMins / 60,
      weekHours: baseLogs.weekMins / 60,
      monthHours: baseLogs.monthMins / 60,
      allTimeHours,
      todayHoursStr: formatMinutesToHoursStr(baseLogs.todayMins),
      weekHoursStr: formatMinutesToHoursStr(baseLogs.weekMins),
      monthHoursStr: formatMinutesToHoursStr(baseLogs.monthMins),
      allTimeHoursStr: formatHoursToHMM(allTimeHours),
      currentStreak: statsData?.streaks?.currentStreak ?? 0,
      longestStreak: statsData?.streaks?.longestStreak ?? 0,
      userLevel,
      userXp: totalXp,
      xpInLevel,
      xpForNextLevel,
      xpPercent,
      readingHours,
      listeningHours,
      totalChars,
      readingSpeed
    };
  });

  // Goal metrics computations
  let dailyGoalMinutes = $derived(Math.max(0, Number(config?.dailyGoalMinutes) || 0));
  let goal = $derived(goalProgress(baseLogs.todayMins, dailyGoalMinutes));

  async function saveDailyGoal(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const minutes = Math.min(1440, Math.max(0, Math.round(Number(input.value) || 0)));
    input.value = String(minutes);
    try {
      await patchConfig({ dailyGoalMinutes: minutes });
      config = { ...config, dailyGoalMinutes: minutes };
      onStatus(minutes ? "✓ Daily goal saved" : "✓ Daily goal turned off");
    } catch (error: any) {
      onStatus(error.message, true);
    }
  }

  // Chronologically sorted month columns bypasses redundant .sort()
  let monthLabelOffsets = $derived.by(() => {
    const offsets: { name: string; col: number }[] = [];
    const cells = heatmapCells;
    const seenMonths = new Set<number>();

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const month = cell.month;

      if (!seenMonths.has(month) && cell.inYear) {
        seenMonths.add(month);
        const colIndex = Math.floor(i / 7);
        offsets.push({
          name: MONTH_NAMES[month],
          col: colIndex
        });
      }
    }
    return offsets;
  });

  let displayedMonths = $derived(
    monthsExpanded ? finalMonthlyOverview : finalMonthlyOverview.slice(0, 4)
  );

  function checkScrollability() {
    if (heatmapContainer) {
      isScrollable = heatmapContainer.scrollWidth > heatmapContainer.offsetWidth;
    }
  }

  /** Bring today into view when the heatmap is wider than the window. */
  function showToday() {
    const container = heatmapContainer;
    if (!container) return;
    const cell = container.querySelector<HTMLElement>(".cell.is-today");
    if (!cell) {
      container.scrollLeft = 0;
      return;
    }
    container.scrollLeft += cell.getBoundingClientRect().left - container.getBoundingClientRect().left - container.clientWidth * 0.75;
  }

  $effect(() => {
    const container = heatmapContainer;
    if (!container) return;
    const resizeObserver = new ResizeObserver(checkScrollability);
    resizeObserver.observe(container);
    checkScrollability();
    return () => resizeObserver.disconnect();
  });

  // On first show and after switching years.
  $effect(() => {
    heatmapYear;
    if (heatmapContainer) requestAnimationFrame(showToday);
  });

  /** Fetch the stats; `force` skips the 5-minute cache. */
  async function refresh(force: boolean) {
    if (isRefreshing || !config?.apiKey) return;
    isRefreshing = true;
    try {
      const username = await resolveUsername();
      if (!username) {
        refreshError = "Could not check your API key with NihongoTracker.";
        return;
      }
      config = { ...config, username };
      const result = await refreshUserStats(username, force);
      if (result.stats) statsData = result.stats;
      refreshError = result.error ?? "";
    } catch (error: any) {
      refreshError = error.message;
    } finally {
      isRefreshing = false;
    }
  }

  async function forceRefresh() {
    await refresh(true);
    if (refreshError) onStatus(`Refresh failed: ${refreshError}`, true);
  }

  async function loadData() {
    config = await configStorage.getValue();
    statsData = await storage.getItem('local:userStats');
    lastFetchedAt = await storage.getItem<number>('local:userStatsLastFetched');
    loaded = true;
    await refresh(false);
  }

  onMount(() => {
    loadData();

    // Watch for storage-level stats updates (e.g. from other tabs re-caching)
    const unwatch = storage.watch<any>('local:userStats', (newVal) => {
      statsData = newVal;
    });
    const unwatchFetched = storage.watch<number>('local:userStatsLastFetched', (newVal) => {
      lastFetchedAt = newVal;
      clock = Date.now();
    });
    const unwatchConfig = configStorage.watch((newVal) => {
      config = newVal ?? {};
    });

    // Watch for the "stats are stale" signal emitted after every successful log submission.
    // When triggered, bypass the cache and force a fresh fetch from the server.
    const unwatchInvalidation = storage.watch<number>(LAST_LOG_SUBMITTED_AT_KEY, (_newVal) => {
      refresh(true);
    });

    const clockTimer = setInterval(() => (clock = Date.now()), 30_000);

    return () => {
      unwatch();
      unwatchFetched();
      unwatchConfig();
      unwatchInvalidation();
      clearInterval(clockTimer);
    };
  });

  function switchHeatmapYear(direction: 'prev' | 'next') {
    heatmapYear = direction === 'next' ? heatmapYear + 1 : heatmapYear - 1;
  }

  function switchOverviewYear(direction: 'prev' | 'next') {
    overviewYear = direction === 'next' ? overviewYear + 1 : overviewYear - 1;
  }

  function toggleTimeline() {
    monthsExpanded = !monthsExpanded;
  }

  function scrollHeatmap(direction: 'left' | 'right') {
    if (!heatmapContainer) return;
    const amount = 180;
    heatmapContainer.scrollTo({
      left: heatmapContainer.scrollLeft + (direction === 'right' ? amount : -amount),
      behavior: 'smooth'
    });
  }

  // High-performance unified Drag-to-pan scrolling coordinate tracker using requestAnimationFrame
  function handleDragStart(e: MouseEvent | TouchEvent) {
    if (!heatmapContainer) return;
    isDragging = true;
    
    const clientX = 'touches' in e ? e.touches[0].clientX : (e as MouseEvent).clientX;
    const startX = clientX - heatmapContainer.offsetLeft;
    const scrollLeft = heatmapContainer.scrollLeft;
    
    let frameId: number;

    const handleDragMove = (moveEvent: MouseEvent | TouchEvent) => {
      if (!isDragging || !heatmapContainer) return;
      
      // Prevent standard browser touch action scroll from interfering with horizontal drag-to-pan gesture
      if (moveEvent.cancelable) {
        moveEvent.preventDefault();
      }

      const currentClientX = 'touches' in moveEvent ? moveEvent.touches[0].clientX : (moveEvent as MouseEvent).clientX;
      const x = currentClientX - heatmapContainer.offsetLeft;
      const walk = (x - startX) * 1.5;

      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        if (heatmapContainer) {
          heatmapContainer.scrollLeft = scrollLeft - walk;
        }
      });
    };

    const handleDragEnd = () => {
      isDragging = false;
      cancelAnimationFrame(frameId);
      window.removeEventListener('mousemove', handleDragMove);
      window.removeEventListener('mouseup', handleDragEnd);
      window.removeEventListener('touchmove', handleDragMove);
      window.removeEventListener('touchend', handleDragEnd);
    };

    window.addEventListener('mousemove', handleDragMove, { passive: true });
    window.addEventListener('mouseup', handleDragEnd);
    // passive: false is required to permit preventDefault() within the move handler
    window.addEventListener('touchmove', handleDragMove, { passive: false });
    window.addEventListener('touchend', handleDragEnd);
  }
</script>

<div class="stats-tab">
  <!-- Header -->
  <div class="stats-header">
    <div style="display: flex; flex-direction: column; gap: 2px;">
      <h2>Immersion Analytics</h2>
      {#if config?.username}
        <span class="font-mono" style="font-size: 10px; color: var(--color-text-muted);">@{config.username}</span>
      {/if}
    </div>
    {#if !loaded || config?.apiKey}
    <div class="header-controls">
      <!-- Last-updated timestamp + manual refresh button -->
      <div class="refresh-status-group">
        <span class="last-updated-label font-mono" title="Last fetched from NihongoTracker">
          Updated: {lastUpdatedLabel}
        </span>
        <button
          id="dashboard-refresh-btn"
          class="btn-refresh font-mono"
          class:spinning={isRefreshing}
          onclick={forceRefresh}
          disabled={isRefreshing || !config?.apiKey}
          aria-label="Refresh stats"
          title="Fetch latest stats from NihongoTracker"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="refresh-icon">
            <polyline points="23 4 23 10 17 10"/>
            <polyline points="1 20 1 14 7 14"/>
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
          </svg>
          <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </div>
      {#if config?.username}
      <a href="https://nihongotracker.app/user/{encodeURIComponent(config.username)}/stats" target="_blank" rel="noopener noreferrer" class="btn-profile font-mono">
        <span>View Web Profile</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="profile-link-icon">
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3"/>
        </svg>
      </a>
      {/if}
    </div>
    {/if}
  </div>

  {#if loaded && !config?.apiKey}
    <div class="empty-state">
      <strong>No API key yet</strong>
      <span>Add your NihongoTracker API key in the API Key tab to see your stats here.</span>
    </div>
  {:else}
  {#if refreshError}
    <div class="refresh-error font-mono" role="alert">
      Refresh failed: {refreshError}{statsData ? " Showing the stats fetched earlier." : ""}
    </div>
  {/if}

  <!-- Hero Row Split Grid Layout -->
  <div class="dashboard-hero-row">
    <!-- Left Column: Sidebar Progression Hub & Gauges -->
    <div class="hero-profile-sidebar">
      <div class="profile-card">
        <!-- Goal Progress Widget -->
        {#if goal}
          <div class="goal-widget-row">
            <div class="svg-ring-container">
              <svg viewBox="0 0 36 36">
                <path class="circle-chart-bg" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                <path class="circle-chart-fill" stroke-dasharray="{goal.percent}, 100" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
              </svg>
              <div class="circle-percentage-text font-mono">{goal.percent}%</div>
            </div>
            <div class="goal-text-meta">
              <span class="goal-title">{goal.done ? "Daily Goal Reached" : "Daily Progress"}</span>
              <span class="goal-hrs font-mono">{parsed.todayHoursStr} <span class="val-unit">hrs</span></span>
              <span class="goal-sub">Goal Target: {formatMinutesToHoursStr(goal.goal)} hr</span>
            </div>
          </div>
        {:else}
          <!-- Dashed Placeholder Card -->
          <div class="no-goal-defined-widget">
            <div class="no-goal-icon-wrap">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>
              </svg>
            </div>
            <div class="goal-text-meta">
              <span class="goal-title">Daily Target</span>
              <span class="goal-hrs font-mono" style="font-size: 11px; color: var(--color-text-muted);">No daily goal</span>
              <span class="goal-sub font-mono" style="font-size: 8.5px;">Set the minutes below</span>
            </div>
          </div>
        {/if}
        <label class="goal-setting font-mono">
          Daily goal
          <input type="number" min="0" max="1440" step="5" value={dailyGoalMinutes} onchange={saveDailyGoal} title="0 turns the goal off" />
          min (0 = off)
        </label>

        <!-- Level Progress Gauge -->
        <div class="level-gauge-block">
          <div class="level-header-row">
            <div style="display: flex; flex-direction: column; gap: 2px;">
              <span class="lvl-title">Immersion Level</span>
              <span class="lvl-total-xp font-mono" style="font-size: 9px; color: var(--color-text-muted, #7a8ca5);">{parsed.userXp.toLocaleString()} Total XP</span>
            </div>
            <span class="lvl-number font-mono">{parsed.userLevel}</span>
          </div>
          <div class="lvl-bar-track">
            <div class="lvl-bar-fill" style="width: {parsed.xpPercent}%;"></div>
          </div>
          <div class="lvl-xp-meta font-mono">
            <span>{parsed.xpInLevel.toLocaleString()}/{parsed.xpForNextLevel.toLocaleString()} XP</span>
            <span>{parsed.xpPercent}% to Level {parsed.userLevel + 1}</span>
          </div>
        </div>
      </div>

      <!-- Immersion Volumes 2x2 Grid Layout -->
      <div class="volumes-card">
        <div class="volumes-grid">
          <div class="vol-block">
            <span class="vol-lbl">Today</span>
            <span class="vol-val font-mono">{parsed.todayHoursStr} <span class="val-unit">hrs</span></span>
          </div>
          <div class="vol-block">
            <span class="vol-lbl">This Week</span>
            <span class="vol-val font-mono">{parsed.weekHoursStr} <span class="val-unit">hrs</span></span>
          </div>
          <div class="vol-block">
            <span class="vol-lbl">This Month</span>
            <span class="vol-val font-mono">{parsed.monthHoursStr} <span class="val-unit">hrs</span></span>
          </div>
          <div class="vol-block">
            <span class="vol-lbl">All Time</span>
            <span class="vol-val font-mono">{parsed.allTimeHoursStr} <span class="val-unit">hrs</span></span>
          </div>
        </div>
      </div>

      <!-- Reading Speed Speedometer Gauge -->
      <div class="speed-gauge-card">
        <div class="speed-header">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2zM22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>
          </svg>
          <span class="speed-title">Average Reading Pace</span>
        </div>
        <span class="speed-value font-mono">
          {parsed.readingSpeed ? parsed.readingSpeed.toLocaleString() : "—"} <span class="speed-unit">chars/hr</span>
        </span>
        {#if !parsed.readingSpeed}
          <span class="speed-note">Needs 30 minutes of reading with characters logged in the last 30 days.</span>
        {/if}
        <div class="speed-slider-wrap">
          <div class="speed-slider-track">
            <div class="speed-slider-pointer" style="left: {Math.min(95, Math.max(5, (parsed.readingSpeed / 20000) * 100))}%;"></div>
          </div>
          <div class="speed-slider-labels font-mono">
            <span>Moderate</span>
            <span>Active</span>
            <span>Fast</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Right Column Stack: Heatmap & Recent Distribution -->
    <div class="hero-trends-stack">
      <!-- 1. Full-Year 53-Week Heatmap -->
      <div class="hero-heatmap-card">
        <div class="heatmap-header-row">
          <h3 class="section-title">Immersion Heatmap</h3>
          <div class="heatmap-header-right">
            <!-- Year Selector Toggles -->
            <div class="year-toggler">
              <button class="year-btn" onclick={() => switchHeatmapYear('prev')} aria-label="Previous Year" title="Previous Year">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
              <span class="year-lbl-txt font-mono">{heatmapYear}</span>
              <button class="year-btn" onclick={() => switchHeatmapYear('next')} aria-label="Next Year" title="Next Year">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
            </div>
            <!-- Flame Streaks -->
            <div class="streak-container">
              <div class="nt-streak-pill">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>
                </svg>
                <span class="font-mono">Streak: {parsed.currentStreak}d</span>
              </div>
              <div class="nt-streak-pill max font-mono">
                <span>Longest: {parsed.longestStreak}d</span>
              </div>
            </div>
          </div>
        </div>

        <div class="heatmap-grid-outer">
          <!-- Inline overlay slide arrows positioned outside the scroll wrap -->
          {#if isScrollable}
            <button class="slide-btn left" onclick={() => scrollHeatmap('left')} aria-label="Scroll Left" title="Scroll Left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
          {/if}

          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <div 
            class="heatmap-scroll-wrapper" 
            bind:this={heatmapContainer}
            onmousedown={handleDragStart}
            ontouchstart={handleDragStart}
            role="region"
            aria-label="Immersion Heatmap Grid"
            style="cursor: {isDragging ? 'grabbing' : 'grab'};"
          >
            <!-- Fixed dimensions lock preserving alignment regardless of viewport bounds -->
            <div class="heatmap-content-inner" style="width: {Math.ceil(heatmapCells.length / 7) * 12 - 2}px;">
              <!-- Months Timeline Labels aligned chronologically starting from January -->
              <div class="heatmap-months font-mono" style="position: relative; height: 14px; margin-bottom: 2px;">
                {#each monthLabelOffsets as m (m.name)}
                  <span style="position: absolute; left: {m.col * 12}px; width: 24px; text-align: left; white-space: nowrap;">{m.name}</span>
                {/each}
              </div>
              <!-- Grid matrix using CSS columns-major flow layout -->
              <div class="heatmap-grid">
                {#each heatmapCells as cell (cell.dayKey)}
                  <div 
                    class="cell level-{cell.level}" 
                    class:outside-year={!cell.inYear}
                    class:is-today={cell.dayKey === todayKey}
                    title={cell.tooltip}
                  ></div>
                {/each}
              </div>
            </div>
          </div>

          {#if isScrollable}
            <button class="slide-btn right" onclick={() => scrollHeatmap('right')} aria-label="Scroll Right" title="Scroll Right">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          {/if}
        </div>

        <div class="heatmap-legend-row font-mono">
          <span>Less</span>
          <div class="cell level-0" style="width: 10px; height: 10px;"></div>
          <div class="cell level-1" style="width: 10px; height: 10px;"></div>
          <div class="cell level-2" style="width: 10px; height: 10px;"></div>
          <div class="cell level-3" style="width: 10px; height: 10px;"></div>
          <div class="cell level-4" style="width: 10px; height: 10px;"></div>
          <span>More</span>
        </div>
      </div>

      <!-- 2. Recent 7 Days Distribution Stacked Chart -->
      <div class="chart-section">
        <h3 class="section-title">Recent 7 Days Distribution</h3>
        <div class="chart-container">
          <div class="chart-y-axis">
            <span class="y-tick">{formatHourTick(ceilingHours)}</span>
            <span class="y-tick">{formatHourTick(ceilingHours / 2)}</span>
            <span class="y-tick">0h</span>
          </div>
          <div class="chart-bars">
            {#each recent7Days as day (day.dayKey)}
              <div class="bar-col">
                <div class="stacked-bar" title="Total: {formatMinutesToHuman(day.readingMins + day.listeningMins)}
Reading: {formatMinutesToHuman(day.readingMins)}
Listening: {formatMinutesToHuman(day.listeningMins)}">
                  <!-- Reading segmented layers -->
                  <div class="bar-segment reading" style="height: {day.readingPct}%;"></div>
                  <!-- Listening segmented layers -->
                  <div class="bar-segment listening" style="height: {day.listeningPct}%;"></div>
                </div>
                <span class="bar-lbl font-mono">{day.label}</span>
              </div>
            {/each}
          </div>
        </div>
        <div class="legend-row font-mono">
          <div class="legend-item"><span class="swatch listening"></span> Listening</div>
          <div class="legend-item"><span class="swatch reading"></span> Reading</div>
        </div>
      </div>
    </div>
  </div>

  <!-- Bottom Row: Pace Grids and Balance bar -->
  <div class="bottom-trends-panel">
    <!-- Left Split: Pacing metrics -->
    <div class="pacing-grid font-mono">
      <div class="pacing-card" title="Average of the last 7 days">
        <span class="pacing-lbl">Daily Pace</span>
        <div class="pacing-val">
          {formatMinutesToHoursStr(pace.daily)} <span class="val-unit">hrs/day</span>
        </div>
      </div>
      <div class="pacing-card">
        <span class="pacing-lbl">Last 7 Days</span>
        <div class="pacing-val">
          {formatMinutesToHoursStr(pace.week)} <span class="val-unit">hrs</span>
        </div>
      </div>
      <div class="pacing-card">
        <span class="pacing-lbl">Last 30 Days</span>
        <div class="pacing-val">
          {formatMinutesToHoursStr(pace.month)} <span class="val-unit">hrs</span>
        </div>
      </div>
    </div>

    <!-- Right Split: Lifetime split bar -->
    <div class="balance-section">
      <h3 class="section-title">Lifetime Immersion Balance</h3>
      <div class="balance-track">
        <div class="track-fill listening" style="width: {parsed.allTimeHours > 0 ? (parsed.listeningHours / parsed.allTimeHours) * 100 : 50}%;"></div>
        <div class="track-fill reading" style="width: {parsed.allTimeHours > 0 ? (parsed.readingHours / parsed.allTimeHours) * 100 : 50}%;"></div>
      </div>
      <div class="balance-details font-mono">
        <span>Listening: {parsed.allTimeHours > 0 ? Math.round((parsed.listeningHours / parsed.allTimeHours) * 100) : 0}% ({Math.round(parsed.listeningHours)} hrs)</span>
        <span>Reading: {parsed.allTimeHours > 0 ? Math.round((parsed.readingHours / parsed.allTimeHours) * 100) : 0}% ({Math.round(parsed.readingHours)} hrs)</span>
      </div>
    </div>
  </div>

  <!-- Full-Width Monthly Timeline Overview -->
  <div class="monthly-overview-card">
    <div class="monthly-header-row">
      <h3 class="section-title">Monthly Immersion Overview</h3>
      <div class="year-toggler">
        <button class="year-btn" onclick={() => switchOverviewYear('prev')} aria-label="Previous Year" title="Previous Year">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <span class="year-lbl-txt font-mono">{overviewYear}</span>
        <button class="year-btn" onclick={() => switchOverviewYear('next')} aria-label="Next Year" title="Next Year">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>
    </div>

    <div class="monthly-timeline-wrapper">
      {#if finalMonthlyOverview.length === 0}
        <div style="font-size: 11px; color: var(--color-text-muted); text-align: center; padding: 20px 0;">
          No logs found for {overviewYear}
        </div>
      {:else}
        {#each displayedMonths as item (item.monthIndex)}
          <div class="month-timeline-row">
            <span class="month-lbl font-mono">{item.monthName}</span>
            <span class="month-total-time font-mono">
              Total: <strong>{item.totalTimeStr}</strong> ({item.listeningTimeStr} / {item.readingTimeStr}) hrs
            </span>
            <span class="month-consistency-pill font-mono">{item.activeDays} / {item.totalDays} active days</span>
            <div class="month-ratio-track-wrap">
              <div class="month-ratio-track">
                <div class="month-ratio-fill-listening" style="width: {item.ratioListening}%;"></div>
                <div class="month-ratio-fill-reading" style="width: {item.ratioReading}%;"></div>
              </div>
              <div class="month-ratio-meta font-mono">
                <span>Listening: {Math.round(item.ratioListening)}%</span>
                <span>Reading: {Math.round(item.ratioReading)}%</span>
              </div>
            </div>
          </div>
        {/each}
      {/if}
    </div>

    {#if finalMonthlyOverview.length > 4}
      <button class="btn-expand-months font-mono" onclick={toggleTimeline}>
        <span>{monthsExpanded ? 'Show Less' : 'Show All Months'}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="expand-chevron" style="transform: rotate({monthsExpanded ? '180deg' : '0deg'});">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
      </button>
    {/if}
  </div>
  {/if}
</div>

<style>
  :global(:root) {
    --color-reading: color-mix(in srgb, var(--color-accent) 45%, var(--color-text));
  }

  .stats-tab {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 20px;
    background-color: var(--color-background);
  }

  .stats-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--color-border, #1a2235);
    padding-bottom: 10px;
    margin-bottom: 4px;
  }

  .stats-header h2 {
    font-size: 16px;
    font-weight: bold;
    color: var(--color-text);
    letter-spacing: 0.04em;
    margin: 0;
  }

  .header-controls {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .refresh-status-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .last-updated-label {
    font-size: 9px;
    color: var(--color-text-muted, #7a8ca5);
    white-space: nowrap;
    letter-spacing: 0.03em;
  }

  .btn-refresh {
    display: flex;
    align-items: center;
    gap: 5px;
    font-weight: bold;
    font-size: 10px;
    padding: 5px 10px;
    border-radius: var(--rounded-btn, 4px);
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    color: var(--color-text-muted, #7a8ca5);
    transition: color 0.15s, border-color 0.15s;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    cursor: pointer;
  }

  .btn-refresh:hover:not(:disabled) {
    color: var(--color-accent);
    border-color: var(--color-accent);
  }

  .btn-refresh:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .refresh-icon {
    width: 11px;
    height: 11px;
    flex-shrink: 0;
    transition: transform 0.4s ease;
  }

  @keyframes spin-refresh {
    from { transform: rotate(0deg); }
    to   { transform: rotate(360deg); }
  }

  .btn-refresh.spinning .refresh-icon {
    animation: spin-refresh 0.8s linear infinite;
  }

  .btn-profile {
    display: flex;
    align-items: center;
    gap: 6px;
    text-decoration: none;
    font-weight: bold;
    font-size: 10px;
    padding: 6px 12px;
    border-radius: var(--rounded-btn, 4px);
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    color: var(--color-text-muted, #7a8ca5) !important;
    transition: all 0.15s;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    cursor: pointer;
  }

  .btn-profile:hover {
    color: var(--color-text) !important;
    border-color: var(--color-accent);
  }

  .profile-link-icon {
    width: 12px;
    height: 12px;
  }

  .dashboard-hero-row {
    display: grid;
    grid-template-columns: 280px 1fr;
    gap: 20px;
    align-items: stretch;
  }

  .hero-profile-sidebar {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .profile-card {
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex: 1;
    justify-content: center;
  }

  .goal-widget-row {
    display: flex;
    align-items: center;
    gap: 16px;
  }

  .svg-ring-container {
    width: 64px;
    height: 64px;
    position: relative;
    flex-shrink: 0;
  }

  .svg-ring-container svg {
    transform: rotate(-90deg);
    width: 100%;
    height: 100%;
  }

  .circle-chart-bg {
    fill: none;
    stroke: var(--color-border, #1a2235);
    stroke-width: 3.5;
  }

  .circle-chart-fill {
    fill: none;
    stroke: var(--color-accent);
    stroke-width: 3.5;
    stroke-linecap: round;
  }

  .circle-percentage-text {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    font-size: 13px;
    font-weight: bold;
    color: var(--color-accent);
  }

  .goal-text-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .goal-title {
    font-size: 9px;
    font-weight: bold;
    color: var(--color-text-muted, #7a8ca5);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .goal-hrs {
    font-size: 16px;
    font-weight: bold;
    color: var(--color-text);
  }

  .goal-sub {
    font-size: 9.5px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .goal-setting {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 9.5px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .goal-setting input {
    width: 62px;
    padding: 3px 6px;
    background: var(--color-surface, #0d0d1c);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: 3px;
    color: var(--color-text);
    font-family: var(--font-mono, monospace);
    font-size: 10px;
    color-scheme: var(--nt-color-scheme, dark);
  }

  .goal-setting input:focus-visible {
    outline: none;
    border-color: var(--color-accent);
  }

  .speed-note {
    font-size: 9px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .refresh-error {
    font-size: 10px;
    color: var(--color-error);
    border: 1px solid color-mix(in srgb, var(--color-error) 30%, transparent);
    border-radius: var(--rounded-box, 6px);
    padding: 8px 12px;
  }

  .no-goal-defined-widget {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 8px;
    background: rgba(255, 255, 255, 0.01);
    border: 1px dashed var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
  }

  .no-goal-icon-wrap {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background-color: var(--color-surface, #0d0d1c);
    border: 1px solid var(--color-border, #1a2235);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--color-text-muted, #7a8ca5);
    flex-shrink: 0;
  }

  .no-goal-icon-wrap svg {
    width: 16px;
    height: 16px;
  }

  .level-gauge-block {
    border-top: 1px dashed var(--color-border, #1a2235);
    padding-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .level-header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .lvl-title {
    font-size: 9px;
    font-weight: bold;
    color: var(--color-text-muted, #7a8ca5);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .lvl-number {
    font-size: 26px;
    font-weight: bold;
    color: var(--color-accent);
    line-height: 1;
  }

  .lvl-bar-track {
    width: 100%;
    height: 6px;
    background-color: var(--color-surface, #0d0d1c);
    border-radius: 3px;
    overflow: hidden;
  }

  .lvl-bar-fill {
    height: 100%;
    background-color: var(--color-accent);
    border-radius: 3px;
  }

  .lvl-xp-meta {
    display: flex;
    justify-content: space-between;
    font-size: 9px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .volumes-card {
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .volumes-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
  }

  .vol-block {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .vol-lbl {
    font-size: 8.5px;
    font-weight: bold;
    color: var(--color-text-muted, #7a8ca5);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .vol-val {
    font-size: 15px;
    font-weight: bold;
    color: var(--color-text);
  }

  .val-unit {
    font-size: 10px;
    color: var(--color-text-muted, #7a8ca5);
    font-weight: normal;
  }

  .speed-gauge-card {
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .speed-header {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .speed-header svg {
    width: 12px;
    height: 12px;
  }

  .speed-title {
    font-size: 9px;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .speed-value {
    font-size: 20px;
    font-weight: bold;
    color: var(--color-text);
    line-height: 1;
  }

  .speed-unit {
    font-size: 10px;
    color: var(--color-text-muted, #7a8ca5);
    font-weight: normal;
  }

  .speed-slider-wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .speed-slider-track {
    width: 100%;
    height: 5px;
    background: linear-gradient(to right, var(--color-surface-alt, #10101f) 20%, var(--color-accent) 60%, var(--color-reading) 100%);
    border-radius: 2px;
    position: relative;
    border: 1px solid var(--color-border, #1a2235);
  }

  .speed-slider-pointer {
    width: 4px;
    height: 9px;
    background-color: var(--color-text);
    border-radius: 1px;
    position: absolute;
    top: -2px;
  }

  .speed-slider-labels {
    display: flex;
    justify-content: space-between;
    font-size: 8px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .hero-trends-stack {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .hero-heatmap-card {
    background-color: var(--color-surface, #0d0d1c);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .heatmap-header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
  }

  .section-title {
    font-size: 11px;
    font-weight: bold;
    color: var(--color-text);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    margin: 0;
  }

  .heatmap-header-right {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .year-toggler {
    display: flex;
    align-items: center;
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: 4px;
    padding: 1px 4px;
    gap: 8px;
  }

  .year-btn {
    background: none;
    border: none;
    color: var(--color-text-muted, #7a8ca5);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2px;
    outline: none;
    box-shadow: none !important;
  }

  .year-btn:hover {
    color: var(--color-text);
  }

  .year-btn svg {
    width: 8px;
    height: 8px;
    stroke: currentColor;
  }

  .year-lbl-txt {
    font-size: 9px;
    font-weight: bold;
    color: var(--color-text-muted, #7a8ca5);
  }

  .streak-container {
    display: flex;
    gap: 12px;
    align-items: center;
    flex-wrap: wrap;
  }

  .nt-streak-pill {
    background-color: color-mix(in srgb, var(--color-accent) 8%, transparent) !important;
    border: 1px solid color-mix(in srgb, var(--color-accent) 20%, transparent) !important;
    padding: 2px 8px;
    border-radius: 4px;
    font-size: 9.5px;
    font-weight: bold;
    color: var(--color-accent) !important;
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .nt-streak-pill svg {
    width: 10px;
    height: 10px;
  }

  .nt-streak-pill.max {
    background-color: color-mix(in srgb, var(--color-text) 5%, transparent) !important;
    border-color: var(--color-border, #1a2235) !important;
    color: var(--color-text-muted, #7a8ca5) !important;
  }

  .heatmap-grid-outer {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
    padding: 0 4px;
  }

  .heatmap-scroll-wrapper {
    overflow-x: auto;
    width: 100%;
    scrollbar-width: none !important;
    -ms-overflow-style: none !important;
    user-select: none;
    will-change: scroll-position;
    transform: translate3d(0, 0, 0);
    padding: 4px;
  }

  .heatmap-scroll-wrapper::-webkit-scrollbar {
    display: none !important;
  }

  .heatmap-content-inner {
    width: 634px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .heatmap-months {
    display: block;
    width: 100%;
    font-size: 8.5px;
    color: var(--color-text-muted, #7a8ca5);
    user-select: none;
  }

  .heatmap-grid {
    display: grid;
    grid-template-rows: repeat(7, 10px);
    grid-auto-columns: 10px;
    grid-auto-flow: column;
    gap: 2px;
    width: 100%;
    will-change: transform;
    transform: translate3d(0, 0, 0);
  }

  .cell {
    width: 10px;
    height: 10px;
    border-radius: 2px;
    cursor: help;
    transition: outline 0.1s ease-in-out;
  }

  .cell.outside-year {
    opacity: 0.25;
  }

  .cell:hover {
    outline: 2px solid var(--color-text);
  }

  .cell.level-0 {
    background-color: var(--color-surface-alt, #10101f);
  }
  
  .cell.level-1 {
    background-color: color-mix(in srgb, var(--color-accent) 15%, var(--color-surface-alt, #10101f));
  }
  .cell.level-2 {
    background-color: color-mix(in srgb, var(--color-accent) 40%, var(--color-surface-alt, #10101f));
  }
  .cell.level-3 {
    background-color: color-mix(in srgb, var(--color-accent) 70%, var(--color-surface-alt, #10101f));
  }
  .cell.level-4 {
    background-color: var(--color-accent);
  }

  .heatmap-legend-row {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 4px;
    font-size: 8.5px;
    color: var(--color-text-muted, #7a8ca5);
    margin-top: 2px;
  }

  .slide-btn {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    color: var(--color-text-muted, #7a8ca5);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s;
    flex-shrink: 0;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
  }

  .slide-btn:hover {
    color: var(--color-text);
    border-color: var(--color-accent);
    background-color: var(--color-surface, #0d0d1c);
  }

  .slide-btn.left {
    margin-right: 8px;
  }

  .slide-btn.right {
    margin-left: 8px;
  }

  .slide-btn svg {
    width: 10px;
    height: 10px;
  }

  .chart-section {
    background-color: var(--color-surface, #0d0d1c);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .chart-container {
    height: 110px;
    display: flex;
    align-items: flex-end;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--color-border, #1a2235);
  }

  .chart-bars {
    display: flex;
    justify-content: space-between;
    width: 100%;
    height: 100%;
    align-items: flex-end;
  }

  .bar-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    flex: 1;
  }

  .stacked-bar {
    width: 14px;
    height: 80px;
    display: flex;
    flex-direction: column-reverse;
    border-radius: 2px;
    overflow: hidden;
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
  }

  .bar-segment {
    width: 100%;
  }

  .bar-segment.listening { background-color: var(--color-accent); }
  .bar-segment.reading { background-color: var(--color-reading); }

  .bar-lbl {
    font-size: 9px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .legend-row {
    display: flex;
    gap: 12px;
    font-size: 9px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .legend-item {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .swatch {
    width: 8px;
    height: 8px;
    border-radius: 1.5px;
    display: inline-block;
  }

  .swatch.listening { background-color: var(--color-accent); }
  .swatch.reading { background-color: var(--color-reading); }

  .bottom-trends-panel {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 20px;
    margin-top: 10px;
  }

  .pacing-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
  }

  .pacing-card {
    background-color: var(--color-surface, #0d0d1c);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 16px 12px;
    text-align: center;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 6px;
  }

  .pacing-lbl {
    font-size: 8px;
    font-weight: bold;
    color: var(--color-text-muted, #7a8ca5);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .pacing-val {
    font-size: 15px;
    font-weight: bold;
    color: var(--color-text);
  }

  .balance-section {
    background-color: var(--color-surface, #0d0d1c);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 16px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 12px;
  }

  .balance-track {
    width: 100%;
    height: 10px;
    display: flex;
    border-radius: 3px;
    overflow: hidden;
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
  }

  .track-fill.listening { background-color: var(--color-accent); }
  .track-fill.reading { background-color: var(--color-reading); }

  .balance-details {
    display: flex;
    justify-content: space-between;
    font-size: 9px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .monthly-overview-card {
    background-color: var(--color-surface, #0d0d1c);
    border: 1px solid var(--color-border, #1a2235);
    border-radius: var(--rounded-box, 6px);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
    margin-top: 20px;
  }

  .monthly-header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .monthly-timeline-wrapper {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .month-timeline-row {
    display: grid;
    grid-template-columns: 80px 250px 120px 1fr;
    align-items: center;
    gap: 16px;
    padding-bottom: 10px;
    border-bottom: 1px dashed var(--color-border, #1a2235);
  }

  .month-timeline-row:last-child {
    border-bottom: none;
    padding-bottom: 0px;
  }

  .month-lbl {
    font-size: 11px;
    font-weight: bold;
    color: var(--color-text);
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }

  .month-total-time {
    font-size: 11px;
    font-weight: bold;
    color: var(--color-text-muted, #7a8ca5);
  }

  .month-total-time strong {
    color: var(--color-accent);
  }

  .month-consistency-pill {
    font-size: 9px;
    font-weight: bold;
    color: var(--color-text-muted, #7a8ca5);
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
    padding: 2px 6px;
    border-radius: 4px;
    text-align: center;
  }

  .month-ratio-track-wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .month-ratio-track {
    width: 100%;
    height: 6px;
    display: flex;
    border-radius: 2px;
    overflow: hidden;
    background-color: var(--color-surface-alt, #10101f);
    border: 1px solid var(--color-border, #1a2235);
  }

  .month-ratio-fill-listening { background-color: var(--color-accent); }
  .month-ratio-fill-reading { background-color: var(--color-reading); }

  .month-ratio-meta {
    display: flex;
    justify-content: space-between;
    font-size: 8px;
    color: var(--color-text-muted, #7a8ca5);
  }

  .btn-expand-months {
    background: none;
    border: 1px dashed var(--color-border, #1a2235);
    color: var(--color-text-muted, #7a8ca5);
    border-radius: var(--rounded-box, 6px);
    padding: 8px;
    cursor: pointer;
    font-size: 10px;
    font-weight: bold;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    transition: all 0.15s;
    margin-top: 14px;
    outline: none;
    box-shadow: none !important;
  }

  .btn-expand-months:hover {
    color: var(--color-text);
    border-color: var(--color-border-hover, #222d42);
  }

  .expand-chevron {
    width: 10px;
    height: 10px;
    transition: transform 0.2s ease;
  }

  .chart-y-axis {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    height: 80px;
    margin-bottom: 15px;
    font-size: 8px;
    color: var(--color-text-muted, #7a8ca5);
    text-align: right;
    width: 24px;
    flex-shrink: 0;
  }

  .y-tick {
    line-height: 1;
  }

  .cell.is-today {
    box-shadow: inset 0 0 0 1.5px var(--color-accent) !important;
  }

  .cell.is-today:hover {
    box-shadow: none !important;
    outline: 2px solid var(--color-text) !important;
  }
</style>
