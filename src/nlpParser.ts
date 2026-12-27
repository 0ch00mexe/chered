import { ParsedQuickInput, Priority, RecurrenceRule, ReminderSpec } from "./types";
import {
  addDays,
  addMonthsClamped,
  daysInMonth,
  formatDateISO,
  formatDueDateRu,
  formatTimeHM,
  getIsoWeekday,
  pad2,
  startOfDay,
} from "./dateUtils";
import {
  MONTH_MAP,
  computeInitialDueDate,
  formatRecurrenceRu,
  parseRecurrence,
  parseRussianNumberWord,
  parseWeekdayToken,
} from "./recurrence";
import { sanitizeUserText } from "./security";

/**
 * Natural Language Parser (Russian + English).
 *
 * Examples:
 * - "Оплатить аренду каждое третье число в 10 утра напомнить за час #финансы"
 * - "Позвонить врачу завтра в 19.30 напомнить за полчаса p1 #здоровье @Личное"
 * - "Поливать цветы через день после выполнения"
 * - "Спортзал каждый пн, ср, пт в 8 утра напомнить за 1 час"
 * - "Забрать посылку через пару дней вечером"
 * - "Подать отчёт раз в квартал @Работа"
 * - "Выключить духовку через полчаса напомнить мне"
 * - "Оплатить ЖКХ 15-го числа"
 */

// Reusable Russian number/ordinal token fragment for regexes (covers digits, "3-е", "третье", "двадцать пятого", "две", "пару", "последнее")
const RU_NUM_OR_ORD =
  "(?:(?:двадцать|тридцать)\\s+(?:перв[а-яё]*|втор[а-яё]*|трет[а-яё]*|четв[её]рт[а-яё]*|пят[а-яё]{1,3}|шест[а-яё]{1,3}|седьм[а-яё]*|восьм[а-яё]*|девят[а-яё]{1,3})|\\d{1,3}(?:-[а-яё]+|[а-яё]{1,3}|st|nd|rd|th)?|один|одна|одно|одну|одного|перв[а-яё]*|два|две|двух|пар[ауы]|втор[а-яё]*|три|тр[её]х|трет[а-яё]*|четыре|четыр[её]х|четв[её]рт[а-яё]*|пять|пяти|пят[а-яё]{1,3}|шесть|шести|шест[а-яё]{1,3}|семь|семи|седьм[а-яё]*|восемь|восьми|восьм[а-яё]*|девять|девяти|девят[а-яё]{1,3}|десять|десяти|десят[а-яё]{1,3}|одиннадцат[а-яё]*|двенадцат[а-яё]*|тринадцат[а-яё]*|четырнадцат[а-яё]*|пятнадцат[а-яё]*|шестнадцат[а-яё]*|семнадцат[а-яё]*|восемнадцат[а-яё]*|девятнадцат[а-яё]*|двадцат[а-яё]*|тридцат[а-яё]*|последн[а-яё]*|first|second|third|fourth|last)";

const WEEKDAY_PAT =
  "(?:понедельник[а-яё]*|вторник[а-яё]*|сред[а-яё]*|четверг[а-яё]*|пятниц[а-яё]*|суббот[а-яё]*|воскресень[а-яё]*|пн|вт|ср|чт|пт|сб|вс|mon(?:days?)?|tue(?:sdays?)?|wed(?:nesdays?)?|thu(?:rsdays?)?|fri(?:days?)?|sat(?:urdays?)?|sun(?:days?)?)";

const MONTH_PAT =
  "(?:янв[а-яё]*|фев[а-яё]*|мар[а-яё]*|апр[а-яё]*|ма[йя]|июн[а-яё]*|июл[а-яё]*|авг[а-яё]*|сен[а-яё]*|окт[а-яё]*|ноя[а-яё]*|дек[а-яё]*|jan[a-z]*|feb[a-z]*|mar[a-z]*|apr[a-z]*|may|jun[a-z]*|jul[a-z]*|aug[a-z]*|sep[a-z]*|oct[a-z]*|nov[a-z]*|dec[a-z]*)";

const COMP_SUFFIX =
  "(?:\\s+(?:после выполнения|после завершения|от выполнения|с момента выполнения|when done|after completion))?";

function stripMatch(text: string, match: RegExpExecArray): string {
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  return `${before} ${after}`.replace(/\s+/g, " ").trim();
}

