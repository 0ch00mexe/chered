import { describe, expect, it } from "vitest";
import {
  buildDesktopNotificationPayload,
  evaluateDueReminders,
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
});
