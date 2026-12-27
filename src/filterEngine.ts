import { TaskItem } from "./types";
import { MAX_QUERY_LENGTH } from "./security";
import {
  addDays,
  combineDateTime,
  compareDateISO,
  formatDateISO,
  parseDateISO,
  startOfDay,
} from "./dateUtils";

/**
 * Safe recursive-descent boolean filter engine (Todoist-inspired, Russian + English).
 * No eval(), no new Function(), no dynamic regex from user input (ReDoS-proof).
 */

const MAX_AST_DEPTH = 16;

type Token =
  | { type: "LPAREN" }
  | { type: "RPAREN" }
  | { type: "AND" }
  | { type: "OR" }
  | { type: "NOT" }
  | { type: "TERM"; value: string };

type ExprNode =
  | { type: "AND"; left: ExprNode; right: ExprNode }
  | { type: "OR"; left: ExprNode; right: ExprNode }
  | { type: "NOT"; expr: ExprNode }
  | { type: "PRED"; raw: string };

function tokenize(rawQuery: string): Token[] {
  const input = rawQuery.trim();
  if (input.length > MAX_QUERY_LENGTH) {
    throw new Error(`Запрос фильтра слишком длинный (максимум ${MAX_QUERY_LENGTH} символов).`);
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "LPAREN" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "RPAREN" });
      i++;
      continue;
    }
    if (ch === "&") {
      if (input[i + 1] === "&") i++;
      tokens.push({ type: "AND" });
      i++;
      continue;
    }
    if (ch === "|") {
      if (input[i + 1] === "|") i++;
      tokens.push({ type: "OR" });
      i++;
      continue;
    }
    if (ch === "!") {
      tokens.push({ type: "NOT" });
      i++;
      continue;
    }

    // Read a term (supporting quoted values like поиск:"мой текст" or two-word keywords like "без срока")
    let buf = "";
    let inQuotes = false;
    while (i < input.length) {
      const c = input[i];
      if (c === '"') {
        inQuotes = !inQuotes;
        buf += c;
        i++;
        continue;
      }
      if (!inQuotes && (/\s/.test(c) || c === "(" || c === ")" || c === "&" || c === "|" || c === "!")) {
        break;
      }
      buf += c;
      i++;
    }
    if (inQuotes) {
      throw new Error("Незакрытая кавычка в запросе фильтра.");
    }

    const lower = buf.toLowerCase();
    if (lower === "and" || lower === "и") {
      tokens.push({ type: "AND" });
      continue;
    }
    if (lower === "or" || lower === "или") {
      tokens.push({ type: "OR" });
      continue;
    }
    if (lower === "not" || lower === "не") {
      tokens.push({ type: "NOT" });
      continue;
    }

    // Combine known two-word Russian/English predicates cleanly
    if (
      lower === "без" ||
      lower === "со" ||
      lower === "с" ||
      lower === "no" ||
      lower === "has"
    ) {
      const saveI = i;
      while (i < input.length && /\s/.test(input[i])) i++;
      let nextWord = "";
      while (
        i < input.length &&
        !/[\s()&|!"]/.test(input[i])
      ) {
        nextWord += input[i++];
      }
      const combined = `${lower} ${nextWord.toLowerCase()}`;
      if (
        combined === "без срока" ||
        combined === "со сроком" ||
        combined === "с напоминанием" ||
        combined === "no date" ||
        combined === "has date" ||
        combined === "has reminder"
      ) {
        tokens.push({ type: "TERM", value: combined });
        continue;
      }
      // Rewind if not a known multi-word keyword
      i = saveI;
    }

    tokens.push({ type: "TERM", value: buf });
  }

  return tokens;
}

