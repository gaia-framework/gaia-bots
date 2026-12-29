import { commandPrefix, parseCommandInput } from '../../../../common/commands/CommandInput.js';
import { inject, injectable } from "inversify";
import { DiscordCommandDispatcher } from "../../dispatchers/DiscordCommandDispatcher.js";
import { DiscordMessageHandlerContext } from "../contexts/DiscordMessageHandlerContext.js";
import TYPES from "../../../../di/types.js";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import { MessageHandler } from "../../../../common/handlers/index.js";
import { normalizeDiscordCommandContent } from '../../messages/DiscordCommandInput.js';
import { sendDiscordTypingIndicator } from '../../messages/DiscordTypingIndicator.js';

@injectable()
export class DiscordTextCommandHandler implements MessageHandler<DiscordMessageHandlerContext> {
  constructor(
    @inject(TYPES.DiscordCommandDispatcher) private readonly commandManager: DiscordCommandDispatcher,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService
  ) {
  }

  canHandle(context: DiscordMessageHandlerContext): boolean {
    const content = normalizeDiscordCommandContent(context.message.content, context.message.client?.user?.id);

    return this.commandManager.hasCommand(commandPrefix(content));
  }

  async handle(context: DiscordMessageHandlerContext): Promise<void> {
    const message = context.message;
    if (message.author.bot) {
      return;
    }

    this.loggerService.debug('[DiscordBot] Text command dispatch started');

    const parsed = parseCommandInput(normalizeDiscordCommandContent(message.content, message.client?.user?.id));

    message.content = parsed.commandText;

    void sendDiscordTypingIndicator(message.channel, this.loggerService);

    await this.commandManager.execute(parsed.prefix, { ...context, argsText: parsed.argsText });
  }
}
