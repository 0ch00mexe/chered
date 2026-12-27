import { RecurrenceRule } from "./types";
import {
  addDays,
  addMonthsClamped,
  daysInMonth,
  formatDateISO,
  getIsoWeekday,
  parseDateISO,
  startOfDay,
} from "./dateUtils";

const WEEKDAY_MAP: Record<string, number> = {
  // Russian
  пн: 1,
  пон: 1,
  понедельник: 1,
  понедельника: 1,
  понедельникам: 1,
  понедельнику: 1,
  вт: 2,
  втор: 2,
  вторник: 2,
  вторника: 2,
  вторникам: 2,
  вторнику: 2,
  ср: 3,
  сред: 3,
  среда: 3,
  среду: 3,
  средам: 3,
  среды: 3,
  чт: 4,
  четв: 4,
  четверг: 4,
  четверга: 4,
  четвергам: 4,
  четвергу: 4,
  пт: 5,
  пят: 5,
  пятница: 5,
  пятницу: 5,
  пятницам: 5,
  пятницы: 5,
  сб: 6,
  суб: 6,
  суббота: 6,
  субботу: 6,
  субботам: 6,
  субботы: 6,
  вс: 7,
  воск: 7,
  воскресенье: 7,
  воскресенья: 7,
  воскресеньям: 7,
  воскресенью: 7,
  // English
  mon: 1,
  monday: 1,
  mondays: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  tuesdays: 2,
  wed: 3,
  wednesday: 3,
  wednesdays: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  thursdays: 4,
  fri: 5,
  friday: 5,
  fridays: 5,
  sat: 6,
  saturday: 6,
  saturdays: 6,
  sun: 7,
  sunday: 7,
  sundays: 7,
};

