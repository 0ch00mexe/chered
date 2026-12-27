import { ItemView, Menu, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import {
  CheredSettings,
  FavoriteItem,
  NavTarget,
  ProjectMeta,
  ProjectNode,
  SavedFilter,
  SortMode,
  TaskItem,
} from "./types";
import {
  addDays,
  compareDateISO,
  formatDateISO,
  formatDayHeadingRu,
  formatDueDateRu,
  getIsoWeekday,
  startOfDay,
} from "./dateUtils";
import { compileFilterQuery, isTaskOverdue } from "./filterEngine";
import { formatRecurrenceRu } from "./recurrence";
import { formatReminderBadgeRu } from "./nlpParser";
import { parseWikilinkSegments } from "./markdownCodec";
import { hasSensitiveTag } from "./security";
import {
  PomodoroPhase,
  PomodoroSnapshot,
  formatTimerMMSS,
  phaseLabelRu,
} from "./pomodoroService";
import { computeLocalStats } from "./statsService";
import {
  AddSectionModal,
  ConfirmActionModal,
  CreateProjectModal,
  EditTaskModal,
  FilterEditorModal,
  MoveProjectModal,
  ProjectAppearanceModal,
  RenameItemModal,
  renderNlpPreviewBadges,
} from "./modals";

export const VIEW_TYPE_CHERED = "chered-view";

const RU_WD_UPPER = ["", "ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"];

type DragPayload =
  | { kind: "project"; path: string; isFolder: boolean }
  | { kind: "task"; task: TaskItem };

export interface CheredViewController {
  getSettings(): CheredSettings;
  getTasks(): TaskItem[];
  getSectionsForFile(filePath: string): string[];
  getProjectTree(): ProjectNode[];
  getProjectFiles(): Array<{ path: string; relName: string }>;
  getProjectFolders(): Array<{ path: string; relName: string }>;
  getInboxPath(): string;
  getRootFolder(): string;
  getVersion(): string;
  canUndo(): boolean;
  undoLastAction(): Promise<void>;
  getPomodoroSnapshot(): PomodoroSnapshot;
  pomodoroToggle(): void;
  pomodoroReset(): void;
  pomodoroSkip(): void;
  pomodoroSwitchPhase(phase: PomodoroPhase): void;
  archiveCompletedTasks(): Promise<void>;
  addTaskFromNaturalInput(
    rawText: string,
    fallbackFilePath: string,
    section?: string,
    defaults?: { dueDate?: string; tag?: string }
  ): Promise<void>;
  addSubtaskFromNaturalInput(parentTask: TaskItem, rawText: string): Promise<void>;
  toggleTask(task: TaskItem): Promise<void>;
  updateTask(
    task: TaskItem,
    updated: Parameters<ConstructorParameters<typeof EditTaskModal>[3]>[0]
  ): Promise<void>;
  rescheduleTask(task: TaskItem, newDueDate: string | null): Promise<void>;
  rescheduleOverdueToToday(tasks: TaskItem[]): Promise<void>;
  moveTaskToFileAndSection(
    task: TaskItem,
    targetFilePath: string,
    targetSection: string
  ): Promise<void>;
  reorderTaskInFile(
    sourceTask: TaskItem,
    targetTask: TaskItem,
    position: "before" | "after"
  ): Promise<void>;
  deleteTask(task: TaskItem): Promise<void>;
  openTaskNote(task: TaskItem): Promise<void>;
  openWikilink(target: string, sourceFilePath: string): Promise<void>;
  createProject(kind: "file" | "folder", relName: string): Promise<void>;
  addSectionToProject(filePath: string, sectionName: string): Promise<void>;
  renameSectionInProject(filePath: string, oldName: string, newName: string): Promise<void>;
  deleteSectionInProject(
    filePath: string,
    sectionName: string,
    mode: "keep-tasks" | "delete-tasks"
  ): Promise<void>;
  moveSectionInProject(
    filePath: string,
    sectionName: string,
    direction: "prev" | "next"
  ): Promise<void>;
  moveProjectNode(sourcePath: string, targetFolderPath: string): Promise<void>;
  renameProjectNode(sourcePath: string, newName: string): Promise<void>;
  trashProjectNode(sourcePath: string): Promise<void>;
  reorderProjectNodes(
    sourcePath: string,
    targetPath: string,
    position: "before" | "after",
    siblingPaths: string[]
  ): Promise<void>;
  setProjectMeta(path: string, patch: Partial<ProjectMeta>): Promise<void>;
  isFavorite(item: FavoriteItem): boolean;
  toggleFavorite(item: FavoriteItem): Promise<void>;
  saveFilter(filter: SavedFilter): Promise<void>;
  deleteFilter(filterId: string): Promise<void>;
  togglePrivacyBlur(): Promise<void>;
  cycleThemeMode(): Promise<void>;
  refreshData(): Promise<void>;
}

/**
 * Черёд (Chered) Main View — 0ch00mexe matte monochrome design system.
 * Zero innerHTML — 100% safe Obsidian DOM API.
 */
export class CheredView extends ItemView {
  private nav: NavTarget = { kind: "today" };
  private searchText = "";
  private sortMode: SortMode;
  private focusMode = false;
  private pomodoroDockOpen = false;
  private selectedUpcomingDate: string | null = null;
  private collapsedFolders = new Set<string>();
  private collapsedParents = new Set<string>();
  private expandedDescriptions = new Set<string>();
  private addingSubtaskForKey: string | null = null;
  private addingKanbanSection: string | null = null;
  private quickInputValue = "";
  private sidebarOpenMobile = false;
  private activeDrag: DragPayload | null = null;
  private taskListHost: HTMLElement | null = null;
  private pomodoroDockHost: HTMLElement | null = null;
  private pomodoroTopTimeEl: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly controller: CheredViewController) {
    super(leaf);
    this.sortMode = controller.getSettings().defaultSort;
  }

  getViewType(): string {
    return VIEW_TYPE_CHERED;
  }

  getDisplayText(): string {
    return "Черёд";
  }

  getIcon(): string {
    return "list-checks";
  }

  async onOpen(): Promise<void> {
    this.sortMode = this.controller.getSettings().defaultSort;
    this.render();
  }

  async onClose(): Promise<void> {
    this.activeDrag = null;
    this.pomodoroDockHost = null;
    this.pomodoroTopTimeEl = null;
    this.contentEl.empty();
  }

  toggleFocusMode(): void {
    this.focusMode = !this.focusMode;
    this.render();
  }

  togglePomodoroDock(): void {
    this.pomodoroDockOpen = !this.pomodoroDockOpen;
    this.render();
  }

  handlePathRemapped(oldPath: string, newPath: string): void {
    if (this.nav.kind !== "project") return;
    if (this.nav.path === oldPath) {
      this.nav = { ...this.nav, path: newPath };
    } else if (this.nav.path.startsWith(`${oldPath}/`)) {
      this.nav = { ...this.nav, path: `${newPath}${this.nav.path.slice(oldPath.length)}` };
    }
  }

  handlePathDeleted(deletedPath: string): void {
    if (this.nav.kind !== "project") return;
    if (this.nav.path === deletedPath || this.nav.path.startsWith(`${deletedPath}/`)) {
      this.nav = { kind: "today" };
    }
  }

  /** Lightweight update on Pomodoro tick so we don't re-render the whole view every second */
  updatePomodoroUI(snap: PomodoroSnapshot): void {
    if (this.pomodoroTopTimeEl) {
      this.pomodoroTopTimeEl.setText(snap.running ? formatTimerMMSS(snap.remainingSec) : "");
      this.pomodoroTopTimeEl.toggleClass("is-visible", snap.running);
    }
    if (this.pomodoroDockHost && this.pomodoroDockOpen) {
      this.renderPomodoroDockContent(this.pomodoroDockHost, snap);
    }
  }

  private getActiveProjectFilePath(): string | null {
    if (this.nav.kind === "project" && !this.nav.isFolder) {
      return this.nav.path;
    }
    if (this.nav.kind === "inbox") {
      return this.controller.getInboxPath();
    }
    return null;
  }

  private getActiveViewMode(): "list" | "board" {
    const settings = this.controller.getSettings();
    if (!settings.enableKanban) return "list";
    const filePath = this.getActiveProjectFilePath();
    if (!filePath) return "list";
    return settings.projectMeta[filePath]?.viewMode ?? "list";
  }

  private resolveThemeAttr(settings: CheredSettings): "dark" | "light" {
    if (settings.themeMode === "dark" || settings.themeMode === "light") {
      return settings.themeMode;
    }
    return document.body.hasClass("theme-light") ? "light" : "dark";
  }

  render(): void {
    const container = this.contentEl;
    container.empty();
    container.addClass("ch-root");

    const now = new Date();
    const settings = this.controller.getSettings();
    const allTasks = this.controller.getTasks();
    const activeTasks = allTasks.filter((t) => !t.completed);

    container.setAttr("data-ch-theme", this.resolveThemeAttr(settings));

    // 1. Signature 0ch00mexe Terminal Status Bar
    this.renderTerminalBar(container, settings);

    // 2. Standalone Pomodoro Dock (collapsible, independent of any task)
    this.pomodoroDockHost = null;
    if (settings.enablePomodoro && this.pomodoroDockOpen) {
      this.pomodoroDockHost = container.createDiv({ cls: "ch-pomo-dock" });
      this.renderPomodoroDockContent(
        this.pomodoroDockHost,
        this.controller.getPomodoroSnapshot()
      );
    }

    // 3. Body layout (Sidebar + Main workspace)
    const layoutCls = [
      "ch-layout",
      this.sidebarOpenMobile ? "ch-sidebar-open" : "",
      this.focusMode ? "ch-focus-mode" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const layout = container.createDiv({ cls: layoutCls });

    if (!this.focusMode) {
      const sidebar = layout.createDiv({ cls: "ch-sidebar" });
      this.renderSidebar(sidebar, allTasks, activeTasks, settings, now);

      if (this.sidebarOpenMobile) {
        const backdrop = layout.createDiv({ cls: "ch-sidebar-backdrop" });
        backdrop.addEventListener("click", () => {
          this.sidebarOpenMobile = false;
          this.render();
        });
      }
    }

    const main = layout.createDiv({ cls: "ch-main" });
    if (this.focusMode) {
      this.renderFocusWorkspace(main, allTasks, settings, now);
    } else if (this.nav.kind === "stats" && settings.enableStats) {
      this.renderStatsWorkspace(main, allTasks, settings, now);
    } else {
      this.renderMainHeader(main, settings);
      this.renderQuickAddBar(main, now);
      this.renderTaskArea(main, allTasks, settings, now);
    }
  }

  // ==================== TERMINAL TOP BAR ====================

  private renderTerminalBar(root: HTMLElement, settings: CheredSettings): void {
    const bar = root.createDiv({ cls: "ch-term-bar" });

    const left = bar.createDiv({ cls: "ch-term-left" });
    if (!this.focusMode) {
      const mobileMenuBtn = left.createEl("button", {
        cls: "ch-icon-btn ch-mobile-menu-btn",
        attr: { "aria-label": "Меню" },
      });
      setIcon(mobileMenuBtn, "menu");
      mobileMenuBtn.addEventListener("click", () => {
        this.sidebarOpenMobile = !this.sidebarOpenMobile;
        this.render();
      });
    }

    const dots = left.createDiv({ cls: "ch-term-dots" });
    dots.createSpan({ cls: "ch-dot ch-dot-solid" });
    dots.createSpan({ cls: "ch-dot" });
    dots.createSpan({ cls: "ch-dot" });

    left.createSpan({ text: "~/chered_", cls: "ch-term-brand" });
    left.createSpan({
      text: `v${this.controller.getVersion()}`,
      cls: "ch-term-ver",
    });
    left.createSpan({
      text: `${this.controller.getRootFolder()}/`,
      cls: "ch-term-path",
      attr: { title: `Песочница: ${this.controller.getRootFolder()}/ · 100% оффлайн` },
    });

    left.createSpan({ cls: "ch-term-sep" });

    // Place controls on the LEFT/CENTER cluster so the top-right corner stays 100% free
    // for Obsidian overlay sensors (e.g. Self-hosted LiveSync status icons)!
    const right = left.createDiv({ cls: "ch-term-controls" });

    // Standalone Pomodoro toggle icon
    if (settings.enablePomodoro) {
      const snap = this.controller.getPomodoroSnapshot();
      const pomoBtn = right.createEl("button", {
        cls:
          this.pomodoroDockOpen || snap.running
            ? "ch-term-btn is-active"
            : "ch-term-btn",
        attr: {
          "aria-label": "Таймер Помодоро",
          title: "Таймер Помодоро (автономный)",
        },
      });
      const ic = pomoBtn.createSpan({ cls: "ch-mini-icon" });
      setIcon(ic, "timer");
      this.pomodoroTopTimeEl = pomoBtn.createSpan({
        cls: snap.running ? "ch-pomo-inline-time is-visible" : "ch-pomo-inline-time",
        text: snap.running ? formatTimerMMSS(snap.remainingSec) : "",
      });
      pomoBtn.addEventListener("click", () => {
        this.pomodoroDockOpen = !this.pomodoroDockOpen;
        this.render();
      });
    } else {
      this.pomodoroTopTimeEl = null;
    }

    // Focus Mode toggle
    const focusBtn = right.createEl("button", {
      cls: this.focusMode ? "ch-term-btn is-active" : "ch-term-btn",
      attr: { "aria-label": "Режим фокуса", title: "Режим фокуса" },
    });
    const fIc = focusBtn.createSpan({ cls: "ch-mini-icon" });
    setIcon(fIc, "crosshair");
    focusBtn.addEventListener("click", () => this.toggleFocusMode());

    // Undo button
    if (this.controller.canUndo()) {
      const undoBtn = right.createEl("button", {
        cls: "ch-term-btn",
        attr: { "aria-label": "Отменить", title: "Отменить последнее действие" },
      });
      const uIc = undoBtn.createSpan({ cls: "ch-mini-icon" });
      setIcon(uIc, "undo-2");
      undoBtn.addEventListener("click", () => void this.controller.undoLastAction());
    }

    // Privacy Blur toggle
    const blurBtn = right.createEl("button", {
      cls: settings.privacyBlurMode ? "ch-term-btn is-active" : "ch-term-btn",
      attr: {
        "aria-label": "Режим приватности",
        title: settings.privacyBlurMode
          ? "Приватность включена (названия размыты)"
          : "Включить режим приватности",
      },
    });
    const bIc = blurBtn.createSpan({ cls: "ch-mini-icon" });
    setIcon(bIc, settings.privacyBlurMode ? "eye-off" : "eye");
    blurBtn.addEventListener("click", () => void this.controller.togglePrivacyBlur());

    // Theme override toggle (auto -> dark -> light)
    const themeBtn = right.createEl("button", {
      cls: "ch-term-btn",
      attr: {
        "aria-label": "Тема интерфейса",
        title: `Тема: ${settings.themeMode} (нажмите для переключения)`,
      },
    });
    const tIc = themeBtn.createSpan({ cls: "ch-mini-icon" });
    setIcon(
      tIc,
      settings.themeMode === "light"
        ? "sun"
        : settings.themeMode === "dark"
          ? "moon"
          : "contrast"
    );
    themeBtn.addEventListener("click", () => void this.controller.cycleThemeMode());

    // Refresh
    const refBtn = right.createEl("button", {
      cls: "ch-term-btn",
      attr: { "aria-label": "Обновить", title: "Перечитать папку задач" },
    });
    const rIc = refBtn.createSpan({ cls: "ch-mini-icon" });
    setIcon(rIc, "refresh-cw");
    refBtn.addEventListener("click", () => void this.controller.refreshData());
  }

  // ==================== STANDALONE POMODORO DOCK ====================

  private renderPomodoroDockContent(host: HTMLElement, snap: PomodoroSnapshot): void {
    host.empty();

    const inner = host.createDiv({ cls: "ch-pomo-inner" });

    // Phase tabs
    const phases = inner.createDiv({ cls: "ch-pomo-phases" });
    const phaseDefs: Array<[PomodoroPhase, string]> = [
      ["work", "ФОКУС"],
      ["shortBreak", "ПЕРЕРЫВ"],
      ["longBreak", "ДЛИННЫЙ"],
    ];
    for (const [id, label] of phaseDefs) {
      const btn = phases.createEl("button", {
        cls: snap.phase === id ? "ch-pomo-phase-btn is-active" : "ch-pomo-phase-btn",
        text: label,
      });
      btn.addEventListener("click", () => this.controller.pomodoroSwitchPhase(id));
    }

    // Center clock + cycle readout
    const readout = inner.createDiv({ cls: "ch-pomo-readout" });
    readout.createSpan({
      text: formatTimerMMSS(snap.remainingSec),
      cls: "ch-pomo-clock",
    });
    readout.createSpan({
      text: `${phaseLabelRu(snap.phase)} · ЦИКЛ ${String(snap.completedCycles % 4).padStart(2, "0")}/04`,
      cls: "ch-pomo-sub",
    });

    // Controls
    const ctrls = inner.createDiv({ cls: "ch-pomo-controls" });
    const toggleBtn = ctrls.createEl("button", {
      text: snap.running ? "ПАУЗА" : "СТАРТ",
      cls: "ch-btn ch-btn-primary ch-btn-sm",
    });
    toggleBtn.addEventListener("click", () => this.controller.pomodoroToggle());

    const resetBtn = ctrls.createEl("button", {
      text: "СБРОС",
      cls: "ch-btn ch-btn-sm",
    });
    resetBtn.addEventListener("click", () => this.controller.pomodoroReset());

    const skipBtn = ctrls.createEl("button", {
      text: "ДАЛЕЕ",
      cls: "ch-btn ch-btn-sm",
    });
    skipBtn.addEventListener("click", () => this.controller.pomodoroSkip());

    // Flat 3px monochrome progress bar
    const track = host.createDiv({ cls: "ch-progress-track" });
    const fill = track.createDiv({ cls: "ch-progress-fill" });
    fill.style.width = `${Math.round(snap.progress * 100)}%`;
  }

  // ==================== SIDEBAR ====================

  private renderSidebar(
    sidebar: HTMLElement,
    allTasks: TaskItem[],
    activeTasks: TaskItem[],
    settings: CheredSettings,
    now: Date
  ): void {
    const todayISO = formatDateISO(now);
    const inboxPath = this.controller.getInboxPath();
    const inboxFolderPrefix = inboxPath.replace(/\.md$/i, "") + "/";

    const navList = sidebar.createDiv({ cls: "ch-nav-group" });

    const inboxCount = activeTasks.filter(
      (t) => t.filePath === inboxPath || t.filePath.startsWith(inboxFolderPrefix)
    ).length;
    const overdueCount = activeTasks.filter((t) => isTaskOverdue(t, now)).length;
    const todayCount = activeTasks.filter(
      (t) => t.dueDate === todayISO || isTaskOverdue(t, now)
    ).length;
    const upcomingCount = activeTasks.filter(
      (t) => t.dueDate !== null && compareDateISO(t.dueDate, todayISO) >= 0
    ).length;
    const completedCount = allTasks.filter((t) => t.completed).length;

    const inboxRow = this.addNavItem(navList, {
      icon: "inbox",
      label: "Входящие",
      count: inboxCount,
      active: this.nav.kind === "inbox",
      onClick: () => this.selectNav({ kind: "inbox" }),
    });
    this.attachTaskDropTarget(inboxRow, async (task) => {
      await this.controller.moveTaskToFileAndSection(task, inboxPath, "");
    });

    const todayRow = this.addNavItem(navList, {
      icon: "calendar-check",
      label: "Сегодня",
      count: todayCount,
      alertBadge: overdueCount > 0,
      active: this.nav.kind === "today",
      onClick: () => this.selectNav({ kind: "today" }),
    });
    this.attachTaskDropTarget(todayRow, async (task) => {
      await this.controller.rescheduleTask(task, formatDateISO(startOfDay(new Date())));
    });

    this.addNavItem(navList, {
      icon: "calendar-days",
      label: "Предстоящее",
      count: upcomingCount,
      active: this.nav.kind === "upcoming",
      onClick: () => this.selectNav({ kind: "upcoming" }),
    });

    this.addNavItem(navList, {
      icon: "list",
      label: "Все задачи",
      count: activeTasks.length,
      active: this.nav.kind === "all",
      onClick: () => this.selectNav({ kind: "all" }),
    });

    this.addNavItem(navList, {
      icon: "check-square",
      label: "Выполненные",
      count: completedCount,
      active: this.nav.kind === "completed",
      onClick: () => this.selectNav({ kind: "completed" }),
    });

    if (settings.enableStats) {
      this.addNavItem(navList, {
        icon: "bar-chart-2",
        label: "Статистика",
        count: 0,
        active: this.nav.kind === "stats",
        onClick: () => this.selectNav({ kind: "stats" }),
      });
    }

    // === Favorites ===
    if (settings.favorites.length > 0) {
      const favHeader = sidebar.createDiv({ cls: "ch-section-header" });
      favHeader.createSpan({ text: "// избранное" });
      const favGroup = sidebar.createDiv({ cls: "ch-nav-group" });
      this.renderFavoritesSection(favGroup, settings, allTasks, activeTasks, now);
    }

    // === Projects & Folders ===
    const projHeader = sidebar.createDiv({ cls: "ch-section-header ch-root-dropzone" });
    projHeader.createSpan({ text: "// проекты" });
    projHeader.setAttr("title", "Перетащите сюда, чтобы вернуть в корень папки");

    projHeader.addEventListener("dragover", (ev) => {
      if (this.activeDrag?.kind !== "project") return;
      ev.preventDefault();
      projHeader.addClass("ch-drop-into");
    });
    projHeader.addEventListener("dragleave", () => projHeader.removeClass("ch-drop-into"));
    projHeader.addEventListener("drop", (ev) => {
      ev.preventDefault();
      projHeader.removeClass("ch-drop-into");
      if (this.activeDrag?.kind !== "project") return;
      const src = this.activeDrag.path;
      this.activeDrag = null;
      void this.controller.moveProjectNode(src, this.controller.getRootFolder());
    });

    const projBtns = projHeader.createDiv({ cls: "ch-section-actions" });
    const addFileBtn = projBtns.createEl("button", {
      cls: "ch-icon-btn",
      attr: { "aria-label": "Новый проект (.md)", title: "Новый проект (.md)" },
    });
    setIcon(addFileBtn, "file-plus");
    addFileBtn.addEventListener("click", () => {
      new CreateProjectModal(
        this.app,
        "file",
        this.controller.getRootFolder(),
        async (kind, rel) => await this.controller.createProject(kind, rel)
      ).open();
    });

    const addFolderBtn = projBtns.createEl("button", {
      cls: "ch-icon-btn",
      attr: { "aria-label": "Новая папка", title: "Новая папка" },
    });
    setIcon(addFolderBtn, "folder-plus");
    addFolderBtn.addEventListener("click", () => {
      new CreateProjectModal(
        this.app,
        "folder",
        this.controller.getRootFolder(),
        async (kind, rel) => await this.controller.createProject(kind, rel)
      ).open();
    });

    const treeWrap = sidebar.createDiv({ cls: "ch-nav-group" });
    const tree = this.controller.getProjectTree();
    if (tree.length === 0) {
      treeWrap.createDiv({
        text: "Создайте проект или папку",
        cls: "ch-empty-hint",
      });
    } else {
      this.renderProjectNodes(treeWrap, tree, 0, settings);
    }

    // === Saved Filters ===
    const filterHeader = sidebar.createDiv({ cls: "ch-section-header" });
    filterHeader.createSpan({ text: "// фильтры" });
    const addFilterBtn = filterHeader.createEl("button", {
      cls: "ch-icon-btn",
      attr: { "aria-label": "Новый фильтр", title: "Новый фильтр" },
    });
    setIcon(addFilterBtn, "plus");
    addFilterBtn.addEventListener("click", () => {
      new FilterEditorModal(this.app, null, async (f) => {
        await this.controller.saveFilter(f);
      }).open();
    });

    const filterGroup = sidebar.createDiv({ cls: "ch-nav-group" });
    for (const f of settings.savedFilters) {
      let count = 0;
      try {
        const compiled = compileFilterQuery(f.query);
        count = allTasks.filter((t) => compiled.matches(t, now)).length;
      } catch {
        count = 0;
      }

      const favObj: FavoriteItem = { kind: "filter", filterId: f.id };
      const isFav = this.controller.isFavorite(favObj);

      const row = this.addNavItem(filterGroup, {
        icon: "filter",
        label: f.name,
        count,
        active: this.nav.kind === "filter" && this.nav.filterId === f.id,
        starred: isFav,
        onClick: () => this.selectNav({ kind: "filter", filterId: f.id }),
      });

      row.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle(isFav ? "Убрать из избранного" : "В избранное")
            .setIcon("star")
            .onClick(() => void this.controller.toggleFavorite(favObj))
        );
        menu.addItem((item) =>
          item
            .setTitle("Редактировать фильтр")
            .setIcon("pencil")
            .onClick(() => {
              new FilterEditorModal(this.app, f, async (updated) => {
                await this.controller.saveFilter(updated);
              }).open();
            })
        );
        menu.addItem((item) =>
          item
            .setTitle("Удалить фильтр")
            .setIcon("trash")
            .onClick(() => {
              new ConfirmActionModal(
                this.app,
                "Удалить фильтр",
                `Фильтр «${f.name}» будет удалён.`,
                "Удалить",
                async () => {
                  if (this.nav.kind === "filter" && this.nav.filterId === f.id) {
                    this.nav = { kind: "today" };
                  }
                  await this.controller.deleteFilter(f.id);
                }
              ).open();
            })
        );
        menu.showAtMouseEvent(ev);
      });
    }

    // === Tags ===
    const tagCounts = new Map<string, number>();
    for (const t of activeTasks) {
      for (const tag of t.tags) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }
    if (tagCounts.size > 0) {
      const tagHeader = sidebar.createDiv({ cls: "ch-section-header" });
      tagHeader.createSpan({ text: "// теги" });
      const tagGroup = sidebar.createDiv({ cls: "ch-nav-group" });
      const sortedTags = Array.from(tagCounts.entries()).sort((a, b) =>
        a[0].localeCompare(b[0], "ru")
      );
      for (const [tag, count] of sortedTags) {
        const favObj: FavoriteItem = { kind: "tag", tag };
        const isFav = this.controller.isFavorite(favObj);
        const row = this.addNavItem(tagGroup, {
          icon: "hash",
          label: tag,
          count,
          starred: isFav,
          active: this.nav.kind === "tag" && this.nav.tag === tag,
          onClick: () => this.selectNav({ kind: "tag", tag }),
        });
        row.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
          const menu = new Menu();
          menu.addItem((item) =>
            item
              .setTitle(isFav ? "Убрать из избранного" : "В избранное")
              .setIcon("star")
              .onClick(() => void this.controller.toggleFavorite(favObj))
          );
          menu.showAtMouseEvent(ev);
        });
      }
    }
  }

  private renderFavoritesSection(
    group: HTMLElement,
    settings: CheredSettings,
    allTasks: TaskItem[],
    activeTasks: TaskItem[],
    now: Date
  ): void {
    const root = this.controller.getRootFolder();

    for (const fav of settings.favorites) {
      let row: HTMLElement | null = null;

      if (fav.kind === "project") {
        const meta = settings.projectMeta[fav.path] ?? {};
        const rel = fav.path.startsWith(`${root}/`)
          ? fav.path.slice(root.length + 1).replace(/\.md$/i, "")
          : fav.path;
        const label = rel.split("/").pop() ?? rel;
        const count = fav.isFolder
          ? activeTasks.filter((t) => t.filePath.startsWith(`${fav.path}/`)).length
          : activeTasks.filter((t) => t.filePath === fav.path).length;

        row = this.addNavItem(group, {
          icon: fav.isFolder ? "folder" : "file-text",
          glyph: meta.glyph,
          label,
          count,
          active:
            this.nav.kind === "project" &&
            this.nav.path === fav.path &&
            this.nav.isFolder === fav.isFolder,
          onClick: () =>
            this.selectNav({ kind: "project", path: fav.path, isFolder: fav.isFolder }),
        });

        if (!fav.isFolder) {
          this.attachTaskDropTarget(row, async (task) => {
            await this.controller.moveTaskToFileAndSection(task, fav.path, "");
          });
        }
      } else if (fav.kind === "filter") {
        const f = settings.savedFilters.find((x) => x.id === fav.filterId);
        if (!f) continue;
        let count = 0;
        try {
          const compiled = compileFilterQuery(f.query);
          count = allTasks.filter((t) => compiled.matches(t, now)).length;
        } catch {
          count = 0;
        }
        row = this.addNavItem(group, {
          icon: "filter",
          label: f.name,
          count,
          active: this.nav.kind === "filter" && this.nav.filterId === f.id,
          onClick: () => this.selectNav({ kind: "filter", filterId: f.id }),
        });
      } else if (fav.kind === "tag") {
        const count = activeTasks.filter((t) =>
          t.tags.some((tg) => tg === fav.tag || tg.startsWith(`${fav.tag}/`))
        ).length;
        row = this.addNavItem(group, {
          icon: "hash",
          label: fav.tag,
          count,
          active: this.nav.kind === "tag" && this.nav.tag === fav.tag,
          onClick: () => this.selectNav({ kind: "tag", tag: fav.tag }),
        });
      }

      if (row) {
        row.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
          const menu = new Menu();
          menu.addItem((item) =>
            item
              .setTitle("Убрать из избранного")
              .setIcon("star-off")
              .onClick(() => void this.controller.toggleFavorite(fav))
          );
          menu.showAtMouseEvent(ev);
        });
      }
    }
  }

  private renderProjectNodes(
    parentEl: HTMLElement,
    nodes: ProjectNode[],
    depth: number,
    settings: CheredSettings
  ): void {
    const siblingPaths = nodes.map((n) => n.path);

    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      const isFolder = node.kind === "folder";
      const meta = settings.projectMeta[node.path] ?? {};
      const favObj: FavoriteItem = { kind: "project", path: node.path, isFolder };
      const isFav = this.controller.isFavorite(favObj);

      const isActive =
        this.nav.kind === "project" &&
        this.nav.path === node.path &&
        this.nav.isFolder === isFolder;

      const row = parentEl.createDiv({
        cls: isActive ? "ch-nav-item ch-nav-active ch-draggable" : "ch-nav-item ch-draggable",
        attr: { draggable: "true" },
      });
      row.style.paddingLeft = `${10 + depth * 14}px`;

      if (isFolder) {
        const isCollapsed = this.collapsedFolders.has(node.path);
        const chevron = row.createSpan({ cls: "ch-chevron" });
        setIcon(chevron, isCollapsed ? "chevron-right" : "chevron-down");
        chevron.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (this.collapsedFolders.has(node.path)) {
            this.collapsedFolders.delete(node.path);
          } else {
            this.collapsedFolders.add(node.path);
          }
          this.render();
        });
      }

      if (meta.glyph) {
        row.createSpan({ text: meta.glyph, cls: "ch-nav-glyph" });
      } else {
        const iconEl = row.createSpan({ cls: "ch-nav-icon" });
        setIcon(
          iconEl,
          isFolder
            ? this.collapsedFolders.has(node.path)
              ? "folder"
              : "folder-open"
            : "file-text"
        );
      }

      row.createSpan({ text: node.name, cls: "ch-nav-label" });

      if (isFav) {
        const starEl = row.createSpan({ cls: "ch-nav-star" });
        setIcon(starEl, "star");
      }

      if (node.taskCount > 0) {
        row.createSpan({
          text: String(node.taskCount),
          cls: node.overdueCount > 0 ? "ch-nav-count ch-count-alert" : "ch-nav-count",
        });
      }

      const moreBtn = row.createEl("button", {
        cls: "ch-nav-more-btn",
        attr: { "aria-label": "Действия" },
      });
      setIcon(moreBtn, "more-horizontal");
      const openProjectMenu = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle(isFav ? "Убрать из избранного" : "В избранное")
            .setIcon("star")
            .onClick(() => void this.controller.toggleFavorite(favObj))
        );
        menu.addItem((item) =>
          item
            .setTitle("Выбрать маркер...")
            .setIcon("shapes")
            .onClick(() => {
              new ProjectAppearanceModal(this.app, node.name, meta, async (patch) => {
                await this.controller.setProjectMeta(node.path, patch);
              }).open();
            })
        );
        if (idx > 0) {
          menu.addItem((item) =>
            item
              .setTitle("Поднять выше")
              .setIcon("arrow-up")
              .onClick(
                () =>
                  void this.controller.reorderProjectNodes(
                    node.path,
                    siblingPaths[idx - 1],
                    "before",
                    siblingPaths
                  )
              )
          );
        }
        if (idx < nodes.length - 1) {
          menu.addItem((item) =>
            item
              .setTitle("Опустить ниже")
              .setIcon("arrow-down")
              .onClick(
                () =>
                  void this.controller.reorderProjectNodes(
                    node.path,
                    siblingPaths[idx + 1],
                    "after",
                    siblingPaths
                  )
              )
          );
        }
        menu.addItem((item) =>
          item
            .setTitle("Переместить в папку...")
            .setIcon("folder-input")
            .onClick(() => {
              new MoveProjectModal(
                this.app,
                node.name,
                node.path,
                this.controller.getProjectFolders(),
                async (targetFolder) => {
                  await this.controller.moveProjectNode(node.path, targetFolder);
                }
              ).open();
            })
        );
        menu.addItem((item) =>
          item
            .setTitle("Переименовать...")
            .setIcon("pencil")
            .onClick(() => {
              new RenameItemModal(
                this.app,
                isFolder ? "Переименовать папку" : "Переименовать проект",
                "Новое имя",
                node.name,
                async (newName) => {
                  await this.controller.renameProjectNode(node.path, newName);
                }
              ).open();
            })
        );
        menu.addItem((item) =>
          item
            .setTitle("Удалить в корзину")
            .setIcon("trash-2")
            .onClick(() => {
              new ConfirmActionModal(
                this.app,
                isFolder ? "Удалить папку" : "Удалить проект",
                `Переместить «${node.name}» в корзину?`,
                "В корзину",
                async () => {
                  await this.controller.trashProjectNode(node.path);
                }
              ).open();
            })
        );
        menu.showAtMouseEvent(ev);
      };

      moreBtn.addEventListener("click", openProjectMenu);
      row.addEventListener("contextmenu", openProjectMenu);
      row.addEventListener("click", () =>
        this.selectNav({ kind: "project", path: node.path, isFolder })
      );

      // Drag & Drop
      row.addEventListener("dragstart", (ev) => {
        this.activeDrag = { kind: "project", path: node.path, isFolder };
        row.addClass("ch-is-dragging");
        ev.dataTransfer?.setData("text/plain", node.path);
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
      });
      row.addEventListener("dragend", () => {
        this.activeDrag = null;
        row.removeClass("ch-is-dragging");
        this.clearDropClasses(row);
      });
      row.addEventListener("dragover", (ev) => {
        if (!this.activeDrag) return;
        if (this.activeDrag.kind === "task") {
          if (!isFolder) {
            ev.preventDefault();
            row.addClass("ch-drop-into");
          }
          return;
        }
        if (this.activeDrag.path === node.path) return;
        if (node.path.startsWith(`${this.activeDrag.path}/`)) return;

        ev.preventDefault();
        this.clearDropClasses(row);
        const rect = row.getBoundingClientRect();
        const relY = (ev.clientY - rect.top) / Math.max(1, rect.height);
        if (isFolder && relY >= 0.25 && relY <= 0.75) {
          row.addClass("ch-drop-into");
        } else if (relY < 0.5) {
          row.addClass("ch-drop-before");
        } else {
          row.addClass("ch-drop-after");
        }
      });
      row.addEventListener("dragleave", () => this.clearDropClasses(row));
      row.addEventListener("drop", (ev) => {
        ev.preventDefault();
        const dropInto = row.hasClass("ch-drop-into");
        const dropBefore = row.hasClass("ch-drop-before");
        this.clearDropClasses(row);

        const payload = this.activeDrag;
        this.activeDrag = null;
        if (!payload) return;

        if (payload.kind === "task" && !isFolder) {
          void this.controller.moveTaskToFileAndSection(payload.task, node.path, "");
          return;
        }
        if (payload.kind === "project") {
          if (payload.path === node.path || node.path.startsWith(`${payload.path}/`)) return;
          if (isFolder && dropInto) {
            void this.controller.moveProjectNode(payload.path, node.path);
            return;
          }
          const srcParent = this.parentDir(payload.path);
          const tgtParent = this.parentDir(node.path);
          if (srcParent !== tgtParent) {
            void this.controller.moveProjectNode(payload.path, tgtParent);
          } else {
            void this.controller.reorderProjectNodes(
              payload.path,
              node.path,
              dropBefore ? "before" : "after",
              siblingPaths
            );
          }
        }
      });

      if (isFolder && !this.collapsedFolders.has(node.path) && node.children.length > 0) {
        this.renderProjectNodes(parentEl, node.children, depth + 1, settings);
      }
    }
  }

  private parentDir(vaultPath: string): string {
    const idx = vaultPath.lastIndexOf("/");
    return idx > 0 ? vaultPath.slice(0, idx) : this.controller.getRootFolder();
  }

  private clearDropClasses(el: HTMLElement): void {
    el.removeClass("ch-drop-before", "ch-drop-after", "ch-drop-into");
  }

  private attachTaskDropTarget(
    el: HTMLElement,
    onDropTask: (task: TaskItem) => Promise<void>
  ): void {
    el.addEventListener("dragover", (ev) => {
      if (this.activeDrag?.kind !== "task") return;
      ev.preventDefault();
      el.addClass("ch-drop-into");
    });
    el.addEventListener("dragleave", () => el.removeClass("ch-drop-into"));
    el.addEventListener("drop", (ev) => {
      ev.preventDefault();
      el.removeClass("ch-drop-into");
      if (this.activeDrag?.kind !== "task") return;
      const t = this.activeDrag.task;
      this.activeDrag = null;
      void onDropTask(t);
    });
  }

  private addNavItem(
    parent: HTMLElement,
    opts: {
      icon: string;
      glyph?: string;
      label: string;
      count: number;
      active: boolean;
      alertBadge?: boolean;
      starred?: boolean;
      onClick: () => void;
    }
  ): HTMLElement {
    const row = parent.createDiv({
      cls: opts.active ? "ch-nav-item ch-nav-active" : "ch-nav-item",
    });
    if (opts.glyph) {
      row.createSpan({ text: opts.glyph, cls: "ch-nav-glyph" });
    } else {
      const ic = row.createSpan({ cls: "ch-nav-icon" });
      setIcon(ic, opts.icon);
    }
    row.createSpan({ text: opts.label, cls: "ch-nav-label" });
    if (opts.starred) {
      const st = row.createSpan({ cls: "ch-nav-star" });
      setIcon(st, "star");
    }
    if (opts.count > 0) {
      row.createSpan({
        text: String(opts.count),
        cls: opts.alertBadge ? "ch-nav-count ch-count-alert" : "ch-nav-count",
      });
    }
    row.addEventListener("click", opts.onClick);
    return row;
  }

  private selectNav(target: NavTarget): void {
    this.nav = target;
    this.sidebarOpenMobile = false;
    this.addingSubtaskForKey = null;
    this.addingKanbanSection = null;
    this.selectedUpcomingDate = null;
    this.render();
  }

  // ==================== FOCUS MODE WORKSPACE ====================

  private renderFocusWorkspace(
    main: HTMLElement,
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date
  ): void {
    const wrap = main.createDiv({ cls: "ch-focus-wrap" });

    const head = wrap.createDiv({ cls: "ch-focus-header" });
    const left = head.createDiv();
    left.createEl("h2", { text: "// режим фокуса_", cls: "ch-view-title" });
    left.createDiv({
      text: "Только просроченные, на сегодня и высокий приоритет (P1–P2).",
      cls: "ch-view-subtitle",
    });

    const exitBtn = head.createEl("button", {
      text: "ВЫХОД",
      cls: "ch-btn ch-btn-sm",
    });
    exitBtn.addEventListener("click", () => this.toggleFocusMode());

    const todayISO = formatDateISO(now);
    const focusTasks = this.sortTasks(
      allTasks.filter(
        (t) =>
          !t.completed &&
          (isTaskOverdue(t, now) || t.dueDate === todayISO || t.priority <= 2)
      )
    );

    if (focusTasks.length === 0) {
      const empty = wrap.createDiv({ cls: "ch-empty-state" });
      empty.createDiv({ text: "[OK] Срочных задач на сейчас нет.", cls: "ch-empty-text" });
      return;
    }

    const list = wrap.createDiv({ cls: "ch-task-list" });
    this.renderTaskListWithSubtasks(list, focusTasks, allTasks, settings, now, false);
  }

  // ==================== LOCAL STATS WORKSPACE ====================

  private renderStatsWorkspace(
    main: HTMLElement,
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date
  ): void {
    const report = computeLocalStats(allTasks, settings.dailyGoal, now);
    const wrap = main.createDiv({ cls: "ch-stats-wrap" });

    const head = wrap.createDiv({ cls: "ch-main-header" });
    const titleWrap = head.createDiv();
    titleWrap.createEl("h2", { text: "// статистика и ритм", cls: "ch-view-title" });
    titleWrap.createDiv({
      text: "Локальный расчёт по датам выполнения в Markdown. Без серверов.",
      cls: "ch-view-subtitle",
    });

    // 4 Monochrome Metric Tiles
    const grid = wrap.createDiv({ cls: "ch-stats-grid" });
    const metrics: Array<{ label: string; value: string; sub: string }> = [
      {
        label: "СЕГОДНЯ / ЦЕЛЬ",
        value: `${report.completedToday} / ${report.dailyGoal}`,
        sub: report.completedToday >= report.dailyGoal ? "[OK] Цель выполнена" : "В процессе",
      },
      {
        label: "СЕРИЯ ДНЕЙ",
        value: `${report.currentStreak}`,
        sub: `Рекорд: ${report.bestStreak}`,
      },
      {
        label: "ЗА НЕДЕЛЮ / МЕСЯЦ",
        value: `${report.completedThisWeek} / ${report.completedThisMonth}`,
        sub: `Всего закрыто: ${report.totalCompleted}`,
      },
      {
        label: "АКТИВНЫЕ / ПРОСРОЧЕНО",
        value: `${report.activeCount} / ${report.overdueCount}`,
        sub: report.overdueCount === 0 ? "[OK] Без долгов" : "[WARN] Есть просроченные",
      },
    ];

    for (const m of metrics) {
      const card = grid.createDiv({ cls: "ch-stat-card" });
      card.createDiv({ text: m.label, cls: "ch-stat-label" });
      card.createDiv({ text: m.value, cls: "ch-stat-value" });
      card.createDiv({ text: m.sub, cls: "ch-stat-sub" });
    }

    // Flat daily goal progress bar
    const goalBlock = wrap.createDiv({ cls: "ch-stat-panel" });
    const goalHead = goalBlock.createDiv({ cls: "ch-stat-panel-head" });
    goalHead.createSpan({ text: "// дневная цель" });
    goalHead.createSpan({
      text: `${Math.round(report.goalProgress * 100)}%`,
      cls: "ch-mono-num",
    });
    const track = goalBlock.createDiv({ cls: "ch-progress-track ch-progress-lg" });
    const fill = track.createDiv({ cls: "ch-progress-fill" });
    fill.style.width = `${Math.round(report.goalProgress * 100)}%`;

    // 12-Week Monochrome Heatmap
    const heatPanel = wrap.createDiv({ cls: "ch-stat-panel" });
    const heatHead = heatPanel.createDiv({ cls: "ch-stat-panel-head" });
    heatHead.createSpan({ text: "// ритм за 12 недель" });
    const legend = heatHead.createDiv({ cls: "ch-heat-legend" });
    legend.createSpan({ text: "0" });
    for (let lv = 0; lv <= 4; lv++) {
      legend.createSpan({ cls: `ch-heat-cell ch-heat-lv-${lv}` });
    }
    legend.createSpan({ text: `${report.dailyGoal}+` });

    const heatGrid = heatPanel.createDiv({ cls: "ch-heat-grid" });
    // Arrange as 12 columns (weeks) x 7 rows (Mon..Sun)
    for (let w = 0; w < 12; w++) {
      const col = heatGrid.createDiv({ cls: "ch-heat-col" });
      for (let d = 0; d < 7; d++) {
        const cell = report.heatmap[w * 7 + d];
        if (!cell) continue;
        col.createDiv({
          cls: cell.isFuture
            ? "ch-heat-cell ch-heat-future"
            : `ch-heat-cell ch-heat-lv-${cell.level}`,
          attr: {
            title: cell.isFuture
              ? cell.dateISO
              : `${cell.dateISO}: выполнено ${cell.count}`,
          },
        });
      }
    }

    // Top projects breakdown
    if (report.topProjects.length > 0) {
      const projPanel = wrap.createDiv({ cls: "ch-stat-panel" });
      projPanel
        .createDiv({ cls: "ch-stat-panel-head" })
        .createSpan({ text: "// нагрузка по проектам" });

      const table = projPanel.createDiv({ cls: "ch-proj-stats-list" });
      for (const p of report.topProjects) {
        const total = Math.max(1, p.active + p.completed);
        const pct = Math.round((p.completed / total) * 100);
        const row = table.createDiv({ cls: "ch-proj-stat-row" });
        const top = row.createDiv({ cls: "ch-proj-stat-top" });
        top.createSpan({ text: p.projectName, cls: "ch-proj-stat-name" });
        top.createSpan({
          text: `${p.completed}/${p.active + p.completed} (${pct}%)`,
          cls: "ch-mono-num ch-stat-sub",
        });
        const bar = row.createDiv({ cls: "ch-progress-track" });
        const barFill = bar.createDiv({ cls: "ch-progress-fill" });
        barFill.style.width = `${pct}%`;
      }
    }
  }

  // ==================== HEADER & QUICK ADD ====================

  private getViewTitle(): { title: string; subtitle?: string } {
    switch (this.nav.kind) {
      case "inbox":
        return { title: "Входящие" };
      case "today":
        return {
          title: "Сегодня",
          subtitle: formatDayHeadingRu(formatDateISO(new Date())),
        };
      case "upcoming":
        return { title: "Предстоящее" };
      case "all":
        return { title: "Все задачи" };
      case "completed":
        return { title: "Выполненные" };
      case "stats":
        return { title: "Статистика" };
      case "tag":
        return { title: `#${this.nav.tag}` };
      case "project": {
        const root = this.controller.getRootFolder();
        const rel = this.nav.path.startsWith(`${root}/`)
          ? this.nav.path.slice(root.length + 1).replace(/\.md$/i, "")
          : this.nav.path;
        return {
          title: rel,
          subtitle: this.nav.isFolder ? "Папка проектов" : "Файл проекта",
        };
      }
      case "filter": {
        const activeFilterId = this.nav.filterId;
        const f = this.controller
          .getSettings()
          .savedFilters.find((x) => x.id === activeFilterId);
        return {
          title: f?.name ?? "Фильтр",
          subtitle: f ? f.query : undefined,
        };
      }
    }
  }

  private renderMainHeader(main: HTMLElement, settings: CheredSettings): void {
    const header = main.createDiv({ cls: "ch-main-header" });

    const titleWrap = header.createDiv({ cls: "ch-title-wrap" });
    const { title, subtitle } = this.getViewTitle();
    titleWrap.createEl("h2", { text: `// ${title.toLowerCase()}`, cls: "ch-view-title" });
    if (subtitle) {
      titleWrap.createDiv({ text: subtitle, cls: "ch-view-subtitle" });
    }

    const controls = header.createDiv({ cls: "ch-header-controls" });

    // Archive completed tasks button on Completed view
    if (this.nav.kind === "completed") {
      const archBtn = controls.createEl("button", {
        text: "АРХИВИРОВАТЬ",
        cls: "ch-btn ch-btn-sm",
        attr: {
          title: `Перенести выполненные в ${this.controller.getRootFolder()}/${settings.archiveFolderName}/`,
        },
      });
      archBtn.addEventListener("click", () => {
        new ConfirmActionModal(
          this.app,
          "Архивировать выполненные",
          `Перенести завершённые задачи из активных проектов в ${this.controller.getRootFolder()}/${settings.archiveFolderName}/YYYY-MM.md?`,
          "Архивировать",
          async () => {
            await this.controller.archiveCompletedTasks();
          }
        ).open();
      });
    }

    // List <-> Kanban switcher & "+ Раздел"
    const activeProjectFile = this.getActiveProjectFilePath();
    if (activeProjectFile && settings.enableKanban) {
      const mode = this.getActiveViewMode();
      const seg = controls.createDiv({ cls: "ch-segmented" });

      const listBtn = seg.createEl("button", {
        cls: mode === "list" ? "ch-seg-btn is-active" : "ch-seg-btn",
        attr: { title: "Список", "aria-label": "Список" },
      });
      setIcon(listBtn, "list");
      listBtn.addEventListener("click", () => {
        void this.controller.setProjectMeta(activeProjectFile, { viewMode: "list" });
      });

      const boardBtn = seg.createEl("button", {
        cls: mode === "board" ? "ch-seg-btn is-active" : "ch-seg-btn",
        attr: { title: "Канбан по разделам ##", "aria-label": "Канбан" },
      });
      setIcon(boardBtn, "columns-3");
      boardBtn.addEventListener("click", () => {
        void this.controller.setProjectMeta(activeProjectFile, { viewMode: "board" });
      });

      const addSecBtn = controls.createEl("button", {
        cls: "ch-icon-btn",
        attr: { "aria-label": "Новый раздел", title: "Добавить раздел (##)" },
      });
      setIcon(addSecBtn, "layout-grid");
      addSecBtn.addEventListener("click", () => {
        new AddSectionModal(this.app, title, async (secName) => {
          await this.controller.addSectionToProject(activeProjectFile, secName);
        }).open();
      });
    }

    // Search
    const searchInput = controls.createEl("input", {
      type: "search",
      cls: "ch-search-input",
      placeholder: "Поиск...",
      value: this.searchText,
    });
    searchInput.addEventListener("input", () => {
      this.searchText = searchInput.value;
      this.renderTaskListOnly();
    });

    // Sort select
    if (this.getActiveViewMode() === "list") {
      const sortSelect = controls.createEl("select", {
        cls: "ch-sort-select",
        attr: { "aria-label": "Сортировка" },
      });
      const sortOpts: Array<[SortMode, string]> = [
        ["manual", "Вручную"],
        ["due", "По сроку"],
        ["priority", "По приоритету"],
        ["project", "По проекту"],
        ["title", "По названию"],
      ];
      for (const [val, label] of sortOpts) {
        const opt = sortSelect.createEl("option", { text: label, value: val });
        if (val === this.sortMode) opt.selected = true;
      }
      sortSelect.addEventListener("change", () => {
        this.sortMode = sortSelect.value as SortMode;
        this.renderTaskListOnly();
      });
    }
  }

  private renderQuickAddBar(main: HTMLElement, now: Date): void {
    const wrap = main.createDiv({ cls: "ch-quick-add-box" });
    const row = wrap.createDiv({ cls: "ch-quick-add-row" });

    row.createSpan({ text: "$", cls: "ch-prompt-char" });

    const input = row.createEl("input", {
      type: "text",
      cls: "ch-quick-input",
      placeholder:
        "Задача словами: Отчёт завтра в 15:00 напомнить за 30 мин каждый пн, ср p1 #работа",
      value: this.quickInputValue,
    });

    const addBtn = row.createEl("button", {
      text: "ДОБАВИТЬ",
      cls: "ch-btn ch-btn-primary ch-btn-sm",
    });

    const preview = wrap.createDiv({ cls: "ch-nlp-preview" });
    renderNlpPreviewBadges(preview, this.quickInputValue, now);

    input.addEventListener("input", () => {
      this.quickInputValue = input.value;
      renderNlpPreviewBadges(preview, this.quickInputValue, new Date());
    });

    const submit = async () => {
      const text = this.quickInputValue.trim();
      if (!text) return;
      const fallbackPath =
        this.nav.kind === "project" && !this.nav.isFolder
          ? this.nav.path
          : this.controller.getInboxPath();
      const defaults: { dueDate?: string; tag?: string } = {};
      if (this.nav.kind === "today") {
        defaults.dueDate = formatDateISO(startOfDay(new Date()));
      } else if (this.nav.kind === "upcoming" && this.selectedUpcomingDate) {
        defaults.dueDate = this.selectedUpcomingDate;
      } else if (this.nav.kind === "tag") {
        defaults.tag = this.nav.tag;
      }
      this.quickInputValue = "";
      input.value = "";
      preview.empty();
      await this.controller.addTaskFromNaturalInput(text, fallbackPath, undefined, defaults);
    };

    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void submit();
      }
    });
    addBtn.addEventListener("click", () => void submit());
  }

  // ==================== TASK AREA (LIST, UPCOMING STRIP, KANBAN) ====================

  private renderTaskArea(
    main: HTMLElement,
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date
  ): void {
    this.taskListHost = main.createDiv({ cls: "ch-task-area" });
    this.populateTaskArea(this.taskListHost, allTasks, settings, now);
  }

  private renderTaskListOnly(): void {
    if (!this.taskListHost) return;
    this.populateTaskArea(
      this.taskListHost,
      this.controller.getTasks(),
      this.controller.getSettings(),
      new Date()
    );
  }

  private populateTaskArea(
    host: HTMLElement,
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date
  ): void {
    host.empty();

    const activeProjectFile = this.getActiveProjectFilePath();
    const viewMode = this.getActiveViewMode();

    // === KANBAN BOARD ===
    if (activeProjectFile && viewMode === "board") {
      const fileTasks = this.applySearch(
        allTasks.filter((t) => !t.completed && t.filePath === activeProjectFile)
      );
      this.renderKanbanBoard(host, activeProjectFile, fileTasks, allTasks, settings, now);
      return;
    }

    const filtered = this.selectTasksForNav(allTasks, settings, now);
    const searched = this.applySearch(filtered);

    // === UPCOMING WITH MINI-CALENDAR 14-DAY STRIP ===
    if (this.nav.kind === "upcoming") {
      this.renderUpcomingDayStrip(host, searched, now);

      const visibleUpcoming = this.selectedUpcomingDate
        ? searched.filter((t) => t.dueDate === this.selectedUpcomingDate)
        : searched;

      if (visibleUpcoming.length === 0) {
        const empty = host.createDiv({ cls: "ch-empty-state" });
        empty.createDiv({
          text: this.selectedUpcomingDate
            ? `На ${this.selectedUpcomingDate} задач нет.`
            : "Запланированных задач нет.",
          cls: "ch-empty-text",
        });
        return;
      }

      const groups = new Map<string, TaskItem[]>();
      const sorted = this.sortTasks(visibleUpcoming);
      for (const t of sorted) {
        const key = t.dueDate ?? "no-date";
        const arr = groups.get(key) ?? [];
        arr.push(t);
        groups.set(key, arr);
      }
      const keys = Array.from(groups.keys()).sort((a, b) => compareDateISO(a, b));
      for (const dateKey of keys) {
        const items = groups.get(dateKey) ?? [];
        const secHead = host.createDiv({ cls: "ch-group-header" });
        secHead.createSpan({
          text: `${formatDayHeadingRu(dateKey, now)} · ${items.length}`,
        });
        this.attachTaskDropTarget(secHead, async (task) => {
          await this.controller.rescheduleTask(task, dateKey);
        });
        const list = host.createDiv({ cls: "ch-task-list" });
        this.renderTaskListWithSubtasks(list, items, allTasks, settings, now, false);
      }
      return;
    }

    // === PROJECT FILE LIST VIEW WITH SECTIONS (##) — render BEFORE empty-state check so empty sections stay visible & editable! ===
    if (activeProjectFile && (this.nav.kind === "project" || this.nav.kind === "inbox")) {
      const sections = this.controller.getSectionsForFile(activeProjectFile);
      if (sections.length > 0) {
        const unsectioned = this.sortTasks(searched.filter((t) => !t.section));
        if (unsectioned.length > 0) {
          const list = host.createDiv({ cls: "ch-task-list" });
          this.renderTaskListWithSubtasks(list, unsectioned, allTasks, settings, now, true);
        }
        for (let sIdx = 0; sIdx < sections.length; sIdx++) {
          const sec = sections[sIdx];
          const secTasks = this.sortTasks(searched.filter((t) => t.section === sec));
          const secHead = host.createDiv({ cls: "ch-group-header ch-section-dropzone" });
          secHead.createSpan({ text: `// ${sec} · ${secTasks.length}` });

          const secActions = secHead.createDiv({ cls: "ch-section-head-actions" });
          const secMenuBtn = secActions.createEl("button", {
            cls: "ch-icon-btn",
            attr: { "aria-label": "Действия раздела", title: "Управление разделом" },
          });
          setIcon(secMenuBtn, "more-horizontal");
          secMenuBtn.addEventListener("click", (ev) =>
            this.openSectionMenu(ev, activeProjectFile, sec, sIdx, sections.length, secTasks.length)
          );
          secHead.addEventListener("contextmenu", (ev) =>
            this.openSectionMenu(ev, activeProjectFile, sec, sIdx, sections.length, secTasks.length)
          );

          this.attachTaskDropTarget(secHead, async (task) => {
            await this.controller.moveTaskToFileAndSection(task, activeProjectFile, sec);
          });
          const list = host.createDiv({ cls: "ch-task-list" });
          if (secTasks.length === 0) {
            list.createDiv({ text: "Нет задач в разделе", cls: "ch-empty-section-hint" });
          } else {
            this.renderTaskListWithSubtasks(list, secTasks, allTasks, settings, now, true);
          }
        }
        return;
      }
    }

    if (searched.length === 0) {
      const empty = host.createDiv({ cls: "ch-empty-state" });
      empty.createDiv({
        text: this.searchText.trim()
          ? "По запросу ничего не найдено."
          : "Список пуст. Добавьте задачу в строке выше.",
        cls: "ch-empty-text",
      });
      return;
    }

    // === TODAY ===
    if (this.nav.kind === "today") {
      const overdue = this.sortTasks(searched.filter((t) => isTaskOverdue(t, now)));
      const todayOnly = this.sortTasks(searched.filter((t) => !isTaskOverdue(t, now)));

      if (overdue.length > 0) {
        const secHead = host.createDiv({ cls: "ch-group-header ch-group-overdue" });
        secHead.createSpan({ text: `[OVERDUE] ПРОСРОЧЕНО · ${overdue.length}` });
        const rescheduleAllBtn = secHead.createEl("button", {
          text: "ПЕРЕНЕСТИ НА СЕГОДНЯ",
          cls: "ch-link-btn",
        });
        rescheduleAllBtn.addEventListener("click", () => {
          void this.controller.rescheduleOverdueToToday(overdue);
        });
        const list = host.createDiv({ cls: "ch-task-list" });
        this.renderTaskListWithSubtasks(list, overdue, allTasks, settings, now, false);
      }

      if (todayOnly.length > 0) {
        const secHead = host.createDiv({ cls: "ch-group-header" });
        secHead.createSpan({ text: `НА СЕГОДНЯ · ${todayOnly.length}` });
        const list = host.createDiv({ cls: "ch-task-list" });
        this.renderTaskListWithSubtasks(list, todayOnly, allTasks, settings, now, false);
      }
      return;
    }

    // === STANDARD LIST ===
    const sorted = this.sortTasks(searched);
    const list = host.createDiv({ cls: "ch-task-list" });
    this.renderTaskListWithSubtasks(
      list,
      sorted,
      allTasks,
      settings,
      now,
      Boolean(activeProjectFile)
    );
  }

  /**
   * 14-day monochrome interactive mini-calendar strip with drag-and-drop rescheduling.
   */
  private renderUpcomingDayStrip(
    host: HTMLElement,
    upcomingTasks: TaskItem[],
    now: Date
  ): void {
    const strip = host.createDiv({ cls: "ch-day-strip" });
    const today = startOfDay(now);

    const countsByDate = new Map<string, number>();
    for (const t of upcomingTasks) {
      if (t.dueDate) {
        countsByDate.set(t.dueDate, (countsByDate.get(t.dueDate) ?? 0) + 1);
      }
    }

    for (let i = 0; i < 14; i++) {
      const d = addDays(today, i);
      const iso = formatDateISO(d);
      const wd = RU_WD_UPPER[getIsoWeekday(d)];
      const cnt = countsByDate.get(iso) ?? 0;
      const isSelected = this.selectedUpcomingDate === iso;

      const tile = strip.createDiv({
        cls: [
          "ch-day-tile",
          i === 0 ? "is-today" : "",
          isSelected ? "is-selected" : "",
          cnt > 0 ? "has-tasks" : "",
        ]
          .filter(Boolean)
          .join(" "),
        attr: { title: `${iso} · задач: ${cnt} (клик — фильтр, drag — перенос)` },
      });

      tile.createDiv({ text: wd, cls: "ch-day-wd" });
      tile.createDiv({ text: String(d.getDate()).padStart(2, "0"), cls: "ch-day-num" });
      tile.createDiv({
        text: cnt > 0 ? String(cnt) : "·",
        cls: cnt > 0 ? "ch-day-load is-busy" : "ch-day-load",
      });

      tile.addEventListener("click", () => {
        this.selectedUpcomingDate = this.selectedUpcomingDate === iso ? null : iso;
        this.renderTaskListOnly();
      });

      this.attachTaskDropTarget(tile, async (task) => {
        await this.controller.rescheduleTask(task, iso);
      });
    }
  }

  private renderKanbanBoard(
    host: HTMLElement,
    filePath: string,
    fileTasks: TaskItem[],
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date
  ): void {
    const board = host.createDiv({ cls: "ch-kanban-board" });
    const sections = this.controller.getSectionsForFile(filePath);
    const unsectionedTasks = fileTasks.filter((t) => !t.section && t.parentLine === null);

    const columns: Array<{ section: string; label: string }> = [];
    if (unsectionedTasks.length > 0 || sections.length === 0) {
      columns.push({ section: "", label: "Без раздела" });
    }
    for (const s of sections) {
      columns.push({ section: s, label: s });
    }

    for (const col of columns) {
      const colTasks = fileTasks.filter(
        (t) => t.section === col.section && t.parentLine === null
      );
      const colEl = board.createDiv({ cls: "ch-kanban-col" });

      colEl.addEventListener("dragover", (ev) => {
        if (this.activeDrag?.kind !== "task") return;
        ev.preventDefault();
        colEl.addClass("ch-kanban-col-drop");
      });
      colEl.addEventListener("dragleave", () => colEl.removeClass("ch-kanban-col-drop"));
      colEl.addEventListener("drop", (ev) => {
        ev.preventDefault();
        colEl.removeClass("ch-kanban-col-drop");
        if (this.activeDrag?.kind !== "task") return;
        const t = this.activeDrag.task;
        this.activeDrag = null;
        void this.controller.moveTaskToFileAndSection(t, filePath, col.section);
      });

      const colHead = colEl.createDiv({ cls: "ch-kanban-col-header" });
      colHead.createSpan({ text: `// ${col.label}`, cls: "ch-kanban-col-title" });
      const colRight = colHead.createDiv({ cls: "ch-kanban-col-right" });
      colRight.createSpan({ text: String(colTasks.length), cls: "ch-nav-count" });

      if (col.section) {
        const secIdx = sections.indexOf(col.section);
        const colMenuBtn = colRight.createEl("button", {
          cls: "ch-icon-btn",
          attr: { "aria-label": "Действия раздела", title: "Управление разделом" },
        });
        setIcon(colMenuBtn, "more-horizontal");
        colMenuBtn.addEventListener("click", (ev) =>
          this.openSectionMenu(
            ev,
            filePath,
            col.section,
            secIdx,
            sections.length,
            colTasks.length
          )
        );
        colHead.addEventListener("contextmenu", (ev) =>
          this.openSectionMenu(
            ev,
            filePath,
            col.section,
            secIdx,
            sections.length,
            colTasks.length
          )
        );
      }

      const cardsWrap = colEl.createDiv({ cls: "ch-kanban-cards" });
      for (const task of colTasks) {
        this.renderTaskCardWithChildren(cardsWrap, task, allTasks, settings, now, true);
      }

      const colKey = `${filePath}::${col.section}`;
      if (this.addingKanbanSection === colKey) {
        const inlineForm = colEl.createDiv({ cls: "ch-inline-add-form" });
        const inp = inlineForm.createEl("input", {
          type: "text",
          cls: "ch-inline-subtask-input",
          placeholder: "Новая задача (можно со сроком словами)...",
        });
        const submit = async () => {
          const val = inp.value.trim();
          this.addingKanbanSection = null;
          if (val) {
            await this.controller.addTaskFromNaturalInput(val, filePath, col.section);
          } else {
            this.renderTaskListOnly();
          }
        };
        inp.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            void submit();
          } else if (ev.key === "Escape") {
            this.addingKanbanSection = null;
            this.renderTaskListOnly();
          }
        });
        const btns = inlineForm.createDiv({ cls: "ch-inline-form-btns" });
        const okBtn = btns.createEl("button", {
          text: "Добавить",
          cls: "ch-btn ch-btn-primary ch-btn-sm",
        });
        okBtn.addEventListener("click", () => void submit());
        const cancelBtn = btns.createEl("button", {
          text: "Отмена",
          cls: "ch-btn ch-btn-sm",
        });
        cancelBtn.addEventListener("click", () => {
          this.addingKanbanSection = null;
          this.renderTaskListOnly();
        });
        window.setTimeout(() => inp.focus(), 10);
      } else {
        const addBtn = colEl.createEl("button", {
          cls: "ch-kanban-add-btn",
          text: "+ Задача",
        });
        addBtn.addEventListener("click", () => {
          this.addingKanbanSection = colKey;
          this.renderTaskListOnly();
        });
      }
    }

    const addColBtn = board.createEl("button", {
      cls: "ch-kanban-new-col-btn",
      text: "+ Новый раздел",
    });
    addColBtn.addEventListener("click", () => {
      const { title } = this.getViewTitle();
      new AddSectionModal(this.app, title, async (secName) => {
        await this.controller.addSectionToProject(filePath, secName);
      }).open();
    });
  }

  private renderTaskListWithSubtasks(
    list: HTMLElement,
    visibleTasks: TaskItem[],
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date,
    allowSameFileReorder: boolean
  ): void {
    const visibleKeySet = new Set(visibleTasks.map((t) => `${t.filePath}:${t.line}`));
    const rendered = new Set<string>();

    for (const task of visibleTasks) {
      const key = `${task.filePath}:${task.line}`;
      if (rendered.has(key)) continue;

      if (
        task.parentLine !== null &&
        visibleKeySet.has(`${task.filePath}:${task.parentLine}`)
      ) {
        continue;
      }

      this.renderTaskCardWithChildren(
        list,
        task,
        allTasks,
        settings,
        now,
        allowSameFileReorder,
        rendered
      );
    }
  }

  private renderTaskCardWithChildren(
    list: HTMLElement,
    task: TaskItem,
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date,
    allowSameFileReorder: boolean,
    renderedSet?: Set<string>
  ): void {
    const key = `${task.filePath}:${task.line}`;
    renderedSet?.add(key);

    const allDirectChildren = allTasks.filter(
      (t) => t.filePath === task.filePath && t.parentLine === task.line
    );
    const activeChildren = allDirectChildren.filter((t) => !t.completed);
    const doneChildrenCount = allDirectChildren.length - activeChildren.length;
    const isCollapsed = this.collapsedParents.has(key);

    this.renderTaskCard(list, task, settings, now, {
      allowSameFileReorder,
      totalChildren: allDirectChildren.length,
      doneChildren: doneChildrenCount,
      isCollapsed,
      onToggleCollapse: () => {
        if (this.collapsedParents.has(key)) {
          this.collapsedParents.delete(key);
        } else {
          this.collapsedParents.add(key);
        }
        this.renderTaskListOnly();
      },
    });

    if (this.addingSubtaskForKey === key) {
      const subForm = list.createDiv({ cls: "ch-inline-subtask-form" });
      subForm.style.marginLeft = `${Math.min(task.indentLevel + 1, 4) * 20}px`;
      const inp = subForm.createEl("input", {
        type: "text",
        cls: "ch-inline-subtask-input",
        placeholder: "Новая подзадача (даты, приоритет, #теги)...",
      });
      const submit = async () => {
        const val = inp.value.trim();
        this.addingSubtaskForKey = null;
        if (val) {
          this.collapsedParents.delete(key);
          await this.controller.addSubtaskFromNaturalInput(task, val);
        } else {
          this.renderTaskListOnly();
        }
      };
      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          void submit();
        } else if (ev.key === "Escape") {
          this.addingSubtaskForKey = null;
          this.renderTaskListOnly();
        }
      });
      const okBtn = subForm.createEl("button", {
        text: "Добавить",
        cls: "ch-btn ch-btn-primary ch-btn-sm",
      });
      okBtn.addEventListener("click", () => void submit());
      const cancelBtn = subForm.createEl("button", {
        text: "Отмена",
        cls: "ch-btn ch-btn-sm",
      });
      cancelBtn.addEventListener("click", () => {
        this.addingSubtaskForKey = null;
        this.renderTaskListOnly();
      });
      window.setTimeout(() => inp.focus(), 10);
    }

    if (!isCollapsed && allDirectChildren.length > 0) {
      const childrenToRender =
        this.nav.kind === "completed" ? allDirectChildren : activeChildren;
      for (const child of childrenToRender) {
        this.renderTaskCardWithChildren(
          list,
          child,
          allTasks,
          settings,
          now,
          allowSameFileReorder,
          renderedSet
        );
      }
    }
  }

  private renderTaskCard(
    list: HTMLElement,
    task: TaskItem,
    settings: CheredSettings,
    now: Date,
    opts: {
      allowSameFileReorder: boolean;
      totalChildren: number;
      doneChildren: number;
      isCollapsed: boolean;
      onToggleCollapse: () => void;
    }
  ): void {
    const taskKey = `${task.filePath}:${task.line}`;
    const card = list.createDiv({
      cls: task.completed
        ? "ch-task-card ch-task-completed ch-draggable"
        : "ch-task-card ch-draggable",
      attr: { draggable: "true" },
    });

    if (task.indentLevel > 0) {
      card.style.marginLeft = `${Math.min(task.indentLevel, 4) * 20}px`;
      card.addClass("ch-subtask-card");
    }

    card.addEventListener("dragstart", (ev) => {
      ev.stopPropagation();
      this.activeDrag = { kind: "task", task };
      card.addClass("ch-is-dragging");
      ev.dataTransfer?.setData("text/plain", task.title);
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
    });
    card.addEventListener("dragend", () => {
      this.activeDrag = null;
      card.removeClass("ch-is-dragging");
      this.clearDropClasses(card);
    });

    if (opts.allowSameFileReorder) {
      card.addEventListener("dragover", (ev) => {
        if (this.activeDrag?.kind !== "task") return;
        const src = this.activeDrag.task;
        if (src.filePath !== task.filePath || src.line === task.line) return;
        ev.preventDefault();
        this.clearDropClasses(card);
        const rect = card.getBoundingClientRect();
        const isTop = ev.clientY - rect.top < rect.height / 2;
        card.addClass(isTop ? "ch-drop-before" : "ch-drop-after");
      });
      card.addEventListener("dragleave", () => this.clearDropClasses(card));
      card.addEventListener("drop", (ev) => {
        if (this.activeDrag?.kind !== "task") return;
        const src = this.activeDrag.task;
        if (src.filePath !== task.filePath || src.line === task.line) return;
        ev.preventDefault();
        ev.stopPropagation();
        const before = card.hasClass("ch-drop-before");
        this.clearDropClasses(card);
        this.activeDrag = null;
        void this.controller.reorderTaskInFile(src, task, before ? "before" : "after");
      });
    }

    this.attachMobileSwipe(card, task);

    if (opts.totalChildren > 0) {
      const chev = card.createEl("button", {
        cls: "ch-subtask-chevron",
        attr: {
          "aria-label": opts.isCollapsed ? "Развернуть подзадачи" : "Свернуть подзадачи",
        },
      });
      setIcon(chev, opts.isCollapsed ? "chevron-right" : "chevron-down");
      chev.addEventListener("click", (ev) => {
        ev.stopPropagation();
        opts.onToggleCollapse();
      });
    }

    // Strict monochrome geometric checkbox (priority encoded via border weight & style)
    const checkBtn = card.createEl("button", {
      cls: `ch-checkbox ch-prio-${task.priority}${task.completed ? " is-checked" : ""}`,
      attr: {
        "aria-label": task.completed ? "Вернуть в активные" : "Выполнить задачу",
      },
    });
    if (task.completed) {
      setIcon(checkBtn, "check");
    }
    checkBtn.addEventListener("click", () => {
      void this.controller.toggleTask(task);
    });

    const body = card.createDiv({ cls: "ch-task-body" });
    const isMasked =
      settings.privacyBlurMode || hasSensitiveTag(task.tags, settings.sensitiveTags);

    const titleEl = body.createDiv({
      cls: isMasked ? "ch-task-title ch-blurred-text" : "ch-task-title",
    });
    this.renderTextWithWikilinks(titleEl, task.title || "(без названия)", task.filePath);
    titleEl.addEventListener("dblclick", () => this.openEditModal(task));

    if (task.descriptionLines.length > 0) {
      const isDescExpanded = this.expandedDescriptions.has(taskKey);
      const descToggle = body.createDiv({
        cls: isMasked ? "ch-desc-box ch-blurred-text" : "ch-desc-box",
      });
      if (!isDescExpanded) {
        const ic = descToggle.createSpan({ cls: "ch-mini-icon" });
        setIcon(ic, "align-left");
        const firstLine = task.descriptionLines[0];
        const preview =
          task.descriptionLines.length > 1
            ? `${firstLine} (+${task.descriptionLines.length - 1})`
            : firstLine;
        const previewSpan = descToggle.createSpan({ cls: "ch-desc-preview" });
        this.renderTextWithWikilinks(previewSpan, preview, task.filePath);
      } else {
        for (const dLine of task.descriptionLines) {
          const lineEl = descToggle.createDiv({ cls: "ch-desc-line" });
          this.renderTextWithWikilinks(lineEl, dLine, task.filePath);
        }
      }
      descToggle.addEventListener("click", (ev) => {
        if ((ev.target as HTMLElement)?.hasClass?.("ch-wikilink")) return;
        if (this.expandedDescriptions.has(taskKey)) {
          this.expandedDescriptions.delete(taskKey);
        } else {
          this.expandedDescriptions.add(taskKey);
        }
        this.renderTaskListOnly();
      });
    }

    const meta = body.createDiv({ cls: "ch-task-meta" });

    if (opts.totalChildren > 0) {
      const subChip = meta.createSpan({ cls: "ch-meta-chip ch-clickable" });
      const ic = subChip.createSpan({ cls: "ch-mini-icon" });
      setIcon(ic, "git-branch");
      subChip.createSpan({ text: `${opts.doneChildren}/${opts.totalChildren}` });
      subChip.addEventListener("click", () => opts.onToggleCollapse());
    }

    if (task.dueDate) {
      const formatted = formatDueDateRu(task.dueDate, task.dueTime, now);
      const dueChip = meta.createSpan({
        cls: `ch-meta-chip ch-due-${formatted.state}`,
      });
      const ic = dueChip.createSpan({ cls: "ch-mini-icon" });
      setIcon(ic, "calendar");
      dueChip.createSpan({
        text: formatted.state === "overdue" ? `[OVERDUE] ${formatted.text}` : formatted.text,
      });
    }

    if (task.recurrence) {
      const recChip = meta.createSpan({ cls: "ch-meta-chip" });
      const ic = recChip.createSpan({ cls: "ch-mini-icon" });
      setIcon(ic, "repeat");
      recChip.createSpan({ text: formatRecurrenceRu(task.recurrence) });
    }

    for (const rem of task.reminders) {
      const remChip = meta.createSpan({ cls: "ch-meta-chip" });
      const ic = remChip.createSpan({ cls: "ch-mini-icon" });
      setIcon(ic, "bell");
      remChip.createSpan({ text: formatReminderBadgeRu(rem) });
    }

    if (task.priority < 4) {
      meta.createSpan({
        text: `[P${task.priority}]`,
        cls: `ch-meta-chip ch-prio-tag-${task.priority}`,
      });
    }

    for (const tag of task.tags) {
      const tagChip = meta.createSpan({
        text: `#${tag}`,
        cls: "ch-meta-chip ch-clickable",
      });
      tagChip.addEventListener("click", () => this.selectNav({ kind: "tag", tag }));
    }

    if (!(this.nav.kind === "project" && !this.nav.isFolder && this.nav.path === task.filePath)) {
      const projChip = meta.createSpan({
        cls: "ch-meta-chip ch-clickable",
      });
      const ic = projChip.createSpan({ cls: "ch-mini-icon" });
      setIcon(ic, "folder");
      projChip.createSpan({
        text: task.section ? `${task.projectName} / ${task.section}` : task.projectName,
      });
      projChip.addEventListener("click", () =>
        this.selectNav({ kind: "project", path: task.filePath, isFolder: false })
      );
    }

    const actions = card.createDiv({ cls: "ch-task-actions" });

    const dateBtn = actions.createEl("button", {
      cls: "ch-icon-btn",
      attr: { "aria-label": "Перенести срок", title: "Перенести срок" },
    });
    setIcon(dateBtn, "calendar-clock");
    dateBtn.addEventListener("click", (ev) => {
      const menu = new Menu();
      const today = startOfDay(new Date());
      menu.addItem((item) =>
        item
          .setTitle("Сегодня")
          .setIcon("sun")
          .onClick(() => void this.controller.rescheduleTask(task, formatDateISO(today)))
      );
      menu.addItem((item) =>
        item
          .setTitle("Завтра")
          .setIcon("sunrise")
          .onClick(
            () => void this.controller.rescheduleTask(task, formatDateISO(addDays(today, 1)))
          )
      );
      menu.addItem((item) =>
        item
          .setTitle("Через неделю")
          .setIcon("calendar-plus")
          .onClick(
            () => void this.controller.rescheduleTask(task, formatDateISO(addDays(today, 7)))
          )
      );
      menu.addItem((item) =>
        item
          .setTitle("Убрать срок")
          .setIcon("calendar-off")
          .onClick(() => void this.controller.rescheduleTask(task, null))
      );
      menu.showAtMouseEvent(ev);
    });

    const editBtn = actions.createEl("button", {
      cls: "ch-icon-btn",
      attr: { "aria-label": "Редактировать", title: "Редактировать" },
    });
    setIcon(editBtn, "pencil");
    editBtn.addEventListener("click", () => this.openEditModal(task));

    const moreBtn = actions.createEl("button", {
      cls: "ch-icon-btn",
      attr: { "aria-label": "Ещё", title: "Ещё действия" },
    });
    setIcon(moreBtn, "more-horizontal");
    moreBtn.addEventListener("click", (ev) => {
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle("Добавить подзадачу")
          .setIcon("list-plus")
          .onClick(() => {
            this.addingSubtaskForKey = taskKey;
            this.renderTaskListOnly();
          })
      );
      menu.addItem((item) =>
        item
          .setTitle("Открыть в Markdown")
          .setIcon("external-link")
          .onClick(() => void this.controller.openTaskNote(task))
      );
      menu.addItem((item) =>
        item
          .setTitle("Удалить задачу")
          .setIcon("trash-2")
          .onClick(() => {
            new ConfirmActionModal(
              this.app,
              "Удалить задачу",
              opts.totalChildren > 0
                ? `Удалить задачу и её подзадачи (${opts.totalChildren}) из ${task.projectName}.md?`
                : `Удалить строку из файла ${task.projectName}.md?`,
              "Удалить",
              async () => {
                await this.controller.deleteTask(task);
              }
            ).open();
          })
      );
      menu.showAtMouseEvent(ev);
    });
  }

  private renderTextWithWikilinks(
    parent: HTMLElement,
    text: string,
    sourceFilePath: string
  ): void {
    const segments = parseWikilinkSegments(text);
    for (const seg of segments) {
      if (seg.type === "text") {
        parent.appendText(seg.text);
      } else {
        const linkEl = parent.createSpan({
          text: seg.display,
          cls: "ch-wikilink",
          attr: { title: `Открыть: ${seg.target}` },
        });
        linkEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void this.controller.openWikilink(seg.target, sourceFilePath);
        });
      }
    }
  }

  private attachMobileSwipe(card: HTMLElement, task: TaskItem): void {
    let startX = 0;
    let startY = 0;
    let deltaX = 0;
    let tracking = false;

    card.addEventListener(
      "touchstart",
      (ev) => {
        if (ev.touches.length !== 1) return;
        startX = ev.touches[0].clientX;
        startY = ev.touches[0].clientY;
        deltaX = 0;
        tracking = true;
      },
      { passive: true }
    );

    card.addEventListener(
      "touchmove",
      (ev) => {
        if (!tracking || ev.touches.length !== 1) return;
        const dx = ev.touches[0].clientX - startX;
        const dy = ev.touches[0].clientY - startY;
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(deltaX) < 12) {
          tracking = false;
          card.style.transform = "";
          card.removeClass("ch-swipe-complete", "ch-swipe-postpone");
          return;
        }
        deltaX = Math.max(-110, Math.min(110, dx));
        if (Math.abs(deltaX) > 16) {
          card.style.transform = `translateX(${deltaX}px)`;
          card.toggleClass("ch-swipe-complete", deltaX > 45);
          card.toggleClass("ch-swipe-postpone", deltaX < -45);
        }
      },
      { passive: true }
    );

    const finish = () => {
      if (!tracking) return;
      tracking = false;
      const finalDx = deltaX;
      card.style.transform = "";
      card.removeClass("ch-swipe-complete", "ch-swipe-postpone");

      if (finalDx > 75) {
        void this.controller.toggleTask(task);
      } else if (finalDx < -75) {
        const tomorrowISO = formatDateISO(addDays(startOfDay(new Date()), 1));
        void this.controller.rescheduleTask(task, tomorrowISO);
        new Notice("Перенесено на завтра.");
      }
    };

    card.addEventListener("touchend", finish, { passive: true });
    card.addEventListener("touchcancel", finish, { passive: true });
  }

  private selectTasksForNav(
    allTasks: TaskItem[],
    settings: CheredSettings,
    now: Date
  ): TaskItem[] {
    const todayISO = formatDateISO(now);
    const inboxPath = this.controller.getInboxPath();
    const inboxFolderPrefix = inboxPath.replace(/\.md$/i, "") + "/";

    switch (this.nav.kind) {
      case "inbox":
        return allTasks.filter(
          (t) =>
            !t.completed &&
            (t.filePath === inboxPath || t.filePath.startsWith(inboxFolderPrefix))
        );
      case "today":
        return allTasks.filter(
          (t) => !t.completed && (t.dueDate === todayISO || isTaskOverdue(t, now))
        );
      case "upcoming":
        return allTasks.filter(
          (t) =>
            !t.completed &&
            t.dueDate !== null &&
            compareDateISO(t.dueDate, todayISO) >= 0
        );
      case "all":
        return allTasks.filter((t) => !t.completed);
      case "completed":
        return allTasks.filter((t) => t.completed);
      case "stats":
        return [];
      case "tag": {
        const target = this.nav.tag;
        return allTasks.filter(
          (t) =>
            !t.completed &&
            t.tags.some((tg) => tg === target || tg.startsWith(`${target}/`))
        );
      }
      case "project": {
        const p = this.nav.path;
        if (this.nav.isFolder) {
          return allTasks.filter(
            (t) => !t.completed && t.filePath.startsWith(`${p}/`)
          );
        }
        return allTasks.filter((t) => !t.completed && t.filePath === p);
      }
      case "filter": {
        const activeFilterId = this.nav.filterId;
        const filter = settings.savedFilters.find((x) => x.id === activeFilterId);
        if (!filter) return [];
        try {
          const compiled = compileFilterQuery(filter.query);
          return allTasks.filter((t) => compiled.matches(t, now));
        } catch (err) {
          new Notice(
            `Ошибка фильтра: ${err instanceof Error ? err.message : "некорректный запрос"}`
          );
          return [];
        }
      }
    }
  }

  private applySearch(tasks: TaskItem[]): TaskItem[] {
    const q = this.searchText.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.descriptionLines.some((d) => d.toLowerCase().includes(q)) ||
        t.projectName.toLowerCase().includes(q) ||
        t.section.toLowerCase().includes(q) ||
        t.tags.some((tag) => tag.includes(q))
    );
  }

  private sortTasks(tasks: TaskItem[]): TaskItem[] {
    const copy = [...tasks];
    copy.sort((a, b) => {
      if (this.sortMode === "manual") {
        if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath, "ru");
        return a.line - b.line;
      }
      if (this.sortMode === "priority") {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return this.compareDue(a, b);
      }
      if (this.sortMode === "project") {
        const pc = a.projectName.localeCompare(b.projectName, "ru");
        if (pc !== 0) return pc;
        return a.line - b.line;
      }
      if (this.sortMode === "title") {
        return a.title.localeCompare(b.title, "ru");
      }
      const dc = this.compareDue(a, b);
      if (dc !== 0) return dc;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.line - b.line;
    });
    return copy;
  }

  private compareDue(a: TaskItem, b: TaskItem): number {
    if (a.dueDate && !b.dueDate) return -1;
    if (!a.dueDate && b.dueDate) return 1;
    if (a.dueDate && b.dueDate) {
      const dc = compareDateISO(a.dueDate, b.dueDate);
      if (dc !== 0) return dc;
      if (a.dueTime && !b.dueTime) return -1;
      if (!a.dueTime && b.dueTime) return 1;
      if (a.dueTime && b.dueTime && a.dueTime !== b.dueTime) {
        return a.dueTime.localeCompare(b.dueTime);
      }
    }
    return 0;
  }

  private openSectionMenu(
    ev: MouseEvent,
    filePath: string,
    sectionName: string,
    secIdx: number,
    totalSections: number,
    taskCount: number
  ): void {
    ev.preventDefault();
    ev.stopPropagation();
    const menu = new Menu();

    menu.addItem((item) =>
      item
        .setTitle("Переименовать раздел...")
        .setIcon("pencil")
        .onClick(() => {
          new RenameItemModal(
            this.app,
            "Переименовать раздел",
            "Новое название (##)",
            sectionName,
            async (newName) => {
              await this.controller.renameSectionInProject(filePath, sectionName, newName);
            }
          ).open();
        })
    );

    if (secIdx > 0) {
      menu.addItem((item) =>
        item
          .setTitle("Сдвинуть влево / вверх")
          .setIcon("arrow-left")
          .onClick(
            () => void this.controller.moveSectionInProject(filePath, sectionName, "prev")
          )
      );
    }

    if (secIdx >= 0 && secIdx < totalSections - 1) {
      menu.addItem((item) =>
        item
          .setTitle("Сдвинуть вправо / вниз")
          .setIcon("arrow-right")
          .onClick(
            () => void this.controller.moveSectionInProject(filePath, sectionName, "next")
          )
      );
    }

    menu.addItem((item) =>
      item
        .setTitle("Удалить раздел (сохранить задачи)")
        .setIcon("folder-minus")
        .onClick(
          () =>
            void this.controller.deleteSectionInProject(filePath, sectionName, "keep-tasks")
        )
    );

    menu.addItem((item) =>
      item
        .setTitle("Удалить раздел и его задачи")
        .setIcon("trash-2")
        .onClick(() => {
          new ConfirmActionModal(
            this.app,
            "Удалить раздел и задачи",
            taskCount > 0
              ? `Удалить раздел «${sectionName}» вместе со всеми задачами (${taskCount}) внутри? Действие можно отменить через Undo.`
              : `Удалить пустой раздел «${sectionName}»?`,
            "Удалить",
            async () => {
              await this.controller.deleteSectionInProject(
                filePath,
                sectionName,
                "delete-tasks"
              );
            }
          ).open();
        })
    );

    menu.showAtMouseEvent(ev);
  }

  private openEditModal(task: TaskItem): void {
    new EditTaskModal(
      this.app,
      task,
      this.controller.getProjectFiles(),
      async (updated) => {
        await this.controller.updateTask(task, updated);
      }
    ).open();
  }
}
