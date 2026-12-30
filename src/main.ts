import {
  Editor,
  MarkdownFileInfo,
  MarkdownView,
  Notice,
  Plugin,
  TAbstractFile,
  TFile,
} from "obsidian";
import {
  CheredSettings,
  DEFAULT_SETTINGS,
  FavoriteItem,
  ProjectMeta,
  ProjectNode,
  SavedFilter,
  TaskItem,
  ThemeMode,
} from "./types";
import { safeRootFolder, sanitizeUserText } from "./security";
import { parseQuickInput } from "./nlpParser";
import { tryParseInlineCheckboxLine } from "./inlineParser";
import { VaultTaskRepository } from "./vaultRepository";
import {
  ReminderScheduler,
  TriggeredReminder,
  countUpcomingRemindersToday,
  mergeReminderStates,
} from "./reminderService";
import {
  PomodoroPhase,
  PomodoroService,
  PomodoroSnapshot,
  formatTimerMMSS,
  phaseLabelRu,
} from "./pomodoroService";
import { UndoManager } from "./undoManager";
import { CheredView, CheredViewController, VIEW_TYPE_CHERED } from "./todoView";
import { QuickAddTaskModal, ReminderAlertModal } from "./modals";
import { CheredSettingTab } from "./settings";
import { formatDateISO } from "./dateUtils";

/**
 * Черёд (Chered) — 100% offline, privacy-first task & rhythm manager inside a dedicated Obsidian folder.
 * Design system: 0ch00mexe matte monochrome. Zero network calls, zero telemetry, strict folder sandbox.
 */
export default class CheredPlugin extends Plugin implements CheredViewController {
  settings: CheredSettings = { ...DEFAULT_SETTINGS };
  private repo!: VaultTaskRepository;
  private scheduler!: ReminderScheduler;
  private pomodoro!: PomodoroService;
  private undoManager = new UndoManager();
  private cachedTasks: TaskItem[] = [];
  private cachedSections = new Map<string, string[]>();
  private cachedTree: ProjectNode[] = [];
  private statusBarEl: HTMLElement | null = null;
  private refreshTimer: number | null = null;
  private isApplyingInlineEdit = false;
  private lastLineCountByFile = new Map<string, number>();

  async onload(): Promise<void> {
    await this.loadSettings();

    this.repo = new VaultTaskRepository(this.app, () => this.settings);
    this.scheduler = new ReminderScheduler(
      () => this.cachedTasks,
      () => this.settings,
      () => this.repo.readSyncedReminderState(),
      () => this.persistReminderState(),
      (reminder) => this.handleTriggeredReminder(reminder)
    );
    this.pomodoro = new PomodoroService(
      () => this.settings,
      (snap) => this.handlePomodoroUpdate(snap),
      (finished, next) => this.handlePomodoroPhaseComplete(finished, next)
    );

    this.registerView(VIEW_TYPE_CHERED, (leaf) => new CheredView(leaf, this));

    this.addRibbonIcon("list-checks", "Открыть Черёд", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-chered-view",
      name: "Открыть панель Черёд",
      callback: () => {
        void this.activateView();
      },
    });

    this.addCommand({
      id: "quick-add-chered-task",
      name: "Быстро добавить задачу (NLP)",
      callback: () => {
        this.openQuickAddModal();
      },
    });

    this.addCommand({
      id: "toggle-chered-pomodoro",
      name: "Помодоро: старт / пауза",
      callback: () => {
        this.pomodoro.toggle();
      },
    });

