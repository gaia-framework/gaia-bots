import type { BotUserSession } from '../../services/AuthService.js';
import type { ExternalConversationReference } from '../../services/ConversationService.js';
import type { RunChatImageInput } from '../../services/RunChatService.js';
import { sendBotDeliveryText } from '../../services/BotDeliveryText.js';

export interface BotButton {
  label: string;
  actionId?: string;
  url?: string;
  danger?: boolean;
}

export interface BotView {
  text: string;
  buttons?: BotButton[];
}

/** Split private text in order and attach controls only to the final part. */
export async function sendBotView(
  view: BotView,
  maxLength: number,
  send: (part: BotView) => Promise<unknown>,
): Promise<void> {
  let sentLength = 0;

  await sendBotDeliveryText(
    view.text,
    maxLength,
    (text) => {
      sentLength += text.length;

      return send({ text, buttons: sentLength === view.text.length ? view.buttons : undefined });
    },
    true,
  );
}

export interface BotMessageHandle {
  update(view: BotView): Promise<void>;
}

export interface BotResponder {
  readonly scopeId: string;
  readonly isPrivate: boolean;
  post(view: BotView): Promise<BotMessageHandle>;
  replyPrivate(view: BotView): Promise<void>;
  deliver(content: unknown): Promise<void>;
}

export interface BotChatOptions {
  images?: RunChatImageInput[];
  polling?: boolean;
  providerStreamingEnabled?: boolean;
}

export interface BotInteractionContext {
  readonly session: BotUserSession;
  readonly reference: ExternalConversationReference;
  readonly responder: BotResponder;
  chat(prompt: string, options?: BotChatOptions): Promise<void>;
}
