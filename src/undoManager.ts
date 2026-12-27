/**
 * In-memory Undo stack (privacy-first: never persisted to disk, bounded to last 15 actions).
 * Stores raw snapshots of affected Markdown files strictly inside rootFolder.
 */

export interface FileSnapshot {
  path: string;
  content: string;
}

export interface UndoRecord {
  id: string;
  label: string;
  snapshots: FileSnapshot[];
  createdAtMs: number;
}

const MAX_UNDO_RECORDS = 15;

export class UndoManager {
  private stack: UndoRecord[] = [];

  push(label: string, snapshots: FileSnapshot[]): UndoRecord {
    const rec: UndoRecord = {
      id: `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label,
      snapshots,
      createdAtMs: Date.now(),
    };
    this.stack.push(rec);
    if (this.stack.length > MAX_UNDO_RECORDS) {
      this.stack.shift();
    }
    return rec;
  }

  pop(): UndoRecord | null {
    return this.stack.pop() ?? null;
  }

  popById(id: string): UndoRecord | null {
    const idx = this.stack.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const [rec] = this.stack.splice(idx, 1);
    return rec;
  }

  peek(): UndoRecord | null {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
  }

  clear(): void {
    this.stack = [];
  }

  size(): number {
    return this.stack.length;
  }
}
