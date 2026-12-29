import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  Message,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BotResponder, BotView } from '../../../common/interactive/BotResponder.js';
import { sendBotView } from '../../../common/interactive/BotResponder.js';
import { normalizeBotOutput } from '../../../common/mediator/BotOutput.js';
import { discordText, sendDiscordText } from '../messages/DiscordText.js';
import { BotDeliveryFailure, classifyPlatformDeliveryFailure } from '../../../services/BotDeliveryClient.js';

type Target = Message | ButtonInteraction | ChatInputCommandInteraction;

export function discordView(view: BotView) {
  return discordPayload({ ...view, text: discordText(view.text) });
}

function discordPayload(view: BotView) {
  const buttons = (view.buttons ?? []).map((button) => {
    const component = new ButtonBuilder().setLabel(button.label.slice(0, 80));

    if (button.url) return component.setStyle(ButtonStyle.Link).setURL(button.url);

    return component
      .setStyle(button.danger ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setCustomId(button.actionId!);
  });
  const components: ActionRowBuilder<ButtonBuilder>[] = [];

  for (let index = 0; index < buttons.length; index += 5) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(index, index + 5)),
    );
  }

  return {
    content: view.text,
    components,
    allowedMentions: { parse: [] as never[], repliedUser: false },
  };
}

export function createDiscordResponder(target: Target): BotResponder {
  const user = target instanceof Message ? target.author : target.user;
  const isPrivate = !target.guildId;

  const send = (payload: ReturnType<typeof discordView>) => {
    if (target instanceof Message) return target.reply(payload);
    if (target.channel?.isSendable()) return target.channel.send(payload);

    return Promise.reject(new Error('Discord channel cannot receive messages'));
  };

  return {
    scopeId: target.channelId,
    isPrivate,
    async post(view) {
      const message = await send(discordView(view));

      return {
        update: async (next) => {
          await message.edit(discordView(next));
        },
      };
    },
    async replyPrivate(view) {
      let first = true;

      await sendBotView({ ...view, text: discordText(view.text) }, 1800, async (part) => {
        const payload = discordPayload(part);

        if (target instanceof Message) {
          await user.send(payload);
        } else if (first && target.isButton() && (target.deferred || target.replied)) {
          await target.editReply(payload);
        } else {
          await target.followUp({ ...payload, flags: MessageFlags.Ephemeral });
        }

        first = false;
      });
    },
    async deliver(content) {
      let accepted = 0;

      try {
        for (const item of normalizeBotOutput(content)) {
          if (item.type === 'text') {
            await sendDiscordText(item.text, 1800, (chunk) => send(discordPayload({ text: chunk })));
          } else {
            const payload = {
              embeds: [new EmbedBuilder().setTitle('Generated Image').setImage(item.url)],
              allowedMentions: { parse: [] as never[] },
            };

            if (target.channel?.isSendable()) await target.channel.send(payload);
            else await user.send(payload);
          }

          accepted++;
        }
      } catch (error) {
        if (accepted > 0)
          throw new BotDeliveryFailure('platform_partial_delivery', false, 'unknown');
        if (error instanceof BotDeliveryFailure) throw error;

        throw classifyPlatformDeliveryFailure(error);
      }
    },
  };
}
