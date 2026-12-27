import { App, Modal, Notice, Setting, setIcon } from "obsidian";
import {
  CheredSettings,
  Priority,
  ProjectGlyphId,
  ProjectMeta,
  ReminderSpec,
  SavedFilter,
  TaskItem,
} from "./types";
import { formatReminderBadgeRu, parseQuickInput } from "./nlpParser";
import { formatRecurrenceRu, parseRecurrence } from "./recurrence";
import { validateFilterQuery } from "./filterEngine";
import { addDays, formatDateISO, formatDueDateRu, parseDateISO, parseTimeHM } from "./dateUtils";
import { TriggeredReminder } from "./reminderService";
import { hasSensitiveTag, sanitizeUserText } from "./security";

export const PROJECT_GLYPHS: Array<{ id: ProjectGlyphId; label: string }> = [
  { id: "", label: "По умолчанию" },
  { id: "●", label: "Точка" },
  { id: "○", label: "Контур" },
  { id: "■", label: "Квадрат" },
  { id: "□", label: "Рамка" },
  { id: "◆", label: "Ромб" },
  { id: "◇", label: "Контур ромба" },
  { id: "▲", label: "Треугольник" },
  { id: "//", label: "Слэш" },
];

/**
 * Render live NLP preview badges safely using Obsidian DOM API (zero innerHTML).
 */
export function renderNlpPreviewBadges(
  container: HTMLElement,
  rawText: string,
  now: Date = new Date()
): void {
  container.empty();
  if (!rawText.trim()) return;
  const parsed = parseQuickInput(rawText, now);
  if (parsed.badges.length === 0) return;

  for (const b of parsed.badges) {
    const pill = container.createSpan({ cls: `ch-nlp-tag ch-nlp-${b.kind}` });
    const iconName =
      b.kind === "date"
        ? "calendar"
        : b.kind === "recurrence"
          ? "repeat"
          : b.kind === "reminder"
            ? "bell"
            : b.kind === "priority"
              ? "flag"
              : b.kind === "project"
                ? "folder"
                : "hash";
    const ic = pill.createSpan({ cls: "ch-mini-icon" });
    setIcon(ic, iconName);
    pill.createSpan({ text: b.label });
  }
}

export class QuickAddTaskModal extends Modal {
  private inputText = "";
  private selectedFilePath: string;