export const MONTH_MAP: Record<string, number> = {
  // Russian
  янв: 1,
  январь: 1,
  января: 1,
  фев: 2,
  февраль: 2,
  февраля: 2,
  мар: 3,
  март: 3,
  марта: 3,
  апр: 4,
  апрель: 4,
  апреля: 4,
  май: 5,
  мая: 5,
  июн: 6,
  июнь: 6,
  июня: 6,
  июл: 7,
  июль: 7,
  июля: 7,
  авг: 8,
  август: 8,
  августа: 8,
  сен: 9,
  сент: 9,
  сентябрь: 9,
  сентября: 9,
  окт: 10,
  октябрь: 10,
  октября: 10,
  ноя: 11,
  нояб: 11,
  ноябрь: 11,
  ноября: 11,
  дек: 12,
  декабрь: 12,
  декабря: 12,
  // English
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const RU_WEEKDAY_SHORT = ["", "пн", "вт", "ср", "чт", "пт", "сб", "вс"];
const RU_WEEKDAY_NOM = [
  "",
  "понедельник",
  "вторник",
  "среду",
  "четверг",
  "пятницу",
  "субботу",
  "воскресенье",
];
const RU_MONTH_GEN = [
  "",
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

export function parseWeekdayToken(token: string): number | null {
  const clean = token.toLowerCase().replace(/[.,;:!?]/g, "").trim();
  return WEEKDAY_MAP[clean] ?? null;
}

const WEEKDAY_STOPWORDS = new Set(["и", "and", "по", "в", "во", "on"]);

export function parseWeekdayList(fragment: string): number[] {
  const tokens = fragment
    .toLowerCase()
    .split(/[\s,]+/)
    .map((t) => t.replace(/[.,;:!?]/g, "").trim())
    .filter((t) => t.length > 0 && !WEEKDAY_STOPWORDS.has(t));

  const result = new Set<number>();
  for (const t of tokens) {
    const wd = parseWeekdayToken(t);
    if (wd === null) {
      return [];
    }
    result.add(wd);
  }
  return Array.from(result).sort((a, b) => a - b);
}

function parseOrdinal(token: string): number | null {
  const t = token.toLowerCase().trim();
  if (/^(1|1-?[йюе]|1st|перв[а-я]*|first)$/.test(t)) return 1;
  if (/^(2|2-?[йюе]|2nd|втор[а-я]*|second)$/.test(t)) return 2;
  if (/^(3|3-?[йюе]|3rd|трет[а-я]*|third)$/.test(t)) return 3;
  if (/^(4|4-?[йюе]|4th|четв[её]рт[а-я]*|fourth)$/.test(t)) return 4;
  if (/^(последн[а-я]*|last)$/.test(t)) return -1;
  return null;
}

/**
 * Parse a Russian or English recurrence expression into a structured RecurrenceRule.
 */
export function parseRecurrence(rawInput: string): RecurrenceRule | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let text = trimmed.toLowerCase().replace(/\s+/g, " ");
  let fromCompletion = false;

  const compRe = /\s*(?:после выполнения|от выполнения|when done|after completion)\s*$/i;
  if (compRe.test(text)) {
    fromCompletion = true;
    text = text.replace(compRe, "").trim();
  }

  // 1. Weekdays / Weekends
  if (
    /^(?:каждый будний день|по будням|по рабочим дням|каждый рабочий день|every weekday|weekdays)$/.test(
      text
    )
  ) {
    return { frequency: "weekdays", interval: 1, fromCompletion, raw: trimmed };
  }
  if (/^(?:по выходным|каждые выходные|every weekend|weekends)$/.test(text)) {
    return { frequency: "weekends", interval: 1, fromCompletion, raw: trimmed };
  }

  // 2. Daily
  if (/^(?:каждый день|ежедневно|every day|daily)$/.test(text)) {
    return { frequency: "daily", interval: 1, fromCompletion, raw: trimmed };
  }

  // 3. Every N days (including "через N дней после выполнения")
  let m = /^(?:каждые|каждый|раз в|every|через)\s+(\d+)\s+(?:дн(?:ей|я)?|день|days?|d)$/.exec(
    text
  );
  if (m) {
    const interval = Math.max(1, Math.min(3650, Number(m[1])));
    return { frequency: "daily", interval, fromCompletion, raw: trimmed };
  }

  // 4. Last day of month
  if (
    /^(?:каждый последний день месяца|в последний день месяца|последний день месяца|every last day(?: of(?: the)? month)?)$/.test(
      text
    )
  ) {
    return {
      frequency: "monthly",
      interval: 1,
      dayOfMonth: -1,
      fromCompletion,
      raw: trimmed,
    };
  }

  // 5. Nth weekday of month: "каждый 2-й вторник месяца", "каждую последнюю пятницу месяца", "every 2nd tuesday of month"
  m = /^(?:кажд(?:ый|ую|ое|ые)|в|every)\s+([1-4](?:-[йюе]|st|nd|rd|th)?|перв[а-я]*|втор[а-я]*|трет[а-я]*|четв[её]рт[а-я]*|последн[а-я]*|first|second|third|fourth|last)\s+([а-яёa-z]+)(?:\s+(?:месяца|каждого месяца|of(?:\s+the)?\s+month))?$/.exec(
    text
  );
  if (m) {
    const nth = parseOrdinal(m[1]);
    const wd = parseWeekdayToken(m[2]);
    if (nth !== null && wd !== null) {
      return {
        frequency: "monthly",
        interval: 1,
        nthWeekday: { nth, weekday: wd },
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 6. Monthly on specific day: "каждый месяц 25 числа", "25 числа каждого месяца", "каждые 2 месяца 10 числа", "every month on the 15th"
  m = /^(?:каждый месяц|ежемесячно|каждые\s+(\d+)\s+месяц(?:а|ев)?|every(?:\s+(\d+))?\s+months?(?:\s+on(?:\s+the)?)?)\s+(\d{1,2})(?:-?[а-я]*|st|nd|rd|th)?(?:\s+числа)?$/.exec(
    text
  );
  if (m) {
    const interval = Math.max(1, Math.min(120, Number(m[1] || m[2] || 1)));
    const day = Number(m[3]);
    if (day >= 1 && day <= 31) {
      return {
        frequency: "monthly",
        interval,
        dayOfMonth: day,
        fromCompletion,
        raw: trimmed,
      };
    }
  }
  m = /^(\d{1,2})(?:-?[а-я]*)?\s+числа\s+каждого\s+месяца$/.exec(text);
  if (m) {
    const day = Number(m[1]);
    if (day >= 1 && day <= 31) {
      return {
        frequency: "monthly",
        interval: 1,
        dayOfMonth: day,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 7. Weekly with interval + weekdays: "каждые 2 недели по пн и чт", "every 2 weeks on mon, thu"
  m = /^(?:каждые|раз в|every)\s+(\d+)\s+(?:недел[ьию]?|weeks?|w)\s+(?:в|во|по|on)\s+(.+)$/.exec(
    text
  );
  if (m) {
    const interval = Math.max(1, Math.min(520, Number(m[1])));
    const weekdays = parseWeekdayList(m[2]);
    if (weekdays.length > 0) {
      return {
        frequency: "weekly",
        interval,
        weekdays,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 8. Every N weeks / weekly
  if (/^(?:каждую неделю|еженедельно|every week|weekly)$/.test(text)) {
    return { frequency: "weekly", interval: 1, fromCompletion, raw: trimmed };
  }
  m = /^(?:каждые|раз в|every|через)\s+(\d+)\s+(?:недел[ьию]?|weeks?|w)$/.exec(text);
  if (m) {
    const interval = Math.max(1, Math.min(520, Number(m[1])));
    return { frequency: "weekly", interval, fromCompletion, raw: trimmed };
  }

  // 9. Weekly on specific weekdays: "каждый пн, ср, пт", "по вторникам и четвергам", "every mon, wed"
  m = /^(?:кажд(?:ый|ую|ое|ые)|по|every(?:\s+week\s+on)?)\s+(.+)$/.exec(text);
  if (m) {
    const weekdays = parseWeekdayList(m[1]);
    if (weekdays.length > 0) {
      return {
        frequency: "weekly",
        interval: 1,
        weekdays,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 10. Monthly simple / every N months
  if (/^(?:каждый месяц|ежемесячно|every month|monthly)$/.test(text)) {
    return { frequency: "monthly", interval: 1, fromCompletion, raw: trimmed };
  }
  m = /^(?:каждые|раз в|every|через)\s+(\d+)\s+(?:месяц(?:ев|а)?|months?|mo)$/.exec(text);
  if (m) {
    const interval = Math.max(1, Math.min(120, Number(m[1])));
    return { frequency: "monthly", interval, fromCompletion, raw: trimmed };
  }
  // "через месяц после выполнения"
  if (fromCompletion && /^через\s+(?:1\s+)?месяц$/.test(text)) {
    return { frequency: "monthly", interval: 1, fromCompletion: true, raw: trimmed };
  }
  if (fromCompletion && /^через\s+(?:1\s+)?неделю$/.test(text)) {
    return { frequency: "weekly", interval: 1, fromCompletion: true, raw: trimmed };
  }
  if (fromCompletion && /^через\s+(?:1\s+)?день$/.test(text)) {
    return { frequency: "daily", interval: 1, fromCompletion: true, raw: trimmed };
  }

  // 11. Yearly with specific date: "каждый год 15 марта", "ежегодно 1 января"
  m = /^(?:каждый год|ежегодно|every year(?:\s+on)?)\s+(\d{1,2})\s+([а-яёa-z]+)$/.exec(text);
  if (m) {
    const day = Number(m[1]);
    const month = MONTH_MAP[m[2]];
    if (month && day >= 1 && day <= 31) {
      return {
        frequency: "yearly",
        interval: 1,
        month,
        dayOfMonth: day,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 12. Yearly simple / every N years
  if (/^(?:каждый год|ежегодно|every year|yearly|annually)$/.test(text)) {
    return { frequency: "yearly", interval: 1, fromCompletion, raw: trimmed };
  }
  m = /^(?:каждые|раз в|every|через)\s+(\d+)\s+(?:год(?:а)?|лет|years?|y)$/.exec(text);
  if (m) {
    const interval = Math.max(1, Math.min(50, Number(m[1])));
    return { frequency: "yearly", interval, fromCompletion, raw: trimmed };
  }

  return null;
}

function ruPlural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/**
 * Format RecurrenceRule into a clean, readable Russian string (used both for UI and Markdown storage).
 */
export function formatRecurrenceRu(rule: RecurrenceRule): string {
  const suffix = rule.fromCompletion ? " после выполнения" : "";

  switch (rule.frequency) {
    case "daily":
      if (rule.interval === 1) return `каждый день${suffix}`;
      return `каждые ${rule.interval} ${ruPlural(rule.interval, "день", "дня", "дней")}${suffix}`;

    case "weekdays":
      return `по будням${suffix}`;

    case "weekends":
      return `по выходным${suffix}`;

    case "weekly": {
      if (rule.weekdays && rule.weekdays.length > 0) {
        const list = rule.weekdays.map((d) => RU_WEEKDAY_SHORT[d]).join(", ");
        if (rule.interval === 1) {
          return `каждый ${list}${suffix}`;
        }
        return `каждые ${rule.interval} ${ruPlural(
          rule.interval,
          "неделю",
          "недели",
          "недель"
        )} по ${list}${suffix}`;
      }
      if (rule.interval === 1) return `каждую неделю${suffix}`;
      return `каждые ${rule.interval} ${ruPlural(
        rule.interval,
        "неделю",
        "недели",
        "недель"
      )}${suffix}`;
    }

    case "monthly": {
      if (rule.nthWeekday) {
        const ordLabel =
          rule.nthWeekday.nth === -1
            ? "последний"
            : `${rule.nthWeekday.nth}-й`;
        return `каждый ${ordLabel} ${RU_WEEKDAY_NOM[rule.nthWeekday.weekday]} месяца${suffix}`;
      }
      if (rule.dayOfMonth === -1) {
        return `каждый последний день месяца${suffix}`;
      }
      if (rule.dayOfMonth) {
        if (rule.interval === 1) {
          return `каждый месяц ${rule.dayOfMonth} числа${suffix}`;
        }
        return `каждые ${rule.interval} ${ruPlural(
          rule.interval,
          "месяц",
          "месяца",
          "месяцев"
        )} ${rule.dayOfMonth} числа${suffix}`;
      }
      if (rule.interval === 1) return `каждый месяц${suffix}`;
      return `каждые ${rule.interval} ${ruPlural(
        rule.interval,
        "месяц",
        "месяца",
        "месяцев"
      )}${suffix}`;
    }

    case "yearly": {
      if (rule.month && rule.dayOfMonth) {
        return `каждый год ${rule.dayOfMonth} ${RU_MONTH_GEN[rule.month]}${suffix}`;
      }
      if (rule.interval === 1) return `каждый год${suffix}`;
      return `каждые ${rule.interval} ${ruPlural(rule.interval, "год", "года", "лет")}${suffix}`;
    }
  }
}

/**
 * Find the date of the Nth weekday (1..4, or -1 for last) in a given (year, month0).
 */
function getNthWeekdayInMonth(
  year: number,
  month0: number,
  nth: number,
  targetIsoWeekday: number
): Date {
  const totalDays = daysInMonth(year, month0);
  if (nth === -1) {
    for (let day = totalDays; day >= 1; day--) {
      const candidate = new Date(year, month0, day, 0, 0, 0, 0);
      if (getIsoWeekday(candidate) === targetIsoWeekday) {
        return candidate;
      }
    }
  } else {
    let count = 0;
    for (let day = 1; day <= totalDays; day++) {
      const candidate = new Date(year, month0, day, 0, 0, 0, 0);
      if (getIsoWeekday(candidate) === targetIsoWeekday) {
        count++;
        if (count === nth) {
          return candidate;
        }
      }
    }
  }
  // Fallback (should not happen for nth 1..4)
  return new Date(year, month0, totalDays, 0, 0, 0, 0);
}

/**
 * Compute the next occurrence date (YYYY-MM-DD) strictly after the base date.
 */
export function computeNextDueDate(
  rule: RecurrenceRule,
  currentDueDateISO: string | null,
  completionDate: Date = new Date()
): string {
  const today = startOfDay(completionDate);
  const parsedDue = currentDueDateISO ? parseDateISO(currentDueDateISO) : null;
  const base = rule.fromCompletion || !parsedDue ? today : parsedDue;

  switch (rule.frequency) {
    case "daily":
      return formatDateISO(addDays(base, rule.interval));

    case "weekdays": {
      let next = addDays(base, 1);
      while (getIsoWeekday(next) > 5) {
        next = addDays(next, 1);
      }
      return formatDateISO(next);
    }

    case "weekends": {
      let next = addDays(base, 1);
      while (getIsoWeekday(next) < 6) {
        next = addDays(next, 1);
      }
      return formatDateISO(next);
    }

    case "weekly": {
      if (!rule.weekdays || rule.weekdays.length === 0) {
        return formatDateISO(addDays(base, 7 * rule.interval));
      }
      const baseWd = getIsoWeekday(base);
      const sorted = [...rule.weekdays].sort((a, b) => a - b);
      // Look for another matching weekday later in the same ISO week
      const laterInSameWeek = sorted.find((wd) => wd > baseWd);
      if (laterInSameWeek !== undefined) {
        return formatDateISO(addDays(base, laterInSameWeek - baseWd));
      }
      // Jump to Monday of (currentWeek + interval weeks), then pick first weekday
      const mondayOfBaseWeek = addDays(base, -(baseWd - 1));
      const targetMonday = addDays(mondayOfBaseWeek, 7 * rule.interval);
      return formatDateISO(addDays(targetMonday, sorted[0] - 1));
    }

    case "monthly": {
      if (rule.nthWeekday) {
        const { nth, weekday } = rule.nthWeekday;
        if (rule.interval === 1) {
          const sameMonth = getNthWeekdayInMonth(
            base.getFullYear(),
            base.getMonth(),
            nth,
            weekday
          );
          if (sameMonth.getTime() > base.getTime()) {
            return formatDateISO(sameMonth);
          }
        }
        const shifted = addMonthsClamped(base, rule.interval, 1);
        return formatDateISO(
          getNthWeekdayInMonth(shifted.getFullYear(), shifted.getMonth(), nth, weekday)
        );
      }

      if (rule.dayOfMonth !== undefined) {
        if (rule.interval === 1) {
          const maxDay = daysInMonth(base.getFullYear(), base.getMonth());
          const targetDay =
            rule.dayOfMonth === -1 ? maxDay : Math.min(rule.dayOfMonth, maxDay);
          const sameMonth = new Date(
            base.getFullYear(),
            base.getMonth(),
            targetDay,
            0,
            0,
            0,
            0
          );
          if (sameMonth.getTime() > base.getTime()) {
            return formatDateISO(sameMonth);
          }
        }
        return formatDateISO(addMonthsClamped(base, rule.interval, rule.dayOfMonth));
      }

      return formatDateISO(addMonthsClamped(base, rule.interval));
    }

    case "yearly": {
      if (rule.month && rule.dayOfMonth) {
        const maxThisYear = daysInMonth(base.getFullYear(), rule.month - 1);
        const thisYearDate = new Date(
          base.getFullYear(),
          rule.month - 1,
          Math.min(rule.dayOfMonth, maxThisYear),
          0,
          0,
          0,
          0
        );
        if (rule.interval === 1 && thisYearDate.getTime() > base.getTime()) {
          return formatDateISO(thisYearDate);
        }
        const nextYear = base.getFullYear() + rule.interval;
        const maxNext = daysInMonth(nextYear, rule.month - 1);
        return formatDateISO(
          new Date(nextYear, rule.month - 1, Math.min(rule.dayOfMonth, maxNext), 0, 0, 0, 0)
        );
      }
      return formatDateISO(addMonthsClamped(base, 12 * rule.interval));
    }
  }
}

/**
 * When a user types a recurring task WITHOUT an explicit start date (e.g. "Зал каждый пн, ср, пт"),
 * infer the nearest valid initial due date >= today.
 */
export function computeInitialDueDate(rule: RecurrenceRule, now: Date = new Date()): string {
  const today = startOfDay(now);
  const yesterday = addDays(today, -1);

  if (rule.frequency === "daily" || rule.frequency === "weekly") {
    if (rule.frequency === "weekly" && rule.weekdays && rule.weekdays.length > 0) {
      if (rule.weekdays.includes(getIsoWeekday(today))) {
        return formatDateISO(today);
      }
      return computeNextDueDate({ ...rule, interval: 1 }, formatDateISO(yesterday), today);
    }
    return formatDateISO(today);
  }

  if (rule.frequency === "weekdays") {
    if (getIsoWeekday(today) <= 5) return formatDateISO(today);
    return computeNextDueDate(rule, formatDateISO(today), today);
  }

  if (rule.frequency === "weekends") {
    if (getIsoWeekday(today) >= 6) return formatDateISO(today);
    return computeNextDueDate(rule, formatDateISO(today), today);
  }

  if (rule.frequency === "monthly") {
    if (rule.nthWeekday) {
      const candidate = getNthWeekdayInMonth(
        today.getFullYear(),
        today.getMonth(),
        rule.nthWeekday.nth,
        rule.nthWeekday.weekday
      );
      if (candidate.getTime() >= today.getTime()) {
        return formatDateISO(candidate);
      }
      return computeNextDueDate({ ...rule, interval: 1 }, formatDateISO(today), today);
    }
    if (rule.dayOfMonth !== undefined) {
      const maxDay = daysInMonth(today.getFullYear(), today.getMonth());
      const target = rule.dayOfMonth === -1 ? maxDay : Math.min(rule.dayOfMonth, maxDay);
      const candidate = new Date(today.getFullYear(), today.getMonth(), target, 0, 0, 0, 0);
      if (candidate.getTime() >= today.getTime()) {
        return formatDateISO(candidate);
      }
      return computeNextDueDate({ ...rule, interval: 1 }, formatDateISO(today), today);
    }
    return formatDateISO(today);
  }

  if (rule.frequency === "yearly") {
    if (rule.month && rule.dayOfMonth) {
      const maxDay = daysInMonth(today.getFullYear(), rule.month - 1);
      const candidate = new Date(
        today.getFullYear(),
        rule.month - 1,
        Math.min(rule.dayOfMonth, maxDay),
        0,
        0,
        0,
        0
      );
      if (candidate.getTime() >= today.getTime()) {
        return formatDateISO(candidate);
      }
      return computeNextDueDate({ ...rule, interval: 1 }, formatDateISO(today), today);
    }
    return formatDateISO(today);
  }

  return formatDateISO(today);
}
