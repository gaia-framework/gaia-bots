import { CommandInteraction } from "discord.js";
import { inject, injectable } from "inversify";
import { DiscordInteractionCommandDispatcher } from "../../dispatchers/DiscordInteractionCommandDispatcher.js";
import { DiscordInteractionHandlerContext } from "../contexts/DiscordInteractionHandlerContext.js";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import TYPES from "../../../../di/types.js";
import { InteractionHandler } from "../../../../common/handlers/index.js";

@injectable()
export class DiscordCommandInteractionHandler implements InteractionHandler<DiscordInteractionHandlerContext> {
  constructor(
    @inject(TYPES.DiscordInteractionCommandDispatcher) private readonly commandManager: DiscordInteractionCommandDispatcher,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService
  ) { }

  canHandle(context: DiscordInteractionHandlerContext): boolean {
    return context.interaction instanceof CommandInteraction &&
      (context.interaction.commandName === 'chat'
        || context.interaction.commandName === 'image');
  }

  async handle(context: DiscordInteractionHandlerContext): Promise<unknown> {
    const interaction = context.interaction as CommandInteraction;

    const commandPrefix = `/${interaction.commandName}`;

    // await interaction.channel?.sendTyping();

    this.loggerService.debug(`Handling command: ${commandPrefix}`);

    const response = await this.commandManager.execute(commandPrefix, context);

    return response;
  }
}
