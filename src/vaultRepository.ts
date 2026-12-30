import { App, TAbstractFile, TFile, TFolder } from "obsidian";
import {
  CheredSettings,
  Priority,
  ProjectNode,
  RecurrenceRule,
  ReminderSpec,
  ReminderState,
  TaskItem,
} from "./types";
import {
  assertPathInsideRoot,
  isPathInsideRoot,
  safeRootFolder,
  sanitizeRelativeSubpath,
  sanitizeSegmentName,
} from "./security";
import {
  parseSectionsFromMarkdown,
  parseTasksFromMarkdown,
  serializeDescriptionLines,
  serializeTaskLine,
} from "./markdownCodec";
import {
  appendSectionHeading,
  appendSubtaskUnderParent,
  deleteSectionInMarkdown,
  insertBlockUnderSection,
  locateTaskLine,
  moveSectionInMarkdown,
  reindentBlock,
  removeTaskSubtree,
  renameSectionInMarkdown,
  reorderTaskInMarkdown,
  replaceTaskAndDescription,
} from "./markdownOps";
import { computeNextDueDate } from "./recurrence";
import { addDays, diffCalendarDays, formatDateISO, parseDateISO } from "./dateUtils";
import { isTaskOverdue } from "./filterEngine";
import { FileSnapshot } from "./undoManager";
import {
  mergeReminderStates,
  parseSyncedReminderState,
  serializeSyncedReminderState,
} from "./reminderService";

export interface NewTaskPayload {
  title: string;
  priority: Priority;
  dueDate: string | null;
  dueTime: string | null;
  reminders: ReminderSpec[];
  recurrence: RecurrenceRule | null;
  tags: string[];
  indent?: string;
  descriptionLines?: string[];
  section?: string;
}

/**
 * Strictly sandboxed Vault Repository.
 * Every read, index, create, rename/move, archive, and write operation is constrained to `settings.rootFolder`.
 */
export class VaultTaskRepository {
  constructor(
    private readonly app: App,
    private readonly getSettings: () => CheredSettings
  ) {}

  getRootFolder(): string {
    return safeRootFolder(this.getSettings().rootFolder);
  }

  getInboxPath(): string {
    const root = this.getRootFolder();
    let inboxName = "Inbox";
    try {
      inboxName = sanitizeSegmentName(this.getSettings().inboxFileName || "Inbox");
    } catch {
      inboxName = "Inbox";
    }
    return assertPathInsideRoot(`${root}/${inboxName}.md`, root, true);
  }

  getArchiveFolderPath(): string {
    const root = this.getRootFolder();
    let archiveName = "_Archive";
    try {
      archiveName = sanitizeSegmentName(this.getSettings().archiveFolderName || "_Archive");
    } catch {
      archiveName = "_Archive";
    }
    return assertPathInsideRoot(`${root}/${archiveName}`, root, false);
  }

  isArchivePath(path: string): boolean {
    const archiveRoot = this.getArchiveFolderPath();
    return path === archiveRoot || path.startsWith(`${archiveRoot}/`);
  }

  getSyncedReminderStatePath(): string {
    const root = this.getRootFolder();
    const archiveDir = this.getArchiveFolderPath();
    return assertPathInsideRoot(`${archiveDir}/_reminders.md`, root, true);
  }

