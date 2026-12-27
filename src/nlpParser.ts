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
  parseWeekdayToken,
} from "./recurrence";
import { sanitizeUserText } from "./security";

/**
 * Todoist-style Russian (+ English fallback) Natural Language Parser.
 *
 * Examples:
 * - "Позвонить врачу завтра в 15:30 напомнить за 30 мин p1 #здоровье @Личное"
 * - "Оплатить интернет каждый месяц 25 числа в 10:00 #финансы"
 * - "Поливать цветы каждые 3 дня после выполнения"
 * - "Спортзал каждый пн, ср, пт в 8:00 напомнить за 1 час"
 * - "Отчёт в следующую пятницу вечером !! @Работа"
 * - "Купить кофе через 2 часа"
 */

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

  // 1. Tags: #тег or #work/urgent (not preceded by word char)
  text = text.replace(/(^|\s)#([\p{L}\p{N}_/-]+)/gu, (full, prefix: string, tag: string) => {
    const clean = tag.replace(/\/+$/, "").toLowerCase();
    if (clean) {
      tagsSet.add(clean);
      return prefix;
    }
    return full;
  });

  // 2. Project target: @Проект or @"Мой проект" (not part of email!)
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

  // 3. Priority: p1..p4, !1..!4, !!!/!!/!, or explicit Russian priority words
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

  // 4. Smart Reminders (extract BEFORE general dates/times so "напомнить завтра в 10:00" isn't eaten as due date)
  // 4a. Relative reminders: "напомнить за 15 мин", "напомни за 2 часа", "напомнить за 1 день", "remind 15m before"
  const relRemRe =
    /(?:^|\s)(?:напомнить|напомни|напоминание|remind(?:\s+me)?)\s+(?:за\s+)?(\d+)\s*(мин(?:ут[уы]?)?|m|min(?:s|utes?)?|ч(?:ас(?:а|ов)?)?|h|hr|hours?|д(?:н(?:ей|я)?|ень)?|d|days?)(?:\s+(?:до|before))?(?=$|\s|[,.!?])/iu;
  let remMatch: RegExpExecArray | null;
  while ((remMatch = relRemRe.exec(text)) !== null) {
    const amount = Math.max(0, Math.min(43200, Number(remMatch[1])));
    const unit = remMatch[2].toLowerCase();
    let mult = 1;
    if (/^(ч|h)/.test(unit)) mult = 60;
    else if (/^(д|d)/.test(unit)) mult = 1440;
    reminders.push({ type: "relative", offsetMinutes: -(amount * mult) });
    text = stripMatch(text, remMatch);
  }

  // 4b. Absolute reminder with relative day + time: "напомнить завтра в 9:00", "напомнить сегодня в 18:30"
  const absRelDayRemRe =
    /(?:^|\s)(?:напомнить|напомни|remind(?:\s+me)?)\s+(сегодня|завтра|послезавтра|today|tomorrow)\s+(?:в|at)\s+(\d{1,2})(?::(\d{2}))?(?=$|\s|[,.!?])/iu;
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

  // 4c. Reminder at time only: "напомнить в 10:00" (uses due date if present, else today)
  const absTimeRemRe =
    /(?:^|\s)(?:напомнить|напомни|remind(?:\s+me)?)\s+(?:в|at)\s+(\d{1,2}):(\d{2})(?=$|\s|[,.!?])/iu;
  let pendingReminderTimeOnly: string | null = null;
  const absTimeMatch = absTimeRemRe.exec(text);
  if (absTimeMatch) {
    const h = Number(absTimeMatch[1]);
    const min = Number(absTimeMatch[2]);
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      pendingReminderTimeOnly = `${pad2(h)}:${pad2(min)}`;
      text = stripMatch(text, absTimeMatch);
    }
  }

  // 4d. Standalone "напомнить (мне)" / "напомни (мне)" / "remind me" -> explicit reminder at due time
  let hasStandaloneRemindKeyword = false;
  const standaloneRemRe =
    /(?:^|\s)(?:напомнить(?:\s+мне)?|напомни(?:\s+мне)?|remind(?:\s+me)?)(?=$|\s|[,.!?])/iu;
  const standaloneRemMatch = standaloneRemRe.exec(text);
  if (standaloneRemMatch && reminders.length === 0 && !pendingReminderTimeOnly) {
    const candidateWithout = stripMatch(text, standaloneRemMatch);
    hasStandaloneRemindKeyword = true;
    // Strip the keyword only if other meaningful text remains
    if (candidateWithout.length > 0) {
      text = candidateWithout;
    }
  }

  // 5. Recurrence phrases (longest/most specific first!)
  const recurrenceRegexes: RegExp[] = [
    // Completion-based: "через 3 дня после выполнения", "каждые 2 недели после выполнения"
    /(?:^|\s)((?:через|каждые|каждый|каждую|раз в)\s+(?:\d+\s+)?(?:дн(?:ей|я)?|день|недел[ьию]?|месяц(?:ев|а)?|год(?:а)?|лет)\s+(?:после выполнения|от выполнения))(?=$|\s|[,.!?])/iu,
    /(?:^|\s)(every\s+(?:\d+\s+)?(?:days?|weeks?|months?|years?)\s+(?:when done|after completion))(?=$|\s|[,.!?])/i,

    // Nth weekday of month: "каждый 2-й вторник месяца", "каждую последнюю пятницу месяца"
    /(?:^|\s)((?:кажд(?:ый|ую|ое|ые)|every)\s+(?:[1-4](?:-[йюе]|st|nd|rd|th)?|перв[а-яё]*|втор[а-яё]*|трет[а-яё]*|четв[её]рт[а-яё]*|последн[а-яё]*|first|second|third|fourth|last)\s+(?:понедельник[а-яё]*|вторник[а-яё]*|сред[а-яё]*|четверг[а-яё]*|пятниц[а-яё]*|суббот[а-яё]*|воскресень[а-яё]*|пн|вт|ср|чт|пт|сб|вс|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?:\s+(?:месяца|каждого месяца|of(?:\s+the)?\s+month))?(?:\s+(?:после выполнения|от выполнения|when done))?)(?=$|\s|[,.!?])/iu,

    // Last day of month
    /(?:^|\s)((?:каждый последний день месяца|в последний день месяца|every last day(?: of(?: the)? month)?)(?:\s+(?:после выполнения|when done))?)(?=$|\s|[,.!?])/iu,

    // Monthly on specific day: "каждый месяц 25 числа", "25 числа каждого месяца", "каждые 2 месяца 10 числа"
    /(?:^|\s)((?:каждый месяц|ежемесячно|каждые\s+\d+\s+месяц(?:а|ев)?|every(?:\s+\d+)?\s+months?(?:\s+on(?:\s+the)?)?)\s+\d{1,2}(?:-[а-яё]*|st|nd|rd|th)?(?:\s+числа)?(?:\s+(?:после выполнения|when done))?)(?=$|\s|[,.!?])/iu,
    /(?:^|\s)(\d{1,2}\s+числа\s+каждого\s+месяца)(?=$|\s|[,.!?])/iu,

    // Weekly with interval + weekdays: "каждые 2 недели по пн и чт"
    /(?:^|\s)((?:каждые|раз в|every)\s+\d+\s+(?:недел[ьию]?|weeks?)\s+(?:по|в|во|on)\s+(?:(?:пн|вт|ср|чт|пт|сб|вс|понедельник[а-яё]*|вторник[а-яё]*|сред[а-яё]*|четверг[а-яё]*|пятниц[а-яё]*|суббот[а-яё]*|воскресень[а-яё]*|mon(?:days?)?|tue(?:sdays?)?|wed(?:nesdays?)?|thu(?:rsdays?)?|fri(?:days?)?|sat(?:urdays?)?|sun(?:days?)?)(?:[\s,]+(?:и\s+|and\s+)?)*)+(?:\s+(?:после выполнения|when done))?)(?=$|\s|[,.!?])/iu,

    // Yearly on specific date: "каждый год 15 марта"
    /(?:^|\s)((?:каждый год|ежегодно|every year(?:\s+on)?)\s+\d{1,2}\s+(?:янв[а-яё]*|фев[а-яё]*|мар[а-яё]*|апр[а-яё]*|ма[йя]|июн[а-яё]*|июл[а-яё]*|авг[а-яё]*|сен[а-яё]*|окт[а-яё]*|ноя[а-яё]*|дек[а-яё]*|jan[a-z]*|feb[a-z]*|mar[a-z]*|apr[a-z]*|may|jun[a-z]*|jul[a-z]*|aug[a-z]*|sep[a-z]*|oct[a-z]*|nov[a-z]*|dec[a-z]*))(?=$|\s|[,.!?])/iu,

    // Weekdays / weekends
    /(?:^|\s)((?:каждый будний день|каждый рабочий день|по будням|по рабочим дням|по выходным|каждые выходные|every weekday|weekdays|every weekend|weekends)(?:\s+(?:после выполнения|when done))?)(?=$|\s|[,.!?])/iu,

    // Specific weekdays list: "каждый пн, ср, пт", "по вторникам и четвергам", "every mon, wed, fri"
    /(?:^|\s)((?:кажд(?:ый|ую|ое|ые)|по|every(?:\s+week\s+on)?)\s+(?:(?:пн|вт|ср|чт|пт|сб|вс|понедельник[а-яё]*|вторник[а-яё]*|сред[а-яё]*|четверг[а-яё]*|пятниц[а-яё]*|суббот[а-яё]*|воскресень[а-яё]*|mon(?:days?)?|tue(?:sdays?)?|wed(?:nesdays?)?|thu(?:rsdays?)?|fri(?:days?)?|sat(?:urdays?)?|sun(?:days?)?)(?:(?:,\s*|\s+и\s+|\s+and\s+|\s+)(?=(?:пн|вт|ср|чт|пт|сб|вс|понедельник|вторник|сред|четверг|пятниц|суббот|воскресень|mon|tue|wed|thu|fri|sat|sun)))*)+(?:\s+(?:после выполнения|when done))?)(?=$|\s|[,.!?])/iu,

    // Generic intervals: "каждые 3 дня", "раз в 2 недели", "каждый день", "еженедельно", "every 3 days"
    /(?:^|\s)((?:каждые|каждый|каждую|раз в|every)\s+\d+\s+(?:дн(?:ей|я)?|день|недел[ьию]?|месяц(?:ев|а)?|год(?:а)?|лет|days?|weeks?|months?|years?)(?:\s+(?:после выполнения|от выполнения|when done))?)(?=$|\s|[,.!?])/iu,
    /(?:^|\s)((?:каждый день|ежедневно|каждую неделю|еженедельно|каждый месяц|ежемесячно|каждый год|ежегодно|every day|daily|every week|weekly|every month|monthly|every year|yearly)(?:\s+(?:после выполнения|от выполнения|when done))?)(?=$|\s|[,.!?])/iu,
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

  // 6. Relative hours/minutes ("через 2 часа", "через 30 минут", "in 2 hours") -> sets both dueDate & dueTime!
  const relTimeRe =
    /(?:^|\s)(?:через|in)\s+(\d+)\s*(мин(?:ут[уы]?)?|m|min(?:s|utes?)?|ч(?:ас(?:а|ов)?)?|h|hr|hours?)(?=$|\s|[,.!?])/iu;
  const relTimeMatch = relTimeRe.exec(text);
  if (relTimeMatch) {
    const amount = Math.max(1, Math.min(1000, Number(relTimeMatch[1])));
    const unit = relTimeMatch[2].toLowerCase();
    const deltaMs = /^(ч|h)/.test(unit) ? amount * 3600000 : amount * 60000;
    const target = new Date(now.getTime() + deltaMs);
    dueDate = formatDateISO(target);
    dueTime = formatTimeHM(target);
    text = stripMatch(text, relTimeMatch);
  }

  // 7. Explicit time ("в 19:00", "в 19.30", "в 9:30", "в 19 часов", "at 14:00", "утром", "днём", "вечером", "ночью")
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
  if (!dueTime) {
    const hourOnlyRe = /(?:^|\s)(?:в|к)\s+(\d{1,2})\s*(?:ч(?:асов|аса)?)(?=$|\s|[,.!?])/iu;
    const tm = hourOnlyRe.exec(text);
    if (tm) {
      const h = Number(tm[1]);
      if (h >= 0 && h <= 23) {
        dueTime = `${pad2(h)}:00`;
        text = stripMatch(text, tm);
      }
    }
  }
  if (!dueTime) {
    const partOfDayRe = /(?:^|\s)(утром|дн[её]м|вечером|ночью|morning|afternoon|evening)(?=$|\s|[,.!?])/iu;
    const pm = partOfDayRe.exec(text);
    if (pm) {
      const w = pm[1].toLowerCase();
      if (w === "утром" || w === "morning") dueTime = "09:00";
      else if (w === "днём" || w === "днем" || w === "afternoon") dueTime = "13:00";
      else if (w === "вечером" || w === "evening") dueTime = "19:00";
      else if (w === "ночью") dueTime = "22:00";
      text = stripMatch(text, pm);
    }
  }

  // 8. Dates (if not already set by relative hours)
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
    // 8c. Day + Russian/English month name: "25 мая", "3 янв 2027", "15 march"
    const dayMonthRe =
      /(?:^|\s)(?:на\s+)?(\d{1,2})\s+(янв[а-яё]*|фев[а-яё]*|мар[а-яё]*|апр[а-яё]*|ма[йя]|июн[а-яё]*|июл[а-яё]*|авг[а-яё]*|сен[а-яё]*|окт[а-яё]*|ноя[а-яё]*|дек[а-яё]*|jan[a-z]*|feb[a-z]*|mar[a-z]*|apr[a-z]*|may|jun[a-z]*|jul[a-z]*|aug[a-z]*|sep[a-z]*|oct[a-z]*|nov[a-z]*|dec[a-z]*)(?:\s+(\d{4}))?(?=$|\s|[,.!?])/iu;
    const mDm = dayMonthRe.exec(text);
    if (mDm) {
      const day = Number(mDm[1]);
      const month = MONTH_MAP[mDm[2].toLowerCase()];
      const explicitYear = mDm[3] ? Number(mDm[3]) : null;
      const year = explicitYear ?? today.getFullYear();
      if (month && day >= 1 && day <= daysInMonth(year, month - 1)) {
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
    // 8d. Relative days/weeks/months: "через 3 дня", "через 2 недели", "через месяц", "in 3 days"
    const relDateRe =
      /(?:^|\s)(?:через|in)\s+(?:(\d+)\s+)?(дн(?:ей|я)?|день|недел[ьию]?|месяц(?:ев|а)?|год(?:а)?|лет|days?|weeks?|months?|years?)(?=$|\s|[,.!?])/iu;
    const mRel = relDateRe.exec(text);
    if (mRel) {
      const n = Math.max(1, Math.min(3650, mRel[1] ? Number(mRel[1]) : 1));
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

  if (!dueDate) {
    // 8e. "в конце месяца" / "end of month"
    const eomRe = /(?:^|\s)(?:в конце месяца|конец месяца|end of month)(?=$|\s|[,.!?])/iu;
    const mEom = eomRe.exec(text);
    if (mEom) {
      const lastDay = daysInMonth(today.getFullYear(), today.getMonth());
      dueDate = formatDateISO(new Date(today.getFullYear(), today.getMonth(), lastDay));
      text = stripMatch(text, mEom);
    }
  }

  if (!dueDate) {
    // 8f. Named relative days: сегодня / завтра / послезавтра / вчера / today / tomorrow / yesterday
    const namedDayRe =
      /(?:^|\s)(сегодня|завтра|послезавтра|вчера|today|tomorrow|yesterday|на следующей неделе|next week)(?=$|\s|[,.!?])/iu;
    const mNamed = namedDayRe.exec(text);
    if (mNamed) {
      const w = mNamed[1].toLowerCase();
      if (w === "сегодня" || w === "today") dueDate = formatDateISO(today);
      else if (w === "завтра" || w === "tomorrow") dueDate = formatDateISO(addDays(today, 1));
      else if (w === "послезавтра") dueDate = formatDateISO(addDays(today, 2));
      else if (w === "вчера" || w === "yesterday") dueDate = formatDateISO(addDays(today, -1));
      else {
        // Next Monday
        const wd = getIsoWeekday(today);
        dueDate = formatDateISO(addDays(today, 8 - wd));
      }
      text = stripMatch(text, mNamed);
    }
  }

  if (!dueDate) {
    // 8g. Weekday: "в пятницу", "во вторник", "в след пн", "в следующую пятницу", "next friday"
    const wdRe =
      /(?:^|\s)(?:(?:в|во|на)\s+)?((?:след(?:\.|ующий|ующую|ующее)?|next)\s+)?(понедельник|вторник|среду|среда|четверг|пятницу|пятница|субботу|суббота|воскресенье|пн|вт|ср|чт|пт|сб|вс|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)(?=$|\s|[,.!?])/iu;
    const mWd = wdRe.exec(text);
    if (mWd) {
      const isNext = Boolean(mWd[1]);
      const targetWd = parseWeekdayToken(mWd[2]);
      if (targetWd !== null) {
        const currentWd = getIsoWeekday(today);
        let delta = targetWd - currentWd;
        if (delta <= 0) delta += 7;
        if (isNext && delta < 7) {
          // "в следующую пятницу" when today is Monday -> jump to next week's Friday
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

  // If recurrence is present without explicit date, infer nearest matching date (Todoist behavior!)
  if (recurrence && !dueDate) {
    dueDate = computeInitialDueDate(recurrence, now);
  }

  // If time was provided without a date, assume today (or tomorrow if that time already passed today)
  if (dueTime && !dueDate) {
    const [h, m] = dueTime.split(":").map(Number);
    const todayAt = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m, 0, 0);
    dueDate = formatDateISO(todayAt.getTime() < now.getTime() ? addDays(today, 1) : today);
  }

  // Resolve time-only reminder ("напомнить в 10:00")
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

  // Clean trailing/leading punctuation artifacts left after token stripping
  let title = text.replace(/\s+/g, " ").replace(/^[,;:\-–—]+|[,;:\-–—]+$/g, "").trim();
  if (!title && (dueDate || dueTime || recurrence || reminders.length > 0)) {
    title = hasStandaloneRemindKeyword ? "Напомнить" : "Задача";
  }

  // Build live preview badges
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
