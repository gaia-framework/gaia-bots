import { inject, injectable } from 'inversify';
import type { MessageHandler } from '../../../common/handlers/index.js';
import TYPES from '../../../di/types.js';
import type { SlackMessageHandlerContext } from '../commands/contexts/SlackMessageHandlerContext.js';
import { SlackTextCommandHandler } from './SlackTextCommandHandler.js';

@injectable()
export class SlackMessageHandler implements MessageHandler<SlackMessageHandlerContext> {
  constructor(
    @inject(TYPES.SlackTextCommandHandler) private readonly textCommandHandler: SlackTextCommandHandler
  ) {}

  canHandle(message: unknown): boolean {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return false;
    }

    return message.type === 'message' || message.type === 'app_mention';
  }

  async handle(context: SlackMessageHandlerContext): Promise<void> {
    await this.textCommandHandler.handle(context);
  }
}
