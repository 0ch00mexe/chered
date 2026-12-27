import { CheredSettings, ReminderState, TaskItem } from "./types";
import { combineDateTime, formatDateISO, parseTimeHM, startOfDay } from "./dateUtils";
import { hasSensitiveTag } from "./security";

export interface TriggeredReminder {
  instanceKey: string;
  task: TaskItem;
  triggerAtMs: number;
  reason: "explicit" | "default" | "snooze";
}

const FIRED_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const LIVE_TRIGGER_WINDOW_MS = 5 * 60 * 1000;

export function computeTaskReminderTriggers(
  task: TaskItem,
  settings: CheredSettings
): Array<{ instanceKey: string; triggerAtMs: number; reason: "explicit" | "default" }> {
  if (task.completed) return [];

  const triggers: Array<{
    instanceKey: string;
    triggerAtMs: number;
    reason: "explicit" | "default";
  }> = [];

  for (let i = 0; i < task.reminders.length; i++) {
    const rem = task.reminders[i];
    if (rem.type === "absolute") {
      const dt = combineDateTime(rem.date, rem.time);
      if (dt) {
        triggers.push({
          instanceKey: `${task.id}:abs:${rem.date}T${rem.time}`,
          triggerAtMs: dt.getTime(),
          reason: "explicit",
        });
      }
    } else if (rem.type === "relative" && task.dueDate) {
      const effectiveTime =
        task.dueTime ??
        (settings.defaultDateOnlyReminderTime && parseTimeHM(settings.defaultDateOnlyReminderTime)
          ? settings.defaultDateOnlyReminderTime
          : "09:00");
      const baseDt = combineDateTime(task.dueDate, effectiveTime);
      if (baseDt) {
        const triggerAtMs = baseDt.getTime() + rem.offsetMinutes * 60000;
        triggers.push({
          instanceKey: `${task.id}:rel:${task.dueDate}T${effectiveTime}:${rem.offsetMinutes}`,
          triggerAtMs,
          reason: "explicit",
        });
      }
    }
  }

  if (triggers.length === 0 && task.dueDate) {
    if (task.dueTime && settings.defaultTimedReminderOffsetMin >= 0) {
      const baseDt = combineDateTime(task.dueDate, task.dueTime);
      if (baseDt) {
        const offsetMin = -Math.abs(settings.defaultTimedReminderOffsetMin);
        const triggerAtMs = baseDt.getTime() + offsetMin * 60000;
        triggers.push({
          instanceKey: `${task.id}:auto:${task.dueDate}T${task.dueTime}:${offsetMin}`,
          triggerAtMs,
          reason: "default",
        });
      }
    } else if (
      !task.dueTime &&
      settings.defaultDateOnlyReminderTime &&
      parseTimeHM(settings.defaultDateOnlyReminderTime)
    ) {
      const baseDt = combineDateTime(task.dueDate, settings.defaultDateOnlyReminderTime);
      if (baseDt) {
        triggers.push({
          instanceKey: `${task.id}:day:${task.dueDate}T${settings.defaultDateOnlyReminderTime}`,
          triggerAtMs: baseDt.getTime(),
          reason: "default",
        });
      }
    }
  }

  return triggers;
}

export function evaluateDueReminders(
  tasks: TaskItem[],
  settings: CheredSettings,
  state: ReminderState,
  now: Date = new Date()
): TriggeredReminder[] {
  if (!settings.enableReminders) return [];

  const nowMs = now.getTime();
  const todayStartMs = startOfDay(now).getTime();
  const windowStartMs = settings.catchUpMissedReminders
    ? todayStartMs
    : nowMs - LIVE_TRIGGER_WINDOW_MS;

  const due: TriggeredReminder[] = [];

  for (const task of tasks) {
    if (task.completed) continue;

    const snooze = state.snoozed[task.id];
    if (snooze) {
      if (snooze.untilMs <= nowMs) {
        const key = `${task.id}:snooze:${snooze.untilMs}`;
        if (!state.fired[key]) {
          due.push({
            instanceKey: key,
            task,
            triggerAtMs: snooze.untilMs,
            reason: "snooze",
          });
        }
      }
      continue;
    }

    const triggers = computeTaskReminderTriggers(task, settings);
    for (const trig of triggers) {
      if (
        trig.triggerAtMs <= nowMs &&
        trig.triggerAtMs >= windowStartMs &&
        !state.fired[trig.instanceKey]
      ) {
        due.push({
          instanceKey: trig.instanceKey,
          task,
          triggerAtMs: trig.triggerAtMs,
          reason: trig.reason,
        });
      }
    }
  }

  due.sort((a, b) => a.triggerAtMs - b.triggerAtMs);
  return due;
}

export function pruneReminderState(
  state: ReminderState,
  activeTaskIds: Set<string>,
  now: Date = new Date()
): boolean {
  const cutoff = now.getTime() - FIRED_RETENTION_MS;
  let changed = false;

  for (const [key, ts] of Object.entries(state.fired)) {
    if (typeof ts !== "number" || ts < cutoff) {
      delete state.fired[key];
      changed = true;
    }
  }

  for (const taskId of Object.keys(state.snoozed)) {
    if (!activeTaskIds.has(taskId)) {
      delete state.snoozed[taskId];
      changed = true;
    }
  }

  return changed;
}

