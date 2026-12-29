import type { Bot } from '../types/index.js';
import { validateBotConfig, type BotPlatform } from '../config/validation.js';

/** Defer adapter construction so one invalid platform cannot prevent the others starting. */
export class ConfiguredBot implements Bot {
  private instance?: Bot;

  constructor(public readonly name: BotPlatform, public enabled: boolean, private readonly create: () => Bot) { }

  async start(): Promise<void> {
    validateBotConfig(this.name);
    this.instance = this.create();
    await this.instance.start();
  }

  async stop(): Promise<void> {
    await this.instance?.stop?.();
  }
}
