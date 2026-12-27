import { describe, expect, it } from "vitest";
import { evaluateFilter, validateFilterQuery } from "../src/filterEngine";
import { TaskItem } from "../src/types";

function makeTask(partial: Partial<TaskItem>): TaskItem {
  return {
    id: partial.id ?? "t_1",
    filePath: partial.filePath ?? "Tasks/Inbox.md",
    line: partial.line ?? 0,
    parentLine: null,
    blockEndLine: partial.line ?? 0,
    subtreeEndLine: partial.line ?? 0,
    descriptionLines: [],
    projectName: partial.projectName ?? "Inbox",
    folderRelPath: partial.folderRelPath ?? "",
    section: partial.section ?? "",
    indent: "",
    indentLevel: 0,
    bullet: "-",
    completed: false,
    title: "Test",
    priority: 4,
    dueDate: null,
    dueTime: null,
    reminders: [],
    recurrence: null,
    completedDate: null,
    tags: [],
    rawLine: "- [ ] Test",
    ...partial,
  };
}

describe("smart filterEngine", () => {
  const NOW = new Date(2026, 11, 26, 12, 0, 0, 0);

  const tasks: TaskItem[] = [
    makeTask({
      id: "1",
      title: "Срочный отчёт",
      dueDate: "2026-12-26",
      priority: 1,
      tags: ["работа"],
      projectName: "Работа/Релиз",
      folderRelPath: "Работа",
    }),
    makeTask({
      id: "2",
      title: "Просроченный платёж",
      dueDate: "2026-12-24",
      priority: 2,
      tags: ["финансы"],
      reminders: [{ type: "relative", offsetMinutes: -15 }],
    }),
    makeTask({
      id: "3",
      title: "Купить книгу",
      dueDate: null,
      priority: 4,
      tags: ["личное"],
    }),
    makeTask({
      id: "4",
      title: "Зал",
      dueDate: "2026-12-28",
      priority: 3,
      recurrence: { frequency: "weekly", interval: 1, weekdays: [1, 3, 5] },
      tags: ["спорт"],
    }),
    makeTask({
      id: "5",
      title: "Готовая задача",
      completed: true,
      dueDate: "2026-12-26",
      priority: 1,
    }),
  ];

  it("evaluates Russian boolean queries with parentheses and negation", () => {
    const r1 = evaluateFilter("(сегодня | просрочено) & (p1 | p2)", tasks, NOW);
    expect(r1.map((t) => t.id)).toEqual(["1", "2"]);

    const r2 = evaluateFilter("без срока & !#работа", tasks, NOW);
    expect(r2.map((t) => t.id)).toEqual(["3"]);

    const r3 = evaluateFilter("7д & повторяется", tasks, NOW);
    expect(r3.map((t) => t.id)).toEqual(["4"]);

    const r4 = evaluateFilter("папка:Работа & поиск:\"отчёт\"", tasks, NOW);
    expect(r4.map((t) => t.id)).toEqual(["1"]);

    const r5 = evaluateFilter("с напоминанием", tasks, NOW);
    expect(r5.map((t) => t.id)).toEqual(["2"]);

    const r6 = evaluateFilter("выполнено", tasks, NOW);
    expect(r6.map((t) => t.id)).toEqual(["5"]);
  });

  it("rejects malformed or overly deep/long queries safely", () => {
    expect(validateFilterQuery("(сегодня & p1").ok).toBe(false);
    expect(validateFilterQuery('поиск:"незакрыто').ok).toBe(false);
    expect(validateFilterQuery("(".repeat(25) + "сегодня" + ")".repeat(25)).ok).toBe(false);
    expect(validateFilterQuery("a".repeat(600)).ok).toBe(false);
    expect(validateFilterQuery("(сегодня | завтра) & #работа").ok).toBe(true);
  });
});