    this.addCommand({
      id: "toggle-chered-focus",
      name: "Переключить режим фокуса",
      callback: () => {
        const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_CHERED);
        if (leaves.length === 0) {
          void this.activateView();
          return;
        }
        for (const leaf of leaves) {
          if (leaf.view instanceof CheredView) {
            leaf.view.toggleFocusMode();
          }
        }
      },
    });

    this.addCommand({
      id: "send-selection-to-chered",
      name: "Отправить выделенную строку в задачи (Входящие)",
      editorCallback: (editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
        void this.captureFromAnyNote(editor, ctx.file ?? null);
      },
    });

    this.addCommand({
      id: "archive-chered-completed",
      name: "Архивировать выполненные задачи",
      callback: () => {
        void this.archiveCompletedTasks();
      },
    });

    this.addCommand({
      id: "undo-chered-action",
      name: "Отменить последнее действие (Undo)",
      callback: () => {
        void this.undoLastAction();
      },
    });

    this.addCommand({
      id: "toggle-chered-privacy-blur",
      name: "Переключить режим приватности (размытие задач)",
      callback: () => {
        void this.togglePrivacyBlur();
      },
    });

    this.addCommand({
      id: "parse-current-file-nlp",
      name: "Распознать даты, повторения и напоминания (NLP) в текущем файле",
      editorCallback: (editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
        this.parseAllInlineTasksInEditor(editor, ctx.file ?? null);
      },
    });

    this.addSettingTab(new CheredSettingTab(this.app, this));

    this.statusBarEl = this.addStatusBarItem();
    if (this.statusBarEl) {
      this.statusBarEl.addClass("ch-statusbar-item");
      this.statusBarEl.addEventListener("click", () => {
        void this.activateView();
      });
    }

    // Watch ONLY vault events strictly inside rootFolder
    const handleVaultEvent = (file: TAbstractFile, oldPath?: string) => {
      const statePath = this.repo.getSyncedReminderStatePath();
      if (file.path === statePath) {
        // Silently absorb cross-device reminder state without re-rendering the whole UI
        void this.syncRemoteReminderStateQuietly();
        return;
      }
      const relevant =
        this.repo.isManagedPath(file.path) ||
        (oldPath ? this.repo.isManagedPath(oldPath) : false);
      if (relevant) {
        this.scheduleRefresh();
      }
    };

    this.registerEvent(this.app.vault.on("modify", (f) => handleVaultEvent(f)));
    this.registerEvent(this.app.vault.on("create", (f) => handleVaultEvent(f)));
    this.registerEvent(this.app.vault.on("delete", (f) => handleVaultEvent(f)));
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => handleVaultEvent(f, oldPath))
    );

    // React to Obsidian light/dark theme switches when themeMode === "auto"
    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        if (this.settings.themeMode === "auto") {
          this.rerenderViews();
        }
      })
    );

    // Inline NLP right inside Markdown notes strictly inside rootFolder (PC + mobile)
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        const view = leaf?.view;
        if (view instanceof MarkdownView && view.file && this.repo.isManagedFile(view.file)) {
          this.lastLineCountByFile.set(view.file.path, view.editor.lineCount());
        }
      })
    );

    this.registerEvent(
      this.app.workspace.on(
        "editor-change",
        (editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
          this.handleInlineEditorChange(editor, info.file ?? null);
        }
      )
    );

    this.app.workspace.onLayoutReady(async () => {
      await this.refreshAll();
      this.scheduler.start();
    });
  }

  onunload(): void {
    this.scheduler?.stop();
    this.pomodoro?.stop();
    this.undoManager.clear();
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  // ==================== POMODORO ====================

  getPomodoroSnapshot(): PomodoroSnapshot {
    return this.pomodoro.getSnapshot();
  }

  pomodoroToggle(): void {
    this.pomodoro.toggle();
  }

  pomodoroReset(): void {
    this.pomodoro.reset();
  }

  pomodoroSkip(): void {
    this.pomodoro.skip();
  }

  pomodoroSwitchPhase(phase: PomodoroPhase): void {
    this.pomodoro.switchPhase(phase);
  }

  syncPomodoroSettings(): void {
    this.pomodoro.syncSettings();
  }

  private handlePomodoroUpdate(snap: PomodoroSnapshot): void {
    this.updateStatusBar();
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_CHERED);
    for (const leaf of leaves) {
      if (leaf.view instanceof CheredView) {
        leaf.view.updatePomodoroUI(snap);
      }
    }
  }

  private handlePomodoroPhaseComplete(
    finished: PomodoroPhase,
    next: PomodoroPhase
  ): void {
    const msg = `Черёд · Помодоро: ${phaseLabelRu(finished)} завершён. Далее: ${phaseLabelRu(next)}.`;
    new Notice(msg, 6000);

    if (
      this.settings.enableDesktopNotifications &&
      typeof window !== "undefined" &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      try {
        const notif = new Notification("Черёд · Помодоро", {
          body: `${phaseLabelRu(finished)} завершён.`,
        });
        notif.onclick = () => {
          window.focus();
          notif.close();
        };
      } catch {
        // Ignore on mobile WebViews
      }
    }
  }

  // ==================== INLINE NLP & CAPTURE ====================

  private handleInlineEditorChange(editor: Editor, file: TFile | null): void {
    if (this.isApplyingInlineEdit) return;
    if (!this.settings.autoParseInlineMarkdown) return;
    if (!file || !this.repo.isManagedFile(file)) return;

    const lineCount = editor.lineCount();
    const prevCount = this.lastLineCountByFile.get(file.path);
    this.lastLineCountByFile.set(file.path, lineCount);

    if (prevCount === undefined || lineCount <= prevCount) return;

    const cursor = editor.getCursor();
    const prevLineIdx = cursor.line - 1;
    if (prevLineIdx < 0) return;

    const currentLineText = editor.getLine(cursor.line).trim();
    if (currentLineText !== "" && !/^[-*+]\s*(\[\s*\])?$/.test(currentLineText)) {
      return;
    }

    const prevLineText = editor.getLine(prevLineIdx);
    const parsed = tryParseInlineCheckboxLine(prevLineText, new Date());
    if (!parsed) return;

    this.isApplyingInlineEdit = true;
    try {
      editor.replaceRange(
        parsed.serializedLine,
        { line: prevLineIdx, ch: 0 },
        { line: prevLineIdx, ch: prevLineText.length }
      );
      if (parsed.summary) {
        new Notice(`Черёд: ${parsed.summary}`, 3000);
      }
    } finally {
      this.isApplyingInlineEdit = false;
    }
  }

  private parseAllInlineTasksInEditor(editor: Editor, file: TFile | null): void {
    if (!file || !this.repo.isManagedFile(file)) {
      new Notice(`Команда работает только с заметками внутри ${this.repo.getRootFolder()}/.`);
      return;
    }
    const now = new Date();
    let count = 0;
    this.isApplyingInlineEdit = true;
    try {
      const total = editor.lineCount();
      for (let i = 0; i < total; i++) {
        const lineText = editor.getLine(i);
        const parsed = tryParseInlineCheckboxLine(lineText, now);
        if (parsed) {
          editor.replaceRange(
            parsed.serializedLine,
            { line: i, ch: 0 },
            { line: i, ch: lineText.length }
          );
          count++;
        }
      }
    } finally {
      this.isApplyingInlineEdit = false;
    }
    new Notice(
      count > 0
        ? `Распознано задач: ${count}.`
        : "Новых нераспознанных дат или напоминаний не найдено."
    );
  }

  private async captureFromAnyNote(editor: Editor, sourceFile: TFile | null): Promise<void> {
    const rawSelection =
      editor.getSelection().trim() || editor.getLine(editor.getCursor().line).trim();
    const cleaned = sanitizeUserText(
      rawSelection.replace(/^[-*+]\s+\[[ xX]\]\s+/, "").replace(/^[-*+]\s+/, "")
    );
    if (!cleaned) {
      new Notice("Выделите текст или поставьте курсор на непустую строку.");
      return;
    }

    const parsed = parseQuickInput(cleaned, new Date());
    const sourceBacklink = sourceFile ? ` [[${sourceFile.basename}]]` : "";
    const finalTitle = parsed.title
      ? `${parsed.title}${sourceBacklink}`
      : `${cleaned}${sourceBacklink}`;

    await this.repo.ensureRootAndInbox();
    const targetPath = this.repo.resolveProjectPath(parsed.projectHint, this.repo.getInboxPath());
    await this.repo.addTask(targetPath, {
      title: finalTitle,
      priority: parsed.priority,
      dueDate: parsed.dueDate,
      dueTime: parsed.dueTime,
      reminders: parsed.reminders,
      recurrence: parsed.recurrence,
      tags: parsed.tags,
    });
    await this.refreshAll();
    new Notice("Задача отправлена во Входящие.");
  }

  // ==================== UNDO ====================

  private showUndoNotice(label: string, undoId: string): void {
    const frag = document.createDocumentFragment();
    const wrap = document.createElement("div");
    wrap.addClass("ch-undo-toast");

    const textSpan = document.createElement("span");
    textSpan.textContent = label;
    wrap.appendChild(textSpan);

    const btn = document.createElement("button");
    btn.addClass("ch-undo-toast-btn");
    btn.textContent = "Отменить";
    wrap.appendChild(btn);

    frag.appendChild(wrap);
    const notice = new Notice(frag, 5500);
    btn.addEventListener("click", () => {
      notice.hide();
      void this.undoById(undoId);
    });
  }

  canUndo(): boolean {
    return this.undoManager.size() > 0;
  }

  async undoLastAction(): Promise<void> {
    const rec = this.undoManager.pop();
    if (!rec) {
      new Notice("Нет действий для отмены.");
      return;
    }
    await this.repo.restoreSnapshots(rec.snapshots);
    await this.refreshAll();
    new Notice(`Отменено: ${rec.label}`);
  }

  private async undoById(undoId: string): Promise<void> {
    const rec = this.undoManager.popById(undoId);
    if (!rec) return;
    await this.repo.restoreSnapshots(rec.snapshots);
    await this.refreshAll();
    new Notice(`Отменено: ${rec.label}`);
  }

  // ==================== LIFECYCLE & STATE ====================

  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshAll();
    }, 250);
  }

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Partial<CheredSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(raw ?? {}),
      rootFolder: safeRootFolder(raw?.rootFolder ?? DEFAULT_SETTINGS.rootFolder),
      savedFilters:
        Array.isArray(raw?.savedFilters) && raw.savedFilters.length > 0
          ? raw.savedFilters
          : [...DEFAULT_SETTINGS.savedFilters],
      sensitiveTags: Array.isArray(raw?.sensitiveTags)
        ? raw.sensitiveTags
        : [...DEFAULT_SETTINGS.sensitiveTags],
      favorites: Array.isArray(raw?.favorites) ? raw.favorites : [],
      projectOrder: Array.isArray(raw?.projectOrder) ? raw.projectOrder : [],
      projectMeta:
        raw?.projectMeta && typeof raw.projectMeta === "object" ? raw.projectMeta : {},
      reminderState: {
        fired: raw?.reminderState?.fired ?? {},
        snoozed: raw?.reminderState?.snoozed ?? {},
      },
    };
  }

  async saveSettings(restartReminders = false): Promise<void> {
    await this.saveData(this.settings);
    if (restartReminders) {
      this.scheduler.start();
    }
    this.updateStatusBar();
  }

  async refreshAll(): Promise<void> {
    const loaded = await this.repo.loadAllTasksAndSections();
    this.cachedTasks = loaded.tasks;
    this.cachedSections = loaded.sectionsByFile;
    this.cachedTree = this.repo.buildProjectTree(this.cachedTasks);
    this.updateStatusBar();
    this.rerenderViews();
  }

  async refreshData(): Promise<void> {
    await this.refreshAll();
  }

  private rerenderViews(): void {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_CHERED);
    for (const leaf of leaves) {
      if (leaf.view instanceof CheredView) {
        leaf.view.render();
      }
    }
  }

  private updateStatusBar(): void {
    if (!this.statusBarEl) return;
    const pomo = this.pomodoro?.getSnapshot();
    const showPomoOnly = !this.settings.showStatusBarItem && Boolean(pomo?.running);

    if (!this.settings.showStatusBarItem && !showPomoOnly) {
      this.statusBarEl.style.display = "none";
      this.statusBarEl.setText("");
      return;
    }

    this.statusBarEl.style.display = "";
    if (showPomoOnly && pomo) {
      this.statusBarEl.setText(`chered ${formatTimerMMSS(pomo.remainingSec)}`);
      return;
    }

    const now = new Date();
    const todayISO = formatDateISO(now);
    const active = this.cachedTasks.filter((t) => !t.completed);
    const todayOrOverdue = active.filter(
      (t) => t.dueDate !== null && t.dueDate <= todayISO
    ).length;
    const remToday = countUpcomingRemindersToday(
      this.cachedTasks,
      this.settings,
      this.settings.reminderState,
      now
    );

    const parts = [`chered: ${todayOrOverdue}`];
    if (remToday > 0) {
      parts.push(`rem:${remToday}`);
    }
    if (pomo?.running) {
      parts.push(formatTimerMMSS(pomo.remainingSec));
    }
    this.statusBarEl.setText(parts.join(" · "));
  }

  async activateView(): Promise<void> {
    await this.repo.ensureRootAndInbox();
    await this.refreshAll();

    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_CHERED)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_CHERED, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  openQuickAddModal(): void {
    new QuickAddTaskModal(
      this.app,
      this.repo.listProjectFiles(),
      this.repo.getInboxPath(),
      async (rawText, fallbackPath) => {
        await this.addTaskFromNaturalInput(rawText, fallbackPath);
      }
    ).open();
  }

  private handleTriggeredReminder(reminder: TriggeredReminder): void {
    new ReminderAlertModal(this.app, reminder, this.settings, {
      onComplete: async (task) => {
        await this.toggleTask(task);
      },
      onSnooze: async (task, untilMs) => {
        await this.scheduler.snoozeTask(task, untilMs);
        this.updateStatusBar();
      },
      onOpenNote: async (task) => {
        await this.openTaskNote(task);
      },
      onDismiss: () => {
        this.scheduler.releaseModalKey(reminder.instanceKey);
      },
    }).open();
  }

  // ==================== CheredViewController ====================

  getSettings(): CheredSettings {
    return this.settings;
  }

  getTasks(): TaskItem[] {
    return this.cachedTasks;
  }

  getSectionsForFile(filePath: string): string[] {
    return this.cachedSections.get(filePath) ?? [];
  }

  getProjectTree(): ProjectNode[] {
    return this.cachedTree;
  }

  getProjectFiles(): Array<{ path: string; relName: string }> {
    return this.repo.listProjectFiles();
  }

  getProjectFolders(): Array<{ path: string; relName: string }> {
    return this.repo.listProjectFolders();
  }

  getInboxPath(): string {
    return this.repo.getInboxPath();
  }

  getRootFolder(): string {
    return this.repo.getRootFolder();
  }

  getVersion(): string {
    return this.manifest.version || "2.1.0";
  }

  async archiveCompletedTasks(): Promise<void> {
    const res = await this.repo.archiveCompletedTasks(this.cachedTasks, new Date());
    if (res.archivedCount === 0) {
      new Notice("Нет завершённых задач для архивации.");
      return;
    }
    await this.refreshAll();
    const label = `В архив перенесено: ${res.archivedCount}`;
    if (res.snapshots.length > 0) {
      const rec = this.undoManager.push(label, res.snapshots);
      this.showUndoNotice(label, rec.id);
    } else {
      new Notice(label);
    }
  }

  async addTaskFromNaturalInput(
    rawText: string,
    fallbackFilePath: string,
    section?: string,
    defaults?: { dueDate?: string; tag?: string }
  ): Promise<void> {
    await this.repo.ensureRootAndInbox();
    const parsed = parseQuickInput(rawText, new Date());
    if (!parsed.title) {
      new Notice("Не удалось выделить текст задачи.");
      return;
    }

    const finalDueDate = parsed.dueDate ?? defaults?.dueDate ?? null;
    const tags = [...parsed.tags];
    if (defaults?.tag && !tags.includes(defaults.tag.toLowerCase())) {
      tags.push(defaults.tag.toLowerCase());
    }

    const targetPath = this.repo.resolveProjectPath(parsed.projectHint, fallbackFilePath);
    await this.repo.addTask(targetPath, {
      title: parsed.title,
      priority: parsed.priority,
      dueDate: finalDueDate,
      dueTime: parsed.dueTime,
      reminders: parsed.reminders,
      recurrence: parsed.recurrence,
      tags,
      section,
    });
    await this.refreshAll();
    new Notice("Задача добавлена.");
  }

  async addSubtaskFromNaturalInput(parentTask: TaskItem, rawText: string): Promise<void> {
    const parsed = parseQuickInput(rawText, new Date());
    if (!parsed.title) return;
    await this.repo.addSubtask(parentTask, {
      title: parsed.title,
      priority: parsed.priority,
      dueDate: parsed.dueDate,
      dueTime: parsed.dueTime,
      reminders: parsed.reminders,
      recurrence: parsed.recurrence,
      tags: parsed.tags,
    });
    await this.refreshAll();
  }

  private async persistReminderState(): Promise<void> {
    await this.saveData(this.settings);
    if (this.settings.syncReminderStateAcrossDevices) {
      try {
        await this.repo.writeSyncedReminderState(this.settings.reminderState);
      } catch {
        // Never fail local reminder handling if vault write is momentarily locked
      }
    }
  }

  private async syncRemoteReminderStateQuietly(): Promise<void> {
    if (!this.settings.syncReminderStateAcrossDevices) return;
    const remote = await this.repo.readSyncedReminderState();
    if (!remote) return;
    const res = mergeReminderStates(this.settings.reminderState, remote);
    if (res.localChanged) {
      this.settings.reminderState = res.merged;
      await this.saveData(this.settings);
      this.updateStatusBar();
    }
  }

  async toggleTask(task: TaskItem): Promise<void> {
    const snap = await this.repo.snapshotFile(task.filePath);
    await this.repo.toggleTaskCompletion(task, new Date());
    await this.scheduler.clearSnooze(task);
    await this.refreshAll();

    if (snap) {
      const label = task.completed ? "Задача возвращена" : "Задача выполнена";
      const rec = this.undoManager.push(label, [snap]);
      this.showUndoNotice(label, rec.id);
    }
  }

  async updateTask(
    task: TaskItem,
    updated: {
      title: string;
      descriptionLines: string[];
      priority: TaskItem["priority"];
      dueDate: string | null;
      dueTime: string | null;
      reminders: TaskItem["reminders"];
      recurrence: TaskItem["recurrence"];
      tags: string[];
      targetFilePath: string;
    }
  ): Promise<void> {
    await this.repo.updateTask(task, updated);
    await this.scheduler.clearSnooze(task);
    await this.refreshAll();
  }

  async rescheduleTask(task: TaskItem, newDueDate: string | null): Promise<void> {
    await this.repo.rescheduleTask(task, newDueDate);
    await this.scheduler.clearSnooze(task);
    await this.refreshAll();
  }

  async rescheduleOverdueToToday(tasks: TaskItem[]): Promise<void> {
    const todayISO = formatDateISO(new Date());
    const uniqueFiles = Array.from(new Set(tasks.map((t) => t.filePath)));
    const snaps = (
      await Promise.all(uniqueFiles.map((p) => this.repo.snapshotFile(p)))
    ).filter((s): s is NonNullable<typeof s> => s !== null);

    for (const task of tasks) {
      await this.repo.rescheduleTask(task, todayISO);
      await this.scheduler.clearSnooze(task);
    }
    await this.refreshAll();
    const label = `Перенесено на сегодня: ${tasks.length}`;
    if (snaps.length > 0) {
      const rec = this.undoManager.push(label, snaps);
      this.showUndoNotice(label, rec.id);
    } else {
      new Notice(label);
    }
  }

  async moveTaskToFileAndSection(
    task: TaskItem,
    targetFilePath: string,
    targetSection: string
  ): Promise<void> {
    const snaps = [];
    const s1 = await this.repo.snapshotFile(task.filePath);
    if (s1) snaps.push(s1);
    if (targetFilePath !== task.filePath) {
      const s2 = await this.repo.snapshotFile(targetFilePath);
      if (s2) snaps.push(s2);
    }

    await this.repo.moveTaskToFileAndSection(task, targetFilePath, targetSection);
    await this.refreshAll();

    if (snaps.length > 0) {
      const label = targetSection ? `Перемещено в «${targetSection}»` : "Задача перемещена";
      const rec = this.undoManager.push(label, snaps);
      this.showUndoNotice(label, rec.id);
    }
  }

  async reorderTaskInFile(
    sourceTask: TaskItem,
    targetTask: TaskItem,
    position: "before" | "after"
  ): Promise<void> {
    const snap = await this.repo.snapshotFile(sourceTask.filePath);
    await this.repo.reorderTaskInFile(sourceTask, targetTask, position);
    await this.refreshAll();
    if (snap) {
      this.undoManager.push("Порядок задач изменён", [snap]);
    }
  }

  async deleteTask(task: TaskItem): Promise<void> {
    const snap = await this.repo.snapshotFile(task.filePath);
    await this.repo.deleteTask(task);
    await this.scheduler.clearSnooze(task);
    await this.refreshAll();

    if (snap) {
      const rec = this.undoManager.push("Задача удалена", [snap]);
      this.showUndoNotice("Задача удалена", rec.id);
    }
  }

  async openTaskNote(task: TaskItem): Promise<void> {
    if (!this.repo.isManagedPath(task.filePath)) return;
    const file = this.app.vault.getAbstractFileByPath(task.filePath);
    if (!(file instanceof TFile)) {
      new Notice("Файл задачи не найден.");
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file);
    const view = leaf.view;
    if (view instanceof MarkdownView) {
      view.editor.setCursor({ line: task.line, ch: 0 });
      view.editor.scrollIntoView(
        { from: { line: task.line, ch: 0 }, to: { line: task.line, ch: 0 } },
        true
      );
    }
  }

  async openWikilink(target: string, sourceFilePath: string): Promise<void> {
    await this.app.workspace.openLinkText(target, sourceFilePath, true);
  }

  async createProject(kind: "file" | "folder", relName: string): Promise<void> {
    await this.repo.ensureRootAndInbox();
    if (kind === "folder") {
      await this.repo.createProjectFolder(relName);
      new Notice(`Папка «${relName}» создана.`);
    } else {
      await this.repo.createProjectFile(relName);
      new Notice(`Проект «${relName}» создан.`);
    }
    await this.refreshAll();
  }

  async addSectionToProject(filePath: string, sectionName: string): Promise<void> {
    const snap = await this.repo.snapshotFile(filePath);
    await this.repo.addSectionToProject(filePath, sectionName);
    await this.refreshAll();
    if (snap) {
      this.undoManager.push(`Раздел «${sectionName}» добавлен`, [snap]);
    }
    new Notice(`Раздел «${sectionName}» добавлен.`);
  }

  async renameSectionInProject(
    filePath: string,
    oldName: string,
    newName: string
  ): Promise<void> {
    const snap = await this.repo.snapshotFile(filePath);
    await this.repo.renameSectionInProject(filePath, oldName, newName);
    await this.refreshAll();
    if (snap) {
      const label = `Раздел переименован в «${newName}»`;
      const rec = this.undoManager.push(label, [snap]);
      this.showUndoNotice(label, rec.id);
    }
  }

  async deleteSectionInProject(
    filePath: string,
    sectionName: string,
    mode: "keep-tasks" | "delete-tasks"
  ): Promise<void> {
    const snap = await this.repo.snapshotFile(filePath);
    await this.repo.deleteSectionInProject(filePath, sectionName, mode);
    await this.refreshAll();
    if (snap) {
      const label = `Раздел «${sectionName}» удалён`;
      const rec = this.undoManager.push(label, [snap]);
      this.showUndoNotice(label, rec.id);
    }
  }

  async moveSectionInProject(
    filePath: string,
    sectionName: string,
    direction: "prev" | "next"
  ): Promise<void> {
    const snap = await this.repo.snapshotFile(filePath);
    await this.repo.moveSectionInProject(filePath, sectionName, direction);
    await this.refreshAll();
    if (snap) {
      this.undoManager.push(`Раздел «${sectionName}» перемещён`, [snap]);
    }
  }

  async moveProjectNode(sourcePath: string, targetFolderPath: string): Promise<void> {
    try {
      const newPath = await this.repo.moveProjectNode(sourcePath, targetFolderPath);
      if (newPath !== sourcePath) {
        this.remapMovedPathsInSettings(sourcePath, newPath);
        this.notifyViewsPathRemapped(sourcePath, newPath);
        await this.saveSettings(false);
        await this.refreshAll();
        new Notice("Перемещено.");
      }
    } catch (err) {
      new Notice(err instanceof Error ? err.message : "Ошибка перемещения.");
    }
  }

  async renameProjectNode(sourcePath: string, newName: string): Promise<void> {
    const newPath = await this.repo.renameProjectNode(sourcePath, newName);
    if (newPath !== sourcePath) {
      this.remapMovedPathsInSettings(sourcePath, newPath);
      this.notifyViewsPathRemapped(sourcePath, newPath);
      await this.saveSettings(false);
      await this.refreshAll();
      new Notice("Переименовано.");
    }
  }

  async trashProjectNode(sourcePath: string): Promise<void> {
    await this.repo.trashProjectNode(sourcePath);
    this.removeDeletedPathFromSettings(sourcePath);
    this.notifyViewsPathDeleted(sourcePath);
    await this.saveSettings(false);
    await this.refreshAll();
    new Notice("Перемещено в корзину.");
  }

  private notifyViewsPathRemapped(oldPath: string, newPath: string): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CHERED)) {
      if (leaf.view instanceof CheredView) {
        leaf.view.handlePathRemapped(oldPath, newPath);
      }
    }
  }

  private notifyViewsPathDeleted(deletedPath: string): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CHERED)) {
      if (leaf.view instanceof CheredView) {
        leaf.view.handlePathDeleted(deletedPath);
      }
    }
  }

  private removeDeletedPathFromSettings(deletedPath: string): void {
    const matches = (p: string) => p === deletedPath || p.startsWith(`${deletedPath}/`);
    this.settings.projectOrder = this.settings.projectOrder.filter((p) => !matches(p));
    this.settings.favorites = this.settings.favorites.filter(
      (f) => !(f.kind === "project" && matches(f.path))
    );
    for (const k of Object.keys(this.settings.projectMeta)) {
      if (matches(k)) delete this.settings.projectMeta[k];
    }
  }

  private remapMovedPathsInSettings(oldPath: string, newPath: string): void {
    const remap = (p: string): string => {
      if (p === oldPath) return newPath;
      if (p.startsWith(`${oldPath}/`)) return `${newPath}${p.slice(oldPath.length)}`;
      return p;
    };

    this.settings.projectOrder = this.settings.projectOrder.map(remap);
    this.settings.favorites = this.settings.favorites.map((fav) =>
      fav.kind === "project" ? { ...fav, path: remap(fav.path) } : fav
    );

    const nextMeta: Record<string, ProjectMeta> = {};
    for (const [k, v] of Object.entries(this.settings.projectMeta)) {
      nextMeta[remap(k)] = v;
    }
    this.settings.projectMeta = nextMeta;
  }

  async reorderProjectNodes(
    sourcePath: string,
    targetPath: string,
    position: "before" | "after",
    siblingPaths: string[]
  ): Promise<void> {
    if (sourcePath === targetPath) return;

    const nextSiblings = siblingPaths.filter((p) => p !== sourcePath);
    const tgtIdx = nextSiblings.indexOf(targetPath);
    if (tgtIdx < 0) return;
    nextSiblings.splice(position === "before" ? tgtIdx : tgtIdx + 1, 0, sourcePath);

    const siblingSet = new Set(siblingPaths);
    const remaining = this.settings.projectOrder.filter((p) => !siblingSet.has(p));
    this.settings.projectOrder = [...remaining, ...nextSiblings];

    await this.saveSettings(false);
    await this.refreshAll();
  }

  async setProjectMeta(path: string, patch: Partial<ProjectMeta>): Promise<void> {
    const prev = this.settings.projectMeta[path] ?? {};
    this.settings.projectMeta[path] = { ...prev, ...patch };
    await this.saveSettings(false);
    this.rerenderViews();
  }

  isFavorite(item: FavoriteItem): boolean {
    return this.settings.favorites.some((f) => this.sameFavorite(f, item));
  }

  async toggleFavorite(item: FavoriteItem): Promise<void> {
    const idx = this.settings.favorites.findIndex((f) => this.sameFavorite(f, item));
    if (idx >= 0) {
      this.settings.favorites.splice(idx, 1);
    } else {
      this.settings.favorites.push(item);
    }
    await this.saveSettings(false);
    this.rerenderViews();
  }

  private sameFavorite(a: FavoriteItem, b: FavoriteItem): boolean {
    if (a.kind !== b.kind) return false;
    if (a.kind === "project" && b.kind === "project") {
      return a.path === b.path && a.isFolder === b.isFolder;
    }
    if (a.kind === "filter" && b.kind === "filter") {
      return a.filterId === b.filterId;
    }
    if (a.kind === "tag" && b.kind === "tag") {
      return a.tag === b.tag;
    }
    return false;
  }

  async saveFilter(filter: SavedFilter): Promise<void> {
    const idx = this.settings.savedFilters.findIndex((f) => f.id === filter.id);
    if (idx >= 0) {
      this.settings.savedFilters[idx] = filter;
    } else {
      this.settings.savedFilters.push(filter);
    }
    await this.saveSettings(false);
    this.rerenderViews();
  }

  async deleteFilter(filterId: string): Promise<void> {
    this.settings.savedFilters = this.settings.savedFilters.filter((f) => f.id !== filterId);
    this.settings.favorites = this.settings.favorites.filter(
      (fav) => !(fav.kind === "filter" && fav.filterId === filterId)
    );
    await this.saveSettings(false);
    this.rerenderViews();
  }

  async togglePrivacyBlur(): Promise<void> {
    this.settings.privacyBlurMode = !this.settings.privacyBlurMode;
    await this.saveSettings(false);
    this.rerenderViews();
    new Notice(
      this.settings.privacyBlurMode ? "Режим приватности включён." : "Режим приватности выключен."
    );
  }

  async cycleThemeMode(): Promise<void> {
    const order: ThemeMode[] = ["auto", "dark", "light"];
    const next = order[(order.indexOf(this.settings.themeMode) + 1) % order.length];
    this.settings.themeMode = next;
    await this.saveSettings(false);
    this.rerenderViews();
    const label =
      next === "auto" ? "авто (Obsidian)" : next === "dark" ? "тёмная" : "светлая";
    new Notice(`Тема: ${label}.`);
  }
}