class FilterParser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): ExprNode {
    if (this.tokens.length === 0) {
      throw new Error("Запрос фильтра не может быть пустым.");
    }
    const expr = this.parseOr(0);
    if (this.pos < this.tokens.length) {
      throw new Error("Лишние символы в конце запроса фильтра.");
    }
    return expr;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    return this.tokens[this.pos++];
  }

  private parseOr(depth: number): ExprNode {
    if (depth > MAX_AST_DEPTH) {
      throw new Error("Слишком глубокая вложенность скобок в фильтре.");
    }
    let left = this.parseAnd(depth + 1);
    while (this.peek()?.type === "OR") {
      this.consume();
      const right = this.parseAnd(depth + 1);
      left = { type: "OR", left, right };
    }
    return left;
  }

  private parseAnd(depth: number): ExprNode {
    if (depth > MAX_AST_DEPTH) {
      throw new Error("Слишком глубокая вложенность выражения в фильтре.");
    }
    let left = this.parseUnary(depth + 1);
    while (
      this.peek()?.type === "AND" ||
      this.peek()?.type === "TERM" ||
      this.peek()?.type === "LPAREN" ||
      this.peek()?.type === "NOT"
    ) {
      if (this.peek()?.type === "AND") {
        this.consume();
      }
      const right = this.parseUnary(depth + 1);
      left = { type: "AND", left, right };
    }
    return left;
  }

  private parseUnary(depth: number): ExprNode {
    if (depth > MAX_AST_DEPTH) {
      throw new Error("Слишком глубокая вложенность оператора отрицания.");
    }
    if (this.peek()?.type === "NOT") {
      this.consume();
      return { type: "NOT", expr: this.parseUnary(depth + 1) };
    }
    return this.parsePrimary(depth + 1);
  }

  private parsePrimary(depth: number): ExprNode {
    const tok = this.peek();
    if (!tok) {
      throw new Error("Неожиданный конец запроса фильтра.");
    }
    if (tok.type === "LPAREN") {
      this.consume();
      const inner = this.parseOr(depth + 1);
      if (this.peek()?.type !== "RPAREN") {
        throw new Error("Отсутствует закрывающая скобка ')'.");
      }
      this.consume();
      return inner;
    }
    if (tok.type === "TERM") {
      this.consume();
      return { type: "PRED", raw: tok.value };
    }
    throw new Error("Некорректный синтаксис оператора в фильтре.");
  }
}

function stripQuotes(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1);
  }
  return t;
}

export function isTaskOverdue(task: TaskItem, now: Date): boolean {
  if (!task.dueDate || task.completed) return false;
  const todayISO = formatDateISO(now);
  const cmp = compareDateISO(task.dueDate, todayISO);
  if (cmp < 0) return true;
  if (cmp === 0 && task.dueTime) {
    const dt = combineDateTime(task.dueDate, task.dueTime);
    if (dt && dt.getTime() < now.getTime()) return true;
  }
  return false;
}

