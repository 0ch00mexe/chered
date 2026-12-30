import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { CheredSettings, SortMode, ThemeMode } from "./types";
import { normalizeFolderPath, sanitizeSegmentName } from "./security";
import { parseTimeHM } from "./dateUtils";

export interface SettingsHostPlugin {
  settings: CheredSettings;
  saveSettings(restartReminders?: boolean): Promise<void>;
  refreshAll(): Promise<void>;
  syncPomodoroSettings(): void;
}

export class CheredSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly host: SettingsHostPlugin & import("obsidian").Plugin
  ) {
    super(app, host);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Черёд — Настройки" });

    // Privacy & Security guarantee banner
    const banner = containerEl.createDiv({ cls: "ch-security-banner" });
    banner.createEl("strong", { text: "// гарантии приватности и безопасности" });
    const list = banner.createEl("ul");
    list.createEl("li", {
      text: "100% офлайн: ноль сетевых запросов, телеметрии и runtime-зависимостей.",
    });
    list.createEl("li", {
      text: "Строгая песочница: чтение и запись только внутри выбранной папки задач.",
    });
    list.createEl("li", {
      text: "Открытый формат: обычные Markdown-чекбоксы без привязки к закрытым базам.",
    });

    // === Folder Sandbox ===
    containerEl.createEl("h3", { text: "// папка и архив" });

    new Setting(containerEl)
      .setName("Корневая папка задач (песочница)")
      .setDesc("Плагин работает исключительно внутри этой папки и её подпапок.")
      .addText((text) => {
        text.setPlaceholder("Tasks");
        text.setValue(this.host.settings.rootFolder);
        text.onChange(async (value) => {
          try {
            this.host.settings.rootFolder = normalizeFolderPath(value);
            await this.host.saveSettings(false);
            await this.host.refreshAll();
          } catch (err) {
            new Notice(err instanceof Error ? err.message : "Некорректный путь папки.");
          }
        });
      });

    new Setting(containerEl)
      .setName("Файл «Входящие»")
      .setDesc("Markdown-файл внутри корневой папки для задач без указанного проекта.")
      .addText((text) => {
        text.setPlaceholder("Inbox");
        text.setValue(this.host.settings.inboxFileName);
        text.onChange(async (value) => {
          try {
            this.host.settings.inboxFileName = sanitizeSegmentName(value);
            await this.host.saveSettings(false);
            await this.host.refreshAll();
          } catch (err) {
            new Notice(err instanceof Error ? err.message : "Некорректное имя файла.");
          }
        });
      });

    new Setting(containerEl)
      .setName("Папка архива выполненных")
      .setDesc("Подпапка внутри корневой папки для ежемесячной архивации (YYYY-MM.md).")
      .addText((text) => {
        text.setPlaceholder("_Archive");
        text.setValue(this.host.settings.archiveFolderName);
        text.onChange(async (value) => {
          try {
            this.host.settings.archiveFolderName = sanitizeSegmentName(value);
            await this.host.saveSettings(false);
            await this.host.refreshAll();
          } catch (err) {
            new Notice(err instanceof Error ? err.message : "Некорректное имя папки.");
          }
        });
      });

    // === Modules & Interface ===
    containerEl.createEl("h3", { text: "// интерфейс и модули" });

    new Setting(containerEl)
      .setName("Тема интерфейса (0ch00mexe монохром)")
      .setDesc("Автоматически следует теме Obsidian или фиксирует тёмный / светлый матовый монохром.")
      .addDropdown((dd) => {
        dd.addOption("auto", "Авто (как в Obsidian)");
        dd.addOption("dark", "Тёмная матовая (#131416)");
        dd.addOption("light", "Светлая матовая (#F7F7F8)");
        dd.setValue(this.host.settings.themeMode);
        dd.onChange(async (v) => {
          this.host.settings.themeMode = v as ThemeMode;
          await this.host.saveSettings(false);
          await this.host.refreshAll();
        });
      });

    new Setting(containerEl)
      .setName("Канбан-доска по разделам (##)")
      .setDesc("Показывать переключатель «Список / Канбан» внутри проектов.")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.enableKanban);
        toggle.onChange(async (v) => {
          this.host.settings.enableKanban = v;
          await this.host.saveSettings(false);
          await this.host.refreshAll();
        });
      });

    new Setting(containerEl)
      .setName("Автономный таймер Помодоро")
      .setDesc("Показывать отдельную кнопку таймера в верхней панели (не привязан к одной задаче).")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.enablePomodoro);
        toggle.onChange(async (v) => {
          this.host.settings.enablePomodoro = v;
          await this.host.saveSettings(false);
          await this.host.refreshAll();
        });
      });

    new Setting(containerEl)
      .setName("Длительность Помодоро (мин): фокус / короткий / длинный")
      .setDesc("По умолчанию: 25 / 5 / 15.")
      .addText((text) => {
        text.setPlaceholder("25/5/15");
        text.setValue(
          `${this.host.settings.pomodoroWorkMin}/${this.host.settings.pomodoroShortBreakMin}/${this.host.settings.pomodoroLongBreakMin}`
        );
        text.onChange(async (v) => {
          const parts = v.split(/[\/,\s]+/).map(Number);
          if (parts.length === 3 && parts.every((n) => Number.isFinite(n) && n >= 1 && n <= 180)) {
            this.host.settings.pomodoroWorkMin = Math.round(parts[0]);
            this.host.settings.pomodoroShortBreakMin = Math.round(parts[1]);
            this.host.settings.pomodoroLongBreakMin = Math.round(parts[2]);
            await this.host.saveSettings(false);
            this.host.syncPomodoroSettings();
          }
        });
      });

    new Setting(containerEl)
      .setName("Локальная статистика и ритм")
      .setDesc("Показывать раздел «Статистика» с целью дня, серией и тепловой картой.")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.enableStats);
        toggle.onChange(async (v) => {
          this.host.settings.enableStats = v;
          await this.host.saveSettings(false);
          await this.host.refreshAll();
        });
      });

    new Setting(containerEl)
      .setName("Дневная цель (задач в день)")
      .addText((text) => {
        text.setValue(String(this.host.settings.dailyGoal));
        text.onChange(async (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 1 && n <= 100) {
            this.host.settings.dailyGoal = Math.round(n);
            await this.host.saveSettings(false);
            await this.host.refreshAll();
          }
        });
      });

    new Setting(containerEl)
      .setName("Показывать счётчик в нижней строке состояния Obsidian")
      .setDesc(
        "По умолчанию выключено, чтобы не мешать датчикам Obsidian и других плагинов (таймер Помодоро показывается только когда запущен)."
      )
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.showStatusBarItem);
        toggle.onChange(async (v) => {
          this.host.settings.showStatusBarItem = v;
          await this.host.saveSettings(false);
        });
      });

    // === Privacy & Security ===
    containerEl.createEl("h3", { text: "// приватность" });

    new Setting(containerEl)
      .setName("Маскировать системные уведомления ОС")
      .setDesc("Скрывает текст задач в уведомлениях ОС и на экране блокировки.")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.maskDesktopNotifications);
        toggle.onChange(async (v) => {
          this.host.settings.maskDesktopNotifications = v;
          await this.host.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Режим размытия по умолчанию (Privacy Blur)")
      .setDesc("Размывать названия всех задач до наведения курсора.")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.privacyBlurMode);
        toggle.onChange(async (v) => {
          this.host.settings.privacyBlurMode = v;
          await this.host.saveSettings(false);
          await this.host.refreshAll();
        });
      });

    new Setting(containerEl)
      .setName("Чувствительные теги")
      .setDesc("Задачи с этими тегами всегда размываются и маскируются (через запятую).")
      .addText((text) => {
        text.setPlaceholder("личное, private, secret");
        text.setValue(this.host.settings.sensitiveTags.join(", "));
        text.onChange(async (v) => {
          this.host.settings.sensitiveTags = v
            .split(",")
            .map((s) => s.trim().replace(/^#/, "").toLowerCase())
            .filter(Boolean);
          await this.host.saveSettings(false);
          await this.host.refreshAll();
        });
      });

    // === Reminders ===
    containerEl.createEl("h3", { text: "// напоминания" });

    new Setting(containerEl)
      .setName("Включить локальные напоминания")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.enableReminders);
        toggle.onChange(async (v) => {
          this.host.settings.enableReminders = v;
          await this.host.saveSettings(true);
        });
      });

    new Setting(containerEl)
      .setName("Системные уведомления ОС")
      .setDesc("Локальный Web Notification API без внешних серверов.")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.enableDesktopNotifications);
        toggle.onChange(async (v) => {
          this.host.settings.enableDesktopNotifications = v;
          await this.host.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Авто-напоминание для задач со временем")
      .addDropdown((dd) => {
        dd.addOption("-1", "Отключено");
        dd.addOption("0", "В момент срока");
        dd.addOption("10", "За 10 минут");
        dd.addOption("15", "За 15 минут");
        dd.addOption("30", "За 30 минут");
        dd.addOption("60", "За 1 час");
        dd.setValue(String(this.host.settings.defaultTimedReminderOffsetMin));
        dd.onChange(async (v) => {
          this.host.settings.defaultTimedReminderOffsetMin = Number(v);
          await this.host.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Утреннее напоминание для задач без времени")
      .setDesc("Формат HH:MM (оставьте пустым для отключения).")
      .addText((text) => {
        text.setPlaceholder("09:00");
        text.setValue(this.host.settings.defaultDateOnlyReminderTime);
        text.onChange(async (v) => {
          const clean = v.trim();
          if (!clean) {
            this.host.settings.defaultDateOnlyReminderTime = "";
            await this.host.saveSettings(false);
            return;
          }
          if (parseTimeHM(clean)) {
            this.host.settings.defaultDateOnlyReminderTime = clean;
            await this.host.saveSettings(false);
          }
        });
      });

    new Setting(containerEl)
      .setName("Догонять пропущенные напоминания за сегодня")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.catchUpMissedReminders);
        toggle.onChange(async (v) => {
          this.host.settings.catchUpMissedReminders = v;
          await this.host.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Синхронизировать статус напоминаний между устройствами")
      .setDesc(
        "Сохраняет хеши просмотренных и отложенных напоминаний (без текстов задач) в _Archive/_reminders.md, чтобы уведомление, закрытое на телефоне, не повторялось на ПК."
      )
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.syncReminderStateAcrossDevices);
        toggle.onChange(async (v) => {
          this.host.settings.syncReminderStateAcrossDevices = v;
          await this.host.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Интервал проверки (сек.)")
      .setDesc("От 15 до 300 секунд.")
      .addText((text) => {
        text.setValue(String(this.host.settings.reminderCheckIntervalSec));
        text.onChange(async (v) => {
          const num = Number(v);
          if (Number.isFinite(num) && num >= 15 && num <= 300) {
            this.host.settings.reminderCheckIntervalSec = Math.round(num);
            await this.host.saveSettings(true);
          }
        });
      });

    // === Behavior ===
    containerEl.createEl("h3", { text: "// поведение" });

    new Setting(containerEl)
      .setName("Авто-распознавание (NLP) прямо в Markdown-заметках")
      .setDesc("Преобразует чекбоксы со словами-датами при нажатии Enter внутри папки задач.")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.autoParseInlineMarkdown);
        toggle.onChange(async (v) => {
          this.host.settings.autoParseInlineMarkdown = v;
          await this.host.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Сохранять историю выполненных повторений")
      .addToggle((toggle) => {
        toggle.setValue(this.host.settings.keepCompletedRecurrenceHistory);
        toggle.onChange(async (v) => {
          this.host.settings.keepCompletedRecurrenceHistory = v;
          await this.host.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Сортировка по умолчанию")
      .addDropdown((dd) => {
        dd.addOption("manual", "Вручную (как в файле)");
        dd.addOption("due", "По сроку");
        dd.addOption("priority", "По приоритету");
        dd.addOption("project", "По проекту");
        dd.addOption("title", "По названию");
        dd.setValue(this.host.settings.defaultSort);
        dd.onChange(async (v) => {
          this.host.settings.defaultSort = v as SortMode;
          await this.host.saveSettings(false);
          await this.host.refreshAll();
        });
      });
  }
}
