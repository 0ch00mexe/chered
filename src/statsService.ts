import { TaskItem } from "./types";
import {
  addDays,
  formatDateISO,
  getIsoWeekday,
  startOfDay,
} from "./dateUtils";
import { isTaskOverdue } from "./filterEngine";

export interface HeatmapCell {
  dateISO: string;
  count: number;
  /** 0 = none, 1..4 = monochrome intensity steps */
  level: 0 | 1 | 2 | 3 | 4;
  isFuture: boolean;
}

export interface LocalStatsReport {
  completedToday: number;
  completedThisWeek: number;
  completedThisMonth: number;
  totalCompleted: number;
  activeCount: number;
  overdueCount: number;
  dailyGoal: number;
  goalProgress: number;
  currentStreak: number;
  bestStreak: number;
  /** 12 weeks x 7 days (Mon..Sun), oldest to newest */
  heatmap: HeatmapCell[];
  topProjects: Array<{ projectName: string; active: number; completed: number }>;
}

/**
 * Compute 100% local offline productivity statistics from Markdown completion dates (✅ YYYY-MM-DD).
 */
export function computeLocalStats(
  tasks: TaskItem[],
  dailyGoal: number,
  now: Date = new Date()
): LocalStatsReport {
  const goal = Math.max(1, Math.min(100, Math.round(dailyGoal || 5)));
  const today = startOfDay(now);
  const todayISO = formatDateISO(today);
  const monthPrefix = todayISO.slice(0, 7); // YYYY-MM

  // Start of current ISO week (Monday)
  const todayWd = getIsoWeekday(today);
  const weekStartISO = formatDateISO(addDays(today, -(todayWd - 1)));

  const byDay = new Map<string, number>();
  const projCounts = new Map<string, { active: number; completed: number }>();

  let totalCompleted = 0;
  let activeCount = 0;
  let overdueCount = 0;
  let completedThisWeek = 0;
  let completedThisMonth = 0;

  for (const t of tasks) {
    const p = projCounts.get(t.projectName) ?? { active: 0, completed: 0 };
    if (t.completed) {
      totalCompleted++;
      p.completed++;
      if (t.completedDate) {
        byDay.set(t.completedDate, (byDay.get(t.completedDate) ?? 0) + 1);
        if (t.completedDate >= weekStartISO && t.completedDate <= todayISO) {
          completedThisWeek++;
        }
        if (t.completedDate.startsWith(monthPrefix)) {
          completedThisMonth++;
        }
      }
    } else {
      activeCount++;
      p.active++;
      if (isTaskOverdue(t, now)) overdueCount++;
    }
    projCounts.set(t.projectName, p);
  }

  const completedToday = byDay.get(todayISO) ?? 0;
  const goalProgress = Math.min(1, completedToday / goal);

  // Current streak (counting back from today; if 0 today, start from yesterday so morning doesn't break streak)
  let currentStreak = 0;
  let cursor = completedToday > 0 ? today : addDays(today, -1);
  while ((byDay.get(formatDateISO(cursor)) ?? 0) > 0) {
    currentStreak++;
    cursor = addDays(cursor, -1);
    if (currentStreak > 3650) break;
  }

  // Best historical streak across all recorded completion dates
  const sortedDates = Array.from(byDay.keys()).sort();
  let bestStreak = currentStreak;
  let run = 0;
  let prevISO: string | null = null;
  for (const iso of sortedDates) {
    if (!prevISO) {
      run = 1;
    } else {
      const prevDate = new Date(
        Number(prevISO.slice(0, 4)),
        Number(prevISO.slice(5, 7)) - 1,
        Number(prevISO.slice(8, 10))
      );
      const expectedNext = formatDateISO(addDays(prevDate, 1));
      run = iso === expectedNext ? run + 1 : 1;
    }
    if (run > bestStreak) bestStreak = run;
    prevISO = iso;
  }

  // 12-week heatmap aligned to ISO weeks (Monday..Sunday)
  const currentWeekMonday = addDays(today, -(todayWd - 1));
  const gridStartMonday = addDays(currentWeekMonday, -11 * 7);
  const heatmap: HeatmapCell[] = [];

  for (let i = 0; i < 84; i++) {
    const d = addDays(gridStartMonday, i);
    const iso = formatDateISO(d);
    const isFuture = iso > todayISO;
    const count = isFuture ? 0 : byDay.get(iso) ?? 0;
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (count > 0) {
      if (count >= goal) level = 4;
      else if (count >= Math.ceil(goal * 0.65)) level = 3;
      else if (count >= Math.ceil(goal * 0.35)) level = 2;
      else level = 1;
    }
    heatmap.push({ dateISO: iso, count, level, isFuture });
  }

  const topProjects = Array.from(projCounts.entries())
    .map(([projectName, c]) => ({ projectName, active: c.active, completed: c.completed }))
    .sort((a, b) => b.active + b.completed - (a.active + a.completed))
    .slice(0, 6);

  return {
    completedToday,
    completedThisWeek,
    completedThisMonth,
    totalCompleted,
    activeCount,
    overdueCount,
    dailyGoal: goal,
    goalProgress,
    currentStreak,
    bestStreak,
    heatmap,
    topProjects,
  };
}
