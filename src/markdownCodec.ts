import { Priority, RecurrenceRule, ReminderSpec, TaskItem } from "./types";
import { hashTaskKey } from "./security";
import { formatRecurrenceRu, parseRecurrence } from "./recurrence";
import { parseDateISO, parseTimeHM } from "./dateUtils";

/**
 * Portable, human-readable Markdown checkbox codec.
 *
 * Example stored block:
 * - [ ] Позвонить маме ⏫ 📅 2026-12-27 ⏰ 19:00 🔔 -15m 🔁 каждый пн, ср, пт #личное
 *   Уточнить время приезда и захватить [[Список покупок]]
 *   - [ ] Купить цветы
 */

const CHECKBOX_LINE_RE = /^([ \t]*)([-*+])\s+\[([ xX])\]\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const SECTION_H2_RE = /^##\s+(.+?)\s*$/;

const PRIORITY_TO_EMOJI: Record<Priority, string> = {
  1: "🔺",
  2: "⏫",
  3: "🔼",
  4: "",
};

const EMOJI_TO_PRIORITY: Array<{ emoji: string; prio: Priority }> = [
  { emoji: "🔺", prio: 1 },
  { emoji: "⏫", prio: 2 },
  { emoji: "🔼", prio: 3 },
  { emoji: "🔽", prio: 4 },
];

export function computeIndentLevel(indent: string): number {
  let spaces = 0;
  for (const ch of indent) {
    spaces += ch === "\t" ? 2 : 1;
  }
  return Math.floor(spaces / 2);
}

export function indentWidth(indent: string): number {
  let spaces = 0;
  for (const ch of indent) {
    spaces += ch === "\t" ? 2 : 1;
  }
  return spaces;
}

/**
 * Parse a relative or absolute reminder token following 🔔.
 */
export function parseReminderToken(raw: string): ReminderSpec | null {
  const s = raw.trim();
  const abs = /^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})$/.exec(s);
  if (abs && parseDateISO(abs[1]) && parseTimeHM(abs[2])) {
    const [h, m] = abs[2].split(":");
    return {
      type: "absolute",
      date: abs[1],
      time: `${h.padStart(2, "0")}:${m}`,
    };
  }
  const rel = /^(-?)(\d+)([mhd])$/i.exec(s);
  if (rel) {
    const num = Number(rel[2]);
    const unit = rel[3].toLowerCase();
    const mult = unit === "d" ? 1440 : unit === "h" ? 60 : 1;
    const offsetMinutes = num === 0 ? 0 : -(num * mult);
    return { type: "relative", offsetMinutes };
  }
  return null;
}

export function serializeReminderToken(spec: ReminderSpec): string {
  if (spec.type === "absolute") {
    return `${spec.date} ${spec.time}`;
  }
  const mins = Math.abs(spec.offsetMinutes);
  if (mins === 0) return "0m";
  if (mins % 1440 === 0) return `-${mins / 1440}d`;
  if (mins % 60 === 0) return `-${mins / 60}h`;
  return `-${mins}m`;
}

/**
 * Parse a single Markdown line into a TaskItem, or return null if not a task checkbox.
 */
