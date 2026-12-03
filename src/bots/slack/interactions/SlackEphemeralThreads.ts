import type { BotButton } from '../../../common/interactive/BotResponder.js';

interface EphemeralThread {
  channel: string;
  threadTs: string;
  expiresAt: number;
}

export class SlackEphemeralThreads {
  private readonly threads = new Map<string, EphemeralThread>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly lifetimeMs = 6 * 60 * 60 * 1000,
    private readonly maximumEntries = 2000,
  ) {}

  remember(channel: string, threadTs: string, buttons: BotButton[] = []): void {
    this.prune();

    for (const button of buttons) {
      if (!button.actionId) continue;

      while (this.threads.size >= this.maximumEntries) {
        this.threads.delete(this.threads.keys().next().value!);
      }

      this.threads.set(button.actionId, {
        channel,
        threadTs,
        expiresAt: this.now() + this.lifetimeMs,
      });
    }
  }

  resolve(channel: string, actionId: string): string | undefined {
    this.prune();

    const entry = this.threads.get(actionId);

    return entry?.channel === channel ? entry.threadTs : undefined;
  }

  private prune(): void {
    for (const [id, entry] of this.threads) {
      if (entry.expiresAt <= this.now()) this.threads.delete(id);
    }
  }
}
