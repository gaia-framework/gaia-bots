import { inject, injectable } from "inversify";
import { TelegramHandlerContext } from "../handlers/contexts/TelegramHandlerContext.js";
import { TelegramServiceImpl } from "../services/TelegramServiceImpl.js";
import { LoggerService } from "../../../services/interfaces/LoggerService.js";
import TYPES from "../../../di/types.js";
import { normalizeBotOutput } from "../../../common/mediator/BotOutput.js";
import { Mediator } from "../../../common/mediator/index.js";
import { BotDeliveryFailure, classifyPlatformDeliveryFailure } from "../../../services/BotDeliveryClient.js";

@injectable()
export class TelegramMediator implements Mediator {
  constructor(
    @inject(TYPES.TelegramService) private readonly telegramService: TelegramServiceImpl,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService
  ) { }

  async sendMessageToClient(outputMessage: unknown, context: TelegramHandlerContext): Promise<void> {
    const chatId = context.message.chat.id.toString();

    this.loggerService.debug('[TelegramBot] Sending response');

    let acceptedItems = 0;

    try {
      for (const item of normalizeBotOutput(outputMessage)) {
        if (item.type === 'text') {
          await this.telegramService.sendMessageToClient(chatId, item.text);
        } else {
          await this.telegramService.sendImageMessageToClient(chatId, item.url);
        }

        acceptedItems++;
      }
    } catch (error: unknown) {
      if (acceptedItems > 0) throw new BotDeliveryFailure('platform_partial_delivery', false, 'unknown');
      if (error instanceof BotDeliveryFailure) throw error;

      throw classifyPlatformDeliveryFailure(error);
    }
  }
}
