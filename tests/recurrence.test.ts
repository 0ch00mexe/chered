import { describe, expect, it } from "vitest";
import {
  computeInitialDueDate,
  computeNextDueDate,
  formatRecurrenceRu,
  parseRecurrence,
} from "../src/recurrence";

describe("recurrence parser & next-occurrence math", () => {
  it("parses Russian and English rules and round-trips cleanly", () => {
    const r1 = parseRecurrence("каждый пн, ср, пт");
    expect(r1).toMatchObject({ frequency: "weekly", interval: 1, weekdays: [1, 3, 5] });
    expect(formatRecurrenceRu(r1!)).toBe("каждый пн, ср, пт");

    const r2 = parseRecurrence("каждые 3 дня после выполнения");
    expect(r2).toMatchObject({ frequency: "daily", interval: 3, fromCompletion: true });
    expect(formatRecurrenceRu(r2!)).toBe("каждые 3 дня после выполнения");

    const r3 = parseRecurrence("каждый 2-й вторник месяца");
    expect(r3).toMatchObject({
      frequency: "monthly",
      nthWeekday: { nth: 2, weekday: 2 },
    });

    const r4 = parseRecurrence("каждый последний день месяца");
    expect(r4).toMatchObject({ frequency: "monthly", dayOfMonth: -1 });

    const r5 = parseRecurrence("каждые 2 недели по пн и чт");
    expect(r5).toMatchObject({ frequency: "weekly", interval: 2, weekdays: [1, 4] });

    const r6 = parseRecurrence("every 3 days when done");
    expect(r6).toMatchObject({ frequency: "daily", interval: 3, fromCompletion: true });
  });

  it("computes next dates across weekdays, month-ends, and leap years", () => {
    // 2026-12-26 is Saturday (weekday 6)
    const weekdaysRule = parseRecurrence("по будням")!;
    expect(computeNextDueDate(weekdaysRule, "2026-12-25")).toBe("2026-12-28"); // Fri -> Mon

    const mwf = parseRecurrence("каждый пн, ср, пт")!;
    expect(computeNextDueDate(mwf, "2026-12-28")).toBe("2026-12-30"); // Mon -> Wed
    expect(computeNextDueDate(mwf, "2026-12-30")).toBe("2027-01-01"); // Wed -> Fri
    expect(computeNextDueDate(mwf, "2027-01-01")).toBe("2027-01-04"); // Fri -> Mon

    // Every 2 weeks on Mon & Thu
    const biweekly = parseRecurrence("каждые 2 недели по пн и чт")!;
    expect(computeNextDueDate(biweekly, "2026-12-28")).toBe("2026-12-31"); // same week Thu
    expect(computeNextDueDate(biweekly, "2026-12-31")).toBe("2027-01-11"); // +2 weeks Mon

    // Monthly clamping: Jan 31 -> Feb 28 (non-leap 2027)
    const monthly31 = parseRecurrence("каждый месяц 31 числа")!;
    expect(computeNextDueDate(monthly31, "2027-01-31")).toBe("2027-02-28");

    // Last day of month: Feb 28 -> Mar 31
    const lastDay = parseRecurrence("каждый последний день месяца")!;
    expect(computeNextDueDate(lastDay, "2027-02-28")).toBe("2027-03-31");

    // Nth weekday: 2nd Tuesday of month (Jan 2027: Jan 1 is Fri, 1st Tue = Jan 5, 2nd Tue = Jan 12)
    const secondTue = parseRecurrence("каждый 2-й вторник месяца")!;
    expect(computeNextDueDate(secondTue, "2026-12-08")).toBe("2027-01-12");

    // Completion-based recurrence: due was 2026-12-20, completed on 2026-12-26 -> +3 days = 2026-12-29
    const afterDone = parseRecurrence("через 3 дня после выполнения")!;
    expect(
      computeNextDueDate(afterDone, "2026-12-20", new Date(2026, 11, 26, 12, 0))
    ).toBe("2026-12-29");
  });

  it("infers initial due date for recurring tasks without explicit start date", () => {
    // Saturday 2026-12-26
    const sat = new Date(2026, 11, 26, 10, 0);
    expect(computeInitialDueDate(parseRecurrence("по будням")!, sat)).toBe("2026-12-28");
    expect(computeInitialDueDate(parseRecurrence("по выходным")!, sat)).toBe("2026-12-26");
    expect(computeInitialDueDate(parseRecurrence("каждый пн, ср, пт")!, sat)).toBe("2026-12-28");
  });
});
