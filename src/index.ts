import 'reflect-metadata';
import { container } from './di/inversify.config.js';
import TYPES from './di/types.js';
import { startBots } from './main.js';
import { LoggerService } from './services/interfaces/LoggerService.js';
import { BotInitializer } from './bots/BotInitializer.js';

const logger = container.get<LoggerService>(TYPES.LoggerService);
const botInitializer = container.get<BotInitializer>(TYPES.BotInitializer);

const shutdown = async () => {
  logger.warn('Shutting down bots...');
  await botInitializer.shutdownBots();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

try {
  await startBots(botInitializer, logger);
} catch {
  logger.error('Error starting bots');
  process.exit(1);
}
