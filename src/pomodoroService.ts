import { CheredSettings } from "./types";

export type PomodoroPhase = "work" | "shortBreak" | "longBreak";

export interface PomodoroSnapshot {
  phase: PomodoroPhase;
  running: boolean;
  remainingSec: number;
  totalSec: number;
  completedCycles: number;
  /** 0..1 */
  progress: number;
}

export function formatTimerMMSS(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m < 10 ? "0" : ""}${m}:${s < 10 ? "0" : ""}${s}`;
}

export function phaseLabelRu(phase: PomodoroPhase): string {
  switch (phase) {
    case "work":
      return "ФОКУС";
    case "shortBreak":
      return "ПЕРЕРЫВ";
    case "longBreak":
      return "ДЛИННЫЙ ПЕРЕРЫВ";
  }
}

/**
 * Standalone local Pomodoro timer (not tied to a single task).
 * Zero network calls, privacy-safe notifications.
 */
export class PomodoroService {
  private phase: PomodoroPhase = "work";
  private running = false;
  private remainingSec: number;
  private totalSec: number;
  private completedCycles = 0;
  private intervalId: number | null = null;
  private lastTickMs = 0;

  constructor(
    private readonly getSettings: () => CheredSettings,
    private readonly onUpdate: (snap: PomodoroSnapshot) => void,
    private readonly onPhaseComplete: (completedPhase: PomodoroPhase, nextPhase: PomodoroPhase) => void
  ) {
    const workSec = this.durationFor("work");
    this.remainingSec = workSec;
    this.totalSec = workSec;
  }

  private durationFor(phase: PomodoroPhase): number {
    const s = this.getSettings();
    const min =
      phase === "work"
        ? Math.max(1, Math.min(180, s.pomodoroWorkMin || 25))
        : phase === "shortBreak"
          ? Math.max(1, Math.min(60, s.pomodoroShortBreakMin || 5))
          : Math.max(1, Math.min(90, s.pomodoroLongBreakMin || 15));
    return Math.round(min * 60);
  }

  getSnapshot(): PomodoroSnapshot {
    const progress =
      this.totalSec > 0 ? Math.min(1, Math.max(0, 1 - this.remainingSec / this.totalSec)) : 0;
    return {
      phase: this.phase,
      running: this.running,
      remainingSec: this.remainingSec,
      totalSec: this.totalSec,
      completedCycles: this.completedCycles,
      progress,
    };
  }

  start(): void {
    if (this.running) return;
    if (this.remainingSec <= 0) {
      this.totalSec = this.durationFor(this.phase);
      this.remainingSec = this.totalSec;
    }
    this.running = true;
    this.lastTickMs = Date.now();
    this.intervalId = window.setInterval(() => this.tick(), 500);
    this.emit();
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.clearInterval();
    this.emit();
  }

  toggle(): void {
    if (this.running) this.pause();
    else this.start();
  }

  reset(): void {
    this.pause();
    this.totalSec = this.durationFor(this.phase);
    this.remainingSec = this.totalSec;
    this.emit();
  }

  switchPhase(next: PomodoroPhase): void {
    this.pause();
    this.phase = next;
    this.totalSec = this.durationFor(next);
    this.remainingSec = this.totalSec;
    this.emit();
  }

  skip(): void {
    const prev = this.phase;
    const next = this.advancePhase(false);
    this.pause();
    this.phase = next;
    this.totalSec = this.durationFor(next);
    this.remainingSec = this.totalSec;
    if (prev !== next) {
      this.emit();
    }
  }

  /** Sync duration when settings change while timer is stopped and untouched. */
  syncSettings(): void {
    if (!this.running && this.remainingSec === this.totalSec) {
      this.totalSec = this.durationFor(this.phase);
      this.remainingSec = this.totalSec;
      this.emit();
    }
  }

  stop(): void {
    this.running = false;
    this.clearInterval();
  }

  /** Exposed for deterministic unit testing */
  advanceSeconds(elapsedSec: number): void {
    if (!this.running || elapsedSec <= 0) return;
    this.remainingSec -= elapsedSec;
    if (this.remainingSec <= 0) {
      const finishedPhase = this.phase;
      const nextPhase = this.advancePhase(true);
      this.running = false;
      this.clearInterval();
      this.phase = nextPhase;
      this.totalSec = this.durationFor(nextPhase);
      this.remainingSec = this.totalSec;
      this.emit();
      this.onPhaseComplete(finishedPhase, nextPhase);
      return;
    }
    this.emit();
  }

  private advancePhase(completedNaturally: boolean): PomodoroPhase {
    if (this.phase === "work") {
      if (completedNaturally) {
        this.completedCycles += 1;
      }
      return this.completedCycles > 0 && this.completedCycles % 4 === 0
        ? "longBreak"
        : "shortBreak";
    }
    return "work";
  }

  private tick(): void {
    const now = Date.now();
    const deltaSec = Math.floor((now - this.lastTickMs) / 1000);
    if (deltaSec < 1) return;
    this.lastTickMs += deltaSec * 1000;
    this.advanceSeconds(deltaSec);
  }

  private clearInterval(): void {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private emit(): void {
    this.onUpdate(this.getSnapshot());
  }
}
