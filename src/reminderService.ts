import { CheredSettings, ReminderState, TaskItem } from "./types";
import { combineDateTime, formatDateISO, parseTimeHM, startOfDay } from "./dateUtils";
import { hasSensitiveTag, hashStableReminderKey } from "./security";

export interface TriggeredReminder {
  instanceKey: string;
  stableTaskKey: string;
  task: TaskItem;
  triggerAtMs: number;
  reason: "explicit" | "default" | "snooze";
}

const FIRED_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const LIVE_TRIGGER_WINDOW_MS = 5 * 60 * 1000;
const TOMBSTONE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export function getStableReminderKey(task: TaskItem): string {
  return hashStableReminderKey(task.filePath, task.title);
}

/**
 * Compute all reminder trigger timestamps (in ms) for a single active task.
 * Uses line-independent stable keys so editing lines above a task never re-triggers reminders.
 */
export function computeTaskReminderTriggers(
  task: TaskItem,
  settings: CheredSettings
): Array<{
  instanceKey: string;
  stableTaskKey: string;
  triggerAtMs: number;
  reason: "explicit" | "default";
}> {
  if (task.completed) return [];

  const stableTaskKey = getStableReminderKey(task);
  const triggers: Array<{
    instanceKey: string;
    stableTaskKey: string;
    triggerAtMs: number;
    reason: "explicit" | "default";
  }> = [];

  for (let i = 0; i < task.reminders.length; i++) {
    const rem = task.reminders[i];
    if (rem.type === "absolute") {
      const dt = combineDateTime(rem.date, rem.time);
      if (dt) {
        triggers.push({
          instanceKey: `${stableTaskKey}:abs:${rem.date}T${rem.time}`,
          stableTaskKey,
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
          instanceKey: `${stableTaskKey}:rel:${task.dueDate}T${effectiveTime}:${rem.offsetMinutes}`,
          stableTaskKey,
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
          instanceKey: `${stableTaskKey}:auto:${task.dueDate}T${task.dueTime}:${offsetMin}`,
          stableTaskKey,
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
          instanceKey: `${stableTaskKey}:day:${task.dueDate}T${settings.defaultDateOnlyReminderTime}`,
          stableTaskKey,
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

    const stableKey = getStableReminderKey(task);
    // Support both new stableKey and legacy task.id snooze lookups
    const snooze = state.snoozed[stableKey] ?? state.snoozed[task.id];
    if (snooze && snooze.untilMs > 0) {
      if (snooze.untilMs <= nowMs) {
        const key = `${stableKey}:snooze:${snooze.untilMs}`;
        if (!state.fired[key]) {
          due.push({
            instanceKey: key,
            stableTaskKey: stableKey,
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
          stableTaskKey: trig.stableTaskKey,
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

/**
 * Conflict-free cross-device merge of two ReminderState objects (e.g. local PC + synced iPhone).
 * - `fired`: union of all fired instance keys (keeping latest timestamp).
 * - `snoozed`: last-writer-wins by `updatedAtMs` (supports `untilMs: 0` clear tombstones).
 */
export function mergeReminderStates(
  local: ReminderState,
  remote: ReminderState
): { merged: ReminderState; localChanged: boolean } {
  const mergedFired: Record<string, number> = { ...(local.fired ?? {}) };
  let localChanged = false;

  for (const [key, remoteTs] of Object.entries(remote.fired ?? {})) {
    if (typeof remoteTs !== "number" || !Number.isFinite(remoteTs)) continue;
    const localTs = mergedFired[key];
    if (localTs === undefined || remoteTs > localTs) {
      mergedFired[key] = remoteTs;
      localChanged = true;
    }
  }

  const mergedSnoozed: ReminderState["snoozed"] = { ...(local.snoozed ?? {}) };
  for (const [taskKey, remoteEntry] of Object.entries(remote.snoozed ?? {})) {
    if (!remoteEntry || typeof remoteEntry.untilMs !== "number") continue;
    const localEntry = mergedSnoozed[taskKey];
    const remoteUpdated = remoteEntry.updatedAtMs ?? remoteEntry.untilMs;
    const localUpdated = localEntry ? localEntry.updatedAtMs ?? localEntry.untilMs : -1;
    if (!localEntry || remoteUpdated > localUpdated) {
      mergedSnoozed[taskKey] = {
        untilMs: remoteEntry.untilMs,
        updatedAtMs: remoteUpdated,
      };
      localChanged = true;
    }
  }

  return {
    merged: { fired: mergedFired, snoozed: mergedSnoozed },
    localChanged,
  };
}

/**
 * Serialize ReminderState into a privacy-safe Markdown note (contains ONLY non-reversible hashes & timestamps,
 * ZERO task titles or file paths!) so LiveSync / Obsidian Sync / iCloud syncs it across devices.
 */
export function serializeSyncedReminderState(state: ReminderState): string {
  // Strip any local-only fields like filePath before writing to vault
  const cleanSnoozed: Record<string, { untilMs: number; updatedAtMs: number }> = {};
  for (const [k, v] of Object.entries(state.snoozed ?? {})) {
    if (v && typeof v.untilMs === "number") {
      cleanSnoozed[k] = {
        untilMs: v.untilMs,
        updatedAtMs: v.updatedAtMs ?? v.untilMs,
      };
    }
  }

  const payload = {
    v: 1,
    fired: state.fired ?? {},
    snoozed: cleanSnoozed,
  };

  return [
    "# Состояние напоминаний (Черёд)",
    "",
    "Служебный файл синхронизации просмотренных и отложенных напоминаний между устройствами.",
    "Содержит только хеши и метки времени — без текстов задач.",
    "",
    "```json",
    JSON.stringify(payload, null, 2),
    "```",
    "",
  ].join("\n");
}

/**
 * Parse a synced ReminderState Markdown file back into a ReminderState object.
 */
export function parseSyncedReminderState(markdown: string): ReminderState | null {
  const m = /```json\s*([\s\S]*?)```/i.exec(markdown);
  if (!m) return null;
  try {
    const raw = JSON.parse(m[1]) as Partial<ReminderState>;
    const fired: Record<string, number> = {};
    if (raw.fired && typeof raw.fired === "object") {
      for (const [k, v] of Object.entries(raw.fired)) {
        if (typeof v === "number" && Number.isFinite(v)) {
          fired[k] = v;
        }
      }
    }
    const snoozed: ReminderState["snoozed"] = {};
    if (raw.snoozed && typeof raw.snoozed === "object") {
      for (const [k, v] of Object.entries(raw.snoozed)) {
        if (v && typeof v.untilMs === "number" && Number.isFinite(v.untilMs)) {
          snoozed[k] = {
            untilMs: v.untilMs,
            updatedAtMs:
              typeof v.updatedAtMs === "number" && Number.isFinite(v.updatedAtMs)
                ? v.updatedAtMs
                : v.untilMs,
          };
        }
      }
    }
    return { fired, snoozed };
  } catch {
    return null;
  }
}

export function pruneReminderState(
  state: ReminderState,
  activeStableKeys: Set<string>,
  now: Date = new Date()
): boolean {
  const nowMs = now.getTime();
  const firedCutoff = nowMs - FIRED_RETENTION_MS;
  const tombstoneCutoff = nowMs - TOMBSTONE_RETENTION_MS;
  let changed = false;

  for (const [key, ts] of Object.entries(state.fired)) {
    if (typeof ts !== "number" || ts < firedCutoff) {
      delete state.fired[key];
      changed = true;
    }
  }

  for (const [taskKey, entry] of Object.entries(state.snoozed)) {
    if (!entry) {
      delete state.snoozed[taskKey];
      changed = true;
      continue;
    }
    if (entry.untilMs === 0) {
      // Keep clear tombstones for 7 days so other devices observe the clear
      const updated = entry.updatedAtMs ?? 0;
      if (updated < tombstoneCutoff) {
        delete state.snoozed[taskKey];
        changed = true;
      }
      continue;
    }
    if (!activeStableKeys.has(taskKey)) {
      delete state.snoozed[taskKey];
      changed = true;
    }
  }

  return changed;
}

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
    const stableKey = getStableReminderKey(task);
    const snooze = state.snoozed[stableKey] ?? state.snoozed[task.id];
    if (
      snooze &&
      snooze.untilMs > nowMs &&
      formatDateISO(new Date(snooze.untilMs)) === todayISO
    ) {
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
    private readonly pullRemoteState: () => Promise<ReminderState | null>,
    private readonly persistState: () => Promise<void>,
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
    // Give LiveSync a brief moment after app launch to pull latest _reminders.md before catch-up check
    window.setTimeout(() => {
      void this.tick();
    }, 5000);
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

    let dirty = false;

    // 1. Pull & merge cross-device reminder state BEFORE evaluating triggers!
    if (settings.syncReminderStateAcrossDevices) {
      const remote = await this.pullRemoteState();
      if (remote) {
        const res = mergeReminderStates(settings.reminderState, remote);
        if (res.localChanged) {
          settings.reminderState = res.merged;
          dirty = true;
        }
      }
    }

    const tasks = this.getTasks();
    const state = settings.reminderState;
    const activeKeys = new Set<string>();
    for (const t of tasks) {
      if (!t.completed) {
        activeKeys.add(getStableReminderKey(t));
        activeKeys.add(t.id);
      }
    }

    if (pruneReminderState(state, activeKeys, now)) {
      dirty = true;
    }

    const dueList = evaluateDueReminders(tasks, settings, state, now);
    for (const item of dueList) {
      if (this.activeModalKeys.has(item.instanceKey)) continue;
      this.activeModalKeys.add(item.instanceKey);
      state.fired[item.instanceKey] = now.getTime();
      if (item.reason === "snooze") {
        state.snoozed[item.stableTaskKey] = {
          untilMs: 0,
          updatedAtMs: now.getTime(),
        };
        delete state.snoozed[item.task.id];
      }
      dirty = true;

      this.dispatchDesktopNotification(item, settings);
      this.onTrigger(item);
    }

    if (dirty) {
      await this.persistState();
    }
  }

  releaseModalKey(instanceKey: string): void {
    this.activeModalKeys.delete(instanceKey);
  }

  async snoozeTask(task: TaskItem, untilMs: number): Promise<void> {
    const settings = this.getSettings();
    const stableKey = getStableReminderKey(task);
    settings.reminderState.snoozed[stableKey] = {
      untilMs,
      updatedAtMs: Date.now(),
    };
    delete settings.reminderState.snoozed[task.id];
    await this.persistState();
  }

  async clearSnooze(task: TaskItem): Promise<void> {
    const settings = this.getSettings();
    const stableKey = getStableReminderKey(task);
    let changed = false;
    if (
      settings.reminderState.snoozed[stableKey] &&
      settings.reminderState.snoozed[stableKey].untilMs > 0
    ) {
      settings.reminderState.snoozed[stableKey] = {
        untilMs: 0,
        updatedAtMs: Date.now(),
      };
      changed = true;
    }
    if (settings.reminderState.snoozed[task.id]) {
      delete settings.reminderState.snoozed[task.id];
      changed = true;
    }
    if (changed) {
      await this.persistState();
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