export function parseTaskLine(
  rawLine: string,
  meta: {
    filePath: string;
    line: number;
    projectName: string;
    folderRelPath: string;
    section: string;
  }
): TaskItem | null {
  const match = CHECKBOX_LINE_RE.exec(rawLine);
  if (!match) return null;

  const indent = match[1];
  const bullet = match[2];
  const completed = match[3].toLowerCase() === "x";
  let body = match[4];

  let priority: Priority = 4;
  let dueDate: string | null = null;
  let dueTime: string | null = null;
  let completedDate: string | null = null;
  let recurrence: RecurrenceRule | null = null;
  const reminders: ReminderSpec[] = [];
  const tagsSet = new Set<string>();

  // Extract due date: 📅 YYYY-MM-DD (optionally followed by HH:MM right after)
  body = body.replace(
    /\s*📅\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?/g,
    (_, d: string, t?: string) => {
      if (parseDateISO(d)) dueDate = d;
      if (t && parseTimeHM(t)) dueTime = t;
      return " ";
    }
  );

  // Extract explicit time: ⏰ HH:MM
  body = body.replace(/\s*⏰\s*(\d{1,2}:\d{2})/g, (_, t: string) => {
    if (parseTimeHM(t)) {
      const [h, m] = t.split(":");
      dueTime = `${h.padStart(2, "0")}:${m}`;
    }
    return " ";
  });

  // Extract reminders: 🔔 2026-12-27 10:30  OR  🔔 -15m / 0m
  body = body.replace(
    /\s*🔔\s*(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}|-?\d+[mhd])/gi,
    (_, tok: string) => {
      const parsed = parseReminderToken(tok);
      if (parsed) reminders.push(parsed);
      return " ";
    }
  );

  // Extract completion date: ✅ YYYY-MM-DD
  body = body.replace(/\s*✅\s*(\d{4}-\d{2}-\d{2})/g, (_, d: string) => {
    if (parseDateISO(d)) completedDate = d;
    return " ";
  });

  // Extract recurrence: 🔁 <text until next emoji marker, tag, or end of line>
  body = body.replace(
    /\s*🔁\s*([^📅⏰🔔✅🔺⏫🔼🔽#]+)/gu,
    (_, recRaw: string) => {
      const parsed = parseRecurrence(recRaw.trim());
      if (parsed) recurrence = parsed;
      return " ";
    }
  );

  // Extract priority emoji
  for (const item of EMOJI_TO_PRIORITY) {
    if (body.includes(item.emoji)) {
      priority = item.prio;
      body = body.replace(new RegExp(`\\s*${item.emoji}`, "g"), " ");
      break;
    }
  }

  // Extract tags (skip tags inside [[wikilink#heading]] and Markdown [text](url#anchor))
  const protectedTokens: string[] = [];
  body = body.replace(/\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\)/g, (tok) => {
    const idx = protectedTokens.length;
    protectedTokens.push(tok);
    return `\uE000PT${idx}\uE001`;
  });

  body = body.replace(/(^|\s)#([\p{L}\p{N}_/-]+)/gu, (full, prefix: string, tag: string) => {
    const clean = tag.replace(/\/+$/, "").toLowerCase();
    if (clean) {
      tagsSet.add(clean);
      return prefix;
    }
    return full;
  });

  body = body.replace(/\uE000PT(\d+)\uE001/g, (_, i: string) => protectedTokens[Number(i)] ?? "");

  const title = body.replace(/\s+/g, " ").trim();
  const id = hashTaskKey(meta.filePath, meta.line, title);

  return {
    id,
    filePath: meta.filePath,
    line: meta.line,
    parentLine: null,
    blockEndLine: meta.line,
    subtreeEndLine: meta.line,
    descriptionLines: [],
    projectName: meta.projectName,
    folderRelPath: meta.folderRelPath,
    section: meta.section,
    indent,
    indentLevel: computeIndentLevel(indent),
    bullet,
    completed,
    title,
    priority,
    dueDate,
    dueTime,
    reminders,
    recurrence,
    completedDate,
    tags: Array.from(tagsSet),
    rawLine,
  };
}

/**
 * Extract ordered `## Section` names from a Markdown file (including empty sections for Kanban/List views).
 */
export function parseSectionsFromMarkdown(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const sections: string[] = [];
  const seen = new Set<string>();
  let inFrontmatter = false;
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === "---" || line.trim() === "...") inFrontmatter = false;
      continue;
    }
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const m = SECTION_H2_RE.exec(line);
    if (m) {
      const name = m[1].trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        sections.push(name);
      }
    }
  }
  return sections;
}

/**
 * Parse all tasks in a Markdown file, tracking:
 * - section headings (## ...)
 * - parent-child subtask relationships (parentLine, subtreeEndLine)
 * - multi-line indented descriptions directly underneath a task (descriptionLines, blockEndLine)
 */
