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

/**
 * Parse a Russian or English cardinal/ordinal word or digit (1..31, or -1 for "последн*").
 * Handles all common Russian inflections: "третье", "третьего", "третьим", "3-е", "3-го",
 * "двадцать пятого", "две", "пару", etc.
 */
export function parseRussianNumberWord(raw: string): number | null {
  const s = raw.toLowerCase().trim().replace(/ё/g, "е").replace(/\s+/g, " ");
  if (!s) return null;

  // Digit or digit-ordinal: 3, 3-е, 3-го, 3-м, 15е, 21st
  const dig = /^(\d{1,3})(?:-[а-я]+|[а-я]{1,3}|st|nd|rd|th)?$/i.exec(s);
  if (dig) return Number(dig[1]);

  if (/^(?:последн[а-я]*|last)$/.test(s)) return -1;

  // Compound 21..31: "двадцать третье", "тридцать первого"
  const comp = /^(двадцать|тридцать)\s+(.+)$/.exec(s);
  if (comp) {
    const tens = comp[1] === "двадцать" ? 20 : 30;
    const ones = parseRussianNumberWord(comp[2]);
    if (ones !== null && ones >= 1 && ones <= 9) {
      return tens + ones;
    }
    return null;
  }

  const rules: Array<[RegExp, number]> = [
    [/^(?:один|одна|одно|одну|одного|перв[а-я]*|first|one)$/, 1],
    [/^(?:два|две|двух|пар[ауы]|втор[а-я]*|second|two|couple)$/, 2],
    [/^(?:три|трех|трет[а-я]*|third|three)$/, 3],
    [/^(?:четыре|четырех|четверт[а-я]*|fourth|four)$/, 4],
    [/^(?:пять|пяти|пят[а-я]{1,3}|fifth|five)$/, 5],
    [/^(?:шесть|шести|шест[а-я]{1,3}|sixth|six)$/, 6],
    [/^(?:семь|семи|седьм[а-я]*|seventh|seven)$/, 7],
    [/^(?:восемь|восьми|восьм[а-я]*|eighth|eight)$/, 8],
    [/^(?:девять|девяти|девят[а-я]{1,3}|ninth|nine)$/, 9],
    [/^(?:десять|десяти|десят[а-я]{1,3}|tenth|ten)$/, 10],
    [/^(?:одиннадцат[а-я]*)$/, 11],
    [/^(?:двенадцат[а-я]*)$/, 12],
    [/^(?:тринадцат[а-я]*)$/, 13],
    [/^(?:четырнадцат[а-я]*)$/, 14],
    [/^(?:пятнадцат[а-я]*)$/, 15],
    [/^(?:шестнадцат[а-я]*)$/, 16],
    [/^(?:семнадцат[а-я]*)$/, 17],
    [/^(?:восемнадцат[а-я]*)$/, 18],
    [/^(?:девятнадцат[а-я]*)$/, 19],
    [/^(?:двадцат[а-я]*)$/, 20],
    [/^(?:тридцат[а-я]*)$/, 30],
  ];

  for (const [re, val] of rules) {
    if (re.test(s)) return val;
  }
  return null;
}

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

function parseNthOrdinal(token: string): number | null {
  const n = parseRussianNumberWord(token);
  if (n === -1 || (n !== null && n >= 1 && n <= 4)) return n;
  return null;
}

/**
 * Parse a Russian or English recurrence expression into a structured RecurrenceRule.
 */
