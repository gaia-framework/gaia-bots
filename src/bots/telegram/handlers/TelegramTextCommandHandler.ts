import { inject, injectable } from 'inversify';
import { TelegramHandlerContext } from './contexts/TelegramHandlerContext.js';
import { TelegramCommandDispatcher } from '../dispatchers/TelegramCommandDispatcher.js';
import { MediatorFactory } from '../../../factories/MediatorFactory.js';
import TYPES from '../../../di/types.js';
import { LoggerService } from '../../../services/interfaces/LoggerService.js';
import { MessageHandler } from '../../../common/handlers/index.js';

@injectable()
export class TelegramTextCommandHandler implements MessageHandler<TelegramHandlerContext> {
  constructor(
    @inject(TYPES.TelegramCommandDispatcher) private readonly commandManager: TelegramCommandDispatcher,
    @inject(TYPES.MediatorFactory) private readonly mediatorFactory: MediatorFactory,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
  ) {}

  canHandle(context: TelegramHandlerContext): boolean {
    if (context.message.text !== undefined) {
      return true;
    }

    if (
      context.message.photo !== undefined ||
      context.message.voice !== undefined ||
      context.message.audio !== undefined
    ) {
      return true;
    }

    this.loggerService.debug('[TelegramBot] Unsupported message type');
    return false;
  }

  async handle(context: TelegramHandlerContext): Promise<unknown> {
    this.loggerService.debug('[TelegramBot] Text command dispatch started');

    if (
      context.message.photo !== undefined ||
      context.message.voice !== undefined ||
      context.message.audio !== undefined
    ) {
      return await this.commandManager.execute('chat', {
        ...context,
        commandPrefix: 'chat',
        commandText: context.message.caption ?? '',
        argsText: context.message.caption ?? '',
        isExplicitCommand: false,
      });
    }

    if (context.message.text === undefined) {
      return undefined;
    }

    const parsedCommand = this.parseMessage(context.message.text);
    if (
      parsedCommand.isExplicitCommand &&
      !this.commandManager.hasCommand(parsedCommand.commandPrefix)
    ) {
      await this.sendUnknownCommand(context, parsedCommand.commandPrefix);
      return undefined;
    }

    return await this.commandManager.execute(parsedCommand.commandPrefix, {
      ...context,
      ...parsedCommand,
    });
  }

  private parseMessage(text: string) {
    const trimmedText = text.trim();
    const firstToken = trimmedText.split(/\s+/, 1)[0] ?? '';

    if (firstToken.startsWith('/') || firstToken.startsWith('!')) {
      const commandPrefix = this.normalizeCommandPrefix(firstToken);
      const argsText = trimmedText.slice(firstToken.length).trim();

      return {
        commandPrefix,
        commandText: argsText,
        argsText,
        isExplicitCommand: true,
      };
    }

    return {
      commandPrefix: 'chat',
      commandText: trimmedText,
      argsText: trimmedText,
      isExplicitCommand: false,
    };
  }

  private normalizeCommandPrefix(prefix: string): string {
    return prefix
      .replace(/^[/!]+/, '')
      .split('@')[0]
      .toLowerCase();
  }

  private async sendUnknownCommand(
    context: TelegramHandlerContext,
    commandPrefix: string,
  ): Promise<void> {
    const supportedCommands = this.commandManager
      .getTelegramMenuCommands()
      .map((command) => `/${command.command}`)
      .join(', ');

    const mediator = this.mediatorFactory.getMediator('telegram');
    await mediator.sendMessageToClient(
      [
        `Unknown command: /${commandPrefix}`,
        supportedCommands
          ? `Available commands: ${supportedCommands}`
          : 'No Telegram commands are currently registered.',
        'Send a plain message without a command to chat with GAIA.',
      ].join('\n'),
      context,
    );
  }
}
