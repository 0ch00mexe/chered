import { describe, expect, it } from "vitest";
import {
  buildDesktopNotificationPayload,
  evaluateDueReminders,
  getStableReminderKey,
  mergeReminderStates,
  parseSyncedReminderState,
  serializeSyncedReminderState,
} from "../src/reminderService";
import { DEFAULT_SETTINGS, FolderTodoSettings, ReminderState, TaskItem } from "../src/types";

function makeTask(partial: Partial<TaskItem>): TaskItem {
  return {
    id: partial.id ?? "t_abc",
    filePath: "Tasks/Inbox.md",
    line: 0,
    parentLine: null,
    blockEndLine: 0,
    subtreeEndLine: 0,
    descriptionLines: [],
    projectName: "Inbox",
    folderRelPath: "",
    section: "",
    indent: "",
    indentLevel: 0,
    bullet: "-",
    completed: false,
    title: "Секретная встреча",
    priority: 2,
    dueDate: "2026-12-26",
    dueTime: "15:00",
    reminders: [{ type: "relative", offsetMinutes: -15 }],
    recurrence: null,
    completedDate: null,
    tags: [],
    rawLine: "- [ ] Секретная встреча",
    ...partial,
  };
}

describe("reminderService", () => {
  const settings: FolderTodoSettings = {
    ...DEFAULT_SETTINGS,
    enableReminders: true,
    maskDesktopNotifications: true,
    catchUpMissedReminders: true,
  };

  it("fires relative reminder at exact offset and respects fired deduplication", () => {
    const task = makeTask({});
    const state: ReminderState = { fired: {}, snoozed: {} };

    // 14:40 -> too early (reminder is at 14:45)
    expect(
      evaluateDueReminders([task], settings, state, new Date(2026, 11, 26, 14, 40))
    ).toHaveLength(0);

    // 14:46 -> should trigger!
    const due = evaluateDueReminders(
      [task],
      settings,
      state,
      new Date(2026, 11, 26, 14, 46)
    );
    expect(due).toHaveLength(1);
    expect(due[0].reason).toBe("explicit");

    // Mark fired -> should not trigger again
    state.fired[due[0].instanceKey] = Date.now();
    expect(
      evaluateDueReminders([task], settings, state, new Date(2026, 11, 26, 14, 50))
    ).toHaveLength(0);
  });

  it("supports snoozing and suppresses base triggers while snoozed", () => {
    const task = makeTask({});
    const snoozeUntil = new Date(2026, 11, 26, 15, 15).getTime();
    const state: ReminderState = {
      fired: {},
      snoozed: {
        [task.id]: { untilMs: snoozeUntil, filePath: task.filePath },
      },
    };

    // At 15:00 (before snooze expires) -> nothing fires
    expect(
      evaluateDueReminders([task], settings, state, new Date(2026, 11, 26, 15, 0))
    ).toHaveLength(0);

    // At 15:16 -> snooze fires
    const due = evaluateDueReminders(
      [task],
      settings,
      state,
      new Date(2026, 11, 26, 15, 16)
    );
    expect(due).toHaveLength(1);
    expect(due[0].reason).toBe("snooze");
  });

  it("masks OS desktop notifications when Privacy Shield is enabled or sensitive tag is present", () => {
    const task = makeTask({ tags: ["личное"] });
    const due = evaluateDueReminders(
      [task],
      settings,
      { fired: {}, snoozed: {} },
      new Date(2026, 11, 26, 14, 50)
    )[0];

    // Masked by default setting
    const maskedPayload = buildDesktopNotificationPayload(due, settings);
    expect(maskedPayload.masked).toBe(true);
    expect(maskedPayload.body).not.toContain("Секретная встреча");

    // Even when global masking is OFF, sensitive tag (#личное) still forces masking!
    const unmaskedGlobal = { ...settings, maskDesktopNotifications: false };
    const sensitivePayload = buildDesktopNotificationPayload(due, unmaskedGlobal);
    expect(sensitivePayload.masked).toBe(true);
    expect(sensitivePayload.body).not.toContain("Секретная встреча");

    // Regular task with global masking OFF shows title
    const normalTask = makeTask({ tags: ["работа"] });
    const normalDue = { ...due, task: normalTask };
    const plainPayload = buildDesktopNotificationPayload(normalDue, unmaskedGlobal);
    expect(plainPayload.masked).toBe(false);
    expect(plainPayload.body).toBe("Секретная встреча");
  });

  it("uses line-independent stable keys and merges cross-device fired/snoozed state without leaking titles", () => {
    const taskLine0 = makeTask({ id: "t_line0", line: 0, title: "Приватная встреча" });
    const taskLine9 = makeTask({ id: "t_line9", line: 9, title: "Приватная встреча" });
    expect(getStableReminderKey(taskLine0)).toBe(getStableReminderKey(taskLine9));

    // Phone fires reminder at 14:46
    const phoneState: ReminderState = { fired: {}, snoozed: {} };
    const phoneDue = evaluateDueReminders(
      [taskLine0],
      settings,
      phoneState,
      new Date(2026, 11, 26, 14, 46)
    );
    expect(phoneDue).toHaveLength(1);
    phoneState.fired[phoneDue[0].instanceKey] = new Date(2026, 11, 26, 14, 46).getTime();

    // Serialize to synced Markdown file — MUST NOT contain plaintext task title or file path!
    const md = serializeSyncedReminderState(phoneState);
    expect(md).not.toContain("Приватная встреча");
    expect(md).not.toContain("Inbox.md");

    // PC wakes up at 15:30 with empty local state, pulls synced Markdown, merges
    const parsedRemote = parseSyncedReminderState(md);
    expect(parsedRemote).not.toBeNull();
    const pcLocal: ReminderState = { fired: {}, snoozed: {} };
    const { merged, localChanged } = mergeReminderStates(pcLocal, parsedRemote!);
    expect(localChanged).toBe(true);

    // Even if line shifted on PC, reminder MUST NOT fire again on PC!
    const pcDue = evaluateDueReminders(
      [taskLine9],
      settings,
      merged,
      new Date(2026, 11, 26, 15, 30)
    );
    expect(pcDue).toHaveLength(0);
  });
});
