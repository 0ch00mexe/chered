import { describe, expect, it } from "vitest";
import { parseQuickInput } from "../src/nlpParser";
import { tryParseInlineCheckboxLine } from "../src/inlineParser";

describe("Russian + English NLP Quick Input parser", () => {
  // Saturday, 2026-12-26 14:00 local time
  const NOW = new Date(2026, 11, 26, 14, 0, 0, 0);

  it("parses complex Russian task with date, time, reminder, priority, tag, and project", () => {
    const res = parseQuickInput(
      "Позвонить врачу завтра в 15:30 напомнить за 30 мин p1 #здоровье @Личное",
      NOW
    );
    expect(res.title).toBe("Позвонить врачу");
    expect(res.dueDate).toBe("2026-12-27");
    expect(res.dueTime).toBe("15:30");
    expect(res.priority).toBe(1);
    expect(res.tags).toEqual(["здоровье"]);
    expect(res.projectHint).toBe("Личное");
    expect(res.reminders).toEqual([{ type: "relative", offsetMinutes: -30 }]);
  });

  it("parses recurring weekly task and auto-infers nearest due date", () => {
    const res = parseQuickInput(
      "Спортзал каждый пн, ср, пт в 8:00 напомнить за 1 час #спорт",
      NOW
    );
    expect(res.title).toBe("Спортзал");
    expect(res.dueDate).toBe("2026-12-28"); // Next Monday
    expect(res.dueTime).toBe("08:00");
    expect(res.recurrence).toMatchObject({
      frequency: "weekly",
      interval: 1,
      weekdays: [1, 3, 5],
    });
    expect(res.reminders).toEqual([{ type: "relative", offsetMinutes: -60 }]);
    expect(res.tags).toEqual(["спорт"]);
  });

  it("parses monthly recurrence on specific day of month", () => {
    const res = parseQuickInput(
      "Оплатить интернет каждый месяц 25 числа в 10:00 #финансы",
      NOW
    );
    expect(res.title).toBe("Оплатить интернет");
    expect(res.dueDate).toBe("2027-01-25"); // Dec 25 already passed on Dec 26
    expect(res.dueTime).toBe("10:00");
    expect(res.recurrence).toMatchObject({ frequency: "monthly", dayOfMonth: 25 });
  });

  it("parses completion-based Russian recurrence", () => {
    const res = parseQuickInput("Поливать цветы каждые 3 дня после выполнения", NOW);
    expect(res.title).toBe("Поливать цветы");
    expect(res.recurrence).toMatchObject({
      frequency: "daily",
      interval: 3,
      fromCompletion: true,
    });
    expect(res.dueDate).toBe("2026-12-26");
  });

  it("parses relative hours and days", () => {
    const rHours = parseQuickInput("Выключить духовку через 2 часа", NOW);
    expect(rHours.title).toBe("Выключить духовку");
    expect(rHours.dueDate).toBe("2026-12-26");
    expect(rHours.dueTime).toBe("16:00");

    const rDays = parseQuickInput("Проверить посылку через 3 дня вечером", NOW);
    expect(rDays.title).toBe("Проверить посылку");
    expect(rDays.dueDate).toBe("2026-12-29");
    expect(rDays.dueTime).toBe("19:00");
  });

  it("parses Russian day + month names and DD.MM format", () => {
    const r1 = parseQuickInput("Сдать налоги 15 мая !! @Финансы", NOW);
    expect(r1.title).toBe("Сдать налоги");
    expect(r1.dueDate).toBe("2027-05-15");
    expect(r1.priority).toBe(2);
    expect(r1.projectHint).toBe("Финансы");

    const r2 = parseQuickInput("Релиз 30.12 в 12:00", NOW);
    expect(r2.title).toBe("Релиз");
    expect(r2.dueDate).toBe("2026-12-30");
    expect(r2.dueTime).toBe("12:00");
  });

  it("parses absolute reminder with relative day separately from due date", () => {
    const res = parseQuickInput(
      "Купить билеты 30 декабря напомнить завтра в 9:00",
      NOW
    );
    expect(res.title).toBe("Купить билеты");
    expect(res.dueDate).toBe("2026-12-30");
    expect(res.reminders).toEqual([
      { type: "absolute", date: "2026-12-27", time: "09:00" },
    ]);
  });

  it("parses standalone 'напомнить мне' with relative time and inline Markdown checkbox lines", () => {
    const r = tryParseInlineCheckboxLine(
      "- [ ]  Через 15 минут напомнить мне ",
      NOW
    );
    expect(r).not.toBeNull();
    expect(r!.serializedLine).toBe(
      "- [ ] Напомнить 📅 2026-12-26 ⏰ 14:15 🔔 0m"
    );

    const r2 = tryParseInlineCheckboxLine(
      "- [ ] Выпить таблетку через 15 минут напомнить мне",
      NOW
    );
    expect(r2).not.toBeNull();
    expect(r2!.serializedLine).toBe(
      "- [ ] Выпить таблетку 📅 2026-12-26 ⏰ 14:15 🔔 0m"
    );

    // Already parsed line must not be modified again
    expect(tryParseInlineCheckboxLine(r2!.serializedLine, NOW)).toBeNull();

    // Plain checkbox without dates/reminders is left untouched
    expect(tryParseInlineCheckboxLine("- [ ] Просто заметка без даты", NOW)).toBeNull();
  });

  it("supports dot-separated time like 'в 19.30' for mobile Russian keyboards", () => {
    const r = parseQuickInput("Позвонить завтра в 19.30", NOW);
    expect(r.title).toBe("Позвонить");
    expect(r.dueDate).toBe("2026-12-27");
    expect(r.dueTime).toBe("19:30");
  });
});
