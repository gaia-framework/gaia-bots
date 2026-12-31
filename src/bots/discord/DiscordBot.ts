import { DiscordVoiceManagerService } from './services/DiscordVoiceManagerService.js';
import { Client, type CommandInteraction, Events, GatewayIntentBits, Interaction, MessageFlags, Partials } from 'discord.js';
import { once } from 'node:events';
import { inject, injectable, optional } from 'inversify';
import { DiscordMessageHandler } from './handlers/messages/DiscordMessageHandler.js';
import { DiscordInteractionHandler } from './handlers/interactions/DiscordInteractionHandler.js';
import { InteractionCommandSchemas } from './commands/interactions/schemas/commandSchemas.js';
import { Bot } from '../../types/index.js';
import TYPES from '../../di/types.js';
import { LoggerService } from '../../services/interfaces/LoggerService.js';
import { config } from '../../config/config.js';
import { UserService } from '../../services/UserService.js';
import { isDiscordMessageAddressedToBot } from './messages/DiscordMessageAddressing.js';
import { botDeliveryFailureMessage } from '../../services/BotDeliveryText.js';
import { sendDiscordText } from './messages/DiscordText.js';
import { normalizeDiscordCommandContent } from './messages/DiscordCommandInput.js';
import { BotInteractionService } from '../../services/BotInteractionService.js';
import { BOT_MENU_COMMANDS, parseBotControlCommand } from '../../common/commands/BotCommands.js';
import { createDiscordResponder } from './interactions/DiscordResponder.js';
import { createDiscordConversationReference } from './conversations/DiscordConversationReference.js';
import {
  BotDeliveryClient,
  BotDeliveryFailure,
  classifyPlatformDeliveryFailure,
} from '../../services/BotDeliveryClient.js';

@injectable()
export class DiscordBot implements Bot {
  private readonly client: Client;
  private readonly linkRequiredMessage =
    'Your Discord account is not linked to a GAIA account yet. Run !link to connect your GAIA account, then try again.';
  public enabled = config.discordBotEnabled;

