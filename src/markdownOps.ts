import { TaskItem } from "./types";
import { indentWidth, serializeDescriptionLines } from "./markdownCodec";

const CHECKBOX_RE = /^([ \t]*)([-*+])\s+\[([ xX])\]\s+/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const SECTION_H2_RE = /^##\s+(.+?)\s*$/;

/**
 * Locate the exact line index of a task in `lines`, tolerating minor external shifts.
 */
export function locateTaskLine(lines: string[], task: TaskItem): number {
  if (task.line >= 0 && task.line < lines.length && lines[task.line] === task.rawLine) {
    return task.line;
  }
  const start = Math.max(0, task.line - 20);
  const end = Math.min(lines.length - 1, task.line + 20);
  for (let i = start; i <= end; i++) {
    if (lines[i] === task.rawLine) return i;
  }
  return lines.findIndex((l) => l === task.rawLine);
}

/**
 * Compute both descriptionEnd (inclusive last description line before any subtask)
 * and subtreeEnd (inclusive last line of descriptions + all nested subtasks).
 */
export function computeBlockBounds(
  lines: string[],
  startIdx: number
): { descriptionEnd: number; subtreeEnd: number } {
  const m = CHECKBOX_RE.exec(lines[startIdx] ?? "");
  const baseIndentW = m ? indentWidth(m[1]) : 0;

  let descriptionEnd = startIdx;
  let subtreeEnd = startIdx;
  let stillInDescription = true;
  let inCodeFence = false;

  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];

    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inCodeFence = !inCodeFence;
      stillInDescription = false;
      continue;
    }
    if (inCodeFence) break;

    if (HEADING_RE.test(line)) break;

    if (!line.trim()) {
      stillInDescription = false;
      break;
    }

    const leading = /^([ \t]*)/.exec(line)?.[1] ?? "";
    const w = indentWidth(leading);
    if (w <= baseIndentW) {
      break;
    }

    // Indented deeper than this task
    if (CHECKBOX_RE.test(line)) {
      stillInDescription = false;
      subtreeEnd = i;
    } else {
      if (stillInDescription) {
        descriptionEnd = i;
      }
      subtreeEnd = i;
    }
  }

  return { descriptionEnd, subtreeEnd };
}

/**
 * Re-indent an extracted block of lines so its root line has `targetIndent`.
 */
export function reindentBlock(blockLines: string[], targetIndent: string): string[] {
  if (blockLines.length === 0) return [];
  const firstLeading = /^([ \t]*)/.exec(blockLines[0])?.[1] ?? "";
  const firstW = indentWidth(firstLeading);

  return blockLines.map((line, idx) => {
    if (idx === 0) {
      return `${targetIndent}${line.slice(firstLeading.length)}`;
    }
    const lead = /^([ \t]*)/.exec(line)?.[1] ?? "";
    const extraW = Math.max(2, indentWidth(lead) - firstW);
    return `${targetIndent}${" ".repeat(extraW)}${line.slice(lead.length)}`;
  });
}

/**
 * Replace a task's checkbox line and its indented description lines without touching nested subtasks.
 */
export function replaceTaskAndDescription(
  content: string,
  task: TaskItem,
  newCheckboxLine: string,
  descriptionLines?: string[]
): string {
  const lines = content.split(/\r?\n/);
  const idx = locateTaskLine(lines, task);
  if (idx < 0) return content;

  if (descriptionLines === undefined) {
    lines[idx] = newCheckboxLine;
    return lines.join("\n");
  }

  const { descriptionEnd } = computeBlockBounds(lines, idx);
  const serializedDesc = serializeDescriptionLines(task.indent, descriptionLines);
  lines.splice(idx, descriptionEnd - idx + 1, newCheckboxLine, ...serializedDesc);
  return lines.join("\n");
}

/**
 * Append a new subtask line right after the parent task's existing descriptions & subtasks.
 */
export function appendSubtaskUnderParent(
  content: string,
  parentTask: TaskItem,
  subtaskLine: string
): string {
  const lines = content.split(/\r?\n/);
  const idx = locateTaskLine(lines, parentTask);
  if (idx < 0) return content;

  const { subtreeEnd } = computeBlockBounds(lines, idx);
  lines.splice(subtreeEnd + 1, 0, subtaskLine);
  return lines.join("\n");
}

/**
 * Remove a task's entire block (checkbox + descriptions + nested subtasks).
 */