  constructor(
    app: App,
    private readonly projectFiles: Array<{ path: string; relName: string }>,
    defaultFilePath: string,
    private readonly onSubmit: (rawText: string, fallbackFilePath: string) => Promise<void>
  ) {
    super(app);
    this.selectedFilePath = defaultFilePath;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", { text: "// быстрое добавление" });

    const inputWrap = contentEl.createDiv({ cls: "ch-modal-input-wrap" });
    const inputEl = inputWrap.createEl("input", {
      type: "text",
      cls: "ch-quick-input",
      placeholder:
        "Позвонить врачу завтра в 15:30 напомнить за 30 мин p1 #здоровье @Личное",
    });

    const previewEl = contentEl.createDiv({ cls: "ch-nlp-preview" });

    const hintEl = contentEl.createDiv({ cls: "ch-help-hint" });
    hintEl.setText(
      "Даты («завтра в 19:00», «через 3 дня», «25 мая»), повторения («каждый пн, ср, пт», «каждые 3 дня после выполнения», «каждый последний день месяца»), напоминания («напомнить за 15 мин»), приоритет (p1–p4), [[ссылки]], #теги, @Проект."
    );

    inputEl.addEventListener("input", () => {
      this.inputText = inputEl.value;
      renderNlpPreviewBadges(previewEl, this.inputText);
    });

    inputEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void this.handleSubmit();
      }
    });

    if (this.projectFiles.length > 0) {
      new Setting(contentEl).setName("Проект по умолчанию").addDropdown((dd) => {
        for (const f of this.projectFiles) {
          dd.addOption(f.path, f.relName);
        }
        if (this.projectFiles.some((f) => f.path === this.selectedFilePath)) {
          dd.setValue(this.selectedFilePath);
        }
        dd.onChange((val) => {
          this.selectedFilePath = val;
        });
      });
    }

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());

    const submitBtn = footer.createEl("button", {
      text: "Добавить",
      cls: "ch-btn ch-btn-primary",
    });
    submitBtn.addEventListener("click", () => void this.handleSubmit());

    window.setTimeout(() => inputEl.focus(), 20);
  }

  private async handleSubmit(): Promise<void> {
    const clean = sanitizeUserText(this.inputText);
    if (!clean) {
      new Notice("Введите текст задачи.");
      return;
    }
    await this.onSubmit(clean, this.selectedFilePath);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class EditTaskModal extends Modal {
  private title: string;
  private descriptionText: string;
  private priority: Priority;
  private dueDate: string;
  private dueTime: string;
  private recurrenceText: string;
  private reminderText: string;
  private tagsText: string;
  private targetFilePath: string;

  constructor(
    app: App,
    task: TaskItem,
    private readonly projectFiles: Array<{ path: string; relName: string }>,
    private readonly onSave: (updated: {
      title: string;
      descriptionLines: string[];
      priority: Priority;
      dueDate: string | null;
      dueTime: string | null;
      reminders: ReminderSpec[];
      recurrence: ReturnType<typeof parseRecurrence>;
      tags: string[];
      targetFilePath: string;
    }) => Promise<void>
  ) {
    super(app);
    this.title = task.title;
    this.descriptionText = task.descriptionLines.join("\n");
    this.priority = task.priority;
    this.dueDate = task.dueDate ?? "";
    this.dueTime = task.dueTime ?? "";
    this.recurrenceText = task.recurrence ? formatRecurrenceRu(task.recurrence) : "";
    this.reminderText = task.reminders
      .map((r) =>
        r.type === "absolute"
          ? `${r.date} ${r.time}`
          : r.offsetMinutes === 0
            ? "0m"
            : `${r.offsetMinutes}m`
      )
      .join(", ");
    this.tagsText = task.tags.map((t) => `#${t}`).join(" ");
    this.targetFilePath = task.filePath;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", { text: "// редактирование задачи" });

    new Setting(contentEl).setName("Название").addText((t) => {
      t.setValue(this.title);
      t.inputEl.addClass("ch-full-input");
      t.onChange((v) => (this.title = v));
    });

    new Setting(contentEl)
      .setName("Описание / заметки")
      .setDesc("Хранятся строками с отступом под задачей в Markdown. Поддерживаются [[ссылки]].")
      .addTextArea((ta) => {
        ta.setPlaceholder("Детали, ссылки, контекст");
        ta.setValue(this.descriptionText);
        ta.inputEl.rows = 3;
        ta.inputEl.addClass("ch-full-input");
        ta.onChange((v) => (this.descriptionText = v));
      });

    new Setting(contentEl).setName("Проект").addDropdown((dd) => {
      for (const f of this.projectFiles) {
        dd.addOption(f.path, f.relName);
      }
      dd.setValue(this.targetFilePath);
      dd.onChange((v) => (this.targetFilePath = v));
    });

    new Setting(contentEl).setName("Приоритет").addDropdown((dd) => {
      dd.addOption("1", "[P1] Критический");
      dd.addOption("2", "[P2] Высокий");
      dd.addOption("3", "[P3] Средний");
      dd.addOption("4", "[P4] Обычный");
      dd.setValue(String(this.priority));
      dd.onChange((v) => (this.priority = Number(v) as Priority));
    });

    new Setting(contentEl)
      .setName("Срок (дата)")
      .setDesc("YYYY-MM-DD")
      .addText((t) => {
        t.inputEl.type = "date";
        t.setValue(this.dueDate);
        t.onChange((v) => (this.dueDate = v.trim()));
      });

    new Setting(contentEl)
      .setName("Время")
      .setDesc("HH:MM")
      .addText((t) => {
        t.inputEl.type = "time";
        t.setValue(this.dueTime);
        t.onChange((v) => (this.dueTime = v.trim()));
      });

    const recSetting = new Setting(contentEl)
      .setName("Повторение")
      .setDesc("Например: «каждый пн, ср, пт», «каждые 3 дня после выполнения», «каждый последний день месяца».");
    const recPreview = contentEl.createDiv({ cls: "ch-inline-status" });
    const updateRecPreview = () => {
      if (!this.recurrenceText.trim()) {
        recPreview.setText("");
        return;
      }
      const parsed = parseRecurrence(this.recurrenceText);
      if (parsed) {
        recPreview.removeClass("ch-status-err");
        recPreview.setText(`[OK] ${formatRecurrenceRu(parsed)}`);
      } else {
        recPreview.addClass("ch-status-err");
        recPreview.setText("[ERR] Правило повторения не распознано.");
      }
    };
    recSetting.addText((t) => {
      t.setPlaceholder("каждый день / по будням / каждый месяц 25 числа");
      t.setValue(this.recurrenceText);
      t.inputEl.addClass("ch-full-input");
      t.onChange((v) => {
        this.recurrenceText = v;
        updateRecPreview();
      });
    });
    updateRecPreview();

    new Setting(contentEl)
      .setName("Напоминания")
      .setDesc("Через запятую: -15m, -1h, -1d, 0m или YYYY-MM-DD HH:MM")
      .addText((t) => {
        t.setPlaceholder("-15m, -1h");
        t.setValue(this.reminderText);
        t.inputEl.addClass("ch-full-input");
        t.onChange((v) => (this.reminderText = v));
      });

    new Setting(contentEl)
      .setName("Теги")
      .setDesc("Через пробел: #работа #фокус")
      .addText((t) => {
        t.setValue(this.tagsText);
        t.inputEl.addClass("ch-full-input");
        t.onChange((v) => (this.tagsText = v));
      });

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = footer.createEl("button", {
      text: "Сохранить",
      cls: "ch-btn ch-btn-primary",
    });
    saveBtn.addEventListener("click", () => void this.handleSave());
  }

  private async handleSave(): Promise<void> {
    const cleanTitle = sanitizeUserText(this.title);
    if (!cleanTitle) {
      new Notice("Название задачи не может быть пустым.");
      return;
    }

    const dueDate = this.dueDate ? (parseDateISO(this.dueDate) ? this.dueDate : null) : null;
    if (this.dueDate && !dueDate) {
      new Notice("Некорректная дата. Используйте формат YYYY-MM-DD.");
      return;
    }

    const dueTime = this.dueTime ? (parseTimeHM(this.dueTime) ? this.dueTime : null) : null;
    if (this.dueTime && !dueTime) {
      new Notice("Некорректное время. Используйте формат HH:MM.");
      return;
    }

    let recurrence = null;
    if (this.recurrenceText.trim()) {
      recurrence = parseRecurrence(this.recurrenceText.trim());
      if (!recurrence) {
        new Notice("Правило повторения не распознано.");
        return;
      }
    }

    const reminders: ReminderSpec[] = [];
    if (this.reminderText.trim()) {
      const parts = this.reminderText.split(",").map((p) => p.trim()).filter(Boolean);
      for (const p of parts) {
        const abs = /^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})$/.exec(p);
        if (abs && parseDateISO(abs[1]) && parseTimeHM(abs[2])) {
          const [h, m] = abs[2].split(":");
          reminders.push({
            type: "absolute",
            date: abs[1],
            time: `${h.padStart(2, "0")}:${m}`,
          });
          continue;
        }
        const rel = /^(-?)(\d+)([mhd])$/i.exec(p);
        if (rel) {
          const n = Number(rel[2]);
          const u = rel[3].toLowerCase();
          const mult = u === "d" ? 1440 : u === "h" ? 60 : 1;
          reminders.push({ type: "relative", offsetMinutes: n === 0 ? 0 : -(n * mult) });
          continue;
        }
        new Notice(`Некорректный формат напоминания: "${p}".`);
        return;
      }
    }

    const tags = Array.from(
      new Set(
        this.tagsText
          .split(/[\s,]+/)
          .map((t) => t.trim().replace(/^#/, "").toLowerCase())
          .filter(Boolean)
      )
    );

    const descriptionLines = this.descriptionText
      .split(/\r?\n/)
      .map((l) => sanitizeUserText(l, 500))
      .filter((l) => l.length > 0);

    await this.onSave({
      title: cleanTitle,
      descriptionLines,
      priority: this.priority,
      dueDate,
      dueTime,
      reminders,
      recurrence,
      tags,
      targetFilePath: this.targetFilePath,
    });
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/**
 * Monochrome geometric marker selector for projects/folders (0ch00mexe style).
 */
export class ProjectAppearanceModal extends Modal {
  private glyph: ProjectGlyphId;

  constructor(
    app: App,
    private readonly projectLabel: string,
    currentMeta: ProjectMeta,
    private readonly onSave: (meta: Pick<ProjectMeta, "glyph">) => Promise<void>
  ) {
    super(app);
    this.glyph = currentMeta.glyph ?? "";
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", { text: `// маркер: ${this.projectLabel}` });

    const grid = contentEl.createDiv({ cls: "ch-glyph-grid" });
    const renderGrid = () => {
      grid.empty();
      for (const g of PROJECT_GLYPHS) {
        const btn = grid.createEl("button", {
          cls: this.glyph === g.id ? "ch-glyph-btn is-selected" : "ch-glyph-btn",
          attr: { title: g.label, "aria-label": g.label },
          text: g.id || "—",
        });
        btn.addEventListener("click", () => {
          this.glyph = g.id;
          renderGrid();
        });
      }
    };
    renderGrid();

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = footer.createEl("button", {
      text: "Сохранить",
      cls: "ch-btn ch-btn-primary",
    });
    saveBtn.addEventListener("click", async () => {
      await this.onSave({ glyph: this.glyph });
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class MoveProjectModal extends Modal {
  private selectedFolder: string;

  constructor(
    app: App,
    private readonly sourceName: string,
    private readonly sourcePath: string,
    private readonly folders: Array<{ path: string; relName: string }>,
    private readonly onMove: (targetFolderPath: string) => Promise<void>
  ) {
    super(app);
    this.selectedFolder = folders[0]?.path ?? "";
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", { text: `// переместить: ${this.sourceName}` });

    const validFolders = this.folders.filter(
      (f) => f.path !== this.sourcePath && !f.path.startsWith(`${this.sourcePath}/`)
    );

    if (validFolders.length > 0 && !validFolders.some((f) => f.path === this.selectedFolder)) {
      this.selectedFolder = validFolders[0].path;
    }

    new Setting(contentEl).setName("Целевая папка").addDropdown((dd) => {
      for (const f of validFolders) {
        dd.addOption(f.path, f.relName);
      }
      dd.setValue(this.selectedFolder);
      dd.onChange((v) => (this.selectedFolder = v));
    });

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());

    const moveBtn = footer.createEl("button", {
      text: "Переместить",
      cls: "ch-btn ch-btn-primary",
    });
    moveBtn.addEventListener("click", async () => {
      try {
        await this.onMove(this.selectedFolder);
        this.close();
      } catch (err) {
        new Notice(err instanceof Error ? err.message : "Ошибка перемещения.");
      }
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class AddSectionModal extends Modal {
  private sectionName = "";

  constructor(
    app: App,
    private readonly projectLabel: string,
    private readonly onCreate: (sectionName: string) => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", { text: `// новый раздел: ${this.projectLabel}` });

    new Setting(contentEl)
      .setName("Название раздела (##)")
      .setDesc("Отображается как секция в списке и колонка в Канбане.")
      .addText((t) => {
        t.setPlaceholder("В работе / Бэклог / Проверка");
        t.inputEl.addClass("ch-full-input");
        t.onChange((v) => (this.sectionName = v));
        t.inputEl.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            void this.submit();
          }
        });
        window.setTimeout(() => t.inputEl.focus(), 20);
      });

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());
    const okBtn = footer.createEl("button", {
      text: "Создать",
      cls: "ch-btn ch-btn-primary",
    });
    okBtn.addEventListener("click", () => void this.submit());
  }

  private async submit(): Promise<void> {
    const clean = sanitizeUserText(this.sectionName, 80).replace(/^#+\s*/, "");
    if (!clean) {
      new Notice("Укажите название раздела.");
      return;
    }
    await this.onCreate(clean);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class ReminderAlertModal extends Modal {
  private revealed = false;

  constructor(
    app: App,
    private readonly reminder: TriggeredReminder,
    private readonly settings: CheredSettings,
    private readonly actions: {
      onComplete: (task: TaskItem) => Promise<void>;
      onSnooze: (task: TaskItem, untilMs: number) => Promise<void>;
      onOpenNote: (task: TaskItem) => Promise<void>;
      onDismiss: () => void;
    }
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal", "ch-reminder-modal");

    const { task } = this.reminder;
    const isSensitive =
      this.settings.privacyBlurMode ||
      hasSensitiveTag(task.tags, this.settings.sensitiveTags);

    const header = contentEl.createDiv({ cls: "ch-reminder-header" });
    const bellWrap = header.createSpan({ cls: "ch-mini-icon" });
    setIcon(bellWrap, "bell");
    header.createEl("h3", { text: "// напоминание" });

    const card = contentEl.createDiv({ cls: "ch-reminder-card" });
    const titleEl = card.createDiv({ cls: "ch-reminder-title" });
    if (isSensitive && !this.revealed) {
      titleEl.addClass("ch-blurred-text");
      titleEl.setText(task.title);
      const revealHint = card.createEl("button", {
        text: "Показать скрытый текст",
        cls: "ch-btn ch-reveal-btn",
      });
      revealHint.addEventListener("click", () => {
        this.revealed = true;
        titleEl.removeClass("ch-blurred-text");
        revealHint.remove();
      });
    } else {
      titleEl.setText(task.title);
    }

    const metaRow = card.createDiv({ cls: "ch-reminder-meta" });
    metaRow.createSpan({ text: task.projectName, cls: "ch-meta-chip" });
    if (task.dueDate) {
      const formatted = formatDueDateRu(task.dueDate, task.dueTime);
      metaRow.createSpan({
        text: formatted.text,
        cls: `ch-meta-chip ch-due-${formatted.state}`,
      });
    }
    if (task.recurrence) {
      metaRow.createSpan({
        text: formatRecurrenceRu(task.recurrence),
        cls: "ch-meta-chip",
      });
    }
    for (const r of task.reminders) {
      metaRow.createSpan({
        text: formatReminderBadgeRu(r),
        cls: "ch-meta-chip",
      });
    }
    for (const tag of task.tags) {
      metaRow.createSpan({ text: `#${tag}`, cls: "ch-meta-chip" });
    }

    const snoozeSection = contentEl.createDiv({ cls: "ch-snooze-row" });
    snoozeSection.createSpan({ text: "ОТЛОЖИТЬ:", cls: "ch-snooze-label" });

    const btn15 = snoozeSection.createEl("button", { text: "+15 мин", cls: "ch-btn" });
    btn15.addEventListener("click", async () => {
      await this.actions.onSnooze(task, Date.now() + 15 * 60000);
      new Notice("Отложено на 15 минут.");
      this.close();
    });

    const btn60 = snoozeSection.createEl("button", { text: "+1 час", cls: "ch-btn" });
    btn60.addEventListener("click", async () => {
      await this.actions.onSnooze(task, Date.now() + 60 * 60000);
      new Notice("Отложено на 1 час.");
      this.close();
    });

    const btnTomorrow = snoozeSection.createEl("button", {
      text: "Завтра 09:00",
      cls: "ch-btn",
    });
    btnTomorrow.addEventListener("click", async () => {
      const tomorrow = addDays(new Date(), 1);
      tomorrow.setHours(9, 0, 0, 0);
      await this.actions.onSnooze(task, tomorrow.getTime());
      new Notice(`Отложено до ${formatDateISO(tomorrow)} 09:00.`);
      this.close();
    });

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });

    const openBtn = footer.createEl("button", { text: "Заметка", cls: "ch-btn" });
    openBtn.addEventListener("click", async () => {
      await this.actions.onOpenNote(task);
      this.close();
    });

    const dismissBtn = footer.createEl("button", { text: "Закрыть", cls: "ch-btn" });
    dismissBtn.addEventListener("click", () => this.close());

    const doneBtn = footer.createEl("button", {
      text: task.recurrence ? "Выполнить (перенести цикл)" : "Выполнить",
      cls: "ch-btn ch-btn-primary",
    });
    doneBtn.addEventListener("click", async () => {
      await this.actions.onComplete(task);
      this.close();
    });
  }

  onClose(): void {
    this.actions.onDismiss();
    this.contentEl.empty();
  }
}

export class FilterEditorModal extends Modal {
  private name: string;
  private query: string;
  private readonly existingId: string | null;

  constructor(
    app: App,
    existing: SavedFilter | null,
    private readonly onSave: (filter: SavedFilter) => Promise<void>
  ) {
    super(app);
    this.name = existing?.name ?? "";
    this.query = existing?.query ?? "";
    this.existingId = existing?.id ?? null;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", {
      text: this.existingId ? "// редактирование фильтра" : "// новый фильтр",
    });

    new Setting(contentEl).setName("Название").addText((t) => {
      t.setPlaceholder("Рабочее на неделе");
      t.setValue(this.name);
      t.inputEl.addClass("ch-full-input");
      t.onChange((v) => (this.name = v));
    });

    const statusEl = contentEl.createDiv({ cls: "ch-inline-status" });
    const updateStatus = () => {
      if (!this.query.trim()) {
        statusEl.setText("");
        return;
      }
      const res = validateFilterQuery(this.query);
      if (res.ok) {
        statusEl.removeClass("ch-status-err");
        statusEl.setText("[OK] Синтаксис корректен.");
      } else {
        statusEl.addClass("ch-status-err");
        statusEl.setText(`[ERR] ${res.error}`);
      }
    };

    new Setting(contentEl)
      .setName("Запрос")
      .setDesc("Операторы: &, |, !, скобки (...)")
      .addText((t) => {
        t.setPlaceholder("(сегодня | просрочено) & #работа & !p4");
        t.setValue(this.query);
        t.inputEl.addClass("ch-full-input");
        t.onChange((v) => {
          this.query = v;
          updateStatus();
        });
      });

    contentEl.appendChild(statusEl);
    updateStatus();

    const cheat = contentEl.createDiv({ cls: "ch-help-hint" });
    cheat.setText(
      "Ключевые слова: сегодня, завтра, просрочено, без срока, 7д, до:YYYY-MM-DD, после:сегодня, p1–p4, #тег, @Проект, папка:Работа, повторяется, с напоминанием, поиск:\"текст\", выполнено."
    );

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = footer.createEl("button", {
      text: "Сохранить",
      cls: "ch-btn ch-btn-primary",
    });
    saveBtn.addEventListener("click", async () => {
      const cleanName = sanitizeUserText(this.name, 80);
      const cleanQuery = sanitizeUserText(this.query, 500);
      if (!cleanName) {
        new Notice("Укажите название фильтра.");
        return;
      }
      const check = validateFilterQuery(cleanQuery);
      if (!check.ok) {
        new Notice(check.error);
        return;
      }
      const id = this.existingId ?? `f_${Date.now().toString(36)}`;
      await this.onSave({ id, name: cleanName, query: cleanQuery });
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class CreateProjectModal extends Modal {
  private relName = "";
  private kind: "file" | "folder";

  constructor(
    app: App,
    defaultKind: "file" | "folder",
    private readonly rootFolder: string,
    private readonly onCreate: (kind: "file" | "folder", relName: string) => Promise<void>
  ) {
    super(app);
    this.kind = defaultKind;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", {
      text: this.kind === "folder" ? "// новая папка" : "// новый проект",
    });

    new Setting(contentEl).setName("Тип").addDropdown((dd) => {
      dd.addOption("file", "Файл проекта (.md)");
      dd.addOption("folder", "Папка");
      dd.setValue(this.kind);
      dd.onChange((v) => (this.kind = v as "file" | "folder"));
    });

    new Setting(contentEl)
      .setName(`Путь внутри ${this.rootFolder}/`)
      .setDesc("Подпапки указываются через «/», например: Работа/Релиз")
      .addText((t) => {
        t.setPlaceholder("Работа/Релиз");
        t.inputEl.addClass("ch-full-input");
        t.onChange((v) => (this.relName = v));
        t.inputEl.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            void this.submit();
          }
        });
        window.setTimeout(() => t.inputEl.focus(), 20);
      });

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());
    const createBtn = footer.createEl("button", {
      text: "Создать",
      cls: "ch-btn ch-btn-primary",
    });
    createBtn.addEventListener("click", () => void this.submit());
  }

  private async submit(): Promise<void> {
    const clean = this.relName.trim();
    if (!clean) {
      new Notice("Укажите имя.");
      return;
    }
    try {
      await this.onCreate(this.kind, clean);
      this.close();
    } catch (err) {
      new Notice(err instanceof Error ? err.message : "Ошибка создания.");
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/**
 * Reusable modal to rename a section (`##`), project file, or folder.
 */
export class RenameItemModal extends Modal {
  private value: string;

  constructor(
    app: App,
    private readonly headingText: string,
    private readonly fieldLabel: string,
    initialValue: string,
    private readonly onSave: (newValue: string) => Promise<void>
  ) {
    super(app);
    this.value = initialValue;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");

    contentEl.createEl("h3", { text: `// ${this.headingText.toLowerCase()}` });

    new Setting(contentEl).setName(this.fieldLabel).addText((t) => {
      t.setValue(this.value);
      t.inputEl.addClass("ch-full-input");
      t.onChange((v) => (this.value = v));
      t.inputEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          void this.submit();
        }
      });
      window.setTimeout(() => {
        t.inputEl.focus();
        t.inputEl.select();
      }, 20);
    });

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());
    const okBtn = footer.createEl("button", {
      text: "Сохранить",
      cls: "ch-btn ch-btn-primary",
    });
    okBtn.addEventListener("click", () => void this.submit());
  }

  private async submit(): Promise<void> {
    const clean = sanitizeUserText(this.value, 100);
    if (!clean) {
      new Notice("Название не может быть пустым.");
      return;
    }
    try {
      await this.onSave(clean);
      this.close();
    } catch (err) {
      new Notice(err instanceof Error ? err.message : "Ошибка переименования.");
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class ConfirmActionModal extends Modal {
  constructor(
    app: App,
    private readonly titleText: string,
    private readonly messageText: string,
    private readonly confirmLabel: string,
    private readonly onConfirm: () => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ch-modal");
    contentEl.createEl("h3", { text: `// ${this.titleText.toLowerCase()}` });
    contentEl.createEl("p", { text: this.messageText });

    const footer = contentEl.createDiv({ cls: "ch-modal-actions" });
    const cancelBtn = footer.createEl("button", { text: "Отмена", cls: "ch-btn" });
    cancelBtn.addEventListener("click", () => this.close());

    const okBtn = footer.createEl("button", {
      text: this.confirmLabel,
      cls: "ch-btn ch-btn-danger",
    });
    okBtn.addEventListener("click", async () => {
      await this.onConfirm();
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
