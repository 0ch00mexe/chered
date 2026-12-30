export type Priority = 1 | 2 | 3 | 4; // 1 = P1 (critical), 4 = P4 (normal)

export type RecurrenceFrequency =
  | "daily"
  | "weekdays"
  | "weekends"
  | "weekly"
  | "monthly"
  | "yearly";

export interface RecurrenceRule {
  frequency: RecurrenceFrequency;
  interval: number;
  /** ISO weekday numbers: 1 = Monday .. 7 = Sunday */
  weekdays?: number[];
  /** Specific day of month (1..31) or -1 for last day of month */
  dayOfMonth?: number;
  /** Nth weekday of month: 1..4 or -1 for last */
  nthWeekday?: {
    nth: number;
    weekday: number;
  };
  /** Month number 1..12 for yearly rules */
  month?: number;
  /** If true, next occurrence is calculated from completion date instead of due date */
  fromCompletion?: boolean;
  raw?: string;
}

export type ReminderSpec =
  | {
      type: "relative";
      offsetMinutes: number;
    }
  | {
      type: "absolute";
      date: string;
      time: string;
    };

export interface TaskItem {
  id: string;
  filePath: string;
  line: number;
  parentLine: number | null;
  blockEndLine: number;
  subtreeEndLine: number;
  descriptionLines: string[];
  projectName: string;
  folderRelPath: string;
  section: string;
  indent: string;
  indentLevel: number;
  bullet: string;
  completed: boolean;
  title: string;
  priority: Priority;
  dueDate: string | null;
  dueTime: string | null;
  reminders: ReminderSpec[];
  recurrence: RecurrenceRule | null;
  completedDate: string | null;
  tags: string[];
  rawLine: string;
}

export interface ProjectNode {
  name: string;
  path: string;
  relPath: string;
  kind: "folder" | "file";
  taskCount: number;
  overdueCount: number;
  children: ProjectNode[];
}

export type FavoriteItem =
  | { kind: "project"; path: string; isFolder: boolean }
  | { kind: "filter"; filterId: string }
  | { kind: "tag"; tag: string };

/** Strict monochrome geometric markers in 0ch00mexe style */
export type ProjectGlyphId =
  | ""
  | "●"
  | "○"
  | "■"
  | "□"
  | "◆"
  | "◇"
  | "▲"
  | "//";

export interface ProjectMeta {
  glyph?: ProjectGlyphId;
  viewMode?: "list" | "board";
}

export interface SavedFilter {
  id: string;
  name: string;
  query: string;
}

export type SortMode = "manual" | "due" | "priority" | "project" | "title";
export type ThemeMode = "auto" | "dark" | "light";

export type NavTarget =
  | { kind: "inbox" }
  | { kind: "today" }
  | { kind: "upcoming" }
  | { kind: "all" }
  | { kind: "completed" }
  | { kind: "stats" }
  | { kind: "project"; path: string; isFolder: boolean }
  | { kind: "tag"; tag: string }
  | { kind: "filter"; filterId: string };

export interface SnoozeEntry {
  /** Unix timestamp ms when snoozed reminder should fire (0 = cleared tombstone) */
  untilMs: number;
  /** Timestamp ms when this snooze/clear was last written (for CRDT-style cross-device merge) */
  updatedAtMs?: number;
  /** Kept only locally; omitted from synced vault file for privacy */
  filePath?: string;
}

export interface ReminderState {
  fired: Record<string, number>;
  snoozed: Record<string, SnoozeEntry>;
}

export interface ParsedQuickInput {
  title: string;
  dueDate: string | null;
  dueTime: string | null;
  priority: Priority;
  tags: string[];
  projectHint: string | null;
  recurrence: RecurrenceRule | null;
  reminders: ReminderSpec[];
  badges: Array<{
    kind: "date" | "recurrence" | "reminder" | "priority" | "tag" | "project";
    label: string;
  }>;
}

export interface CheredSettings {
  rootFolder: string;
  inboxFileName: string;
  archiveFolderName: string;
  themeMode: ThemeMode;
  enableReminders: boolean;
  enableDesktopNotifications: boolean;
  maskDesktopNotifications: boolean;
  privacyBlurMode: boolean;
  sensitiveTags: string[];
  defaultTimedReminderOffsetMin: number;
  defaultDateOnlyReminderTime: string;
  catchUpMissedReminders: boolean;
  /** Sync dismissed/snoozed reminder hashes via `<rootFolder>/<archive>/_reminders.md` (zero plaintext titles) */
  syncReminderStateAcrossDevices: boolean;
  reminderCheckIntervalSec: number;
  keepCompletedRecurrenceHistory: boolean;
  autoParseInlineMarkdown: boolean;
  enableKanban: boolean;
  enablePomodoro: boolean;
  pomodoroWorkMin: number;
  pomodoroShortBreakMin: number;
  pomodoroLongBreakMin: number;
  enableStats: boolean;
  dailyGoal: number;
  showStatusBarItem: boolean;
  defaultSort: SortMode;
  savedFilters: SavedFilter[];
  favorites: FavoriteItem[];
  projectOrder: string[];
  projectMeta: Record<string, ProjectMeta>;
  reminderState: ReminderState;
}

/** Backward-compatible type alias for tests/modules */
export type FolderTodoSettings = CheredSettings;

export const DEFAULT_FILTERS: SavedFilter[] = [
  {
    id: "urgent-today",
    name: "Срочное сегодня",
    query: "(сегодня | просрочено) & (p1 | p2)",
  },
  {
    id: "no-date",
    name: "Без срока",
    query: "без срока",
  },
  {
    id: "recurring",
    name: "Повторяющиеся",
    query: "повторяется",
  },
  {
    id: "next-7-days",
    name: "На неделю (P1–P2)",
    query: "7д & (p1 | p2)",
  },
];

export const DEFAULT_SETTINGS: CheredSettings = {
  rootFolder: "Tasks",
  inboxFileName: "Inbox",
  archiveFolderName: "_Archive",
  themeMode: "auto",
  enableReminders: true,
  enableDesktopNotifications: true,
  maskDesktopNotifications: true,
  privacyBlurMode: false,
  sensitiveTags: ["личное", "private", "secret"],
  defaultTimedReminderOffsetMin: 0,
  defaultDateOnlyReminderTime: "",
  catchUpMissedReminders: true,
  syncReminderStateAcrossDevices: true,
  reminderCheckIntervalSec: 30,
  keepCompletedRecurrenceHistory: true,
  autoParseInlineMarkdown: true,
  enableKanban: true,
  enablePomodoro: true,
  pomodoroWorkMin: 25,
  pomodoroShortBreakMin: 5,
  pomodoroLongBreakMin: 15,
  enableStats: true,
  dailyGoal: 5,
  showStatusBarItem: false,
  defaultSort: "due",
  savedFilters: DEFAULT_FILTERS,
  favorites: [],
  projectOrder: [],
  projectMeta: {},
  reminderState: {
    fired: {},
    snoozed: {},
  },
};