export function removeTaskSubtree(
  content: string,
  task: TaskItem
): { nextContent: string; removedLines: string[] } {
  const lines = content.split(/\r?\n/);
  const idx = locateTaskLine(lines, task);
  if (idx < 0) {
    return { nextContent: content, removedLines: [] };
  }
  const { subtreeEnd } = computeBlockBounds(lines, idx);
  const removedLines = lines.splice(idx, subtreeEnd - idx + 1);
  return { nextContent: lines.join("\n"), removedLines };
}

/**
 * Insert a task block under a specific `## Section` (or at top-level before first `##` if sectionName === "").
 * If a non-empty sectionName doesn't exist yet, appends `## sectionName` at the bottom.
 */
export function insertBlockUnderSection(
  content: string,
  blockLines: string[],
  sectionName: string
): string {
  if (blockLines.length === 0) return content;
  const cleanSection = sectionName.trim();
  const lines = content.split(/\r?\n/);

  if (!cleanSection) {
    // Insert right before the first `##` section heading (or at the end if no `##` exists)
    let firstH2 = -1;
    let inFrontmatter = false;
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      if (i === 0 && lines[i].trim() === "---") {
        inFrontmatter = true;
        continue;
      }
      if (inFrontmatter) {
        if (lines[i].trim() === "---" || lines[i].trim() === "...") inFrontmatter = false;
        continue;
      }
      if (/^\s*(`{3,}|~{3,})/.test(lines[i])) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (SECTION_H2_RE.test(lines[i])) {
        firstH2 = i;
        break;
      }
    }

    if (firstH2 === -1) {
      // Append at end
      while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
        lines.pop();
      }
      return [...lines, ...blockLines, ""].join("\n");
    }

    // Walk back over blank lines before firstH2
    let insertAt = firstH2;
    while (insertAt > 0 && lines[insertAt - 1].trim() === "") {
      insertAt--;
    }
    lines.splice(insertAt, 0, ...blockLines);
    return lines.join("\n");
  }

  // Locate `## <sectionName>`
  let sectionIdx = -1;
  let inFrontmatter = false;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (i === 0 && lines[i].trim() === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (lines[i].trim() === "---" || lines[i].trim() === "...") inFrontmatter = false;
      continue;
    }
    if (/^\s*(`{3,}|~{3,})/.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const m = SECTION_H2_RE.exec(lines[i]);
    if (m && m[1].trim().toLowerCase() === cleanSection.toLowerCase()) {
      sectionIdx = i;
      break;
    }
  }

  if (sectionIdx === -1) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
      lines.pop();
    }
    const prefix = lines.length > 0 ? [...lines, ""] : [];
    return [...prefix, `## ${cleanSection}`, ...blockLines, ""].join("\n");
  }

  // Find next heading after sectionIdx
  let nextHeadingIdx = lines.length;
  for (let i = sectionIdx + 1; i < lines.length; i++) {
    if (/^\s*(`{3,}|~{3,})/.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (HEADING_RE.test(lines[i])) {
      nextHeadingIdx = i;
      break;
    }
  }

  let insertAt = nextHeadingIdx;
  while (insertAt > sectionIdx + 1 && lines[insertAt - 1].trim() === "") {
    insertAt--;
  }
  lines.splice(insertAt, 0, ...blockLines);
  return lines.join("\n");
}

/**
 * Append a new `## Section` heading to a Markdown file if it does not already exist.
 */
export function appendSectionHeading(content: string, sectionName: string): string {
  const clean = sectionName.trim();
  if (!clean) return content;
  const lines = content.split(/\r?\n/);

  for (const l of lines) {
    const m = SECTION_H2_RE.exec(l);
    if (m && m[1].trim().toLowerCase() === clean.toLowerCase()) {
      return content; // Already exists
    }
  }

  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  const prefix = lines.length > 0 ? [...lines, ""] : [];
  return [...prefix, `## ${clean}`, ""].join("\n");
}

interface SectionSpan {
  name: string;
  start: number;
  end: number; // exclusive
}

function collectH2SectionSpans(lines: string[]): SectionSpan[] {
  const spans: SectionSpan[] = [];
  let inFrontmatter = false;
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (i === 0 && l.trim() === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (l.trim() === "---" || l.trim() === "...") inFrontmatter = false;
      continue;
    }
    if (/^\s*(`{3,}|~{3,})/.test(l)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const m = SECTION_H2_RE.exec(l);
    if (m) {
      if (spans.length > 0) {
        spans[spans.length - 1].end = i;
      }
      spans.push({ name: m[1].trim(), start: i, end: lines.length });
    } else if (/^#\s+/.test(l) && spans.length > 0) {
      // H1 closes previous H2 span
      spans[spans.length - 1].end = i;
    }
  }
  return spans;
}

/**
 * Rename a `## Section` heading cleanly, preventing duplicate names.
 */
export function renameSectionInMarkdown(
  content: string,
  oldName: string,
  newName: string
): string {
  const cleanOld = oldName.trim().toLowerCase();
  const cleanNew = newName.replace(/[\r\n#]+/g, " ").trim();
  if (!cleanOld || !cleanNew) return content;

  const lines = content.split(/\r?\n/);
  const spans = collectH2SectionSpans(lines);
  const target = spans.find((s) => s.name.toLowerCase() === cleanOld);
  if (!target) return content;

  // Reject collision with a different existing section
  const duplicate = spans.find(
    (s) => s !== target && s.name.toLowerCase() === cleanNew.toLowerCase()
  );
  if (duplicate) {
    throw new Error(`Раздел «${cleanNew}» уже существует в этом файле.`);
  }

  lines[target.start] = `## ${cleanNew}`;
  return lines.join("\n");
}

/**
 * Delete a `## Section` heading:
 * - "keep-tasks": removes ONLY the `##` heading line, preserving all tasks safely.
 * - "delete-tasks": removes the `##` heading and everything inside the section.
 */
export function deleteSectionInMarkdown(
  content: string,
  sectionName: string,
  mode: "keep-tasks" | "delete-tasks"
): string {
  const clean = sectionName.trim().toLowerCase();
  if (!clean) return content;

  const lines = content.split(/\r?\n/);
  const spans = collectH2SectionSpans(lines);
  const target = spans.find((s) => s.name.toLowerCase() === clean);
  if (!target) return content;

  if (mode === "keep-tasks") {
    lines.splice(target.start, 1);
  } else {
    lines.splice(target.start, target.end - target.start);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Move an entire `## Section` block (heading + tasks) one slot left/up or right/down.
 */
export function moveSectionInMarkdown(
  content: string,
  sectionName: string,
  direction: "prev" | "next"
): string {
  const clean = sectionName.trim().toLowerCase();
  const lines = content.split(/\r?\n/);
  const spans = collectH2SectionSpans(lines);
  const idx = spans.findIndex((s) => s.name.toLowerCase() === clean);
  if (idx < 0) return content;

  const swapIdx = direction === "prev" ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= spans.length) return content;

  const first = spans[Math.min(idx, swapIdx)];
  const second = spans[Math.max(idx, swapIdx)];
  // Only swap contiguous H2 spans (between first.start and second.end)
  if (first.end !== second.start) return content;

  const blockA = lines.slice(first.start, first.end);
  const blockB = lines.slice(second.start, second.end);
  // Ensure trailing newline separation between swapped blocks
  if (blockB.length > 0 && blockB[blockB.length - 1].trim() !== "") {
    blockB.push("");
  }
  lines.splice(first.start, second.end - first.start, ...blockB, ...blockA);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Reorder a task's full subtree block before or after a target task inside the same file.
 * Blocks moving a task into its own descendant subtree.
 */
export function reorderTaskInMarkdown(
  content: string,
  sourceTask: TaskItem,
  targetTask: TaskItem,
  position: "before" | "after"
): string {
  const lines = content.split(/\r?\n/);
  const srcStart = locateTaskLine(lines, sourceTask);
  const tgtStart = locateTaskLine(lines, targetTask);
  if (srcStart < 0 || tgtStart < 0 || srcStart === tgtStart) {
    return content;
  }

  const srcBounds = computeBlockBounds(lines, srcStart);
  // Prevent dropping a parent onto one of its own descendants
  if (tgtStart >= srcStart && tgtStart <= srcBounds.subtreeEnd) {
    return content;
  }

  const tgtBounds = computeBlockBounds(lines, tgtStart);
  const blockLen = srcBounds.subtreeEnd - srcStart + 1;
  const extracted = lines.splice(srcStart, blockLen);

  // Match target indentation when reordering
  const reindented = reindentBlock(extracted, targetTask.indent);

  let insertAt: number;
  if (position === "before") {
    insertAt = tgtStart > srcStart ? tgtStart - blockLen : tgtStart;
  } else {
    const adjTgtEnd =
      tgtBounds.subtreeEnd > srcStart
        ? tgtBounds.subtreeEnd - blockLen
        : tgtBounds.subtreeEnd;
    insertAt = adjTgtEnd + 1;
  }

  lines.splice(insertAt, 0, ...reindented);
  return lines.join("\n");
}
