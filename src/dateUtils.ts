/**
 * Pure local-timezone date & time utilities (YYYY-MM-DD, HH:MM).
 * Avoids UTC drift bugs from Date.toISOString().
 */

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatDateISO(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatTimeHM(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function parseDateISO(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

export function parseTimeHM(hm: string): { hours: number; minutes: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes };
}

export function combineDateTime(iso: string, hm: string): Date | null {
  const d = parseDateISO(iso);
  const t = parseTimeHM(hm);
  if (!d || !t) return null;
  d.setHours(t.hours, t.minutes, 0, 0);
  return d;
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

export function addDays(d: Date, days: number): Date {
  const res = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), 0, 0);
  res.setDate(res.getDate() + days);
  return res;
}

export function daysInMonth(year: number, monthIndex0: number): number {
  return new Date(year, monthIndex0 + 1, 0).getDate();
}

export function addMonthsClamped(d: Date, months: number, preferredDay?: number): Date {
  const totalMonths = d.getFullYear() * 12 + d.getMonth() + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = daysInMonth(targetYear, targetMonth);
  const targetDay =
    preferredDay === -1
      ? maxDay
      : Math.min(preferredDay ?? d.getDate(), maxDay);
  return new Date(targetYear, targetMonth, targetDay, 0, 0, 0, 0);
}

/**
 * ISO weekday: 1 = Monday .. 7 = Sunday
 */
export function getIsoWeekday(d: Date): number {
  const js = d.getDay(); // 0 = Sun .. 6 = Sat
  return js === 0 ? 7 : js;
}

export function diffCalendarDays(fromISO: string, toISO: string): number {
  const a = parseDateISO(fromISO);
  const b = parseDateISO(toISO);
  if (!a || !b) return 0;
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

export function compareDateISO(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const RU_MONTHS_GEN = [
  "янв",
  "фев",
  "мар",
  "апр",
  "май",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
];

const RU_MONTHS_FULL_GEN = [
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

const RU_WEEKDAYS_SHORT = ["", "пн", "вт", "ср", "чт", "пт", "сб", "вс"];

export function formatDueDateRu(
  iso: string,
  time: string | null,
  now: Date = new Date()
): { text: string; state: "overdue" | "today" | "tomorrow" | "upcoming" } {
  const todayISO = formatDateISO(now);
  const diff = diffCalendarDays(todayISO, iso);
  const parsed = parseDateISO(iso);

  let label = iso;
  let state: "overdue" | "today" | "tomorrow" | "upcoming" = "upcoming";

  if (diff < 0) {
    state = "overdue";
    if (diff === -1) {
      label = "Вчера";
    } else if (parsed) {
      const yr = parsed.getFullYear() !== now.getFullYear() ? ` ${parsed.getFullYear()}` : "";
      label = `${parsed.getDate()} ${RU_MONTHS_GEN[parsed.getMonth()]}${yr}`;
    }
  } else if (diff === 0) {
    state = "today";
    label = "Сегодня";
  } else if (diff === 1) {
    state = "tomorrow";
    label = "Завтра";
  } else if (diff === 2) {
    label = "Послезавтра";
  } else if (diff <= 6 && parsed) {
    const wd = RU_WEEKDAYS_SHORT[getIsoWeekday(parsed)];
    label = `${wd}, ${parsed.getDate()} ${RU_MONTHS_GEN[parsed.getMonth()]}`;
  } else if (parsed) {
    const yr = parsed.getFullYear() !== now.getFullYear() ? ` ${parsed.getFullYear()}` : "";
    label = `${parsed.getDate()} ${RU_MONTHS_GEN[parsed.getMonth()]}${yr}`;
  }

  // If today and time is already in the past, mark as overdue
  if (diff === 0 && time) {
    const dt = combineDateTime(iso, time);
    if (dt && dt.getTime() < now.getTime()) {
      state = "overdue";
    }
  }

  return {
    text: time ? `${label} ${time}` : label,
    state,
  };
}

export function formatDayHeadingRu(iso: string, now: Date = new Date()): string {
  const todayISO = formatDateISO(now);
  const diff = diffCalendarDays(todayISO, iso);
  const parsed = parseDateISO(iso);
  if (!parsed) return iso;
  const wd = RU_WEEKDAYS_SHORT[getIsoWeekday(parsed)];
  const datePart = `${parsed.getDate()} ${RU_MONTHS_FULL_GEN[parsed.getMonth()]}`;
  if (diff === 0) return `Сегодня · ${datePart} (${wd})`;
  if (diff === 1) return `Завтра · ${datePart} (${wd})`;
  if (diff === 2) return `Послезавтра · ${datePart} (${wd})`;
  const yr = parsed.getFullYear() !== now.getFullYear() ? ` ${parsed.getFullYear()}` : "";
  return `${datePart}${yr} (${wd})`;
}
