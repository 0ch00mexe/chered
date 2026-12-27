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

  it("parses everyday Russian ordinal monthly recurrences ('каждое третье число', 'по 15-м числам', 'каждое двадцать пятое число')", () => {
    const r1 = parseQuickInput("Оплатить аренду каждое третье число в 10 утра напомнить за час", NOW);
    expect(r1.title).toBe("Оплатить аренду");
    expect(r1.dueDate).toBe("2027-01-03");
    expect(r1.dueTime).toBe("10:00");
    expect(r1.recurrence).toMatchObject({ frequency: "monthly", interval: 1, dayOfMonth: 3 });
    expect(r1.reminders).toEqual([{ type: "relative", offsetMinutes: -60 }]);

    const r2 = parseQuickInput("Оплачивать хостинг по 15-м числам", NOW);
    expect(r2.title).toBe("Оплачивать хостинг");
    expect(r2.recurrence).toMatchObject({ frequency: "monthly", interval: 1, dayOfMonth: 15 });
    expect(r2.dueDate).toBe("2027-01-15");

    const r3 = parseQuickInput("Снимать показания каждое двадцать пятое число", NOW);
    expect(r3.title).toBe("Снимать показания");
    expect(r3.recurrence).toMatchObject({ frequency: "monthly", interval: 1, dayOfMonth: 25 });

    const r4 = parseQuickInput("Проверять выписку третьего числа каждого месяца", NOW);
    expect(r4.title).toBe("Проверять выписку");
    expect(r4.recurrence).toMatchObject({ frequency: "monthly", interval: 1, dayOfMonth: 3 });

    const r5 = parseQuickInput("Каждое 3-е число проверять бэкапы", NOW);
    expect(r5.title).toBe("проверять бэкапы");
    expect(r5.recurrence).toMatchObject({ frequency: "monthly", interval: 1, dayOfMonth: 3 });
  });

  it("parses 'через день', quarterly/half-year, word intervals, natural 12h clock, and word reminders", () => {
    const r1 = parseQuickInput("Поливать цветы через день после выполнения", NOW);
    expect(r1.title).toBe("Поливать цветы");
    expect(r1.recurrence).toMatchObject({ frequency: "daily", interval: 2, fromCompletion: true });

    const r2 = parseQuickInput("Подать отчёт раз в квартал @Работа", NOW);
    expect(r2.title).toBe("Подать отчёт");
    expect(r2.recurrence).toMatchObject({ frequency: "monthly", interval: 3 });
    expect(r2.projectHint).toBe("Работа");

    const r3 = parseQuickInput("ТО авто каждые полгода", NOW);
    expect(r3.recurrence).toMatchObject({ frequency: "monthly", interval: 6 });

    const r4 = parseQuickInput("Выключить плиту через полчаса напомнить мне", NOW);
    expect(r4.title).toBe("Выключить плиту");
    expect(r4.dueDate).toBe("2026-12-26");
    expect(r4.dueTime).toBe("14:30");
    expect(r4.reminders).toEqual([{ type: "relative", offsetMinutes: 0 }]);

    const r5 = parseQuickInput("Забрать посылку через пару дней в 7 вечера напомнить за полчаса", NOW);
    expect(r5.title).toBe("Забрать посылку");
    expect(r5.dueDate).toBe("2026-12-28");
    expect(r5.dueTime).toBe("19:00");
    expect(r5.reminders).toEqual([{ type: "relative", offsetMinutes: -30 }]);

    const r6 = parseQuickInput("Оплатить ЖКХ 15-го числа в 3 дня напомнить за день", NOW);
    expect(r6.title).toBe("Оплатить ЖКХ");
    expect(r6.dueDate).toBe("2027-01-15");
    expect(r6.dueTime).toBe("15:00");
    expect(r6.reminders).toEqual([{ type: "relative", offsetMinutes: -1440 }]);

    const r7 = parseQuickInput("Уборка каждые две недели по субботам", NOW);
    expect(r7.title).toBe("Уборка");
    expect(r7.recurrence).toMatchObject({ frequency: "weekly", interval: 2, weekdays: [6] });

    const r8 = parseQuickInput("Продлить домен каждое 1 сентября", NOW);
    expect(r8.title).toBe("Продлить домен");
    expect(r8.recurrence).toMatchObject({ frequency: "yearly", interval: 1, month: 9, dayOfMonth: 1 });
  });
});
