/**
 * Security & Privacy guardrails for Folder Todo.
 *
 * Design principles:
 * 1. Strict Folder Sandboxing: all file reads/writes are constrained to rootFolder.
 *    Path traversal ('..', null bytes, backslashes, leading slashes) is rejected.
 * 2. Zero network communication: enforced architecturally across the plugin.
 * 3. Safe input boundaries: bounded query lengths, sanitized filenames, no eval/HTML.
 * 4. Privacy helpers: non-reversible task ID hashing and sensitive tag checks.
 */

export const MAX_QUERY_LENGTH = 500;
export const MAX_INPUT_LENGTH = 1000;
export const MAX_FILENAME_LENGTH = 100;

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const FORBIDDEN_FILENAME_CHARS_RE = /[\\/:*?"<>|#^\[\]]/g;

/**
 * Normalize a vault-relative folder path into a safe canonical form (no leading/trailing slashes).
 * Throws if path traversal or control characters are detected.
 */
export function normalizeFolderPath(rawPath: string): string {
  if (typeof rawPath !== "string") {
    throw new Error("Путь к папке должен быть строкой.");
  }
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw new Error("Путь содержит недопустимые управляющие символы.");
  }
  const stripped = trimmed.replace(/^\/+|\/+$/g, "");
  if (!stripped) {
    throw new Error("Корневая папка задач не может быть корнем всего хранилища — укажите отдельную папку.");
  }

  const segments = stripped.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) {
    throw new Error("Укажите корректное имя корневой папки.");
  }
  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg.includes("..")) {
      throw new Error("Обнаружен недопустимый выход за пределы папки (..).");
    }
    if (FORBIDDEN_FILENAME_CHARS_RE.test(seg)) {
      throw new Error(`Недопустимые символы в имени папки: "${seg}".`);
    }
  }
  return segments.join("/");
}

/**
 * Safe normalization that falls back to "Tasks" if user config is corrupted/invalid.
 */
export function safeRootFolder(rawPath: string): string {
  try {
    return normalizeFolderPath(rawPath);
  } catch {
    return "Tasks";
  }
}

/**
 * Normalize a vault-relative file or folder path (without requiring it to be non-empty).
 * Returns null if the path contains traversal or illegal characters.
 */
export function normalizeVaultPath(rawPath: string): string | null {
  if (typeof rawPath !== "string") return null;
  if (CONTROL_CHARS_RE.test(rawPath)) return null;
  const normalized = rawPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) return null;
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      return null;
    }
  }
  return parts.join("/");
}

/**
 * Check whether `targetPath` is strictly inside `rootFolder` (or equal to `rootFolder`).
 */
export function isPathInsideRoot(targetPath: string, rootFolder: string): boolean {
  let cleanRoot: string;
  try {
    cleanRoot = normalizeFolderPath(rootFolder);
  } catch {
    return false;
  }
  const cleanTarget = normalizeVaultPath(targetPath);
  if (!cleanTarget) return false;
  return cleanTarget === cleanRoot || cleanTarget.startsWith(`${cleanRoot}/`);
}

/**
 * Assert `targetPath` is strictly inside `rootFolder` (and optionally must be a .md file).
 * Returns the canonical normalized path or throws a SecurityError.
 */
export function assertPathInsideRoot(
  targetPath: string,
  rootFolder: string,
  requireMarkdown = false
): string {
  const cleanRoot = normalizeFolderPath(rootFolder);
  const cleanTarget = normalizeVaultPath(targetPath);
  if (!cleanTarget || (cleanTarget !== cleanRoot && !cleanTarget.startsWith(`${cleanRoot}/`))) {
    throw new Error("Операция заблокирована: путь выходит за пределы выделенной папки задач.");
  }
  if (requireMarkdown && !cleanTarget.toLowerCase().endsWith(".md")) {
    throw new Error("Операция заблокирована: поддерживаются только Markdown-файлы (.md).");
  }
  return cleanTarget;
}

/**
 * Sanitize a single file or folder segment entered by the user.
 * Strips path separators, traversal sequences, and illegal filesystem characters.
 */
export function sanitizeSegmentName(rawName: string): string {
  const cleaned = rawName
    .replace(CONTROL_CHARS_RE, "")
    .replace(FORBIDDEN_FILENAME_CHARS_RE, "")
    .replace(/\.+/g, (m) => (m.length > 1 ? "" : "."))
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, MAX_FILENAME_LENGTH)
    .trim();

  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error("Укажите корректное имя без спецсимволов.");
  }
  return cleaned;
}

/**
 * Sanitize a relative sub-path (e.g. "Работа/Проект А") inside rootFolder.
 */
export function sanitizeRelativeSubpath(rawSubpath: string): string {
  const replaced = rawSubpath.replace(/\\/g, "/").trim().replace(/^\/+|\/+$/g, "");
  if (!replaced) {
    throw new Error("Укажите имя проекта или папки.");
  }
  const parts = replaced.split("/").filter((s) => s.trim().length > 0);
  if (parts.length === 0) {
    throw new Error("Укажите имя проекта или папки.");
  }
  return parts.map((p) => sanitizeSegmentName(p)).join("/");
}

/**
 * Bound and clean text input to prevent accidental huge inputs or control chars.
 */
export function sanitizeUserText(raw: string, maxLen = MAX_INPUT_LENGTH): string {
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r?\n/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Deterministic non-cryptographic FNV-1a 64-bit-like hex hash so task IDs stored in
 * local reminder state don't duplicate raw plaintext task titles in data.json.
 */
export function hashTaskKey(filePath: string, line: number, title: string): string {
  const input = `${filePath}\u0000${line}\u0000${title.trim().toLowerCase()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i * 31) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const p2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `t_${p1}${p2}`;
}

/**
 * Line-independent deterministic hash (filePath + normalized title) for reminder dedup & snooze
 * so inserting/deleting lines above a task never causes an already-fired reminder to re-trigger,
 * and PC + mobile always compute the exact same key.
 */
export function hashStableReminderKey(filePath: string, title: string): string {
  const input = `${filePath.trim()}\u0000${title.trim().toLowerCase()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i * 31) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const p2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `r_${p1}${p2}`;
}

/**
 * Check if a task carries any user-configured sensitive tag.
 */
export function hasSensitiveTag(taskTags: string[], sensitiveTags: string[]): boolean {
  if (!taskTags.length || !sensitiveTags.length) return false;
  const normalizedSensitive = new Set(
    sensitiveTags
      .map((t) => t.trim().replace(/^#/, "").toLowerCase())
      .filter(Boolean)
  );
  for (const tag of taskTags) {
    const lower = tag.toLowerCase();
    if (normalizedSensitive.has(lower)) return true;
    // Also match sub-tags like "private/finance"
    for (const sens of normalizedSensitive) {
      if (lower.startsWith(`${sens}/`)) return true;
    }
  }
  return false;
}
