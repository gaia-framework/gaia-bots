import type { TelegramPollingClient } from './services/TelegramPollingClient.js';
import type { CallbackQuery, Message } from 'node-telegram-bot-api';
import { inject, injectable, optional } from 'inversify';
import { TelegramMessageHandler } from './handlers/TelegramMessageHandler.js';
import { TelegramCommandDispatcher } from './dispatchers/TelegramCommandDispatcher.js';
import TYPES from '../../di/types.js';
import { TelegramServiceImpl } from './services/TelegramServiceImpl.js';
import { LoggerService } from '../../services/interfaces/LoggerService.js';
import { config } from '../../config/config.js';
import { Bot } from '../../types/index.js';
import { UserService } from '../../services/UserService.js';
import { BotInteractionService } from '../../services/BotInteractionService.js';
import { BOT_MENU_COMMANDS, parseBotControlCommand } from '../../common/commands/BotCommands.js';
import {
  createTelegramResponder,
  telegramReference,
  telegramDeliveryTarget,
} from './interactions/TelegramResponder.js';
import { botDeliveryFailureMessage, sendBotDeliveryText } from '../../services/BotDeliveryText.js';
import {
  BotDeliveryClient,
  BotDeliveryFailure,
  classifyPlatformDeliveryFailure,
} from '../../services/BotDeliveryClient.js';

const controlDescriptions = {
  models: 'List available GAIA models',
  model: 'Show or change this conversation model',
  clear: 'Confirm clearing this conversation context',
  stop: 'Stop the current request',
  open: 'Open this conversation in GAIA',
  help: 'Show GAIA commands',
};

@injectable()
export class TelegramBot implements Bot {
  private readonly client: TelegramPollingClient;
  private startupController?: AbortController;
  private readonly linkRequiredMessage =
    'Your Telegram account is not linked to a GAIA account yet. Send /link in a private chat with this bot to connect your GAIA account, then try again.';

  public enabled = config.telegramBotEnabled;

