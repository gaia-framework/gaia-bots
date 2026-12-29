import { inject, injectable } from "inversify";
import { DiscordCommandContext } from "../contexts/DiscordCommandContext.js";
import TYPES from "../../../../di/types.js";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import { Command } from "../../../../common/commands/index.js";
import { DiscordVoiceCallError, DiscordVoiceManagerService } from "../../services/DiscordVoiceManagerService.js";

@injectable()
export class DiscordLeaveCommand implements Command<DiscordCommandContext> {
  public readonly prefix = '!leave';

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.DiscordVoiceManagerService) private readonly voiceManagerService: DiscordVoiceManagerService,
  ) {
  }

  async execute(context: DiscordCommandContext) {
    try {
      const { message } = context;

      if (!message.guild || !message.member) {
        return 'Use !leave in a server where you are connected to a voice channel.';
      }

      if (!message.member.voice.channel) {
        return 'You need to be in a voice channel for me to leave.';
      }

      const session = context.botSession;
      if (session?.provider !== 'discord' || session.providerUserId !== message.author.id) {
        return 'Only the linked Discord user who started the call can end it.';
      }
      this.voiceManagerService.leaveOwnedCall(session, message.guild.id);
    } catch (error) {
      if (error instanceof DiscordVoiceCallError) return error.message;

      this.loggerService.error('[BotVoice] Failed to leave voice conversation');
      return 'GAIA could not leave the voice conversation cleanly.';
    }
  }
}
