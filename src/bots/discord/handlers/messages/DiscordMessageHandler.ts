import { Message } from "discord.js";
import { DiscordAudioFileHandler } from "./DiscordAudioFileHandler.js";
import { DiscordTextFileHandler } from "./DiscordTextFileHandler.js";
import { inject, injectable } from "inversify";
import { DiscordMessageHandlerContext } from "../contexts/DiscordMessageHandlerContext.js";
import { DiscordTextCommandHandler } from "./DiscordTextCommandHandler.js";
import TYPES from "../../../../di/types.js";
import { MessageHandler } from "../../../../common/handlers/index.js";

@injectable()
export class DiscordMessageHandler implements MessageHandler<DiscordMessageHandlerContext> {
  constructor(
    @inject(TYPES.DiscordAudioFileHandler) private readonly audioFileHandler: DiscordAudioFileHandler,
    @inject(TYPES.DiscordTextFileHandler) private readonly textFileHandler: DiscordTextFileHandler,
    @inject(TYPES.DiscordTextCommandHandler) private readonly textCommandHandler: DiscordTextCommandHandler
  ) { }

  canHandle(message: unknown): boolean {
    return message instanceof Message;
  }

  async handle(context: DiscordMessageHandlerContext): Promise<void> {
    if (this.audioFileHandler.canHandle(context)) {
      await this.audioFileHandler.handle(context);
    } else if (this.textFileHandler.canHandle(context)) {
      await this.textFileHandler.handle(context);
    } else if (this.textCommandHandler.canHandle(context)) {
      await this.textCommandHandler.handle(context);
    } else {
      // Default to text command handler which uses !chat
      await this.textCommandHandler.handle(context);
    }
  }
}
