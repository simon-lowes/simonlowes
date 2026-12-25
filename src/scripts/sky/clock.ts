/**
 * Monotonic animation clock that tracks cumulative paused/hidden time so
 * pause/resume and background tab switches never reset or jump animation time.
 */
export class AnimationClock {
  private originMs: number | null = null;
  private pausedAtMs: number | null = null;
  private accumulatedPausedMs = 0;
  private elapsedSeconds = 0;
  private lastTickSeconds = 0;

  public start(nowMs: number): void {
    if (this.originMs === null) {
      this.originMs = nowMs;
      this.pausedAtMs = null;
      return;
    }
    if (this.pausedAtMs !== null) {
      this.accumulatedPausedMs += Math.max(0, nowMs - this.pausedAtMs);
      this.pausedAtMs = null;
    }
  }

  public pause(nowMs: number): void {
    if (this.originMs !== null && this.pausedAtMs === null) {
      this.pausedAtMs = nowMs;
    }
  }

  public tick(nowMs: number): { elapsedSeconds: number; frameDeltaSeconds: number } {
    if (this.originMs === null) {
      this.originMs = nowMs;
    }
    if (this.pausedAtMs !== null) {
      this.accumulatedPausedMs += Math.max(0, nowMs - this.pausedAtMs);
      this.pausedAtMs = null;
    }
    const rawElapsed = Math.max(0, (nowMs - this.originMs - this.accumulatedPausedMs) * 0.001);
    const elapsedSeconds = Math.max(this.elapsedSeconds, rawElapsed);
    const frameDeltaSeconds = Math.max(0, elapsedSeconds - this.lastTickSeconds);
    this.elapsedSeconds = elapsedSeconds;
    this.lastTickSeconds = elapsedSeconds;
    return { elapsedSeconds, frameDeltaSeconds };
  }

  public getElapsedSeconds(): number {
    return this.elapsedSeconds;
  }
}
