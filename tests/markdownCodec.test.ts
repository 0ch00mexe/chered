import { describe, expect, it } from "vitest";
import {
  parseTaskLine,
  parseTasksFromMarkdown,
  serializeTaskLine,
} from "../src/markdownCodec";
import { parseRecurrence } from "../src/recurrence";

describe("markdownCodec", () => {
  it("round-trips a full task line losslessly", () => {
    const serialized = serializeTaskLine({
      indent: "  ",
      bullet: "-",
      completed: false,
      title: "Позвонить маме",
      priority: 2,
      dueDate: "2026-12-27",
      dueTime: "19:00",
      reminders: [
        { type: "relative", offsetMinutes: -15 },
        { type: "absolute", date: "2026-12-27", time: "10:00" },
      ],
      recurrence: parseRecurrence("каждый пн, ср, пт"),
      completedDate: null,
      tags: ["личное", "семья"],
    });

    expect(serialized).toBe(
      "  - [ ] Позвонить маме ⏫ 📅 2026-12-27 ⏰ 19:00 🔔 -15m 🔔 2026-12-27 10:00 🔁 каждый пн, ср, пт #личное #семья"
    );

    const parsed = parseTaskLine(serialized, {
      filePath: "Tasks/Личное.md",
      line: 5,
      projectName: "Личное",
      folderRelPath: "",
      section: "Важное",
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("Позвонить маме");
    expect(parsed!.indentLevel).toBe(1);
    expect(parsed!.priority).toBe(2);
    expect(parsed!.dueDate).toBe("2026-12-27");
    expect(parsed!.dueTime).toBe("19:00");
    expect(parsed!.reminders).toEqual([
      { type: "relative", offsetMinutes: -15 },
      { type: "absolute", date: "2026-12-27", time: "10:00" },
    ]);
    expect(parsed!.recurrence).toMatchObject({
      frequency: "weekly",
      weekdays: [1, 3, 5],
    });
    expect(parsed!.tags).toEqual(["личное", "семья"]);
  });

  it("ignores YAML frontmatter and fenced code blocks while tracking headings", () => {
    const md = [
      "---",
      "title: Work",
      "---",
      "# Проект А",
      "## Бэкенд",
      "- [ ] Настроить бэкапы 🔺 📅 2026-12-28 #работа",
      "```markdown",
      "- [ ] Это пример в коде, не задача!",
      "```",
      "- [x] Проверить логи ✅ 2026-12-26",
    ].join("\n");

    const tasks = parseTasksFromMarkdown(md, "Tasks/Работа/Проект А.md", "Tasks");
    expect(tasks).toHaveLength(2);
    expect(tasks[0].section).toBe("Бэкенд");
    expect(tasks[0].folderRelPath).toBe("Работа");
    expect(tasks[0].projectName).toBe("Работа/Проект А");
    expect(tasks[1].completed).toBe(true);
    expect(tasks[1].completedDate).toBe("2026-12-26");
  });
});
