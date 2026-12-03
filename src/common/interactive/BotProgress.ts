import type { BotMessageHandle, BotView } from './BotResponder.js';

/** Serialize edits and retain only the newest pending update. */
export class BotProgress {
  private latest?: BotView;
  private pending?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(
    private readonly message: BotMessageHandle,
    private readonly onError: () => void,
    private readonly intervalMs = 2500,
  ) {}

  update(view: BotView): void {
    if (this.closed) return;

    this.latest = view;

    if (!this.timer && !this.pending) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.flush();
      }, this.intervalMs);

      this.timer.unref();
    }
  }

  async finish(view: BotView): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.latest = undefined;

    await this.pending;
    await this.message.update(view).catch(this.onError);
  }

  reopen(view: BotView): void {
    this.closed = false;
    this.update(view);
  }

  private flush(): void {
    const view = this.latest;

    this.latest = undefined;

    if (!view || this.closed) return;

    this.pending = this.message
      .update(view)
      .catch(this.onError)
      .finally(() => {
        this.pending = undefined;

        if (this.latest && !this.closed) this.update(this.latest);
      });
  }
}