export function formatReminderBadgeRu(spec: ReminderSpec): string {
  if (spec.type === "absolute") {
    return `${spec.date} ${spec.time}`;
  }
  const mins = Math.abs(spec.offsetMinutes);
  if (mins === 0) return "в момент срока";
  if (mins % 1440 === 0) {
    const d = mins / 1440;
    return `за ${d} дн`;
  }
  if (mins % 60 === 0) {
    const h = mins / 60;
    return `за ${h} ч`;
  }
  return `за ${mins} мин`;
}

export function parseQuickInput(rawInput: string, now: Date = new Date()): ParsedQuickInput {
  let text = sanitizeUserText(rawInput);

  let dueDate: string | null = null;
  let dueTime: string | null = null;
  let priority: Priority = 4;
  let projectHint: string | null = null;
  let recurrence: RecurrenceRule | null = null;
  const reminders: ReminderSpec[] = [];
  const tagsSet = new Set<string>();

  const today = startOfDay(now);

  // 1. Protect [[wikilinks]] and [text](url) while extracting #tags
  const protectedLinks: string[] = [];
  text = text.replace(/\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\)/g, (tok) => {
    const idx = protectedLinks.length;
    protectedLinks.push(tok);
    return `\uE000LK${idx}\uE001`;
  });

  text = text.replace(/(^|\s)#([\p{L}\p{N}_/-]+)/gu, (full, prefix: string, tag: string) => {
    const clean = tag.replace(/\/+$/, "").toLowerCase();
    if (clean) {
      tagsSet.add(clean);
      return prefix;
    }
    return full;
  });

  text = text.replace(/\uE000LK(\d+)\uE001/g, (_, i: string) => protectedLinks[Number(i)] ?? "");

  // 2. Project target: @Проект or @"Мой проект"
  const quotedProj = /(^|\s)@"([^"]{1,60})"/.exec(text);
  if (quotedProj) {
    projectHint = quotedProj[2].trim();
    text = stripMatch(text, quotedProj);
  } else {
    const simpleProj = /(^|\s)@([\p{L}\p{N}_/-]{1,60})(?=$|\s|[,.!?])/u.exec(text);
    if (simpleProj) {
      projectHint = simpleProj[2].trim();
      text = stripMatch(text, simpleProj);
    }
  }

  // 3. Priority
  const prioPatterns: Array<{ re: RegExp; val: Priority }> = [
    { re: /(?:^|\s)(?:p1|!1|!!!)(?=$|\s|[,.])/i, val: 1 },
    { re: /(?:^|\s)(?:p2|!2|!!)(?=$|\s|[,.])/i, val: 2 },
    { re: /(?:^|\s)(?:p3|!3)(?=$|\s|[,.])/i, val: 3 },
    { re: /(?:^|\s)(?:p4|!4)(?=$|\s|[,.])/i, val: 4 },
    { re: /(?:^|\s)(?:срочно|критично|высший приоритет)(?=$|\s|[,.!?])/iu, val: 1 },
    { re: /(?:^|\s)(?:высокий приоритет)(?=$|\s|[,.!?])/iu, val: 2 },
    { re: /(?:^|\s)(?:средний приоритет)(?=$|\s|[,.!?])/iu, val: 3 },
    { re: /(?:^|\s)(?:низкий приоритет)(?=$|\s|[,.!?])/iu, val: 4 },
  ];
  for (const p of prioPatterns) {
    const m = p.re.exec(text);
    if (m) {
      priority = p.val;
      text = stripMatch(text, m);
      break;
    }
  }

  // 4. Smart Reminders
  // 4a. Special word-based relative reminders: "напомнить за полчаса", "напомнить за час", "напомнить за день", "напомнить за неделю", "напомнить за пару часов"
  const wordRelRemRe = new RegExp(
    `(?:^|\\s)(?:напомнить|напомни|напоминание|remind(?:\\s+me)?)\\s+(?:за\\s+)?(полчаса|полтора часа|час|день|сутки|неделю|${RU_NUM_OR_ORD}\\s*(?:мин(?:ут[уы]?)?|m|min(?:s|utes?)?|ч(?:ас(?:а|ов)?)?|h|hr|hours?|д(?:н(?:ей|я)?|ень)?|d|days?|недел[ьию]?|w|weeks?))(?:\\s+(?:до|before))?(?=$|\\s|[,.!?])`,
    "iu"
  );
  let remMatch: RegExpExecArray | null;
  while ((remMatch = wordRelRemRe.exec(text)) !== null) {
    const expr = remMatch[1].toLowerCase().trim();
    let offsetMin: number | null = null;
    if (expr === "полчаса") offsetMin = -30;
    else if (expr === "полтора часа") offsetMin = -90;
    else if (expr === "час") offsetMin = -60;
    else if (expr === "день" || expr === "сутки") offsetMin = -1440;
    else if (expr === "неделю") offsetMin = -10080;
    else {
      const sub = new RegExp(
        `^(${RU_NUM_OR_ORD})\\s*(мин(?:ут[уы]?)?|m|min(?:s|utes?)?|ч(?:ас(?:а|ов)?)?|h|hr|hours?|д(?:н(?:ей|я)?|ень)?|d|days?|недел[ьию]?|w|weeks?)$`,
        "iu"
      ).exec(expr);
      if (sub) {
        const amt = parseRussianNumberWord(sub[1]);
        if (amt !== null && amt >= 0) {
          const u = sub[2].toLowerCase();
          let mult = 1;
          if (/^(ч|h)/.test(u)) mult = 60;
          else if (/^(д|d)/.test(u)) mult = 1440;
          else if (/^(н|w)/.test(u)) mult = 10080;
          offsetMin = -Math.min(43200, amt * mult);
        }
      }
    }
    if (offsetMin !== null) {
      reminders.push({ type: "relative", offsetMinutes: offsetMin });
      text = stripMatch(text, remMatch);
    } else {
      break;
    }
  }

  // 4b. Absolute reminder with relative day + time: "напомнить завтра в 9:00", "напомнить завтра в 9.30"
  const absRelDayRemRe =
    /(?:^|\s)(?:напомнить|напомни|remind(?:\s+me)?)\s+(сегодня|завтра|послезавтра|today|tomorrow)\s+(?:в|at)\s+(\d{1,2})(?:[:.](\d{2}))?(?=$|\s|[,.!?])/iu;
  const absRelDayMatch = absRelDayRemRe.exec(text);
  if (absRelDayMatch) {
    const dayWord = absRelDayMatch[1].toLowerCase();
    const h = Number(absRelDayMatch[2]);
    const min = absRelDayMatch[3] ? Number(absRelDayMatch[3]) : 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      let delta = 0;
      if (dayWord === "завтра" || dayWord === "tomorrow") delta = 1;
      else if (dayWord === "послезавтра") delta = 2;
      reminders.push({
        type: "absolute",
        date: formatDateISO(addDays(today, delta)),
        time: `${pad2(h)}:${pad2(min)}`,
      });
      text = stripMatch(text, absRelDayMatch);
    }
  }

  // 4c. Reminder at time only: "напомнить в 10:00", "напомнить в 10.30", "напомнить утром", "напомнить вечером"
  let pendingReminderTimeOnly: string | null = null;
  const absTimeRemRe =
    /(?:^|\s)(?:напомнить|напомни|remind(?:\s+me)?)\s+(?:(?:в|at)\s+(\d{1,2})[:.](\d{2})|(утром|дн[её]м|вечером))(?=$|\s|[,.!?])/iu;
  const absTimeMatch = absTimeRemRe.exec(text);
  if (absTimeMatch) {
    if (absTimeMatch[1] && absTimeMatch[2]) {
      const h = Number(absTimeMatch[1]);
      const min = Number(absTimeMatch[2]);
      if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
        pendingReminderTimeOnly = `${pad2(h)}:${pad2(min)}`;
        text = stripMatch(text, absTimeMatch);
      }
    } else if (absTimeMatch[3]) {
      const w = absTimeMatch[3].toLowerCase();
      pendingReminderTimeOnly = w === "утром" ? "09:00" : w === "вечером" ? "19:00" : "13:00";
      text = stripMatch(text, absTimeMatch);
    }
  }

  // 4d. Standalone "напомнить (мне)" / "напомни (мне)" / "remind me"
  let hasStandaloneRemindKeyword = false;
  const standaloneRemRe =
    /(?:^|\s)(?:напомнить(?:\s+мне)?|напомни(?:\s+мне)?|remind(?:\s+me)?)(?=$|\s|[,.!?])/iu;
  const standaloneRemMatch = standaloneRemRe.exec(text);
  if (standaloneRemMatch && reminders.length === 0 && !pendingReminderTimeOnly) {
    const candidateWithout = stripMatch(text, standaloneRemMatch);
    hasStandaloneRemindKeyword = true;
    if (candidateWithout.length > 0) {
      text = candidateWithout;
    }
  }

  // 5. Recurrence phrases (longest & most specific first!)
  const recurrenceRegexes: RegExp[] = [
    // Completion-based: "через 3 дня после выполнения", "через день после выполнения", "каждые две недели после выполнения"
    new RegExp(
      `(?:^|\\s)((?:через|каждые|каждый|каждую|раз в)\\s+(?:${RU_NUM_OR_ORD}\\s+)?(?:дн(?:ей|я)?|день|недел[ьию]?|месяц(?:ев|а)?|год(?:а)?|лет)\\s+(?:после выполнения|после завершения|от выполнения|с момента выполнения))(?=$|\\s|[,.!?])`,
      "iu"
    ),
    /(?:^|\s)(every\s+(?:\d+\s+)?(?:days?|weeks?|months?|years?)\s+(?:when done|after completion))(?=$|\s|[,.!?])/i,

    // Monthly on Nth day WITHOUT requiring the word "месяц":
    // "каждое третье число", "каждое 3-е число месяца", "каждого 15 числа", "по 3-м числам", "третьего числа каждого месяца"
    new RegExp(
      `(?:^|\\s)((?:кажд(?:ое|ого|ый|ую)|по)\\s+${RU_NUM_OR_ORD}\\s+числ(?:о|а|ам)(?:\\s+(?:каждого\\s+)?месяца)?${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),
    new RegExp(
      `(?:^|\\s)(${RU_NUM_OR_ORD}\\s+числ(?:а|о)\\s+(?:каждого|каждый)\\s+месяц(?:а)?${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Last / First day of month
    new RegExp(
      `(?:^|\\s)((?:каждый последний день месяца|в последний день(?: каждого)? месяца|последний день месяца|последнего числа каждого месяца|каждый первый день месяца|в первый день(?: каждого)? месяца|every last day(?: of(?: the)? month)?)${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Nth weekday of month: "каждый 2-й вторник месяца", "каждую последнюю пятницу"
    new RegExp(
      `(?:^|\\s)((?:кажд(?:ый|ую|ое|ые)|в|every)\\s+(?:[1-4](?:-[йюе]|st|nd|rd|th)?|перв[а-яё]*|втор[а-яё]*|трет[а-яё]*|четв[её]рт[а-яё]*|последн[а-яё]*|first|second|third|fourth|last)\\s+${WEEKDAY_PAT}(?:\\s+(?:месяца|каждого месяца|of(?:\\s+the)?\\s+month))?${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Monthly on specific day with month word: "каждый месяц 25 числа", "раз в месяц 3 числа", "каждые 2 месяца 10 числа"
    new RegExp(
      `(?:^|\\s)((?:каждый месяц|ежемесячно|раз в месяц|(?:каждые|раз в)\\s+${RU_NUM_OR_ORD}\\s+месяц(?:а|ев)?|every(?:\\s+\\d+)?\\s+months?(?:\\s+on(?:\\s+the)?)?)\\s+${RU_NUM_OR_ORD}(?:\\s+числ[ао])?${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Yearly on specific date: "каждый год 15 марта", "ежегодно 1 января", "каждое 1 сентября", "раз в год 8 марта"
    new RegExp(
      `(?:^|\\s)((?:каждый год|ежегодно|раз в год|кажд(?:ое|ого)|every year(?:\\s+on)?)\\s+${RU_NUM_OR_ORD}\\s+${MONTH_PAT}${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Weekly with interval + weekdays: "каждые 2 недели по пн и чт", "через неделю по средам"
    new RegExp(
      `(?:^|\\s)((?:(?:каждые|раз в|every)\\s+${RU_NUM_OR_ORD}\\s+(?:недел[ьию]?|weeks?)|через неделю)\\s+(?:по|в|во|on)\\s+(?:${WEEKDAY_PAT}(?:[\\s,]+(?:и\\s+|and\\s+)?)*)+${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // "через день" (every 2 days) & "через <weekday>" (every 2 weeks on weekday)
    new RegExp(`(?:^|\\s)(через день${COMP_SUFFIX})(?=$|\\s|[,.!?])`, "iu"),
    new RegExp(`(?:^|\\s)(через\\s+${WEEKDAY_PAT}${COMP_SUFFIX})(?=$|\\s|[,.!?])`, "iu"),

    // Quarterly / semi-annual
    new RegExp(
      `(?:^|\\s)((?:каждый квартал|раз в квартал|ежеквартально|каждые полгода|раз в полгода|every quarter|quarterly)${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Weekdays / weekends
    new RegExp(
      `(?:^|\\s)((?:каждый будний(?: день)?|каждый рабочий день|по будням|в будни|по рабочим дням|в рабочие дни|по выходным|в выходные|каждые выходные|every weekday|weekdays|every weekend|weekends)${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Specific weekdays list: "каждый пн, ср, пт", "по вторникам и четвергам", "every mon, wed, fri"
    new RegExp(
      `(?:^|\\s)((?:кажд(?:ый|ую|ое|ые)|по|every(?:\\s+week\\s+on)?)\\s+(?:${WEEKDAY_PAT}(?:(?:,\\s*|\\s+и\\s+|\\s+and\\s+|\\s+)(?=${WEEKDAY_PAT}))*)+${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Generic intervals with digit or Russian number word: "каждые два дня", "раз в 3 недели", "каждые 3 месяца"
    new RegExp(
      `(?:^|\\s)((?:каждые|каждый|каждую|раз в|every)\\s+${RU_NUM_OR_ORD}\\s+(?:дн(?:ей|я)?|день|недел[ьию]?|месяц(?:ев|а)?|год(?:а)?|лет|days?|weeks?|months?|years?)${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),

    // Simple frequency keywords: "каждый день", "раз в неделю", "ежемесячно", "every week"
    new RegExp(
      `(?:^|\\s)((?:каждый день|ежедневно|раз в день|каждую неделю|еженедельно|раз в неделю|каждый месяц|ежемесячно|раз в месяц|каждый год|ежегодно|раз в год|every day|daily|every week|weekly|every month|monthly|every year|yearly)${COMP_SUFFIX})(?=$|\\s|[,.!?])`,
      "iu"
    ),
  ];

  for (const re of recurrenceRegexes) {
    const m = re.exec(text);
    if (m) {
      const parsed = parseRecurrence(m[1]);
      if (parsed) {
        recurrence = parsed;
        text = stripMatch(text, m);
        break;
      }
    }
  }

  // 6. Relative hours/minutes ("через полчаса", "через полтора часа", "через час", "через 2 часа", "через пять минут", "in 2 hours")
  const relTimeSpecialRe =
    /(?:^|\s)(?:через)\s+(полчаса|полтора часа|час)(?=$|\s|[,.!?])/iu;
  const relSpecialMatch = relTimeSpecialRe.exec(text);
  if (relSpecialMatch) {
    const w = relSpecialMatch[1].toLowerCase();
    const mins = w === "полчаса" ? 30 : w === "полтора часа" ? 90 : 60;
    const target = new Date(now.getTime() + mins * 60000);
    dueDate = formatDateISO(target);
    dueTime = formatTimeHM(target);
    text = stripMatch(text, relSpecialMatch);
  }

  if (!dueDate) {
    const relTimeRe = new RegExp(
      `(?:^|\\s)(?:через|in)\\s+(${RU_NUM_OR_ORD})\\s*(мин(?:ут[уы]?)?|m|min(?:s|utes?)?|ч(?:ас(?:а|ов)?)?|h|hr|hours?)(?=$|\\s|[,.!?])`,
      "iu"
    );
    const relTimeMatch = relTimeRe.exec(text);
    if (relTimeMatch) {
      const amount = parseRussianNumberWord(relTimeMatch[1]);
      if (amount !== null && amount >= 1 && amount <= 1000) {
        const unit = relTimeMatch[2].toLowerCase();
        const deltaMs = /^(ч|h)/.test(unit) ? amount * 3600000 : amount * 60000;
        const target = new Date(now.getTime() + deltaMs);
        dueDate = formatDateISO(target);
        dueTime = formatTimeHM(target);
        text = stripMatch(text, relTimeMatch);
      }
    }
  }

  // 7. Explicit time
  // 7a. "в 19:30", "в 19.30", "к 9:00", "at 14:00"
  if (!dueTime) {
    const explicitTimeRe = /(?:^|\s)(?:в|к|at)\s+(\d{1,2})[:.](\d{2})(?=$|\s|[,.!?])/iu;
    const tm = explicitTimeRe.exec(text);
    if (tm) {
      const h = Number(tm[1]);
      const min = Number(tm[2]);
      if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
        dueTime = `${pad2(h)}:${pad2(min)}`;
        text = stripMatch(text, tm);
      }
    }
  }

  // 7b. Russian natural 12h clock: "в 9 утра", "в 3 дня", "в 7 вечера", "в 11 ночи", "в 10 часов утра"
  if (!dueTime) {
    const naturalHourRe =
      /(?:^|\s)(?:в|к)\s+(\d{1,2})(?:\s*(?:ч(?:асов|аса)?))?\s+(утра|дня|вечера|ночи)(?=$|\s|[,.!?])/iu;
    const nm = naturalHourRe.exec(text);
    if (nm) {
      let h = Number(nm[1]);
      const period = nm[2].toLowerCase();
      if (h >= 1 && h <= 12) {
        if (period === "утра") {
          if (h === 12) h = 0;
        } else if (period === "дня" || period === "вечера") {
          if (h < 12) h += 12;
        } else if (period === "ночи") {
          if (h === 12) h = 0;
          else if (h >= 9 && h <= 11) h += 12;
        }
        dueTime = `${pad2(h)}:00`;
        text = stripMatch(text, nm);
      }
    }
  }

  // 7c. "в 19 часов", "к 15 часам"
  if (!dueTime) {
    const hourOnlyRe = /(?:^|\s)(?:в|к)\s+(\d{1,2})\s*(?:ч(?:асов|аса|асам)?)(?=$|\s|[,.!?])/iu;
    const tm = hourOnlyRe.exec(text);
    if (tm) {
      const h = Number(tm[1]);
      if (h >= 0 && h <= 23) {
        dueTime = `${pad2(h)}:00`;
        text = stripMatch(text, tm);
      }
    }
  }

  // 7d. Part of day: "утром", "днём", "вечером", "ночью", "в обед", "в полдень", "в полночь"
  if (!dueTime) {
    const partOfDayRe =
      /(?:^|\s)(в обед|в полдень|в полночь|утром|дн[её]м|вечером|ночью|morning|afternoon|evening)(?=$|\s|[,.!?])/iu;
    const pm = partOfDayRe.exec(text);
    if (pm) {
      const w = pm[1].toLowerCase();
      if (w === "утром" || w === "morning") dueTime = "09:00";
      else if (w === "в полдень") dueTime = "12:00";
      else if (w === "днём" || w === "днем" || w === "в обед" || w === "afternoon") dueTime = "13:00";
      else if (w === "вечером" || w === "evening") dueTime = "19:00";
      else if (w === "ночью") dueTime = "22:00";
      else if (w === "в полночь") dueTime = "00:00";
      text = stripMatch(text, pm);
    }
  }

  // 8. Dates
  if (!dueDate) {
    // 8a. ISO date: 2026-12-30
    const isoRe = /(?:^|\s)(\d{4}-\d{2}-\d{2})(?=$|\s|[,.!?])/;
    const mIso = isoRe.exec(text);
    if (mIso) {
      dueDate = mIso[1];
      text = stripMatch(text, mIso);
    }
  }

  if (!dueDate) {
    // 8b. DD.MM.YYYY or DD.MM
    const dmyRe = /(?:^|\s)(?:на\s+)?(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?=$|\s|[,.!?])/iu;
    const mDmy = dmyRe.exec(text);
    if (mDmy) {
      const day = Number(mDmy[1]);
      const month = Number(mDmy[2]);
      let year = mDmy[3] ? Number(mDmy[3]) : today.getFullYear();
      if (year < 100) year += 2000;
      if (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month - 1)) {
        let candidate = new Date(year, month - 1, day, 0, 0, 0, 0);
        if (!mDmy[3] && candidate.getTime() < today.getTime()) {
          candidate = new Date(year + 1, month - 1, day, 0, 0, 0, 0);
        }
        dueDate = formatDateISO(candidate);
        text = stripMatch(text, mDmy);
      }
    }
  }

  if (!dueDate) {
    // 8c. Day + Russian/English month name: "25 мая", "третьего мая", "3 янв 2027"
    const dayMonthRe = new RegExp(
      `(?:^|\\s)(?:на\\s+)?(${RU_NUM_OR_ORD})\\s+(${MONTH_PAT})(?:\\s+(\\d{4}))?(?=$|\\s|[,.!?])`,
      "iu"
    );
    const mDm = dayMonthRe.exec(text);
    if (mDm) {
      const day = parseRussianNumberWord(mDm[1]);
      const month = MONTH_MAP[mDm[2].toLowerCase()];
      const explicitYear = mDm[3] ? Number(mDm[3]) : null;
      const year = explicitYear ?? today.getFullYear();
      if (month && day !== null && day >= 1 && day <= daysInMonth(year, month - 1)) {
        let candidate = new Date(year, month - 1, day, 0, 0, 0, 0);
        if (!explicitYear && candidate.getTime() < today.getTime()) {
          candidate = new Date(year + 1, month - 1, day, 0, 0, 0, 0);
        }
        dueDate = formatDateISO(candidate);
        text = stripMatch(text, mDm);
      }
    }
  }

  if (!dueDate) {
    // 8d. Standalone day of month: "3 числа", "15-го числа", "третьего числа", "двадцать пятого числа"
    const domRe = new RegExp(
      `(?:^|\\s)(?:на\\s+)?(${RU_NUM_OR_ORD})\\s+числ[ао](?=$|\\s|[,.!?])`,
      "iu"
    );
    const mDom = domRe.exec(text);
    if (mDom) {
      const day = parseRussianNumberWord(mDom[1]);
      if (day === -1 || (day !== null && day >= 1 && day <= 31)) {
        const maxThis = daysInMonth(today.getFullYear(), today.getMonth());
        const targetDay = day === -1 ? maxThis : Math.min(day, maxThis);
        let candidate = new Date(today.getFullYear(), today.getMonth(), targetDay, 0, 0, 0, 0);
        if (candidate.getTime() < today.getTime()) {
          candidate = addMonthsClamped(today, 1, day);
        }
        dueDate = formatDateISO(candidate);
        text = stripMatch(text, mDom);
      }
    }
  }

  if (!dueDate) {
    // 8e. Special relative spans: "через полмесяца", "через полгода"
    const halfRe = /(?:^|\s)через\s+(полмесяца|полгода)(?=$|\s|[,.!?])/iu;
    const mHalf = halfRe.exec(text);
    if (mHalf) {
      const w = mHalf[1].toLowerCase();
      dueDate =
        w === "полмесяца"
          ? formatDateISO(addDays(today, 15))
          : formatDateISO(addMonthsClamped(today, 6));
      text = stripMatch(text, mHalf);
    }
  }

  if (!dueDate) {
    // 8f. Relative days/weeks/months with digits OR words: "через пару дней", "через две недели", "через месяц", "in 3 days"
    const relDateRe = new RegExp(
      `(?:^|\\s)(?:через|in)\\s+(?:(${RU_NUM_OR_ORD})\\s+)?(дн(?:ей|я)?|день|недел[ьию]?|месяц(?:ев|а)?|год(?:а)?|лет|days?|weeks?|months?|years?)(?=$|\\s|[,.!?])`,
      "iu"
    );
    const mRel = relDateRe.exec(text);
    if (mRel) {
      const n = mRel[1] ? parseRussianNumberWord(mRel[1]) : 1;
      if (n !== null && n >= 1 && n <= 3650) {
        const u = mRel[2].toLowerCase();
        if (/^(д|day)/.test(u)) {
          dueDate = formatDateISO(addDays(today, n));
        } else if (/^(н|week)/.test(u)) {
          dueDate = formatDateISO(addDays(today, n * 7));
        } else if (/^(м|month)/.test(u)) {
          dueDate = formatDateISO(addMonthsClamped(today, n));
        } else {
          dueDate = formatDateISO(addMonthsClamped(today, n * 12));
        }
        text = stripMatch(text, mRel);
      }
    }
  }

  if (!dueDate) {
    // 8g. Month landmarks & weekend: "в конце месяца", "в середине месяца", "в начале месяца", "на выходных", "в конце недели"
    const landmarkRe =
      /(?:^|\s)(в конце месяца|конец месяца|end of month|в середине месяца|в начале месяца|на выходных|в эти выходные|в конце недели|this weekend)(?=$|\s|[,.!?])/iu;
    const mLm = landmarkRe.exec(text);
    if (mLm) {
      const w = mLm[1].toLowerCase();
      if (w.includes("конце месяца") || w.includes("конец месяца") || w === "end of month") {
        const lastDay = daysInMonth(today.getFullYear(), today.getMonth());
        dueDate = formatDateISO(new Date(today.getFullYear(), today.getMonth(), lastDay));
      } else if (w.includes("середине месяца")) {
        let cand = new Date(today.getFullYear(), today.getMonth(), 15);
        if (cand.getTime() < today.getTime()) cand = addMonthsClamped(today, 1, 15);
        dueDate = formatDateISO(cand);
      } else if (w.includes("начале месяца")) {
        dueDate = formatDateISO(addMonthsClamped(today, 1, 1));
      } else {
        // Upcoming Saturday
        const wd = getIsoWeekday(today);
        const delta = wd <= 6 ? 6 - wd : 6;
        dueDate = formatDateISO(addDays(today, delta));
      }
      text = stripMatch(text, mLm);
    }
  }

  if (!dueDate) {
    // 8h. Named relative days
    const namedDayRe =
      /(?:^|\s)(послепослезавтра|послезавтра|сегодня|завтра|вчера|today|tomorrow|yesterday|на следующей неделе|next week)(?=$|\s|[,.!?])/iu;
    const mNamed = namedDayRe.exec(text);
    if (mNamed) {
      const w = mNamed[1].toLowerCase();
      if (w === "сегодня" || w === "today") dueDate = formatDateISO(today);
      else if (w === "завтра" || w === "tomorrow") dueDate = formatDateISO(addDays(today, 1));
      else if (w === "послезавтра") dueDate = formatDateISO(addDays(today, 2));
      else if (w === "послепослезавтра") dueDate = formatDateISO(addDays(today, 3));
      else if (w === "вчера" || w === "yesterday") dueDate = formatDateISO(addDays(today, -1));
      else {
        const wd = getIsoWeekday(today);
        dueDate = formatDateISO(addDays(today, 8 - wd));
      }
      text = stripMatch(text, mNamed);
    }
  }

  if (!dueDate) {
    // 8i. Weekday: "в пятницу", "во вторник", "в этот понедельник", "в ближайший четверг", "в следующую пятницу"
    const wdRe = new RegExp(
      `(?:^|\\s)(?:(?:в|во|на)\\s+)?((?:след(?:\\.|ующий|ующую|ующее)?|next|этот|эту|ближайш(?:ий|ую|ее))\\s+)?(понедельник|вторник|среду|среда|четверг|пятницу|пятница|субботу|суббота|воскресенье|пн|вт|ср|чт|пт|сб|вс|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)(?=$|\\s|[,.!?])`,
      "iu"
    );
    const mWd = wdRe.exec(text);
    if (mWd) {
      const mod = (mWd[1] ?? "").toLowerCase();
      const isNext = mod.startsWith("след") || mod.startsWith("next");
      const targetWd = parseWeekdayToken(mWd[2]);
      if (targetWd !== null) {
        const currentWd = getIsoWeekday(today);
        let delta = targetWd - currentWd;
        if (delta <= 0) delta += 7;
        if (isNext && delta < 7) {
          const daysUntilNextMonday = 8 - currentWd;
          if (delta < daysUntilNextMonday) {
            delta += 7;
          }
        }
        dueDate = formatDateISO(addDays(today, delta));
        text = stripMatch(text, mWd);
      }
    }
  }

  // If recurrence is present without explicit date, infer nearest matching date
  if (recurrence && !dueDate) {
    dueDate = computeInitialDueDate(recurrence, now);
  }

  // If time was provided without a date, assume today (or tomorrow if already passed)
  if (dueTime && !dueDate) {
    const [h, m] = dueTime.split(":").map(Number);
    const todayAt = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m, 0, 0);
    dueDate = formatDateISO(todayAt.getTime() < now.getTime() ? addDays(today, 1) : today);
  }

  // Resolve time-only reminder
  if (pendingReminderTimeOnly) {
    reminders.push({
      type: "absolute",
      date: dueDate ?? formatDateISO(today),
      time: pendingReminderTimeOnly,
    });
  } else if (hasStandaloneRemindKeyword && (dueDate || dueTime)) {
    reminders.push({
      type: "relative",
      offsetMinutes: 0,
    });
  }

  let title = text.replace(/\s+/g, " ").replace(/^[,;:\-–—]+|[,;:\-–—]+$/g, "").trim();
  if (!title && (dueDate || dueTime || recurrence || reminders.length > 0)) {
    title = hasStandaloneRemindKeyword ? "Напомнить" : "Задача";
  }

  const badges: ParsedQuickInput["badges"] = [];
  if (dueDate) {
    const formatted = formatDueDateRu(dueDate, dueTime, now);
    badges.push({ kind: "date", label: formatted.text });
  }
  if (recurrence) {
    badges.push({ kind: "recurrence", label: formatRecurrenceRu(recurrence) });
  }
  for (const r of reminders) {
    badges.push({ kind: "reminder", label: formatReminderBadgeRu(r) });
  }
  if (priority < 4) {
    badges.push({ kind: "priority", label: `P${priority}` });
  }
  if (projectHint) {
    badges.push({ kind: "project", label: projectHint });
  }
  for (const tag of tagsSet) {
    badges.push({ kind: "tag", label: `#${tag}` });
  }

  return {
    title,
    dueDate,
    dueTime,
    priority,
    tags: Array.from(tagsSet),
    projectHint,
    recurrence,
    reminders,
    badges,
  };
}