/**
 * Privacy-safe OS Desktop Notification content.
 * Masks task title by default so sensitive data never appears on OS lockscreens.
 */
export function buildDesktopNotificationPayload(
  reminder: TriggeredReminder,
  settings: CheredSettings
): { title: string; body: string; masked: boolean } {
  const isSensitive =
    settings.maskDesktopNotifications ||
    settings.privacyBlurMode ||
    hasSensitiveTag(reminder.task.tags, settings.sensitiveTags);

  if (isSensitive) {
    return {
      title: "Черёд · Напоминание",
      body: "Сработало локальное напоминание по задаче. Откройте Obsidian.",
      masked: true,
    };
  }

  const timeInfo = reminder.task.dueTime ? ` (${reminder.task.dueTime})` : "";
  return {
    title: `Черёд${timeInfo}`,
    body: reminder.task.title,
    masked: false,
  };
}

export function countUpcomingRemindersToday(
  tasks: TaskItem[],
  settings: CheredSettings,
  state: ReminderState,
  now: Date = new Date()
): number {
  if (!settings.enableReminders) return 0;
  const nowMs = now.getTime();
  const todayISO = formatDateISO(now);
  let count = 0;

  for (const task of tasks) {
    if (task.completed) continue;
    const snooze = state.snoozed[task.id];
    if (snooze && snooze.untilMs > nowMs && formatDateISO(new Date(snooze.untilMs)) === todayISO) {
      count++;
      continue;
    }
    const triggers = computeTaskReminderTriggers(task, settings);
    for (const trig of triggers) {
      if (
        trig.triggerAtMs > nowMs &&
        formatDateISO(new Date(trig.triggerAtMs)) === todayISO &&
        !state.fired[trig.instanceKey]
      ) {
        count++;
        break;
      }
    }
  }
  return count;
}

export class ReminderScheduler {
  private timerId: number | null = null;
  private activeModalKeys = new Set<string>();

  constructor(
    private readonly getTasks: () => TaskItem[],
    private readonly getSettings: () => CheredSettings,
    private readonly saveState: () => Promise<void>,
    private readonly onTrigger: (reminder: TriggeredReminder) => void
  ) {}

  start(): void {
    this.stop();
    const intervalSec = Math.max(
      15,
      Math.min(300, this.getSettings().reminderCheckIntervalSec || 30)
    );
    this.timerId = window.setInterval(() => {
      void this.tick();
    }, intervalSec * 1000);
    window.setTimeout(() => {
      void this.tick();
    }, 2500);
  }

  stop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  async tick(now: Date = new Date()): Promise<void> {
    const settings = this.getSettings();
    if (!settings.enableReminders) return;

    const tasks = this.getTasks();
    const state = settings.reminderState;
    const activeIds = new Set(tasks.filter((t) => !t.completed).map((t) => t.id));
    let dirty = pruneReminderState(state, activeIds, now);

    const dueList = evaluateDueReminders(tasks, settings, state, now);
    for (const item of dueList) {
      if (this.activeModalKeys.has(item.instanceKey)) continue;
      this.activeModalKeys.add(item.instanceKey);
      state.fired[item.instanceKey] = now.getTime();
      if (item.reason === "snooze") {
        delete state.snoozed[item.task.id];
      }
      dirty = true;

      this.dispatchDesktopNotification(item, settings);
      this.onTrigger(item);
    }

    if (dirty) {
      await this.saveState();
    }
  }

  releaseModalKey(instanceKey: string): void {
    this.activeModalKeys.delete(instanceKey);
  }

  async snoozeTask(task: TaskItem, untilMs: number): Promise<void> {
    const settings = this.getSettings();
    settings.reminderState.snoozed[task.id] = {
      untilMs,
      filePath: task.filePath,
    };
    await this.saveState();
  }

  async clearSnooze(taskId: string): Promise<void> {
    const settings = this.getSettings();
    if (settings.reminderState.snoozed[taskId]) {
      delete settings.reminderState.snoozed[taskId];
      await this.saveState();
    }
  }

  private dispatchDesktopNotification(
    reminder: TriggeredReminder,
    settings: CheredSettings
  ): void {
    if (!settings.enableDesktopNotifications) return;
    if (typeof window === "undefined" || typeof Notification === "undefined") return;

    const show = () => {
      try {
        const payload = buildDesktopNotificationPayload(reminder, settings);
        const notif = new Notification(payload.title, {
          body: payload.body,
          silent: false,
        });
        notif.onclick = () => {
          window.focus();
          notif.close();
        };
      } catch {
        // Ignore on unsupported mobile WebViews
      }
    };

    if (Notification.permission === "granted") {
      show();
    } else if (Notification.permission === "default") {
      void Notification.requestPermission().then((perm) => {
        if (perm === "granted") show();
      });
    }
  }
}