  constructor(
    @inject(TYPES.DiscordMessageHandler) private readonly messageHandler: DiscordMessageHandler,
    @inject(TYPES.DiscordInteractionHandler) private readonly interactionHandler: DiscordInteractionHandler,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.BotDeliveryClient) private readonly botDeliveryClient: BotDeliveryClient,
    @inject(TYPES.UserService) private readonly userService: UserService,
    @inject(TYPES.DiscordVoiceManagerService) private readonly voiceManager: DiscordVoiceManagerService,
    @inject(TYPES.BotInteractionService)
    @optional()
    private readonly controls?: BotInteractionService,
  ) {
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMessageTyping,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.GuildVoiceStates,
      ],
      partials: [Partials.Channel],
    });
  }

  private async reportCommandFailure(interaction: CommandInteraction, error: unknown): Promise<void> {
    this.loggerService.error('[DiscordBot] Interaction handling failed');

    const response = {
      content:
        botDeliveryFailureMessage(error) ??
        'GAIA could not process that request. Please try again.',
      allowedMentions: { parse: [] as never[] },
    };
    const logNoticeFailure = () => {
      this.loggerService.error('[DiscordBot] Failed to send private error notice');
    };

    if (interaction.replied || interaction.deferred) {
      await interaction.editReply(response).catch(logNoticeFailure);
    } else {
      await interaction
        .reply({ ...response, flags: MessageFlags.Ephemeral })
        .catch(logNoticeFailure);
    }
  }

  async start() {
    this.client.on('interactionCreate', async (interaction: Interaction) => {
      if (interaction.isButton() && interaction.customId.startsWith('gaia:') && this.controls) {
        try {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          await this.controls.action(
            interaction.customId,
            'discord',
            interaction.user.id,
            createDiscordResponder(interaction),
          );
        } catch {
          this.loggerService.warn('[DiscordBot] Could not handle private control');
        }

        return;
      }

      if (!interaction.isCommand()) return;

      try {
        // Reply before backend I/O; a real private reply lets later authorized follow-ups stay public.
        await interaction.reply({
          content: 'GAIA is processing your request.',
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });

        const discordUserId = interaction.user.id;

        const lookup = await this.userService.lookupExternalUser('discord', discordUserId);

        if (!lookup.linked) {
          this.loggerService.debug(
            '[DiscordBot] Interaction blocked because account is not linked',
            {
              provider: 'discord',
              eventType: 'interaction',
            },
          );
          await interaction.editReply({
            content: this.linkRequiredMessage,
            allowedMentions: { parse: [] },
          });

          return;
        }

        const interactive =
          this.controls && interaction.isChatInputCommand()
            ? this.controls.context(
                lookup.session,
                createDiscordConversationReference(interaction.channelId),
                createDiscordResponder(interaction),
              )
            : undefined;

        if (
          interactive &&
          this.controls &&
          interaction.isChatInputCommand() &&
          BOT_MENU_COMMANDS.includes(interaction.commandName as (typeof BOT_MENU_COMMANDS)[number])
        ) {
          await this.controls.command(
            interactive,
            interaction.commandName,
            interaction.options.getString('value') ?? '',
          );
          await interaction.deleteReply().catch(() => undefined);

          return;
        }

        if (this.interactionHandler.canHandle(interaction)) {
          await this.interactionHandler.handle({
            interaction,
            userId: lookup.id,
            botSession: lookup.session,
            interactive,
          });

          await interaction.deleteReply().catch(async () => {
            this.loggerService.warn('[DiscordBot] Could not remove the private status notice');
            await interaction
              .editReply({ content: 'GAIA finished processing your request.' })
              .catch(() => undefined);
          });
        } else {
          await interaction.editReply({ content: 'This command is not supported.' });
        }
      } catch (error: unknown) {
        await this.reportCommandFailure(interaction, error);
      }
    });

    this.client.on('messageCreate', async (message) => {
      if (message.author.bot) return;

      const botUserId = this.client.user?.id;

      if (!botUserId || !(await isDiscordMessageAddressedToBot(message, botUserId))) return;

      const discordUserId = message.author.id;

      try {
        if (this.isIdentityManagementCommand(message.content, botUserId)) {
          this.loggerService.debug(
            '[DiscordBot] Identity management command allowed without linked account',
            {
              provider: 'discord',
              eventType: 'message',
            },
          );

          if (this.messageHandler.canHandle(message)) {
            await this.messageHandler.handle({ message, userId: '' });
          }

          return;
        }

        const lookup = await this.userService.lookupExternalUser('discord', discordUserId);

        if (!lookup.linked) {
          this.loggerService.debug('[DiscordBot] Message blocked because account is not linked', {
            provider: 'discord',
            eventType: 'message',
          });
          await message.channel.send({
            content: this.linkRequiredMessage,
            allowedMentions: { parse: [] },
          });

          return;
        }

        const interactive = this.controls?.context(
          lookup.session,
          createDiscordConversationReference(
            message.channelId,
            message.channel.isThread() ? message.channel.name : undefined,
          ),
          createDiscordResponder(message),
        );
        const control = parseBotControlCommand(
          normalizeDiscordCommandContent(message.content, botUserId),
        );

        if (control && interactive && this.controls) {
          await this.controls.command(interactive, control.name, control.argument);

          return;
        }

        if (this.messageHandler.canHandle(message)) {
          await this.messageHandler.handle({
            message,
            userId: lookup.id,
            botSession: lookup.session,
            interactive,
          });
        }
      } catch (error: unknown) {
        this.loggerService.error('[DiscordBot] Message handling failed');

        try {
          await message.channel.send({
            content:
              botDeliveryFailureMessage(error) ??
              'GAIA could not process that request. Please try again.',
            allowedMentions: { parse: [] },
          });
        } catch {
          this.loggerService.error('[DiscordBot] Failed to send bounded error notice');
        }
      }
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);

    timer.unref();

    try {
      const ready = once(this.client, Events.ClientReady, { signal: controller.signal });

      await Promise.all([ready, this.client.login(config.discordBotToken)]);
      await this.registerCommands();
      this.loggerService.info(`Discord bot logged in as ${this.client.user?.tag}!`);
      this.botDeliveryClient.connect('discord_bot', async (delivery) => {
        try {
          this.loggerService.debug('[BotDelivery] Discord delivery started');

          const channel = await this.client.channels.fetch(delivery.sourceConversationId);

          if (channel?.isSendable()) {
            await sendDiscordText(delivery.text, 2000, (content) =>
              channel.send({
                content,
                allowedMentions: { parse: [] },
              }),
            );
            this.loggerService.info('[BotDelivery] Discord delivery accepted');
          } else {
            throw new BotDeliveryFailure('platform_target_unavailable', false, 'not_sent');
          }
        } catch (error) {
          if (error instanceof BotDeliveryFailure) throw error;

          throw classifyPlatformDeliveryFailure(error);
        }
      });
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  async stop(): Promise<void> {
    try {
      await Promise.resolve(this.voiceManager.leaveVoiceChannel());
    } finally {
      try {
        this.botDeliveryClient.disconnect('discord_bot');
      } finally {
        await this.client.destroy();
      }
    }
  }

  private isIdentityManagementCommand(content: string, botUserId: string): boolean {
    const normalized = normalizeDiscordCommandContent(content, botUserId);
    const command = normalized.split(/\s+/, 1)[0]?.toLowerCase();

    return command === '!link' || command === '!unlink';
  }

  async registerCommands() {
    const commands = this.client.application?.commands;

    if (!commands) {
      throw new Error('Could not find Discord application commands');
    }

    await commands.set(InteractionCommandSchemas);

    this.loggerService.info('Discord bot commands registered');
  }
}
