import { commandArguments } from '../../../../common/commands/CommandInput.js';
import { inject, injectable } from "inversify";
import { DiscordCommandContext } from "../contexts/DiscordCommandContext.js";
import TYPES from "../../../../di/types.js";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import { ImageService } from "../../../../services/ImageService.js";
import { Command } from "../../../../common/commands/index.js";
import { requireBotUserSession } from '../../../../services/AuthService.js';

@injectable()
export class DiscordImageCommand implements Command<DiscordCommandContext> {
  public readonly prefix = '!image';

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.ImageService) private readonly imageService: ImageService
  ) { }

  async execute(context: DiscordCommandContext) {
    const { message } = context;

    const userMessage = context.argsText ?? commandArguments(message.content, this.prefix);

    try {
      const images = await this.imageService.generateImage(userMessage, requireBotUserSession(context.botSession));

      if (typeof images === "string") {
        return {
          type: 'text',
          message: images
        }
      } else {
        return {
          type: 'image',
          message: images
        }
      }
    } catch {
      // Keep upstream error details out of chat replies and logs.
      this.loggerService.error('[BotImage] Image generation failed');

      return {
        type: 'text',
        message: 'Sorry, I am unable to respond at the moment. There was an issue making the request.'
      }
    }
  }
}
