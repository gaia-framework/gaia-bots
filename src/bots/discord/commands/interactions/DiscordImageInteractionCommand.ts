import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import TYPES from "../../../../di/types.js";
import { ImageService } from "../../../../services/ImageService.js";
import { Command } from "../../../../common/commands/index.js";
import { DiscordInteractionHandlerContext } from "../../handlers/contexts/DiscordInteractionHandlerContext.js";
import { requireBotUserSession } from '../../../../services/AuthService.js';

@injectable()
export class DiscordImageInteractionCommand implements Command<DiscordInteractionHandlerContext> {
  public readonly prefix = '/image';

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.ImageService) private readonly imageService: ImageService
  ) {}

  async execute(context: DiscordInteractionHandlerContext) {
    const { interaction } = context;
    if (!interaction.isChatInputCommand()) return;

    const userMessage = interaction.options.getString('prompt')?.trim();
    this.loggerService.debug('[BotImage] Image generation requested');

    if (!userMessage) {
      return 'Please provide a prompt for the image';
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
      this.loggerService.error('[BotImage] Image generation failed');
      
      return {
        type: 'text',
        message: 'Sorry, I am unable to respond at the moment. There was an issue making the request.'
      }
    }
  }
}
