import type { KnownEventFromType, SayFn } from '@slack/bolt';
import type { MessageHandlerContext } from '../../../../common/handlers/index.js';
import type { SlackConversationScope } from '../../conversations/SlackConversationScope.js';

export interface SlackMessageHandlerContext extends MessageHandlerContext {
  message: KnownEventFromType<'message' | 'app_mention'>;
  userId: string;
  argsText?: string;
  providerUsername?: string;
  commandText?: string;
  conversationScope: SlackConversationScope;
  say: SayFn;
}
