export interface HiddenMemoryReleaserOptions {
  delayMs: number;
  onFlush: () => void;
}

export class HiddenMemoryReleaser {
  private readonly delayMs: number;
  private readonly onFlush: () => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: HiddenMemoryReleaserOptions) {
    this.delayMs = Math.max(0, options.delayMs);
    this.onFlush = options.onFlush;
  }

  get hasPendingTimer(): boolean {
    return this.timer !== null;
  }

  onHidden(): void {
    if (this.disposed || this.timer !== null) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.disposed) {
        this.onFlush();
      }
    }, this.delayMs);
  }

  onShown(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  flushNow(): void {
    this.onShown();
    if (!this.disposed) {
      this.onFlush();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.onShown();
  }
}
