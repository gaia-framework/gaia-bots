import { inject, injectable } from "inversify";
import { TelegramCommandContext } from "./contexts/TelegramCommandContext.js";
import { TelegramCommand } from "./base/TelegramCommand.js";
import TYPES from "../../../di/types.js";
import { ImageService } from "../../../services/ImageService.js";
import { requireBotUserSession } from '../../../services/AuthService.js';

@injectable()
export class TelegramImageCommand implements TelegramCommand {
  public readonly prefix = 'image';
  public readonly aliases = ['/image', '!image'];
  public readonly description = 'Generate an image';

  constructor(
    @inject(TYPES.ImageService) private readonly imageService: ImageService
  ) { }

  async execute(context: TelegramCommandContext): Promise<unknown> {
    const userMessage = (context.argsText ?? '').trim();

    if (!userMessage) {
      return {
        type: 'text',
        message: 'Usage: /image <prompt>'
      }
    }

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
      return {
        type: 'text',
        message: 'Sorry, I am unable to respond at the moment. There was an issue making the request.'
      }
    }
  }
}
