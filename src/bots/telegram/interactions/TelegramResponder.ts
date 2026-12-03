import type { TelegramPollingClient } from '../services/TelegramPollingClient.js';
import type { InlineKeyboardButton, InlineKeyboardMarkup, Message } from 'node-telegram-bot-api';
import type { BotResponder, BotView } from '../../../common/interactive/BotResponder.js';
import { sendBotView } from '../../../common/interactive/BotResponder.js';
import type { ExternalConversationReference } from '../../../services/ConversationService.js';
import { normalizeBotOutput } from '../../../common/mediator/BotOutput.js';
import { sendBotDeliveryText } from '../../../services/BotDeliveryText.js';
import {
  BotDeliveryFailure,
  classifyPlatformDeliveryFailure,
} from '../../../services/BotDeliveryClient.js';

export function telegramReference(message: Message): ExternalConversationReference {
  return {
    source: 'telegram',
    sourceConversationId: message.message_thread_id
      ? `${message.chat.id}:topic:${message.message_thread_id}`
      : message.chat.id.toString(),
  };
}

export function telegramDeliveryTarget(
  value: string,
): { chatId: string; message_thread_id?: number } | undefined {
  const match = /^(-?\d+)(?::topic:([1-9]\d*))?$/.exec(value);

  if (!match) return undefined;
  if (!match[2]) return { chatId: match[1] };

  const topic = Number(match[2]);

  return Number.isSafeInteger(topic) ? { chatId: match[1], message_thread_id: topic } : undefined;
}

export function telegramView(view: BotView): {
  reply_markup: InlineKeyboardMarkup;
  link_preview_options: { is_disabled: boolean };
} {
  const buttons = view.buttons ?? [];
  const inline_keyboard: InlineKeyboardButton[][] = [];

  for (let index = 0; index < buttons.length; index += 2) {
    inline_keyboard.push(
      buttons.slice(index, index + 2).map((button) => ({
        text: button.label,
        ...(button.url ? { url: button.url } : { callback_data: button.actionId }),
      })),
    );
  }

  return { reply_markup: { inline_keyboard }, link_preview_options: { is_disabled: true } };
}

export function createTelegramResponder(
  bot: TelegramPollingClient,
  message: Message,
  userId: number,
): BotResponder {
  const thread = message.message_thread_id ? { message_thread_id: message.message_thread_id } : {};

  return {
    scopeId: telegramReference(message).sourceConversationId,
    isPrivate: message.chat.type === 'private',
    async post(view) {
      const sent = await bot.api.sendMessage({
        chat_id: message.chat.id,
        text: view.text,
        ...thread,
        ...telegramView(view),
      });

      return {
        update: async (next) => {
          await bot.api.editMessageText({
            text: next.text,
            chat_id: message.chat.id,
            message_id: sent.message_id,
            ...telegramView(next),
          });
        },
      };
    },
    async replyPrivate(view) {
      await sendBotView(view, 4096, (part) =>
        bot.api.sendMessage({ chat_id: userId, text: part.text, ...telegramView(part) }),
      );
    },
    async deliver(content) {
      let accepted = 0;

      try {
        for (const item of normalizeBotOutput(content)) {
          if (item.type === 'text') {
            await sendBotDeliveryText(item.text, 4096, (text) =>
              bot.api.sendMessage({ chat_id: message.chat.id, text, ...thread }),
            );
          } else {
            await bot.api.sendPhoto({ chat_id: message.chat.id, photo: item.url, ...thread });
          }

          accepted++;
        }
      } catch (error) {
        if (accepted > 0)
          throw new BotDeliveryFailure('platform_partial_delivery', false, 'unknown');
        if (error instanceof BotDeliveryFailure) throw error;

        throw classifyPlatformDeliveryFailure(error);
      }
    },
  };
}
