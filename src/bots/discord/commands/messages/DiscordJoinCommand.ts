import { inject, injectable } from "inversify";
import { DiscordCommandContext } from "../contexts/DiscordCommandContext.js";
import TYPES from "../../../../di/types.js";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import { ConversationService } from "../../../../services/ConversationService.js";
import { Command } from "../../../../common/commands/index.js";
import { DiscordVoiceCallError, DiscordVoiceManagerService } from "../../services/DiscordVoiceManagerService.js";
import { createDiscordConversationReference } from "../../conversations/DiscordConversationReference.js";

@injectable()
export class DiscordJoinCommand implements Command<DiscordCommandContext> {
  public readonly prefix = '!join';

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.ConversationService) private readonly conversationService: ConversationService,
    @inject(TYPES.DiscordVoiceManagerService) private readonly voiceManagerService: DiscordVoiceManagerService,
  ) {
  }

  async execute(context: DiscordCommandContext) {
    const { message } = context;

    if (!message.guild || !message.member) {
      return 'Use !join in a server where you are connected to a voice channel.';
    }

    const voiceChannel = message.member.voice.channel;

    if (!voiceChannel) {
      return 'You need to be in a voice channel for me to join!';
    }

    const conversationReference = createDiscordConversationReference(
      message.channel.id,
      message.channel.isThread() ? message.channel.name : undefined,
    );

    try {
      const session = context.botSession;
      if (session?.provider !== 'discord' || session.providerUserId !== message.author.id) {
        return 'Link your Discord account to GAIA before starting a voice call.';
      }
      const conversationId = await this.conversationService.findOrCreateConversation(
        session,
        conversationReference,
      );

      if (message.member.voice.channelId !== voiceChannel.id) {
        return 'Your voice channel changed. Use !join in your current channel.';
      }
      await this.voiceManagerService.joinAndPlayAudio(voiceChannel, conversationId, session, message.channel);
    } catch (error) {
      if (error instanceof DiscordVoiceCallError) return error.message;

      this.loggerService.error('[BotVoice] Failed to join voice conversation');
      return 'GAIA could not join that voice conversation. Please try again later.';
    }
  }
}
