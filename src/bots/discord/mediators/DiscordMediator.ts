import {
  CommandInteraction,
  EmbedBuilder,
  Message
} from "discord.js";
import { inject, injectable } from "inversify";
import TYPES from "../../../di/types.js";
import { LoggerService } from "../../../services/interfaces/LoggerService.js";
import { InteractionHandlerContext, MessageHandlerContext } from "../../../common/handlers/index.js";
import { isInteractionContext, isMessageContext } from "../utils/typeGuards.js";
import { Mediator } from "../../../common/mediator/index.js";
import { normalizeBotOutput } from "../../../common/mediator/BotOutput.js";
import { sendDiscordText } from "../messages/DiscordText.js";
import { createDiscordGuildResponsePayload } from "../messages/DiscordResponseAddressing.js";
import { BotDeliveryFailure, classifyPlatformDeliveryFailure } from '../../../services/BotDeliveryClient.js';

@injectable()
export class DiscordMediator implements Mediator {
  private static readonly MAX_CHAR_COUNT = 1800;

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService
  ) { }

  async sendMessageToClient(outputMessage: unknown, context: InteractionHandlerContext | MessageHandlerContext) {
    this.loggerService.debug('[DiscordBot] Mediator received output', {
      outputType: Array.isArray(outputMessage) ? 'array' : typeof outputMessage,
    });

    if (isInteractionContext(context)) {
      const interaction = context.interaction as CommandInteraction;

      await this.handleOutputMessage(outputMessage, interaction);
    } else if (isMessageContext(context)) {
      await this.handleOutputMessage(outputMessage, context.message);
    }
  }

  private async handleOutputMessage(outputMessage: unknown, target: Message | CommandInteraction) {
    let acceptedItems = 0;

    try {
      for (const item of normalizeBotOutput(outputMessage)) {
        if (item.type === 'text') {
          await this.sendMessage(item.text, target);
        } else {
          await this.sendImage(item.url, target);
        }

        acceptedItems++;
      }
    } catch (error: unknown) {
      if (acceptedItems > 0) throw new BotDeliveryFailure('platform_partial_delivery', false, 'unknown');
      if (error instanceof BotDeliveryFailure) throw error;

      throw classifyPlatformDeliveryFailure(error);
    }
  }

  private async sendImage(url: string, target: Message | CommandInteraction): Promise<void> {
    const embed = new EmbedBuilder().setTitle('Generated Image').setImage(url);
    const payload = { embeds: [embed], allowedMentions: { parse: [] as never[] } };

    if (target instanceof Message) {
      if (target.channel.isSendable()) await target.channel.send(payload);
      else await target.author.send(payload);
    } else if (target instanceof CommandInteraction) {
      await target.followUp(payload);
    }
  }

  private async sendMessage(content: string, target: Message | CommandInteraction): Promise<void> {
    await sendDiscordText(
      content,
      DiscordMediator.MAX_CHAR_COUNT,
      chunk => this.dispatchMessage(chunk, target)
    );
  }

  private async dispatchMessage(
    message: string,
    target: Message | CommandInteraction,
  ): Promise<void> {
    if (target instanceof Message) {
      const { channel, author, guild } = target;

      if (guild && channel.isSendable()) {
        const payload = createDiscordGuildResponsePayload(message);

        await target.reply(payload);
      } else {
        await author.send(message);
      }
    } else if (target instanceof CommandInteraction) {
      await target.followUp({
        content: message,
        allowedMentions: { parse: [] },
      });
    }
  }

}
