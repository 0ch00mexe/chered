import { describe, expect, it } from "vitest";
import { PomodoroService, formatTimerMMSS } from "../src/pomodoroService";
import { computeLocalStats } from "../src/statsService";
import { DEFAULT_SETTINGS, TaskItem } from "../src/types";

function makeTask(partial: Partial<TaskItem>): TaskItem {
  return {
    id: partial.id ?? "t_1",
    filePath: partial.filePath ?? "Tasks/Inbox.md",
    line: partial.line ?? 0,
    parentLine: null,
    blockEndLine: 0,
    subtreeEndLine: 0,
    descriptionLines: [],
    projectName: partial.projectName ?? "Inbox",
    folderRelPath: "",
    section: "",
    indent: "",
    indentLevel: 0,
    bullet: "-",
    completed: false,
    title: "Task",
    priority: 4,
    dueDate: null,
    dueTime: null,
    reminders: [],
    recurrence: null,
    completedDate: null,
    tags: [],
    rawLine: "- [ ] Task",
    ...partial,
  };
}

describe("PomodoroService (standalone)", () => {
  it("runs work -> shortBreak -> longBreak on 4th cycle cleanly", () => {
    const completedPhases: string[] = [];
    const settings = {
      ...DEFAULT_SETTINGS,
      pomodoroWorkMin: 25,
      pomodoroShortBreakMin: 5,
      pomodoroLongBreakMin: 15,
    };

    // Provide minimal window timer stubs for Node test env
    const g = globalThis as unknown as {
      window?: { setInterval: () => number; clearInterval: () => void };
    };
    g.window = { setInterval: () => 1, clearInterval: () => {} };

    const pomo = new PomodoroService(
      () => settings,
      () => {},
      (finished, next) => completedPhases.push(`${finished}->${next}`)
    );

    expect(formatTimerMMSS(pomo.getSnapshot().remainingSec)).toBe("25:00");

    // Complete 4 work cycles
    for (let i = 0; i < 4; i++) {
      pomo.start();
      pomo.advanceSeconds(25 * 60);
      if (i < 3) {
        expect(pomo.getSnapshot().phase).toBe("shortBreak");
        pomo.start();
        pomo.advanceSeconds(5 * 60);
        expect(pomo.getSnapshot().phase).toBe("work");
      }
    }

    expect(pomo.getSnapshot().completedCycles).toBe(4);
    expect(pomo.getSnapshot().phase).toBe("longBreak");
    expect(formatTimerMMSS(pomo.getSnapshot().remainingSec)).toBe("15:00");
    expect(completedPhases[completedPhases.length - 1]).toBe("work->longBreak");
    pomo.stop();
  });
});

describe("computeLocalStats", () => {
  it("calculates daily goal, streaks, week/month totals, and 84-day heatmap", () => {
    // Sunday, 2026-12-27
    const NOW = new Date(2026, 11, 27, 18, 0, 0, 0);
    const tasks: TaskItem[] = [
      makeTask({ id: "1", completed: true, completedDate: "2026-12-27", projectName: "Работа" }),
      makeTask({ id: "2", completed: true, completedDate: "2026-12-27", projectName: "Работа" }),
      makeTask({ id: "3", completed: true, completedDate: "2026-12-26", projectName: "Дом" }),
      makeTask({ id: "4", completed: true, completedDate: "2026-12-25", projectName: "Дом" }),
      makeTask({ id: "5", completed: false, dueDate: "2026-12-25", projectName: "Работа" }), // overdue
      makeTask({ id: "6", completed: false, dueDate: "2026-12-28", projectName: "Inbox" }),
    ];

    const stats = computeLocalStats(tasks, 4, NOW);
    expect(stats.completedToday).toBe(2);
    expect(stats.goalProgress).toBe(0.5);
    expect(stats.currentStreak).toBe(3); // Dec 25, 26, 27
    expect(stats.bestStreak).toBe(3);
    expect(stats.completedThisWeek).toBe(4);
    expect(stats.activeCount).toBe(2);
    expect(stats.overdueCount).toBe(1);
    expect(stats.heatmap).toHaveLength(84);
    const todayCell = stats.heatmap.find((c) => c.dateISO === "2026-12-27");
    expect(todayCell?.count).toBe(2);
    expect(todayCell?.level).toBe(2);
  });
});
