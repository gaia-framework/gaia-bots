import { ApplicationCommandOptionType, Attachment } from 'discord.js';
import { inject, injectable } from 'inversify';
import { LoggerService } from '../../../../services/interfaces/LoggerService.js';
import TYPES from '../../../../di/types.js';
import { botRunFailureMessage, RunChatService } from '../../../../services/RunChatService.js';
import { Command } from '../../../../common/commands/index.js';
import { DiscordInteractionHandlerContext } from '../../handlers/contexts/DiscordInteractionHandlerContext.js';
import { createDiscordConversationReference } from '../../conversations/DiscordConversationReference.js';
import { isDiscordImageAttachment } from '../DiscordMedia.js';
import { requireBotUserSession } from '../../../../services/AuthService.js';

@injectable()
export class DiscordChatInteractionCommand implements Command<DiscordInteractionHandlerContext> {
  public readonly prefix = '/chat';

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.RunChatService) private readonly runChatService: RunChatService,
  ) {}

  async execute(context: DiscordInteractionHandlerContext) {
    const { interaction } = context;
    if (!interaction.isChatInputCommand()) return;

    const userMessage = interaction.options.getString('message')?.trim();
    const conversationReference = createDiscordConversationReference(
      interaction.channelId,
      interaction.channel?.isThread() ? interaction.channel.name : undefined,
    );

    if (!userMessage) {
      return 'Please provide a message to send';
    }

    try {
      const imageUrls = interaction.options.data
        .filter((option) => option.type === ApplicationCommandOptionType.Attachment)
        .map((option) => option.attachment as Attachment)
        .filter(isDiscordImageAttachment)
        .map((attachment) => attachment.url);

      this.loggerService.debug(`Discord image count: ${imageUrls.length}`);

      const images =
        imageUrls.length > 0
          ? imageUrls.map((url) => ({ type: 'url' as const, data: url }))
          : undefined;

      if (context.interactive) {
        await context.interactive.chat(userMessage, { images });

        return undefined;
      }

      const response = await this.runChatService.sendMessageWithRun(
        requireBotUserSession(context.botSession),
        conversationReference,
        userMessage,
        images,
      );

      return response;
    } catch (error: unknown) {
      this.loggerService.error('DiscordChatInteractionCommand failed.');
      return botRunFailureMessage(error);
    }
  }
}
