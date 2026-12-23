export interface RecentDayData {
  label: string;
  dayKey: string;
  listeningPct: number;
  readingPct: number;
  listeningMins: number;
  readingMins: number;
}

export interface ParsedStats {
  todayHours: number;
  weekHours: number;
  monthHours: number;
  allTimeHours: number;
  todayHoursStr: string;
  weekHoursStr: string;
  monthHoursStr: string;
  allTimeHoursStr: string;
  currentStreak: number;
  longestStreak: number;
  userLevel: number;
  userXp: number;
  xpInLevel: number;
  xpForNextLevel: number;
  xpPercent: number;
  readingHours: number;
  listeningHours: number;
  totalChars: number;
  readingSpeed: number;
  heatmapCells: any[];
  recent7Days: RecentDayData[];
  monthlyOverview: any[];
}

export interface PopupStatsSummary {
  todayMins: number;
  todayHoursStr: string;
  weekHoursStr: string;
  monthHoursStr: string;
  currentStreak: number;
  longestStreak: number;
}

export interface CompiledBaseLogs {
  logsByDayKey: Map<string, any[]>;
  logsByMonthKey: Map<number, any[]>;
  todayMins: number;
  weekMins: number;
  monthMins: number;
  totals: any;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ── Level Progression System ──
// Calibrated using NihongoTracker's native formulas.
// Formula:
//   level = Math.floor(Math.pow(xp, 1 / 1.75) * 0.07)
//   cumulativeXp(level) = Math.floor(Math.pow(level / 0.07, 1.75))

const XP_VAR = 0.07;
const XP_DIFF = 1.75;

/** Total cumulative XP needed to reach a given level from level 0. */
export function cumulativeXpToLevel(level: number): number {
  if (level <= 0) return 0;
  return Math.floor(Math.pow(level / XP_VAR, XP_DIFF));
}

/** XP required to advance from a given level to the next. */
export function xpRequiredForLevel(level: number): number {
  return cumulativeXpToLevel(level + 1) - cumulativeXpToLevel(level);
}

/** Compute the current level, XP progress within the level, and percent from total XP. */
export function computeLevelFromXp(totalXp: number): {
  level: number;
  xpInLevel: number;
  xpForNextLevel: number;
  xpPercent: number;
} {
  if (totalXp <= 0) {
    return { level: 1, xpInLevel: 0, xpForNextLevel: xpRequiredForLevel(1), xpPercent: 0 };
  }
  const level = Math.max(1, Math.floor(Math.pow(totalXp, 1 / XP_DIFF) * XP_VAR));
  const xpAtLevel = cumulativeXpToLevel(level);
  const xpInLevel = totalXp - xpAtLevel;
  const xpForNextLevel = xpRequiredForLevel(level);
  const xpPercent = xpForNextLevel > 0 ? Math.min(100, Math.round((xpInLevel / xpForNextLevel) * 100)) : 0;
  return { level, xpInLevel, xpForNextLevel, xpPercent };
}

/** The server's reading types; everything else it counts as listening. */
const READING_TYPES = ['light-novel', 'reading', 'manga', 'vn', 'game', 'book'];

export function isReadingType(type?: string): boolean {
  return !!type && READING_TYPES.includes(type.toLowerCase());
}

/* ── Days ─────────────────────────────────────────────────────────────────── */

/** `YYYY-MM-DD` of the local calendar day. */
export function dayKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * The moment as NihongoTracker dates it: with a day start hour, the time before
 * it still belongs to the previous day.
 */
export function statsNow(stats: any, now = new Date()): Date {
  return new Date(now.getTime() - (Number(stats?.dayStartHour) || 0) * 3_600_000);
}

/** Minutes of one per-day entry; anime logged without a time counts 24 per episode, as in the server's totals. */
function entryMinutes(entry: any, type: string): number {
  if (entry.time) return entry.time;
  return type === 'anime' ? (Number(entry.episodes) || 0) * 24 : 0;
}

/** The day an entry counts for, or nothing when its date is unknown. */
function entryDayKey(entry: any, stats: any): string | undefined {
  if (entry.unknownDate) return undefined;
  if (entry.localDate?.dayKey) return entry.localDate.dayKey;
  return entry.date ? dayKeyOf(statsNow(stats, new Date(entry.date))) : undefined;
}

/** The day keys that "today", "this week" (from Monday) and "this month" mean. */
function currentPeriods(stats: any, now: Date) {
  const today = statsNow(stats, now);
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  return { todayKey: dayKeyOf(today), mondayKey: dayKeyOf(monday), monthKey: dayKeyOf(today).slice(0, 7) };
}

function sumPeriods(stats: any, now: Date, visit?: (entry: any, dayKey: string) => void) {
  const { todayKey, mondayKey, monthKey } = currentPeriods(stats, now);
  let todayMins = 0;
  let weekMins = 0;
  let monthMins = 0;

  for (const typeObj of stats?.statsByType || []) {
    for (const entry of typeObj.dates || []) {
      const dayKey = entryDayKey(entry, stats);
      if (!dayKey) continue;
      const item = { ...entry, type: typeObj.type, time: entryMinutes(entry, typeObj.type) };
      if (dayKey === todayKey) todayMins += item.time;
      if (dayKey >= mondayKey) weekMins += item.time;
      if (dayKey.startsWith(monthKey)) monthMins += item.time;
      visit?.(item, dayKey);
    }
  }
  return { todayMins, weekMins, monthMins };
}

/* Rounded to whole minutes before splitting, so 59.7 minutes reads 1:00, not 0:60. */
export function formatMinutesToHoursStr(minutes: number): string {
  const total = Math.round(minutes);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function formatHoursToHMM(totalHours: number): string {
  return formatMinutesToHoursStr(totalHours * 60);
}

/**
 * Highly optimized, lightweight statistics parser compiled exclusively for popup views.
 * Bypasses intensive historical calendars, bar-chart matrices, and monthly loops.
 */
export function parsePopupSummary(stats: any, now = new Date()): PopupStatsSummary {
  const { todayMins, weekMins, monthMins } = sumPeriods(stats, now);
  return {
    todayMins,
    todayHoursStr: formatMinutesToHoursStr(todayMins),
    weekHoursStr: formatMinutesToHoursStr(weekMins),
    monthHoursStr: formatMinutesToHoursStr(monthMins),
    currentStreak: stats?.streaks?.currentStreak ?? 0,
    longestStreak: stats?.streaks?.longestStreak ?? 0
  };
}

/**
 * Single-Pass core data compiler compiling and structuring raw tracking data.
 */
export function compileBaseLogs(stats: any, targetOverviewYear: number, now = new Date()): CompiledBaseLogs {
  const logsByDayKey = new Map<string, any[]>();
  const logsByMonthKey = new Map<number, any[]>();

  // Entries are copies: statsData is a Svelte 5 $state proxy, and writing through
  // it inside a $derived computation breaks the reactive graph.
  const sums = sumPeriods(stats, now, (item, dayKey) => {
    let list = logsByDayKey.get(dayKey);
    if (!list) logsByDayKey.set(dayKey, list = []);
    list.push(item);

    if (Number(dayKey.slice(0, 4)) !== targetOverviewYear) return;
    const month = Number(dayKey.slice(5, 7)) - 1;
    let monthList = logsByMonthKey.get(month);
    if (!monthList) logsByMonthKey.set(month, monthList = []);
    monthList.push(item);
  });

  return { logsByDayKey, logsByMonthKey, ...sums, totals: stats?.totals || {} };
}

/** Minutes over the last `days` days, today included. */
export function recentMinutes(logsByDayKey: Map<string, any[]>, days: number, now = new Date()): number {
  let total = 0;
  for (let i = 0; i < days; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    for (const entry of logsByDayKey.get(dayKeyOf(day)) ?? []) total += entry.time || 0;
  }
  return total;
}

/** Progress towards the daily goal; null when there is none (unset or 0). */
export function goalProgress(todayMins: number, goalMins: number | undefined) {
  if (!goalMins || goalMins <= 0) return null;
  return {
    goal: goalMins,
    percent: Math.min(100, Math.floor((todayMins / goalMins) * 100)),
    done: todayMins >= goalMins,
  };
}

/**
 * Independent generator compiling heatmap coordinate cells.
 */
export function generateHeatmapCells(year: number, logsByDayKey: Map<string, any[]>) {
  const jan1 = new Date(year, 0, 1);
  const startDay = jan1.getDay();
  const startDate = new Date(jan1);
  startDate.setDate(jan1.getDate() - startDay);
  // Whole weeks: 53, or 54 for a leap year that starts on a Saturday.
  const daysInYear = Math.round((new Date(year + 1, 0, 1).getTime() - jan1.getTime()) / 86_400_000);
  const cellCount = Math.ceil((startDay + daysInYear) / 7) * 7;

  const cells = [];
  const runnerDate = new Date(startDate);

  for (let i = 0; i < cellCount; i++) {
    if (i > 0) {
      runnerDate.setDate(runnerDate.getDate() + 1);
    }
    const yearKey = runnerDate.getFullYear();
    const month = runnerDate.getMonth(); // 0-11
    const day = runnerDate.getDate();
    const dayKey = `${yearKey}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const dayLogs = logsByDayKey.get(dayKey) || [];
    const logCount = dayLogs.length;
    
    let totalTime = 0;
    for (let j = 0, len = dayLogs.length; j < len; j++) {
      totalTime += dayLogs[j].time || 0;
    }

    let level = 0;
    if (totalTime > 0) {
      if (totalTime <= 15) level = 1;
      else if (totalTime <= 45) level = 2;
      else if (totalTime <= 90) level = 3;
      else level = 4;
    }

    const monthName = MONTH_NAMES[month];
    const formattedDate = `${monthName} ${String(day).padStart(2, '0')}, ${yearKey}`;
    const tooltipText = `${formattedDate}: ${logCount} log${logCount === 1 ? '' : 's'} (${totalTime} min${totalTime === 1 ? '' : 's'})`;

    // Avoid allocating separate Date objects in cell entries.
    // Instead store month number directly to reduce GC churn and memory consumption.
    cells.push({
      month,
      dayKey,
      level,
      logCount,
      totalTime,
      tooltip: tooltipText,
      inYear: yearKey === year
    });
  }
  return cells;
}

export function formatMinutesToHuman(minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0) {
    return `${h}h ${m}m`;
  }
  return `${m}m`;
}

const SPEED_TYPES = ['light-novel', 'reading', 'book', 'vn'];
const SPEED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Characters per hour over the last 30 days, 0 with less than 30 minutes of
 * data. The same rules as `estimateReadingSpeed` (lib/reading/speed.ts).
 */
export function computeRecentReadingSpeed(stats: any, now = Date.now()): number {
  let minutes = 0;
  let chars = 0;
  // Per-day entries carry no characters; the server lists the timed reading logs here.
  for (const entry of stats?.readingSpeedData ?? []) {
    const age = now - Date.parse(entry.date);
    if (!SPEED_TYPES.includes(entry.type) || !(age <= SPEED_WINDOW_MS) || !(entry.time > 0) || !(entry.chars > 0)) continue;
    minutes += entry.time;
    chars += entry.chars;
  }
  return minutes >= 30 ? Math.round((chars / minutes) * 60) : 0;
}

/**
 * Independent metrics tracking parser compiling the recent 7 days chart values.
 * Aggregates logs into a single structured array of RecentDayData objects and returns a ceiling value in hours.
 */
export function getRecent7DaysData(logsByDayKey: Map<string, any[]>, now = new Date()): { days: RecentDayData[]; ceilingHours: number } {
  const days: RecentDayData[] = [];

  const listeningMins = Array(7).fill(0);
  const readingMins = Array(7).fill(0);
  const dayKeys: string[] = [];
  const labels: string[] = [];

  for (let i = 6; i >= 0; i--) {
    // Calendar arithmetic: 24-hour steps skip or repeat a day around clock changes.
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = dayKeyOf(day);
    dayKeys.push(key);

    const label = i === 0 ? "Today" : day.toLocaleString('en-US', { weekday: 'short' });
    labels.push(label);

    const dayLogs = logsByDayKey.get(key) || [];
    let readSum = 0;
    let listenSum = 0;

    for (let j = 0, len = dayLogs.length; j < len; j++) {
      const x = dayLogs[j];
      if (isReadingType(x.type)) {
        readSum += x.time || 0;
      } else {
        listenSum += x.time || 0;
      }
    }

    readingMins[6 - i] = readSum;
    listeningMins[6 - i] = listenSum;
  }

  let maxDayTotal = 1;
  for (let i = 0; i < 7; i++) {
    const total = listeningMins[i] + readingMins[i];
    if (total > maxDayTotal) {
      maxDayTotal = total;
    }
  }

  const maxHoursRaw = maxDayTotal / 60;
  let ceilingHours = 1;
  if (maxHoursRaw <= 0.5) ceilingHours = 0.5;
  else if (maxHoursRaw <= 1) ceilingHours = 1;
  else if (maxHoursRaw <= 2) ceilingHours = 2;
  else if (maxHoursRaw <= 4) ceilingHours = 4;
  else if (maxHoursRaw <= 6) ceilingHours = 6;
  else if (maxHoursRaw <= 8) ceilingHours = 8;
  else if (maxHoursRaw <= 12) ceilingHours = 12;
  else ceilingHours = Math.ceil(maxHoursRaw / 4) * 4;

  const ceilingMins = ceilingHours * 60;

  for (let i = 0; i < 7; i++) {
    days.push({
      label: labels[i],
      dayKey: dayKeys[i],
      listeningMins: listeningMins[i],
      readingMins: readingMins[i],
      listeningPct: (listeningMins[i] / ceilingMins) * 100,
      readingPct: (readingMins[i] / ceilingMins) * 100
    });
  }

  return { days, ceilingHours };
}

/**
 * Independent compiler creating the chronological monthly summary grid lists.
 */
export function getMonthlyOverviewData(year: number, logsByMonth: Map<number, any[]>) {
  const monthsData = [];

  for (let m = 0; m < 12; m++) {
    const monthLogs = logsByMonth.get(m) || [];
    if (monthLogs.length === 0) continue;

    let totalTimeMin = 0;
    let readingTimeMin = 0;
    const uniqueDays = new Set<string>();

    for (let j = 0, len = monthLogs.length; j < len; j++) {
      const item = monthLogs[j];
      const time = item.time || 0;
      totalTimeMin += time;
      if (isReadingType(item.type)) {
        readingTimeMin += time;
      }
      if (item.localDate?.dayKey) {
        uniqueDays.add(item.localDate.dayKey);
      }
    }

    const listeningTimeMin = totalTimeMin - readingTimeMin;
    const activeDaysCount = uniqueDays.size;
    const totalDaysInMonth = new Date(year, m + 1, 0).getDate();

    monthsData.push({
      monthIndex: m,
      monthName: MONTH_NAMES[m],
      totalTimeStr: formatMinutesToHoursStr(totalTimeMin),
      listeningTimeStr: formatMinutesToHoursStr(listeningTimeMin),
      readingTimeStr: formatMinutesToHoursStr(readingTimeMin),
      totalTimeHours: totalTimeMin / 60,
      activeDays: activeDaysCount,
      totalDays: totalDaysInMonth,
      ratioListening: totalTimeMin > 0 ? (listeningTimeMin / totalTimeMin) * 100 : 0,
      ratioReading: totalTimeMin > 0 ? (readingTimeMin / totalTimeMin) * 100 : 0,
    });
  }

  monthsData.sort((a, b) => b.monthIndex - a.monthIndex);
  return monthsData;
}

/**
 * Advanced full analytics compiler for options dashboard representations.
 */
export function parseStats(stats: any, heatmapYear?: number, overviewYear?: number): ParsedStats {
  const defaultRes: ParsedStats = {
    todayHours: 0,
    weekHours: 0,
    monthHours: 0,
    allTimeHours: 0,
    todayHoursStr: "0:00",
    weekHoursStr: "0:00",
    monthHoursStr: "0:00",
    allTimeHoursStr: "0:00",
    currentStreak: 0,
    longestStreak: 0,
    userLevel: 1,
    userXp: 0,
    xpInLevel: 0,
    xpForNextLevel: xpRequiredForLevel(1),
    xpPercent: 0,
    readingHours: 0,
    listeningHours: 0,
    totalChars: 0,
    readingSpeed: 0,
    heatmapCells: [],
    recent7Days: [],
    monthlyOverview: []
  };

  if (!stats) return defaultRes;

  const now = statsNow(stats);
  const targetHeatmapYear = heatmapYear ?? now.getFullYear();
  const targetOverviewYear = overviewYear ?? now.getFullYear();

  const base = compileBaseLogs(stats, targetOverviewYear);
  const allTimeHours = base.totals.totalTimeHours || 0;
  const readingHours = base.totals.readingHours || 0;
  const listeningHours = base.totals.listeningHours || 0;
  const totalChars = base.totals.totalChars || 0;
  const readingSpeed = computeRecentReadingSpeed(stats);

  const profileXp = stats.userXp;
  const profileLevel = stats.userLevel;
  const profileXpToNextLevel = stats.userXpToNextLevel;
  const profileXpToCurrentLevel = stats.userXpToCurrentLevel;

  let finalLevel = 1;
  let finalXp = 0;
  let finalXpInLevel = 0;
  let finalXpForNextLevel = xpRequiredForLevel(1);
  let finalXpPercent = 0;

  if (profileXp !== undefined && profileLevel !== undefined && profileXpToNextLevel !== undefined && profileXpToCurrentLevel !== undefined) {
    finalXp = profileXp;
    finalLevel = profileLevel;
    finalXpForNextLevel = profileXpToNextLevel - profileXpToCurrentLevel;
    finalXpInLevel = profileXp - profileXpToCurrentLevel;
    finalXpPercent = finalXpForNextLevel > 0 ? Math.min(100, Math.round((finalXpInLevel / finalXpForNextLevel) * 100)) : 0;
  } else {
    finalXp = base.totals.totalXp ?? 0;
    const lv = computeLevelFromXp(finalXp);
    finalLevel = lv.level;
    finalXpInLevel = lv.xpInLevel;
    finalXpForNextLevel = lv.xpForNextLevel;
    finalXpPercent = lv.xpPercent;
  }

  return {
    todayHours: base.todayMins / 60,
    weekHours: base.weekMins / 60,
    monthHours: base.monthMins / 60,
    allTimeHours,
    todayHoursStr: formatMinutesToHoursStr(base.todayMins),
    weekHoursStr: formatMinutesToHoursStr(base.weekMins),
    monthHoursStr: formatMinutesToHoursStr(base.monthMins),
    allTimeHoursStr: formatHoursToHMM(allTimeHours),
    currentStreak: stats.streaks?.currentStreak ?? 0,
    longestStreak: stats.streaks?.longestStreak ?? 0,
    userLevel: finalLevel,
    userXp: finalXp,
    xpInLevel: finalXpInLevel,
    xpForNextLevel: finalXpForNextLevel,
    xpPercent: finalXpPercent,
    readingHours,
    listeningHours,
    totalChars,
    readingSpeed,
    heatmapCells: generateHeatmapCells(targetHeatmapYear, base.logsByDayKey),
    recent7Days: getRecent7DaysData(base.logsByDayKey, now).days,
    monthlyOverview: getMonthlyOverviewData(targetOverviewYear, base.logsByMonthKey)
  };
}
