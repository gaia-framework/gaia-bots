import { inject, injectable } from "inversify";
import { TelegramTextCommandHandler } from "./TelegramTextCommandHandler.js";
import { TelegramHandlerContext } from "./contexts/TelegramHandlerContext.js";
import TYPES from "../../../di/types.js";
import { MessageHandler } from "../../../common/handlers/index.js";

@injectable()
export class TelegramMessageHandler implements MessageHandler<TelegramHandlerContext> {
  constructor(
    @inject(TYPES.TelegramTextCommandHandler) private readonly telegramTextCommandHandler: TelegramTextCommandHandler
  ) { }

  canHandle(_context: TelegramHandlerContext): boolean {
    return true;
  }

  handle(context: TelegramHandlerContext): Promise<unknown> {
    if (this.telegramTextCommandHandler.canHandle(context)) {
      return this.telegramTextCommandHandler.handle(context);
    }

    return Promise.resolve(`Bot cant handle this message`);
  }
}
