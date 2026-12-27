import { parseQuickInput } from "./nlpParser";
import { serializeTaskLine } from "./markdownCodec";

const UNCHECKED_LINE_RE = /^([ \t]*)([-*+])\s+\[ \]\s+(.+)$/;
const ALREADY_PARSED_MARKERS_RE = /[📅⏰🔔🔁✅🔺⏫🔼🔽]/u;

export interface InlineParseResult {
  serializedLine: string;
  summary: string;
}

/**
 * Attempt to parse a raw Markdown checkbox line typed directly in a note inside rootFolder.
 * Returns null if the line is not an unchecked task, already contains metadata emojis,
 * or does not contain any NLP date/time/recurrence/reminder/priority cues.
 */
export function tryParseInlineCheckboxLine(
  rawLine: string,
  now: Date = new Date()
): InlineParseResult | null {
  const m = UNCHECKED_LINE_RE.exec(rawLine);
  if (!m) return null;

  const indent = m[1];
  const bullet = m[2];
  const body = m[3].trim();
  if (!body) return null;

  // Don't re-parse lines that already contain structured metadata markers
  if (ALREADY_PARSED_MARKERS_RE.test(body)) return null;

  const parsed = parseQuickInput(body, now);
  const hasMetadata =
    parsed.dueDate !== null ||
    parsed.dueTime !== null ||
    parsed.recurrence !== null ||
    parsed.reminders.length > 0 ||
    parsed.priority < 4;

  if (!hasMetadata) return null;

  const serializedLine = serializeTaskLine({
    indent,
    bullet,
    completed: false,
    title: parsed.title,
    priority: parsed.priority,
    dueDate: parsed.dueDate,
    dueTime: parsed.dueTime,
    reminders: parsed.reminders,
    recurrence: parsed.recurrence,
    completedDate: null,
    tags: parsed.tags,
  });

  if (serializedLine === rawLine.trimEnd()) return null;

  const summary = parsed.badges
    .filter((b) => b.kind !== "project")
    .map((b) => b.label)
    .join(" · ");

  return { serializedLine, summary };
}