  constructor(
    @inject(TYPES.TelegramMessageHandler) private readonly messageHandler: TelegramMessageHandler,
    @inject(TYPES.TelegramCommandDispatcher) private readonly commandDispatcher: TelegramCommandDispatcher,
    @inject(TYPES.TelegramService) private readonly telegramService: TelegramServiceImpl,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.UserService) private readonly userService: UserService,
    @inject(TYPES.BotDeliveryClient) private readonly botDeliveryClient: BotDeliveryClient,
    @inject(TYPES.BotInteractionService)
    @optional()
    private readonly controls?: BotInteractionService,
  ) {
    this.client = telegramService.getBot();
  }

  async start() {
    const controller = new AbortController();

    this.startupController = controller;

    try {
      const botCommands = this.commandDispatcher.getTelegramMenuCommands();

      if (this.controls) {
        botCommands.push(
          ...BOT_MENU_COMMANDS.map((command) => ({
            command,
            description: controlDescriptions[command],
          })),
        );

        this.client.on('callback_query', (query) => {
          void this.handleCallback(query).catch(() =>
            this.loggerService.warn('[TelegramBot] Could not handle private control'),
          );
        });
      }

      if (botCommands.length > 0) {
        await this.client.api.setMyCommands({ commands: botCommands }, controller.signal);
      }

      controller.signal.throwIfAborted();

      this.client.on('message', (msg) => {
        void this.handleMessage(msg).catch(async (error: unknown) => {
          this.loggerService.error('[TelegramBot] Message handling failed');

          try {
            await this.telegramService.sendMessageToClient(
              msg.chat.id.toString(),
              botDeliveryFailureMessage(error) ??
                'GAIA could not process that request. Please try again.',
            );
          } catch {
            this.loggerService.error('[TelegramBot] Failed to send bounded error notice');
          }
        });
      });

      await this.client.api.getMe(controller.signal);
      controller.signal.throwIfAborted();

      await this.client.startPolling({ restart: false });
      controller.signal.throwIfAborted();

      this.botDeliveryClient.connect('telegram_bot', async (delivery) => {
        const target = telegramDeliveryTarget(delivery.sourceConversationId);

        if (!target) {
          throw new BotDeliveryFailure('platform_target_invalid', false, 'not_sent');
        }

        try {
          await sendBotDeliveryText(delivery.text, 4096, (text) =>
            this.client.api.sendMessage({
              chat_id: target.chatId,
              text,
              message_thread_id: target.message_thread_id,
            }),
          );
        } catch (error) {
          if (error instanceof BotDeliveryFailure) throw error;

          throw classifyPlatformDeliveryFailure(error);
        }
      });
      this.loggerService.info('[TelegramBot] Polling started');
    } catch (error) {
      this.loggerService.error('[TelegramBot] Startup failed');

      throw error;
    }
  }

  async stop(): Promise<void> {
    this.startupController?.abort();
    this.botDeliveryClient.disconnect('telegram_bot');
    await this.client.stopPolling({ cancel: true });
    this.client.removeAllListeners('message');
    this.client.removeAllListeners('callback_query');
  }

  private async handleMessage(msg: Message): Promise<void> {
    this.loggerService.debug('[TelegramBot] Message received', {
      provider: 'telegram',
      hasText: typeof msg.text === 'string' && msg.text.length > 0,
    });

    const sender = msg.from;

    if (!sender || sender.is_bot) return;

    const chatId = msg.chat.id;
    const userId = sender.id.toString();

    if (this.isLinkCommand(msg.text ?? '')) {
      this.loggerService.debug('[TelegramBot] Link command allowed without linked account', {
        provider: 'telegram',
        eventType: 'message',
      });

      const context = { message: msg, userId: '' };

      if (this.messageHandler.canHandle(context)) {
        await this.messageHandler.handle(context);
      }

      return;
    }

    const lookup = await this.userService.lookupExternalUser('telegram', userId);

    if (!lookup.linked) {
      this.loggerService.debug('[TelegramBot] Message blocked because account is not linked', {
        provider: 'telegram',
        eventType: 'message',
      });
      await this.client.api.sendMessage({ chat_id: chatId, text: this.linkRequiredMessage });

      return;
    }

    this.loggerService.debug('[TelegramBot] Message allowed for linked account', {
      provider: 'telegram',
      eventType: 'message',
    });
    void this.sendTypingIndicator(chatId);

    const interactive = this.controls?.context(
      lookup.session,
      telegramReference(msg),
      createTelegramResponder(this.client, msg, sender.id),
    );
    const control = parseBotControlCommand(msg.text ?? '');

    if (control && interactive && this.controls) {
      await this.controls.command(interactive, control.name, control.argument);

      return;
    }

    const context = {
      message: msg,
      userId: lookup.id,
      botSession: lookup.session,
      interactive,
    };

    if (this.messageHandler.canHandle(context)) {
      await this.messageHandler.handle(context);
    } else {
      const response = `Hello, ${msg.from?.first_name}! I don't support those message formats yet.`;

      await this.client.api.sendMessage({ chat_id: chatId, text: response });
    }
  }

  private async sendTypingIndicator(chatId: number): Promise<void> {
    try {
      await this.client.api.sendChatAction({ chat_id: chatId, action: 'typing' });
    } catch {
      this.loggerService.debug('[TelegramBot] Typing indicator unavailable');
    }
  }

  private async handleCallback(query: CallbackQuery): Promise<void> {
    if (
      !query.data?.startsWith('gaia:') ||
      !query.message ||
      query.message.date === 0 ||
      query.from.is_bot
    )
      return;

    await this.client.api.answerCallbackQuery({ callback_query_id: query.id });
    await this.controls?.action(
      query.data,
      'telegram',
      query.from.id.toString(),
      createTelegramResponder(this.client, query.message, query.from.id),
    );
  }

  private isLinkCommand(text: string): boolean {
    return /^[/!]+link(?:@\S+)?$/i.test(text.trim().split(/\s+/, 1)[0] ?? '');
  }
}
