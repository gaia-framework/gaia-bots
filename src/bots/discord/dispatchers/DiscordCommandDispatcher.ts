import { inject, injectable, multiInject, optional } from 'inversify';
import { MediatorFactory } from '../../../factories/MediatorFactory.js';
import { DiscordMessageCommand } from '../commands/messages/index.js';
import { DiscordMessageHandlerContext } from '../handlers/contexts/DiscordMessageHandlerContext.js';
import { LoggerService } from '../../../services/interfaces/LoggerService.js';
import TYPES from '../../../di/types.js';
import { CommandDispatcher } from '../../../common/commands/CommandDispatcher.js';
import { BotInteractionService } from '../../../services/BotInteractionService.js';
import { parseBotControlCommand } from '../../../common/commands/BotCommands.js';
import { normalizeDiscordCommandContent } from '../messages/DiscordCommandInput.js';

@injectable()
export class DiscordCommandDispatcher
  implements CommandDispatcher<DiscordMessageCommand, DiscordMessageHandlerContext>
{
  private readonly commandRegistry: Map<string, DiscordMessageCommand>;

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.MediatorFactory) private readonly mediatorFactory: MediatorFactory,
    @multiInject(TYPES.DiscordMessageCommand) commands: DiscordMessageCommand[],
    @inject(TYPES.BotInteractionService)
    @optional()
    private readonly controls?: BotInteractionService,
  ) {
    this.commandRegistry = new Map(commands.map((command) => [command.prefix, command]));
  }

  public getCommand(prefix: string): DiscordMessageCommand | undefined {
    return this.commandRegistry.get(prefix);
  }

  public hasCommand(prefix: string): boolean {
    return (
      this.commandRegistry.has(prefix) || Boolean(this.controls && parseBotControlCommand(prefix))
    );
  }

  async execute(prefix: string, context: DiscordMessageHandlerContext) {
    if (this.controls) {
      const control = parseBotControlCommand(
        normalizeDiscordCommandContent(context.message.content, context.message.client?.user?.id),
      );

      if (control) {
        if (!context.interactive) {
          throw new Error('Discord controls require a linked interaction context');
        }

        // Text attachments can append content after an explicit model ID.
        const argument =
          control.name === 'model' ? control.argument.split(/\s+/, 1)[0] : control.argument;

        await this.controls.command(context.interactive, control.name, argument);

        return;
      }
    }

    const command = this.getCommand(prefix);

    if (command) {
      this.loggerService.debug(`Executing discord command: ${prefix}`);

      const response = await command.execute({ ...context });

      if (response) {
        const mediator = this.mediatorFactory.getDiscordMediator();

        await mediator.sendMessageToClient(response, context);

        return response;
      }

      return;
    }

    await this.mediatorFactory
      .getDiscordMediator()
      .sendMessageToClient(
        'That command is not supported. Use !help for available commands.',
        context,
      );
  }
}