export function parseRecurrence(rawInput: string): RecurrenceRule | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let text = trimmed.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
  let fromCompletion = false;

  const compRe =
    /\s*(?:после выполнения|после завершения|от выполнения|с момента выполнения|when done|after completion)\s*$/i;
  if (compRe.test(text)) {
    fromCompletion = true;
    text = text.replace(compRe, "").trim();
  }

  // 1. Weekdays / Weekends
  if (
    /^(?:каждый будний(?: день)?|по будням|в будни|по рабочим дням|в рабочие дни|каждый рабочий день|every weekday|weekdays)$/.test(
      text
    )
  ) {
    return { frequency: "weekdays", interval: 1, fromCompletion, raw: trimmed };
  }
  if (/^(?:по выходным|в выходные|каждые выходные|every weekend|weekends)$/.test(text)) {
    return { frequency: "weekends", interval: 1, fromCompletion, raw: trimmed };
  }

  // 2. Daily & "через день" (every 2 days) & "раз в день"
  if (/^(?:каждый день|ежедневно|раз в день|every day|daily)$/.test(text)) {
    return { frequency: "daily", interval: 1, fromCompletion, raw: trimmed };
  }
  if (/^через день$/.test(text)) {
    return { frequency: "daily", interval: 2, fromCompletion, raw: trimmed };
  }

  // 3. Quarterly / semi-annual ("раз в квартал", "каждые полгода")
  if (/^(?:каждый квартал|раз в квартал|ежеквартально|every quarter|quarterly)$/.test(text)) {
    return { frequency: "monthly", interval: 3, fromCompletion, raw: trimmed };
  }
  if (/^(?:каждые полгода|раз в полгода|every half year)$/.test(text)) {
    return { frequency: "monthly", interval: 6, fromCompletion, raw: trimmed };
  }

  // 4. Last day of month
  if (
    /^(?:каждый последний день месяца|в последний день(?: каждого)? месяца|последний день месяца|последнего числа каждого месяца|каждое последнее число(?: месяца)?|every last day(?: of(?: the)? month)?)$/.test(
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

  // 5. First day of month ("каждый первый день месяца")
  if (/^(?:каждый первый день месяца|в первый день(?: каждого)? месяца)$/.test(text)) {
    return {
      frequency: "monthly",
      interval: 1,
      dayOfMonth: 1,
      fromCompletion,
      raw: trimmed,
    };
  }

  // 6. Monthly on Nth day WITHOUT requiring the word "месяц":
  //    "каждое третье число", "каждое 3 число", "каждое 3-е число месяца",
  //    "каждого 15 числа", "по 3-м числам", "по третьим числам", "3 числа каждого месяца",
  //    "третьего числа каждого месяца", "каждое двадцать пятое число"
  let m =
    /^(?:кажд(?:ое|ого|ый|ую)|по)\s+(.+?)\s+числ(?:о|а|ам)(?:\s+(?:каждого\s+)?месяца)?$/.exec(
      text
    );
  if (m) {
    const day = parseRussianNumberWord(m[1]);
    if (day === -1 || (day !== null && day >= 1 && day <= 31)) {
      return {
        frequency: "monthly",
        interval: 1,
        dayOfMonth: day,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  m = /^(.+?)\s+числ(?:а|о)\s+(?:каждого|каждый)\s+месяц(?:а)?$/.exec(text);
  if (m) {
    const day = parseRussianNumberWord(m[1]);
    if (day === -1 || (day !== null && day >= 1 && day <= 31)) {
      return {
        frequency: "monthly",
        interval: 1,
        dayOfMonth: day,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 7. Nth weekday of month: "каждый 2-й вторник месяца", "каждую последнюю пятницу", "every 2nd tuesday of month"
  m =
    /^(?:кажд(?:ый|ую|ое|ые)|в|every)\s+([1-4](?:-[йюе]|st|nd|rd|th)?|перв[а-я]*|втор[а-я]*|трет[а-я]*|четверт[а-я]*|последн[а-я]*|first|second|third|fourth|last)\s+([а-яa-z]+)(?:\s+(?:месяца|каждого месяца|of(?:\s+the)?\s+month))?$/.exec(
      text
    );
  if (m) {
    const nth = parseNthOrdinal(m[1]);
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

  // 8. Monthly on specific day with explicit month word:
  //    "каждый месяц 25 числа", "раз в месяц 3 числа", "каждые 2 месяца 10 числа", "every month on the 15th"
  m =
    /^(?:каждый месяц|ежемесячно|раз в месяц|(?:каждые|раз в)\s+(.+?)\s+месяц(?:а|ев)?|every(?:\s+(\d+))?\s+months?(?:\s+on(?:\s+the)?)?)\s+(.+?)(?:\s+числ[ао])?$/.exec(
      text
    );
  if (m) {
    const intervalRaw = m[1] || m[2];
    const interval = intervalRaw ? parseRussianNumberWord(intervalRaw) ?? 1 : 1;
    const day = parseRussianNumberWord(m[3]);
    if (day !== null && day >= 1 && day <= 31 && interval >= 1 && interval <= 120) {
      return {
        frequency: "monthly",
        interval,
        dayOfMonth: day,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 9. Yearly with specific date: "каждый год 15 марта", "ежегодно 1 января", "каждое 1 сентября", "раз в год 8 марта"
  m =
    /^(?:каждый год|ежегодно|раз в год|кажд(?:ое|ого)|every year(?:\s+on)?)\s+(.+?)\s+([а-яa-z]+)$/.exec(
      text
    );
  if (m) {
    const month = MONTH_MAP[m[2]];
    const day = parseRussianNumberWord(m[1]);
    if (month && day !== null && day >= 1 && day <= 31) {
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

  // 10. "через <weekday>" -> every 2 weeks on that weekday (e.g. "через понедельник", "через пятницу")
  m = /^через\s+([а-яa-z]+)$/.exec(text);
  if (m) {
    const wd = parseWeekdayToken(m[1]);
    if (wd !== null) {
      return {
        frequency: "weekly",
        interval: 2,
        weekdays: [wd],
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 11. Weekly with interval + weekdays: "каждые 2 недели по пн и чт", "каждые две недели в среду", "через неделю по средам"
  m =
    /^(?:(?:каждые|раз в|every)\s+(.+?)\s+(?:недел[ьию]?|weeks?|w)|через неделю)\s+(?:в|во|по|on)\s+(.+)$/.exec(
      text
    );
  if (m) {
    const interval = m[1] ? parseRussianNumberWord(m[1]) : 2;
    const weekdays = parseWeekdayList(m[2]);
    if (interval !== null && interval >= 1 && interval <= 520 && weekdays.length > 0) {
      return {
        frequency: "weekly",
        interval,
        weekdays,
        fromCompletion,
        raw: trimmed,
      };
    }
  }

  // 12. Every N days (digit OR Russian word number: "каждые 3 дня", "каждые два дня", "раз в три дня")
  m =
    /^(?:каждые|каждый|раз в|every|через)\s+(.+?)\s+(?:дн(?:ей|я)?|день|days?|d)$/.exec(text);
  if (m) {
    const interval = parseRussianNumberWord(m[1]);
    if (interval !== null && interval >= 1 && interval <= 3650) {
      return { frequency: "daily", interval, fromCompletion, raw: trimmed };
    }
  }

  // 13. Every N weeks / weekly / "раз в неделю" / "через неделю" (with fromCompletion or alone)
  if (/^(?:каждую неделю|еженедельно|раз в неделю|every week|weekly)$/.test(text)) {
    return { frequency: "weekly", interval: 1, fromCompletion, raw: trimmed };
  }
  m = /^(?:каждые|раз в|every|через)\s+(.+?)\s+(?:недел[ьию]?|weeks?|w)$/.exec(text);
  if (m) {
    const interval = parseRussianNumberWord(m[1]);
    if (interval !== null && interval >= 1 && interval <= 520) {
      return { frequency: "weekly", interval, fromCompletion, raw: trimmed };
    }
  }

  // 14. Weekly on specific weekdays: "каждый пн, ср, пт", "по вторникам и четвергам", "every mon, wed"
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

  // 15. Monthly simple / every N months ("каждый месяц", "раз в месяц", "каждые три месяца")
  if (/^(?:каждый месяц|ежемесячно|раз в месяц|every month|monthly)$/.test(text)) {
    return { frequency: "monthly", interval: 1, fromCompletion, raw: trimmed };
  }
  m = /^(?:каждые|раз в|every|через)\s+(.+?)\s+(?:месяц(?:ев|а)?|months?|mo)$/.exec(text);
  if (m) {
    const interval = parseRussianNumberWord(m[1]);
    if (interval !== null && interval >= 1 && interval <= 120) {
      return { frequency: "monthly", interval, fromCompletion, raw: trimmed };
    }
  }

  // Completion-based singular: "через месяц после выполнения", "через неделю после выполнения"
  if (fromCompletion && /^через\s+(?:1\s+)?месяц$/.test(text)) {
    return { frequency: "monthly", interval: 1, fromCompletion: true, raw: trimmed };
  }
  if (fromCompletion && /^через\s+(?:1\s+)?неделю$/.test(text)) {
    return { frequency: "weekly", interval: 1, fromCompletion: true, raw: trimmed };
  }
  if (fromCompletion && /^через\s+(?:1\s+)?день$/.test(text)) {
    return { frequency: "daily", interval: 1, fromCompletion: true, raw: trimmed };
  }

  // 16. Yearly simple / every N years
  if (/^(?:каждый год|ежегодно|раз в год|every year|yearly|annually)$/.test(text)) {
    return { frequency: "yearly", interval: 1, fromCompletion, raw: trimmed };
  }
  m = /^(?:каждые|раз в|every|через)\s+(.+?)\s+(?:год(?:а)?|лет|years?|y)$/.exec(text);
  if (m) {
    const interval = parseRussianNumberWord(m[1]);
    if (interval !== null && interval >= 1 && interval <= 50) {
      return { frequency: "yearly", interval, fromCompletion, raw: trimmed };
    }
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
          rule.nthWeekday.nth === -1 ? "последний" : `${rule.nthWeekday.nth}-й`;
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
  return new Date(year, month0, totalDays, 0, 0, 0, 0);
}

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
      const laterInSameWeek = sorted.find((wd) => wd > baseWd);
      if (laterInSameWeek !== undefined) {
        return formatDateISO(addDays(base, laterInSameWeek - baseWd));
      }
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