export function parseTasksFromMarkdown(
  content: string,
  filePath: string,
  rootFolder: string
): TaskItem[] {
  const lines = content.split(/\r?\n/);
  const tasks: TaskItem[] = [];

  const rel = filePath.startsWith(`${rootFolder}/`)
    ? filePath.slice(rootFolder.length + 1)
    : filePath;
  const noExt = rel.replace(/\.md$/i, "");
  const lastSlash = noExt.lastIndexOf("/");
  const folderRelPath = lastSlash >= 0 ? noExt.slice(0, lastSlash) : "";
  const projectName = noExt;

  let inFrontmatter = false;
  let inCodeFence = false;
  let currentSection = "";

  // Stack of ancestor tasks for parent/subtree tracking within the current section
  const parentStack: TaskItem[] = [];
  let lastTaskForDescription: TaskItem | null = null;

  const closeDescription = () => {
    lastTaskForDescription = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Skip YAML frontmatter at top of file
    if (i === 0 && line.trim() === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === "---" || line.trim() === "...") {
        inFrontmatter = false;
      }
      continue;
    }

    // Skip fenced code blocks
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inCodeFence = !inCodeFence;
      closeDescription();
      continue;
    }
    if (inCodeFence) continue;

    // Track headings (## starts a section; any heading resets parent stack)
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      if (level >= 2) {
        currentSection = headingMatch[2].trim();
      } else {
        currentSection = "";
      }
      parentStack.length = 0;
      closeDescription();
      continue;
    }

    // Check if this line is a checkbox task
    const parsed = parseTaskLine(line, {
      filePath,
      line: i,
      projectName,
      folderRelPath,
      section: currentSection,
    });

    if (parsed) {
      const parsedIndentW = indentWidth(parsed.indent);
      while (
        parentStack.length > 0 &&
        indentWidth(parentStack[parentStack.length - 1].indent) >= parsedIndentW
      ) {
        parentStack.pop();
      }

      if (parentStack.length > 0) {
        parsed.parentLine = parentStack[parentStack.length - 1].line;
        for (const anc of parentStack) {
          anc.subtreeEndLine = Math.max(anc.subtreeEndLine, i);
        }
      }

      parentStack.push(parsed);
      lastTaskForDescription = parsed;
      tasks.push(parsed);
      continue;
    }

    // Blank line ends current description block (and resets nesting at column 0)
    if (!line.trim()) {
      closeDescription();
      continue;
    }

    // Indented non-checkbox line directly beneath a task -> description/note line!
    if (lastTaskForDescription) {
      const leadingMatch = /^([ \t]+)/.exec(line);
      const lineIndentW = leadingMatch ? indentWidth(leadingMatch[1]) : 0;
      const taskIndentW = indentWidth(lastTaskForDescription.indent);
      if (lineIndentW > taskIndentW) {
        lastTaskForDescription.descriptionLines.push(line.trim());
        lastTaskForDescription.blockEndLine = i;
        lastTaskForDescription.subtreeEndLine = Math.max(
          lastTaskForDescription.subtreeEndLine,
          i
        );
        for (const anc of parentStack) {
          anc.subtreeEndLine = Math.max(anc.subtreeEndLine, i);
        }
        continue;
      }
    }

    // Non-indented unrelated text resets description & parent stack
    closeDescription();
    parentStack.length = 0;
  }

  return tasks;
}

/**
 * Serialize a TaskItem (or partial task spec) back into a clean standard Markdown checkbox line.
 */
export function serializeTaskLine(task: {
  indent?: string;
  bullet?: string;
  completed: boolean;
  title: string;
  priority: Priority;
  dueDate: string | null;
  dueTime: string | null;
  reminders: ReminderSpec[];
  recurrence: RecurrenceRule | null;
  completedDate: string | null;
  tags: string[];
}): string {
  const indent = task.indent ?? "";
  const bullet = task.bullet ?? "-";
  const box = task.completed ? "x" : " ";

  const parts: string[] = [task.title.trim()];

  const prioEmoji = PRIORITY_TO_EMOJI[task.priority];
  if (prioEmoji) {
    parts.push(prioEmoji);
  }

  if (task.dueDate) {
    parts.push(`📅 ${task.dueDate}`);
  }

  if (task.dueTime) {
    parts.push(`⏰ ${task.dueTime}`);
  }

  for (const rem of task.reminders) {
    parts.push(`🔔 ${serializeReminderToken(rem)}`);
  }

  if (task.recurrence) {
    parts.push(`🔁 ${formatRecurrenceRu(task.recurrence)}`);
  }

  for (const tag of task.tags) {
    const clean = tag.trim().replace(/^#/, "").toLowerCase();
    if (clean) {
      parts.push(`#${clean}`);
    }
  }

  if (task.completed && task.completedDate) {
    parts.push(`✅ ${task.completedDate}`);
  }

  return `${indent}${bullet} [${box}] ${parts.filter(Boolean).join(" ")}`;
}

/**
 * Serialize a task's description lines cleanly indented beneath its checkbox.
 */
export function serializeDescriptionLines(
  indent: string,
  descriptionLines: string[]
): string[] {
  const detailIndent = `${indent}  `;
  return descriptionLines
    .map((l) => l.replace(/\r/g, "").trim())
    .filter((l) => l.length > 0)
    .map((l) => `${detailIndent}${l}`);
}

export type TitleSegment =
  | { type: "text"; text: string }
  | { type: "wikilink"; target: string; display: string };

/**
 * Safely split a string into plain text and [[target|alias]] wikilink segments
 * for XSS-proof rendering via Obsidian DOM helpers.
 */
export function parseWikilinkSegments(text: string): TitleSegment[] {
  const segments: TitleSegment[] = [];
  const re = /\[\[([^\[\]|]+?)(?:\|([^\[\]]+?))?\]\]/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(text)) !== null) {
    if (m.index > lastIndex) {
      segments.push({ type: "text", text: text.slice(lastIndex, m.index) });
    }
    const target = m[1].trim();
    const display = (m[2] ?? m[1]).trim();
    if (target) {
      segments.push({ type: "wikilink", target, display });
    }
    lastIndex = m.index + m[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", text: text.slice(lastIndex) });
  }
  return segments;
}
