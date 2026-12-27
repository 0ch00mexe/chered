import { describe, expect, it } from "vitest";
import {
  parseSectionsFromMarkdown,
  parseTasksFromMarkdown,
  parseWikilinkSegments,
} from "../src/markdownCodec";
import {
  appendSectionHeading,
  appendSubtaskUnderParent,
  deleteSectionInMarkdown,
  insertBlockUnderSection,
  moveSectionInMarkdown,
  removeTaskSubtree,
  renameSectionInMarkdown,
  reorderTaskInMarkdown,
  replaceTaskAndDescription,
} from "../src/markdownOps";
import { UndoManager } from "../src/undoManager";

describe("v2.0 Markdown ops, subtasks, descriptions, sections, wikilinks & undo", () => {
  const SAMPLE_MD = [
    "# Проект",
    "",
    "## Бэклог",
    "- [ ] Подготовить [[Релиз 2.0|релиз]] ⏫ #работа",
    "  Проверить миграции БД",
    "  Сделать бэкап",
    "  - [ ] Написать тесты",
    "  - [x] Обновить документацию ✅ 2026-12-26",
    "- [ ] Купить кофе",
    "",
    "## В работе",
    "- [ ] Настроить мониторинг",
    "",
    "## Готово",
    "",
  ].join("\n");

  it("parses parent-child subtasks, multi-line descriptions, and empty sections", () => {
    const sections = parseSectionsFromMarkdown(SAMPLE_MD);
    expect(sections).toEqual(["Бэклог", "В работе", "Готово"]);

    const tasks = parseTasksFromMarkdown(SAMPLE_MD, "Tasks/Проект.md", "Tasks");
    expect(tasks).toHaveLength(5);

    const parent = tasks[0];
    expect(parent.title).toBe("Подготовить [[Релиз 2.0|релиз]]");
    expect(parent.descriptionLines).toEqual(["Проверить миграции БД", "Сделать бэкап"]);
    expect(parent.blockEndLine).toBe(5);
    expect(parent.subtreeEndLine).toBe(7);
    expect(parent.parentLine).toBeNull();

    const child1 = tasks[1];
    expect(child1.parentLine).toBe(parent.line);
    expect(child1.indentLevel).toBe(1);

    const child2 = tasks[2];
    expect(child2.parentLine).toBe(parent.line);
    expect(child2.completed).toBe(true);
  });

  it("moves a task WITH its descriptions and subtasks between Kanban sections cleanly", () => {
    const tasks = parseTasksFromMarkdown(SAMPLE_MD, "Tasks/Проект.md", "Tasks");
    const parent = tasks[0];

    const { nextContent, removedLines } = removeTaskSubtree(SAMPLE_MD, parent);
    expect(removedLines).toHaveLength(5); // checkbox + 2 desc lines + 2 subtasks

    const moved = insertBlockUnderSection(nextContent, removedLines, "В работе");
    const reparsed = parseTasksFromMarkdown(moved, "Tasks/Проект.md", "Tasks");
    const movedParent = reparsed.find((t) => t.title.includes("Релиз 2.0"))!;
    expect(movedParent.section).toBe("В работе");
    expect(movedParent.descriptionLines).toEqual(["Проверить миграции БД", "Сделать бэкап"]);
    const movedChildren = reparsed.filter((t) => t.parentLine === movedParent.line);
    expect(movedChildren).toHaveLength(2);
  });

  it("updates task description without touching nested subtasks", () => {
    const tasks = parseTasksFromMarkdown(SAMPLE_MD, "Tasks/Проект.md", "Tasks");
    const parent = tasks[0];

    const updated = replaceTaskAndDescription(
      SAMPLE_MD,
      parent,
      "- [ ] Новый заголовок",
      ["Только одна строка описания"]
    );
    const reparsed = parseTasksFromMarkdown(updated, "Tasks/Проект.md", "Tasks");
    expect(reparsed[0].title).toBe("Новый заголовок");
    expect(reparsed[0].descriptionLines).toEqual(["Только одна строка описания"]);
    expect(reparsed.filter((t) => t.parentLine === reparsed[0].line)).toHaveLength(2);
  });

  it("appends subtask under parent and appends new section heading without duplicating", () => {
    const tasks = parseTasksFromMarkdown(SAMPLE_MD, "Tasks/Проект.md", "Tasks");
    const withSub = appendSubtaskUnderParent(SAMPLE_MD, tasks[0], "  - [ ] Проверить логи");
    const reparsed = parseTasksFromMarkdown(withSub, "Tasks/Проект.md", "Tasks");
    expect(reparsed.filter((t) => t.parentLine === reparsed[0].line)).toHaveLength(3);

    const withSec = appendSectionHeading(SAMPLE_MD, "Жду ответа");
    expect(parseSectionsFromMarkdown(withSec)).toEqual([
      "Бэклог",
      "В работе",
      "Готово",
      "Жду ответа",
    ]);
    // Adding duplicate section is a no-op
    expect(appendSectionHeading(withSec, "жду ответа")).toBe(withSec);
  });

  it("reorders tasks safely and refuses dropping parent onto its own child", () => {
    const tasks = parseTasksFromMarkdown(SAMPLE_MD, "Tasks/Проект.md", "Tasks");
    const parent = tasks[0];
    const child = tasks[1];
    const coffee = tasks[3];

    // Dropping parent onto its own child must be a no-op
    expect(reorderTaskInMarkdown(SAMPLE_MD, parent, child, "after")).toBe(SAMPLE_MD);

    // Moving coffee before parent moves it to top of section
    const reordered = reorderTaskInMarkdown(SAMPLE_MD, coffee, parent, "before");
    const afterTasks = parseTasksFromMarkdown(reordered, "Tasks/Проект.md", "Tasks");
    expect(afterTasks[0].title).toBe("Купить кофе");
    expect(afterTasks[1].title).toContain("Релиз 2.0");
  });

  it("parses [[wikilinks]] with and without aliases safely", () => {
    const segs = parseWikilinkSegments(
      "Открыть [[Дневник/2026-12-27|сегодня]] и [[Проект А]] срочно"
    );
    expect(segs).toEqual([
      { type: "text", text: "Открыть " },
      { type: "wikilink", target: "Дневник/2026-12-27", display: "сегодня" },
      { type: "text", text: " и " },
      { type: "wikilink", target: "Проект А", display: "Проект А" },
      { type: "text", text: " срочно" },
    ]);
  });

  it("manages bounded in-memory UndoManager stack", () => {
    const undo = new UndoManager();
    const r1 = undo.push("A", [{ path: "Tasks/Inbox.md", content: "old1" }]);
    const r2 = undo.push("B", [{ path: "Tasks/Inbox.md", content: "old2" }]);
    expect(undo.size()).toBe(2);
    expect(undo.popById(r1.id)?.label).toBe("A");
    expect(undo.pop()?.id).toBe(r2.id);
    expect(undo.size()).toBe(0);
  });

  it("renames, reorders, and deletes sections (both keep-tasks and delete-tasks)", () => {
    // Rename section
    const renamed = renameSectionInMarkdown(SAMPLE_MD, "В работе", "Активно");
    expect(parseSectionsFromMarkdown(renamed)).toEqual(["Бэклог", "Активно", "Готово"]);

    // Reject duplicate section rename
    expect(() => renameSectionInMarkdown(SAMPLE_MD, "В работе", "бэклог")).toThrow();

    // Move section left/prev
    const moved = moveSectionInMarkdown(SAMPLE_MD, "В работе", "prev");
    expect(parseSectionsFromMarkdown(moved)).toEqual(["В работе", "Бэклог", "Готово"]);
    const movedTasks = parseTasksFromMarkdown(moved, "Tasks/Проект.md", "Tasks");
    expect(movedTasks[0].title).toBe("Настроить мониторинг");
    expect(movedTasks[0].section).toBe("В работе");

    // Delete section keeping tasks
    const kept = deleteSectionInMarkdown(SAMPLE_MD, "В работе", "keep-tasks");
    expect(parseSectionsFromMarkdown(kept)).toEqual(["Бэклог", "Готово"]);
    expect(kept).toContain("Настроить мониторинг");

    // Delete section AND tasks
    const purged = deleteSectionInMarkdown(SAMPLE_MD, "В работе", "delete-tasks");
    expect(parseSectionsFromMarkdown(purged)).toEqual(["Бэклог", "Готово"]);
    expect(purged).not.toContain("Настроить мониторинг");
  });

  it("does not misparse #anchors inside Markdown URLs as task tags", () => {
    const md = "- [ ] Прочитать [документацию](https://example.com/docs#section-1) #учёба";
    const tasks = parseTasksFromMarkdown(md, "Tasks/Inbox.md", "Tasks");
    expect(tasks[0].tags).toEqual(["учёба"]);
    expect(tasks[0].title).toContain("https://example.com/docs#section-1");
  });
});
