import { CommandInteraction } from 'discord.js';
import { injectable, inject } from 'inversify';
import { DiscordCommandInteractionHandler } from './DiscordCommandInteractionHandler.js';
import { DiscordInteractionHandlerContext } from '../contexts/DiscordInteractionHandlerContext.js';
import TYPES from '../../../../di/types.js';
import { LoggerService } from '../../../../services/interfaces/LoggerService.js';
import { InteractionHandler } from '../../../../common/handlers/index.js';

@injectable()
export class DiscordInteractionHandler implements InteractionHandler<DiscordInteractionHandlerContext> {
  constructor(
    @inject(TYPES.DiscordCommandInteractionHandler) private readonly commandInteractionHandler: DiscordCommandInteractionHandler,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService
  ) { }

  canHandle(interaction: unknown): boolean {
    return interaction instanceof CommandInteraction;
  }

  async handle(context: DiscordInteractionHandlerContext): Promise<void> {
    // Check for other interaction types
    if (this.commandInteractionHandler.canHandle(context)) {
      await this.commandInteractionHandler.handle(context);
    } else {
      this.loggerService.debug('[DiscordBot] Interaction type not handled');
    }
  }
}