function evalPredicate(raw: string, task: TaskItem, now: Date): boolean {
  const lower = raw.toLowerCase();
  const today = startOfDay(now);
  const todayISO = formatDateISO(today);
  const tomorrowISO = formatDateISO(addDays(today, 1));

  // Quoted free-text search: "отчёт"
  if (raw.startsWith('"') && raw.endsWith('"')) {
    const needle = stripQuotes(raw).toLowerCase();
    return task.title.toLowerCase().includes(needle);
  }

  // Date predicates
  if (lower === "сегодня" || lower === "today") {
    return task.dueDate === todayISO;
  }
  if (lower === "завтра" || lower === "tomorrow") {
    return task.dueDate === tomorrowISO;
  }
  if (lower === "просрочено" || lower === "overdue") {
    return isTaskOverdue(task, now);
  }
  if (
    lower === "без срока" ||
    lower === "без_срока" ||
    lower === "no date" ||
    lower === "no_date"
  ) {
    return task.dueDate === null;
  }
  if (lower === "со сроком" || lower === "has date") {
    return task.dueDate !== null;
  }

  // Next N days: 7д, 7d, 14д, 30d
  const ndMatch = /^(\d{1,3})[дd]$/.exec(lower);
  if (ndMatch) {
    if (!task.dueDate) return false;
    const days = Number(ndMatch[1]);
    const endISO = formatDateISO(addDays(today, Math.max(0, days - 1)));
    return compareDateISO(task.dueDate, todayISO) >= 0 && compareDateISO(task.dueDate, endISO) <= 0;
  }

  // Priority: p1..p4
  const prioMatch = /^p([1-4])$/.exec(lower);
  if (prioMatch) {
    return task.priority === Number(prioMatch[1]);
  }

  // Tag: #работа
  if (lower.startsWith("#") && lower.length > 1) {
    const targetTag = lower.slice(1);
    return task.tags.some((t) => t === targetTag || t.startsWith(`${targetTag}/`));
  }

  // Project shorthand: @Работа
  if (lower.startsWith("@") && lower.length > 1) {
    const needle = stripQuotes(raw.slice(1)).toLowerCase();
    return (
      task.projectName.toLowerCase() === needle ||
      task.projectName.toLowerCase().endsWith(`/${needle}`) ||
      task.projectName.toLowerCase().includes(needle)
    );
  }

  // Recurrence / Reminder / Subtask / Completed
  if (lower === "повторяется" || lower === "recurring") {
    return task.recurrence !== null;
  }
  if (
    lower === "с напоминанием" ||
    lower === "напоминание" ||
    lower === "reminder" ||
    lower === "has reminder"
  ) {
    return task.reminders.length > 0;
  }
  if (lower === "подзадача" || lower === "subtask") {
    return task.indentLevel > 0;
  }
  if (lower === "выполнено" || lower === "completed" || lower === "done") {
    return task.completed;
  }

  // Key:value predicates
  const colonIdx = raw.indexOf(":");
  if (colonIdx > 0) {
    const key = raw.slice(0, colonIdx).toLowerCase();
    const val = stripQuotes(raw.slice(colonIdx + 1));
    const valLower = val.toLowerCase();

    if (key === "до" || key === "before") {
      if (!task.dueDate) return false;
      const target = valLower === "сегодня" || valLower === "today"
        ? todayISO
        : valLower === "завтра" || valLower === "tomorrow"
          ? tomorrowISO
          : parseDateISO(val)
            ? val
            : null;
      return target !== null && compareDateISO(task.dueDate, target) < 0;
    }

    if (key === "после" || key === "after") {
      if (!task.dueDate) return false;
      const target = valLower === "сегодня" || valLower === "today"
        ? todayISO
        : valLower === "завтра" || valLower === "tomorrow"
          ? tomorrowISO
          : parseDateISO(val)
            ? val
            : null;
      return target !== null && compareDateISO(task.dueDate, target) > 0;
    }

    if (key === "проект" || key === "project") {
      return (
        task.projectName.toLowerCase() === valLower ||
        task.projectName.toLowerCase().includes(valLower)
      );
    }

    if (key === "папка" || key === "folder") {
      return (
        task.folderRelPath.toLowerCase() === valLower ||
        task.folderRelPath.toLowerCase().startsWith(`${valLower}/`)
      );
    }

    if (key === "раздел" || key === "section") {
      return task.section.toLowerCase().includes(valLower);
    }

    if (key === "поиск" || key === "search") {
      return (
        task.title.toLowerCase().includes(valLower) ||
        task.projectName.toLowerCase().includes(valLower) ||
        task.tags.some((t) => t.includes(valLower))
      );
    }
  }

  // Fallback: safe case-insensitive substring match against title
  return task.title.toLowerCase().includes(lower);
}

function evalNode(node: ExprNode, task: TaskItem, now: Date): boolean {
  switch (node.type) {
    case "AND":
      return evalNode(node.left, task, now) && evalNode(node.right, task, now);
    case "OR":
      return evalNode(node.left, task, now) || evalNode(node.right, task, now);
    case "NOT":
      return !evalNode(node.expr, task, now);
    case "PRED":
      return evalPredicate(node.raw, task, now);
  }
}

export interface CompiledFilter {
  matches(task: TaskItem, now?: Date): boolean;
  includesCompleted: boolean;
}

export function compileFilterQuery(query: string): CompiledFilter {
  const tokens = tokenize(query);
  const parser = new FilterParser(tokens);
  const ast = parser.parse();
  const includesCompleted = tokens.some(
    (t) =>
      t.type === "TERM" &&
      (t.value.toLowerCase() === "выполнено" ||
        t.value.toLowerCase() === "completed" ||
        t.value.toLowerCase() === "done")
  );
  return {
    includesCompleted,
    matches: (task: TaskItem, now: Date = new Date()) => {
      if (!includesCompleted && task.completed) {
        return false;
      }
      return evalNode(ast, task, now);
    },
  };
}

export function validateFilterQuery(
  query: string
): { ok: true } | { ok: false; error: string } {
  try {
    compileFilterQuery(query);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Некорректный синтаксис фильтра.",
    };
  }
}

export function evaluateFilter(
  query: string,
  tasks: TaskItem[],
  now: Date = new Date()
): TaskItem[] {
  const compiled = compileFilterQuery(query);
  return tasks.filter((t) => compiled.matches(t, now));
}
