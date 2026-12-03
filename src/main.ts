import { BotInitializer } from './bots/BotInitializer.js';
import { LoggerService } from './services/interfaces/LoggerService.js';

export async function startBots(
  botInitializer: BotInitializer,
  logger: LoggerService
) {
  try {
    const result = await botInitializer.initializeBots();

    if (result.failed) logger.warn('Bots started with adapter failures', result);
    else if (result.started) logger.info('Bots started successfully', result);
    else logger.warn('No bots enabled');
  } catch (err) {
    logger.error('Failed to start bots');

    throw err;
  }
}
