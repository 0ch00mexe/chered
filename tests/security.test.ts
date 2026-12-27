import { describe, expect, it } from "vitest";
import {
  assertPathInsideRoot,
  hasSensitiveTag,
  hashTaskKey,
  isPathInsideRoot,
  normalizeFolderPath,
  sanitizeRelativeSubpath,
  sanitizeSegmentName,
} from "../src/security";

describe("security guardrails", () => {
  it("blocks path traversal and vault-root escape", () => {
    expect(() => normalizeFolderPath("")).toThrow();
    expect(() => normalizeFolderPath("/")).toThrow();
    expect(() => normalizeFolderPath("../Secrets")).toThrow();
    expect(() => normalizeFolderPath("Tasks/../Private")).toThrow();
    expect(() => normalizeFolderPath("Tasks\u0000evil")).toThrow();

    expect(normalizeFolderPath("/Tasks/Work/")).toBe("Tasks/Work");
    expect(isPathInsideRoot("Tasks/Work/Project.md", "Tasks")).toBe(true);
    expect(isPathInsideRoot("TasksEvil/Note.md", "Tasks")).toBe(false);
    expect(isPathInsideRoot("Tasks/../Secret.md", "Tasks")).toBe(false);
    expect(isPathInsideRoot("Other/Note.md", "Tasks")).toBe(false);
  });

  it("enforces root folder and markdown extension on assertPathInsideRoot", () => {
    expect(assertPathInsideRoot("Tasks/Work/Plan.md", "Tasks", true)).toBe(
      "Tasks/Work/Plan.md"
    );
    expect(() => assertPathInsideRoot("Tasks/script.js", "Tasks", true)).toThrow();
    expect(() => assertPathInsideRoot("Outside/Plan.md", "Tasks", true)).toThrow();
  });

  it("sanitizes filenames and relative subpaths safely", () => {
    expect(sanitizeSegmentName("Мой проект:*?")).toBe("Мой проект");
    expect(sanitizeRelativeSubpath("/Работа/2026/Релиз/")).toBe("Работа/2026/Релиз");
    expect(() => sanitizeSegmentName("...")).toThrow();
  });

  it("hashes task keys without storing raw title plaintext", () => {
    const h = hashTaskKey("Tasks/Inbox.md", 3, "Секретный пароль от сейфа");
    expect(h).toMatch(/^t_[0-9a-f]{16}$/);
    expect(h).not.toContain("сейф");
  });

  it("detects sensitive tags including nested sub-tags", () => {
    expect(hasSensitiveTag(["личное"], ["личное", "private"])).toBe(true);
    expect(hasSensitiveTag(["private/bank"], ["private"])).toBe(true);
    expect(hasSensitiveTag(["работа"], ["личное", "private"])).toBe(false);
  });
});
