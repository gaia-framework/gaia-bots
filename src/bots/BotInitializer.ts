import 'reflect-metadata';
import { inject, injectable, multiInject, optional } from 'inversify';
import TYPES from '../di/types.js';
import { BotConfigurationError } from '../config/validation.js';
import type { LoggerService } from '../services/interfaces/LoggerService.js';
import { Bot } from '../types/index.js';
import { BotInteractionService } from '../services/BotInteractionService.js';

@injectable()
export class BotInitializer {
  constructor(
    @inject(TYPES.LoggerService) private readonly logger: LoggerService,
    @multiInject(TYPES.Bot) @optional() private readonly bots: Bot[] = [],
    @inject(TYPES.BotInteractionService)
    @optional()
    private readonly controls?: BotInteractionService,
  ) {}

  public async initializeBots(): Promise<{ started: number; failed: number }> {
    let started = 0;
    let failed = 0;

    for (const bot of this.bots) {
      if (bot.enabled) {
        try {
          await bot.start();
          started++;
        } catch (error) {
          failed++;
          this.logger.error(`Bot initialization failed (${bot.name ?? 'adapter'})`, {
            reason: error instanceof BotConfigurationError ? error.message : 'adapter_start_failed',
          });

          try {
            await bot.stop?.();
          } catch {
            this.logger.error('Failed adapter cleanup failed');
          }
        }
      }
    }

    if (failed && !started) throw new Error('No enabled bot could start');

    if (!started) {
      this.logger.warn('No bots were started. All bots are disabled by configuration.');
    }

    return { started, failed };
  }

  public async shutdownBots(): Promise<void> {
    this.controls?.stop();

    await Promise.allSettled(this.bots.map((bot) => bot.stop?.()));
  }
}