  async readSyncedReminderState(): Promise<ReminderState | null> {
    const safePath = this.getSyncedReminderStatePath();
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) return null;
    try {
      const content = await this.app.vault.cachedRead(file);
      return parseSyncedReminderState(content);
    } catch {
      return null;
    }
  }

  async writeSyncedReminderState(localState: ReminderState): Promise<void> {
    const archiveDir = this.getArchiveFolderPath();
    const safePath = this.getSyncedReminderStatePath();
    await this.ensureFolderRecursive(archiveDir);

    const existing = this.app.vault.getAbstractFileByPath(safePath);
    if (existing instanceof TFile) {
      await this.app.vault.process(existing, (content) => {
        const remote = parseSyncedReminderState(content);
        const merged = remote
          ? mergeReminderStates(localState, remote).merged
          : localState;
        const nextContent = serializeSyncedReminderState(merged);
        return nextContent === content ? content : nextContent;
      });
    } else {
      await this.app.vault.create(safePath, serializeSyncedReminderState(localState));
    }
  }

  isManagedFile(file: TAbstractFile | null): file is TFile {
    if (!(file instanceof TFile)) return false;
    if (file.extension.toLowerCase() !== "md") return false;
    return isPathInsideRoot(file.path, this.getRootFolder());
  }

  isManagedPath(path: string): boolean {
    return isPathInsideRoot(path, this.getRootFolder());
  }

  async snapshotFile(filePath: string): Promise<FileSnapshot | null> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) return null;
    const content = await this.app.vault.read(file);
    return { path: safePath, content };
  }

  async restoreSnapshots(snapshots: FileSnapshot[]): Promise<void> {
    const root = this.getRootFolder();
    for (const snap of snapshots) {
      const safePath = assertPathInsideRoot(snap.path, root, true);
      const file = this.app.vault.getAbstractFileByPath(safePath);
      if (file instanceof TFile) {
        await this.app.vault.modify(file, snap.content);
      } else {
        const lastSlash = safePath.lastIndexOf("/");
        if (lastSlash > 0) {
          await this.ensureFolderRecursive(safePath.slice(0, lastSlash));
        }
        await this.app.vault.create(safePath, snap.content);
      }
    }
  }

  async ensureRootAndInbox(): Promise<TFile> {
    const root = this.getRootFolder();
    await this.ensureFolderRecursive(root);

    const inboxPath = this.getInboxPath();
    const existing = this.app.vault.getAbstractFileByPath(inboxPath);
    if (existing instanceof TFile) {
      return existing;
    }

    const baseName = inboxPath.slice(inboxPath.lastIndexOf("/") + 1, -3);
    return await this.app.vault.create(inboxPath, `# ${baseName}\n\n`);
  }

  private async ensureFolderRecursive(folderPath: string): Promise<void> {
    const root = this.getRootFolder();
    const clean = assertPathInsideRoot(folderPath, root, false);
    const parts = clean.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  async loadAllTasksAndSections(): Promise<{
    tasks: TaskItem[];
    sectionsByFile: Map<string, string[]>;
  }> {
    const root = this.getRootFolder();
    const reminderStatePath = this.getSyncedReminderStatePath();
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((f) => isPathInsideRoot(f.path, root) && f.path !== reminderStatePath)
      .sort((a, b) => a.path.localeCompare(b.path, "ru"));

    const allTasks: TaskItem[] = [];
    const sectionsByFile = new Map<string, string[]>();

    for (const file of files) {
      const content = await this.app.vault.cachedRead(file);
      const parsed = parseTasksFromMarkdown(content, file.path, root);
      allTasks.push(...parsed);
      sectionsByFile.set(file.path, parseSectionsFromMarkdown(content));
    }
    return { tasks: allTasks, sectionsByFile };
  }

  buildProjectTree(tasks: TaskItem[], now: Date = new Date()): ProjectNode[] {
    const root = this.getRootFolder();
    const rootAbstract = this.app.vault.getAbstractFileByPath(root);
    if (!(rootAbstract instanceof TFolder)) {
      return [];
    }

    const activeByFile = new Map<string, number>();
    const overdueByFile = new Map<string, number>();
    for (const t of tasks) {
      if (t.completed) continue;
      activeByFile.set(t.filePath, (activeByFile.get(t.filePath) ?? 0) + 1);
      if (isTaskOverdue(t, now)) {
        overdueByFile.set(t.filePath, (overdueByFile.get(t.filePath) ?? 0) + 1);
      }
    }

    const inboxPath = this.getInboxPath();
    const archivePath = this.getArchiveFolderPath();
    const orderMap = new Map<string, number>();
    const orderList = this.getSettings().projectOrder ?? [];
    orderList.forEach((p, idx) => orderMap.set(p, idx));

    const sortNodes = (nodes: ProjectNode[]) => {
      nodes.sort((a, b) => {
        const oa = orderMap.get(a.path);
        const ob = orderMap.get(b.path);
        if (oa !== undefined && ob !== undefined) return oa - ob;
        if (oa !== undefined) return -1;
        if (ob !== undefined) return 1;
        if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
        return a.name.localeCompare(b.name, "ru");
      });
    };

    const walk = (folder: TFolder): ProjectNode[] => {
      const nodes: ProjectNode[] = [];
      for (const child of folder.children) {
        if (!isPathInsideRoot(child.path, root)) continue;
        if (child.path === archivePath) continue;

        if (child instanceof TFolder) {
          const children = walk(child);
          const taskCount = children.reduce((acc, c) => acc + c.taskCount, 0);
          const overdueCount = children.reduce((acc, c) => acc + c.overdueCount, 0);
          const relPath = child.path.slice(root.length + 1);
          nodes.push({
            name: child.name,
            path: child.path,
            relPath,
            kind: "folder",
            taskCount,
            overdueCount,
            children,
          });
        } else if (child instanceof TFile && child.extension.toLowerCase() === "md") {
          if (child.path === inboxPath) continue;
          const relPath = child.path.slice(root.length + 1).replace(/\.md$/i, "");
          nodes.push({
            name: child.basename,
            path: child.path,
            relPath,
            kind: "file",
            taskCount: activeByFile.get(child.path) ?? 0,
            overdueCount: overdueByFile.get(child.path) ?? 0,
            children: [],
          });
        }
      }

      sortNodes(nodes);
      return nodes;
    };

    return walk(rootAbstract);
  }

  listProjectFiles(): Array<{ path: string; relName: string }> {
    const root = this.getRootFolder();
    return this.app.vault
      .getMarkdownFiles()
      .filter((f) => isPathInsideRoot(f.path, root) && !this.isArchivePath(f.path))
      .map((f) => ({
        path: f.path,
        relName: f.path.slice(root.length + 1).replace(/\.md$/i, ""),
      }))
      .sort((a, b) => a.relName.localeCompare(b.relName, "ru"));
  }

  listProjectFolders(): Array<{ path: string; relName: string }> {
    const root = this.getRootFolder();
    const archivePath = this.getArchiveFolderPath();
    const rootFolderObj = this.app.vault.getAbstractFileByPath(root);
    const result: Array<{ path: string; relName: string }> = [
      { path: root, relName: `${root}/ (корень)` },
    ];
    if (!(rootFolderObj instanceof TFolder)) return result;

    const walk = (folder: TFolder) => {
      for (const child of folder.children) {
        if (
          child instanceof TFolder &&
          isPathInsideRoot(child.path, root) &&
          child.path !== archivePath
        ) {
          result.push({
            path: child.path,
            relName: child.path.slice(root.length + 1),
          });
          walk(child);
        }
      }
    };
    walk(rootFolderObj);
    return result;
  }

  resolveProjectPath(projectHint: string | null, fallbackPath?: string): string {
    const root = this.getRootFolder();
    const files = this.listProjectFiles();

    if (projectHint) {
      const needle = projectHint.trim().toLowerCase();
      const exactRel = files.find((f) => f.relName.toLowerCase() === needle);
      if (exactRel) return exactRel.path;
      const exactBase = files.find((f) => {
        const base = f.relName.split("/").pop()?.toLowerCase() ?? "";
        return base === needle;
      });
      if (exactBase) return exactBase.path;
      const partial = files.find((f) => f.relName.toLowerCase().includes(needle));
      if (partial) return partial.path;
    }

    if (fallbackPath && isPathInsideRoot(fallbackPath, root) && fallbackPath.endsWith(".md")) {
      return fallbackPath;
    }
    return this.getInboxPath();
  }

  async createProjectFile(rawRelativeName: string): Promise<TFile> {
    const root = this.getRootFolder();
    const safeRel = sanitizeRelativeSubpath(rawRelativeName).replace(/\.md$/i, "");
    const fullPath = assertPathInsideRoot(`${root}/${safeRel}.md`, root, true);

    const lastSlash = fullPath.lastIndexOf("/");
    if (lastSlash > 0) {
      await this.ensureFolderRecursive(fullPath.slice(0, lastSlash));
    }

    const existing = this.app.vault.getAbstractFileByPath(fullPath);
    if (existing instanceof TFile) {
      return existing;
    }
    const title = safeRel.split("/").pop() ?? safeRel;
    return await this.app.vault.create(fullPath, `# ${title}\n\n`);
  }

  async createProjectFolder(rawRelativeName: string): Promise<string> {
    const root = this.getRootFolder();
    const safeRel = sanitizeRelativeSubpath(rawRelativeName);
    const fullPath = assertPathInsideRoot(`${root}/${safeRel}`, root, false);
    await this.ensureFolderRecursive(fullPath);
    return fullPath;
  }

  async moveProjectNode(sourcePath: string, targetFolderPath: string): Promise<string> {
    const root = this.getRootFolder();
    const safeSource = assertPathInsideRoot(sourcePath, root, false);
    const safeTargetDir = assertPathInsideRoot(targetFolderPath, root, false);

    if (safeSource === root) {
      throw new Error("Нельзя перемещать корневую папку задач.");
    }
    if (safeSource === safeTargetDir || safeTargetDir.startsWith(`${safeSource}/`)) {
      throw new Error("Нельзя переместить папку внутрь самой себя.");
    }

    const abs = this.app.vault.getAbstractFileByPath(safeSource);
    if (!abs) {
      throw new Error("Исходный файл или папка не найдены.");
    }

    const leafName = safeSource.split("/").pop()!;
    const newPath = assertPathInsideRoot(`${safeTargetDir}/${leafName}`, root, false);
    if (newPath === safeSource) {
      return safeSource;
    }
    if (this.app.vault.getAbstractFileByPath(newPath)) {
      throw new Error(`В папке назначения уже существует «${leafName}».`);
    }

    await this.ensureFolderRecursive(safeTargetDir);
    await this.app.fileManager.renameFile(abs, newPath);
    return newPath;
  }

  /**
   * Rename a project file (.md) or subfolder strictly inside `rootFolder`.
   */
  async renameProjectNode(sourcePath: string, rawNewName: string): Promise<string> {
    const root = this.getRootFolder();
    const safeSource = assertPathInsideRoot(sourcePath, root, false);
    if (safeSource === root) {
      throw new Error("Нельзя переименовать корневую папку задач.");
    }

    const abs = this.app.vault.getAbstractFileByPath(safeSource);
    if (!abs) throw new Error("Файл или папка не найдены.");

    const isFile = abs instanceof TFile;
    const cleanBase = sanitizeSegmentName(rawNewName.replace(/\.md$/i, ""));
    const parentIdx = safeSource.lastIndexOf("/");
    const parentDir = parentIdx > 0 ? safeSource.slice(0, parentIdx) : root;
    const newPath = assertPathInsideRoot(
      `${parentDir}/${cleanBase}${isFile ? ".md" : ""}`,
      root,
      isFile
    );

    if (newPath === safeSource) return safeSource;
    if (this.app.vault.getAbstractFileByPath(newPath)) {
      throw new Error(`Объект «${cleanBase}» уже существует в этой папке.`);
    }

    await this.app.fileManager.renameFile(abs, newPath);
    return newPath;
  }

  /**
   * Move a project file or folder safely into Obsidian/system Trash (strictly inside `rootFolder`).
   */
  async trashProjectNode(sourcePath: string): Promise<void> {
    const root = this.getRootFolder();
    const safeSource = assertPathInsideRoot(sourcePath, root, false);
    if (safeSource === root) {
      throw new Error("Нельзя удалить корневую папку задач.");
    }
    const abs = this.app.vault.getAbstractFileByPath(safeSource);
    if (!abs) return;
    await this.app.vault.trash(abs, true);
  }

  async addSectionToProject(filePath: string, sectionName: string): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) {
      throw new Error("Файл проекта не найден.");
    }
    const clean = sectionName.replace(/[\r\n#]+/g, " ").trim();
    if (!clean) throw new Error("Укажите название раздела.");

    await this.app.vault.process(file, (content) => appendSectionHeading(content, clean));
  }

  async renameSectionInProject(
    filePath: string,
    oldName: string,
    newName: string
  ): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) throw new Error("Файл проекта не найден.");
    const cleanNew = newName.replace(/[\r\n#]+/g, " ").trim();
    if (!cleanNew) throw new Error("Укажите новое название раздела.");

    await this.app.vault.process(file, (content) =>
      renameSectionInMarkdown(content, oldName, cleanNew)
    );
  }

  async deleteSectionInProject(
    filePath: string,
    sectionName: string,
    mode: "keep-tasks" | "delete-tasks"
  ): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) throw new Error("Файл проекта не найден.");

    await this.app.vault.process(file, (content) =>
      deleteSectionInMarkdown(content, sectionName, mode)
    );
  }

  async moveSectionInProject(
    filePath: string,
    sectionName: string,
    direction: "prev" | "next"
  ): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) throw new Error("Файл проекта не найден.");

    await this.app.vault.process(file, (content) =>
      moveSectionInMarkdown(content, sectionName, direction)
    );
  }

  async addTask(targetFilePath: string, payload: NewTaskPayload): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(targetFilePath, root, true);

    const existingFile = this.app.vault.getAbstractFileByPath(safePath);
    let targetFile: TFile;
    if (existingFile instanceof TFile) {
      targetFile = existingFile;
    } else if (safePath === this.getInboxPath()) {
      targetFile = await this.ensureRootAndInbox();
    } else {
      const rel = safePath.slice(root.length + 1);
      targetFile = await this.createProjectFile(rel);
    }

    const indent = payload.indent ?? "";
    const line = serializeTaskLine({
      indent,
      bullet: "-",
      completed: false,
      title: payload.title,
      priority: payload.priority,
      dueDate: payload.dueDate,
      dueTime: payload.dueTime,
      reminders: payload.reminders,
      recurrence: payload.recurrence,
      completedDate: null,
      tags: payload.tags,
    });
    const descLines = payload.descriptionLines?.length
      ? serializeDescriptionLines(indent, payload.descriptionLines)
      : [];
    const block = [line, ...descLines];

    await this.app.vault.process(targetFile, (content) => {
      if (payload.section !== undefined) {
        return insertBlockUnderSection(content, block, payload.section);
      }
      if (!content.trim()) {
        return `${block.join("\n")}\n`;
      }
      const trimmedEnd = content.replace(/\n+$/, "");
      return `${trimmedEnd}\n${block.join("\n")}\n`;
    });
  }

  async addSubtask(parentTask: TaskItem, payload: NewTaskPayload): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(parentTask.filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) {
      throw new Error("Файл задачи не найден.");
    }

    const childIndent = `${parentTask.indent}  `;
    const subLine = serializeTaskLine({
      indent: childIndent,
      bullet: parentTask.bullet || "-",
      completed: false,
      title: payload.title,
      priority: payload.priority,
      dueDate: payload.dueDate,
      dueTime: payload.dueTime,
      reminders: payload.reminders,
      recurrence: payload.recurrence,
      completedDate: null,
      tags: payload.tags,
    });

    await this.app.vault.process(file, (content) =>
      appendSubtaskUnderParent(content, parentTask, subLine)
    );
  }

  async toggleTaskCompletion(task: TaskItem, now: Date = new Date()): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(task.filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) {
      throw new Error("Файл задачи не найден внутри папки задач.");
    }

    const settings = this.getSettings();
    const todayISO = formatDateISO(now);

    await this.app.vault.process(file, (content) => {
      const lines = content.split(/\r?\n/);
      const idx = locateTaskLine(lines, task);
      if (idx < 0) return content;

      if (!task.completed && task.recurrence) {
        const nextDueDate = computeNextDueDate(task.recurrence, task.dueDate, now);
        const shiftedReminders = this.shiftRemindersForNextOccurrence(
          task.reminders,
          task.dueDate,
          nextDueDate
        );

        const nextLine = serializeTaskLine({
          indent: task.indent,
          bullet: task.bullet,
          completed: false,
          title: task.title,
          priority: task.priority,
          dueDate: nextDueDate,
          dueTime: task.dueTime,
          reminders: shiftedReminders,
          recurrence: task.recurrence,
          completedDate: null,
          tags: task.tags,
        });

        if (settings.keepCompletedRecurrenceHistory) {
          const completedCopy = serializeTaskLine({
            indent: task.indent,
            bullet: task.bullet,
            completed: true,
            title: task.title,
            priority: task.priority,
            dueDate: task.dueDate,
            dueTime: task.dueTime,
            reminders: [],
            recurrence: null,
            completedDate: todayISO,
            tags: task.tags,
          });
          lines.splice(idx, 1, nextLine, completedCopy);
        } else {
          lines[idx] = nextLine;
        }
        return lines.join("\n");
      }

      const nextCompleted = !task.completed;
      lines[idx] = serializeTaskLine({
        indent: task.indent,
        bullet: task.bullet,
        completed: nextCompleted,
        title: task.title,
        priority: task.priority,
        dueDate: task.dueDate,
        dueTime: task.dueTime,
        reminders: task.reminders,
        recurrence: task.recurrence,
        completedDate: nextCompleted ? todayISO : null,
        tags: task.tags,
      });
      return lines.join("\n");
    });
  }

  private shiftRemindersForNextOccurrence(
    reminders: ReminderSpec[],
    oldDueDate: string | null,
    newDueDate: string
  ): ReminderSpec[] {
    if (!reminders.length) return [];
    const deltaDays =
      oldDueDate && parseDateISO(oldDueDate)
        ? diffCalendarDays(oldDueDate, newDueDate)
        : 0;

    return reminders.map((rem) => {
      if (rem.type === "relative") return rem;
      const parsedAbs = parseDateISO(rem.date);
      if (!parsedAbs || deltaDays === 0) return rem;
      return {
        type: "absolute",
        date: formatDateISO(addDays(parsedAbs, deltaDays)),
        time: rem.time,
      };
    });
  }

  async updateTask(
    task: TaskItem,
    updated: {
      title: string;
      priority: Priority;
      dueDate: string | null;
      dueTime: string | null;
      reminders: ReminderSpec[];
      recurrence: RecurrenceRule | null;
      tags: string[];
      descriptionLines?: string[];
      targetFilePath?: string;
    }
  ): Promise<void> {
    const root = this.getRootFolder();
    const sourcePath = assertPathInsideRoot(task.filePath, root, true);
    const destPath = updated.targetFilePath
      ? assertPathInsideRoot(updated.targetFilePath, root, true)
      : sourcePath;

    const newCheckbox = serializeTaskLine({
      indent: destPath === sourcePath ? task.indent : "",
      bullet: task.bullet,
      completed: task.completed,
      title: updated.title,
      priority: updated.priority,
      dueDate: updated.dueDate,
      dueTime: updated.dueTime,
      reminders: updated.reminders,
      recurrence: updated.recurrence,
      completedDate: task.completedDate,
      tags: updated.tags,
    });

    if (destPath !== sourcePath) {
      const sourceFile = this.app.vault.getAbstractFileByPath(sourcePath);
      if (!(sourceFile instanceof TFile)) return;
      let extracted: string[] = [];
      await this.app.vault.process(sourceFile, (content) => {
        const res = removeTaskSubtree(content, task);
        extracted = res.removedLines;
        return res.nextContent;
      });
      if (extracted.length === 0) return;

      const descCount = task.blockEndLine - task.line;
      const childSubtasks = extracted.slice(1 + descCount);
      const nextDesc = serializeDescriptionLines(
        "",
        updated.descriptionLines ?? task.descriptionLines
      );
      const reindentedChildren = childSubtasks.length
        ? reindentBlock([extracted[0], ...childSubtasks], "").slice(1)
        : [];
      const blockToInsert = [newCheckbox, ...nextDesc, ...reindentedChildren];

      const destFile = this.app.vault.getAbstractFileByPath(destPath);
      if (destFile instanceof TFile) {
        await this.app.vault.process(destFile, (content) =>
          insertBlockUnderSection(content, blockToInsert, "")
        );
      }
      return;
    }

    const file = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(file instanceof TFile)) {
      throw new Error("Файл задачи не найден.");
    }

    await this.app.vault.process(file, (content) =>
      replaceTaskAndDescription(content, task, newCheckbox, updated.descriptionLines)
    );
  }

  async moveTaskToFileAndSection(
    task: TaskItem,
    targetFilePath: string,
    targetSection: string
  ): Promise<void> {
    const root = this.getRootFolder();
    const sourcePath = assertPathInsideRoot(task.filePath, root, true);
    const destPath = assertPathInsideRoot(targetFilePath, root, true);

    if (sourcePath === destPath && task.section === targetSection && task.indentLevel === 0) {
      return;
    }

    const sourceFile = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(sourceFile instanceof TFile)) return;

    if (sourcePath === destPath) {
      await this.app.vault.process(sourceFile, (content) => {
        const { nextContent, removedLines } = removeTaskSubtree(content, task);
        if (removedLines.length === 0) return content;
        const normalized = reindentBlock(removedLines, "");
        return insertBlockUnderSection(nextContent, normalized, targetSection);
      });
      return;
    }

    let extracted: string[] = [];
    await this.app.vault.process(sourceFile, (content) => {
      const res = removeTaskSubtree(content, task);
      extracted = res.removedLines;
      return res.nextContent;
    });
    if (extracted.length === 0) return;

    const normalized = reindentBlock(extracted, "");
    const existingDest = this.app.vault.getAbstractFileByPath(destPath);
    const destFile =
      existingDest instanceof TFile ? existingDest : await this.ensureRootAndInbox();

    await this.app.vault.process(destFile, (content) =>
      insertBlockUnderSection(content, normalized, targetSection)
    );
  }

  async reorderTaskInFile(
    sourceTask: TaskItem,
    targetTask: TaskItem,
    position: "before" | "after"
  ): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(sourceTask.filePath, root, true);
    if (safePath !== assertPathInsideRoot(targetTask.filePath, root, true)) return;

    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) return;

    await this.app.vault.process(file, (content) =>
      reorderTaskInMarkdown(content, sourceTask, targetTask, position)
    );
  }

  async rescheduleTask(
    task: TaskItem,
    newDueDate: string | null,
    newDueTime?: string | null
  ): Promise<void> {
    const timeToUse = newDueTime === undefined ? task.dueTime : newDueTime;
    const shiftedReminders =
      newDueDate && task.dueDate
        ? this.shiftRemindersForNextOccurrence(task.reminders, task.dueDate, newDueDate)
        : task.reminders;

    await this.updateTask(task, {
      title: task.title,
      priority: task.priority,
      dueDate: newDueDate,
      dueTime: newDueDate ? timeToUse : null,
      reminders: shiftedReminders,
      recurrence: task.recurrence,
      tags: task.tags,
    });
  }

  async deleteTask(task: TaskItem): Promise<void> {
    const root = this.getRootFolder();
    const safePath = assertPathInsideRoot(task.filePath, root, true);
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) return;

    await this.app.vault.process(file, (content) => {
      return removeTaskSubtree(content, task).nextContent;
    });
  }

  /**
   * Archive all top-level completed tasks from non-archive files inside rootFolder
   * into `<rootFolder>/_Archive/YYYY-MM.md`. Returns snapshots for Undo.
   */
  async archiveCompletedTasks(
    allTasks: TaskItem[],
    now: Date = new Date()
  ): Promise<{ archivedCount: number; archivePath: string; snapshots: FileSnapshot[] }> {
    const root = this.getRootFolder();
    const archiveDir = this.getArchiveFolderPath();
    const monthKey = formatDateISO(now).slice(0, 7); // YYYY-MM
    const archivePath = assertPathInsideRoot(`${archiveDir}/${monthKey}.md`, root, true);

    // Top-level completed tasks outside _Archive/
    const candidates = allTasks.filter(
      (t) => t.completed && t.parentLine === null && !this.isArchivePath(t.filePath)
    );
    if (candidates.length === 0) {
      return { archivedCount: 0, archivePath, snapshots: [] };
    }

    const byFile = new Map<string, TaskItem[]>();
    for (const t of candidates) {
      const list = byFile.get(t.filePath) ?? [];
      list.push(t);
      byFile.set(t.filePath, list);
    }

    const snapshots: FileSnapshot[] = [];
    const existingArchiveSnap = await this.snapshotFile(archivePath);
    if (existingArchiveSnap) snapshots.push(existingArchiveSnap);

    const blocksByProject = new Map<string, string[]>();
    let archivedCount = 0;

    for (const [filePath, fileTasks] of byFile.entries()) {
      const snap = await this.snapshotFile(filePath);
      if (snap) snapshots.push(snap);

      const safePath = assertPathInsideRoot(filePath, root, true);
      const file = this.app.vault.getAbstractFileByPath(safePath);
      if (!(file instanceof TFile)) continue;

      // Remove bottom-up so line indices stay valid
      const ordered = [...fileTasks].sort((a, b) => b.line - a.line);
      const extractedBlocks: string[][] = [];

      await this.app.vault.process(file, (content) => {
        let cur = content;
        for (const task of ordered) {
          const res = removeTaskSubtree(cur, task);
          if (res.removedLines.length > 0) {
            cur = res.nextContent;
            extractedBlocks.unshift(reindentBlock(res.removedLines, ""));
            archivedCount++;
          }
        }
        return cur;
      });

      if (extractedBlocks.length > 0) {
        const projName = fileTasks[0].projectName;
        const flat = blocksByProject.get(projName) ?? [];
        for (const blk of extractedBlocks) {
          flat.push(...blk);
        }
        blocksByProject.set(projName, flat);
      }
    }

    if (archivedCount === 0) {
      return { archivedCount: 0, archivePath, snapshots: [] };
    }

    await this.ensureFolderRecursive(archiveDir);
    let archiveFile = this.app.vault.getAbstractFileByPath(archivePath);
    if (!(archiveFile instanceof TFile)) {
      archiveFile = await this.app.vault.create(archivePath, `# Архив ${monthKey}\n\n`);
    }

    await this.app.vault.process(archiveFile as TFile, (content) => {
      let cur = content;
      for (const [projName, linesToAdd] of blocksByProject.entries()) {
        cur = insertBlockUnderSection(cur, linesToAdd, projName);
      }
      return cur;
    });

    return { archivedCount, archivePath, snapshots };
  }
}
