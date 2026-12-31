import { commandPrefix, parseCommandInput } from '../../../common/commands/CommandInput.js';
import { inject, injectable } from 'inversify';
import { MessageHandler } from '../../../common/handlers/index.js';
import TYPES from '../../../di/types.js';
import { SlackMessageHandlerContext } from '../commands/contexts/SlackMessageHandlerContext.js';
import { SlackCommandDispatcher } from '../dispatchers/SlackCommandDispatcher.js';

@injectable()
export class SlackTextCommandHandler implements MessageHandler<SlackMessageHandlerContext> {
  constructor(
    @inject(TYPES.SlackCommandDispatcher) private readonly commandManager: SlackCommandDispatcher,
  ) {}

  canHandle(context: SlackMessageHandlerContext): boolean {
    if (
      !('text' in context.message) ||
      typeof context.message.text !== 'string' ||
      !context.message.text
    ) {
      return (
        'files' in context.message &&
        Array.isArray(context.message.files) &&
        context.message.files.length > 0 &&
        this.commandManager.hasCommand('!chat')
      );
    }

    const prefix = this.getPrefix(context.message.text);
    return this.commandManager.hasCommand(prefix);
  }

  async handle(context: SlackMessageHandlerContext): Promise<void> {
    const text =
      'text' in context.message && typeof context.message.text === 'string'
        ? context.message.text
        : '';

    if (
      !text &&
      !(
        'files' in context.message &&
        Array.isArray(context.message.files) &&
        context.message.files.length
      )
    )
      return;

    const parsed = parseCommandInput(this.normalizeCommandText(text));
    const registered = this.commandManager.getCommand(parsed.prefix);
    const command = registered ?? this.commandManager.getCommand('!chat');

    if (command) {
      await command.execute({
        ...context,
        commandText: parsed.commandText,
        argsText: registered ? parsed.argsText : parsed.commandText,
      });
    }
  }

  private getPrefix(text: string): string {
    return commandPrefix(this.normalizeCommandText(text));
  }

  private normalizeCommandText(text: string): string {
    return text.replace(/^<@[^>]+>\s+/, '').trim();
  }
}
