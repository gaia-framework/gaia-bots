import { Command } from '../../../common/commands/index.js';
import { SlackMessageHandlerContext } from './contexts/SlackMessageHandlerContext.js';

export interface SlackMessageCommand extends Command<SlackMessageHandlerContext> {
  prefix: string;
  execute(context: SlackMessageHandlerContext): Promise<unknown>;
}
