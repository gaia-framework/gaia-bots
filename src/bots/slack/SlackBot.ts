import { App } from '@slack/bolt';
import { injectable, inject, optional } from 'inversify';
import { Bot } from '../../types/index.js';
import TYPES from '../../di/types.js';
import { LoggerService } from '../../services/interfaces/LoggerService.js';
import { config } from '../../config/config.js';
import { UserService } from '../../services/UserService.js';
import { BotInteractionService } from '../../services/BotInteractionService.js';
import { parseBotControlCommand } from '../../common/commands/BotCommands.js';
import { createSlackResponder } from './interactions/SlackResponder.js';
import { SlackEphemeralThreads } from './interactions/SlackEphemeralThreads.js';
import { SlackMessageHandler } from './handlers/SlackMessageHandler.js';
import { sendBotDeliveryText } from '../../services/BotDeliveryText.js';
import {
  createSlackConversationScope,
  createSlackScopedSay,
} from './conversations/SlackConversationScope.js';
import {
  BotDeliveryClient,
  BotDeliveryFailure,
  classifyPlatformDeliveryFailure,
} from '../../services/BotDeliveryClient.js';

@injectable()
export class SlackBot implements Bot {
  private readonly app: App;
  private readonly ephemeralThreads = new SlackEphemeralThreads();
  private readonly linkRequiredMessage =
    'Your Slack account is not linked to a GAIA account yet. Send !link in a direct message to this bot to connect your GAIA account, then try again.';
  public enabled = config.slackBotEnabled;

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.UserService) private readonly userService: UserService,
    @inject(TYPES.SlackMessageHandler) private readonly messageHandler: SlackMessageHandler,
    @inject(TYPES.BotDeliveryClient) private readonly botDeliveryClient: BotDeliveryClient,
    @inject(TYPES.BotInteractionService)
    @optional()
    private readonly controls?: BotInteractionService,
  ) {
    this.app = new App({
      token: config.slackBotToken,
      appToken: config.slackAppToken,
      socketMode: true,
      deferInitialization: true,
    });
  }

  async start(): Promise<void> {
    this.loggerService.info('Starting Slack bot...');
    await this.app.init();

    if (this.controls) this.registerControls();

    this.app.message(async ({ message, say, client }) => {
      if (message.channel_type === 'im' && (!message.subtype || message.subtype === 'file_share')) {
        try {
          const slackUserId = message.user;

          if (!slackUserId) return;

          const conversationScope = createSlackConversationScope(
            message.channel,
            'thread_ts' in message && typeof message.thread_ts === 'string'
              ? message.thread_ts
              : undefined,
          );
          const scopedSay = createSlackScopedSay(say, conversationScope);

          if (
            this.isLinkCommand(
              'text' in message && typeof message.text === 'string' ? message.text : '',
            )
          ) {
            this.loggerService.debug('[SlackBot] Link command allowed without linked account', {
              provider: 'slack',
              eventType: 'dm',
            });
            await this.messageHandler.handle({
              message,
              userId: '',
              providerUsername: await this.getLinkDisplayName(client, slackUserId),
              conversationScope,
              say: scopedSay,
            });

            return;
          }

          const lookup = await this.userService.lookupExternalUser('slack', slackUserId);

          if (!lookup.linked) {
            this.loggerService.debug('[SlackBot] DM blocked because account is not linked', {
              provider: 'slack',
              eventType: 'dm',
            });
            await scopedSay(this.linkRequiredMessage);

            return;
          }

          const interactive = this.controls?.context(
            lookup.session,
            conversationScope.reference,
            createSlackResponder(
              client,
              message.channel,
              slackUserId,
              true,
              conversationScope.threadTs,
              this.ephemeralThreads,
            ),
          );
          const control = parseBotControlCommand('text' in message ? (message.text ?? '') : '');

          if (control && interactive && this.controls) {
            await this.controls.command(interactive, control.name, control.argument);

            return;
          }

          if (this.messageHandler.canHandle(message)) {
            await this.messageHandler.handle({
              message,
              userId: lookup.id,
              botSession: lookup.session,
              conversationScope,
              say: scopedSay,
              interactive,
            });
          }
        } catch {
          this.loggerService.error('[SlackBot] DM handling failed');
          await say({
            text: 'GAIA could not process that request. Please try again.',
            ...('thread_ts' in message && typeof message.thread_ts === 'string'
              ? { thread_ts: message.thread_ts }
              : {}),
          });
        }
      }
    });

    this.app.event('app_mention', async ({ event, say, client }) => {
      try {
        const slackUserId = event.user;

        if (!slackUserId) return;

        const conversationScope = createSlackConversationScope(
          event.channel,
          'thread_ts' in event && typeof event.thread_ts === 'string' ? event.thread_ts : undefined,
        );
        const scopedSay = createSlackScopedSay(say, conversationScope);

        if (
          this.isLinkCommand('text' in event && typeof event.text === 'string' ? event.text : '')
        ) {
          this.loggerService.debug('[SlackBot] Link command allowed without linked account', {
            provider: 'slack',
            eventType: 'app_mention',
          });
          await this.messageHandler.handle({
            message: event,
            userId: '',
            conversationScope,
            say: scopedSay,
          });

          return;
        }

        const lookup = await this.userService.lookupExternalUser('slack', slackUserId);

        if (!lookup.linked) {
          this.loggerService.debug('[SlackBot] Mention blocked because account is not linked', {
            provider: 'slack',
            eventType: 'app_mention',
          });
          await scopedSay(this.linkRequiredMessage);

          return;
        }

        const interactive = this.controls?.context(
          lookup.session,
          conversationScope.reference,
          createSlackResponder(
            client,
            event.channel,
            slackUserId,
            false,
            conversationScope.threadTs,
            this.ephemeralThreads,
          ),
        );
        const control = parseBotControlCommand((event.text ?? '').replace(/^<@[^>]+>\s*/, ''));

        if (control && interactive && this.controls) {
          await this.controls.command(interactive, control.name, control.argument);

          return;
        }

        if (this.messageHandler.canHandle(event)) {
          await this.messageHandler.handle({
            message: event,
            userId: lookup.id,
            botSession: lookup.session,
            conversationScope,
            say: scopedSay,
            interactive,
          });
        }
      } catch {
        this.loggerService.error('[SlackBot] Mention handling failed');
        await say({
          text: 'GAIA could not process that request. Please try again.',
          ...('thread_ts' in event && typeof event.thread_ts === 'string'
            ? { thread_ts: event.thread_ts }
            : {}),
        });
      }
    });

    await this.app.start();
    this.botDeliveryClient.connect('slack_bot', async (delivery) => {
      const target = this.parseDeliveryTarget(delivery.sourceConversationId);

      if (!target) {
        throw new BotDeliveryFailure('platform_target_invalid', false, 'not_sent');
      }

      try {
        await sendBotDeliveryText(delivery.text, 4000, async (text) => {
          const response = await this.app.client.chat.postMessage({
            channel: target.channel,
            text,
            mrkdwn: false,
            unfurl_links: false,
            unfurl_media: false,
            ...(target.threadTs ? { thread_ts: target.threadTs } : {}),
          });

          if (!response.ok) {
            throw new BotDeliveryFailure('platform_rejected_delivery', false, 'not_sent');
          }
          if (response.response_metadata?.warnings?.includes('message_truncated')) {
            throw new BotDeliveryFailure('platform_incomplete_delivery', false, 'unknown');
          }
        });
      } catch (error) {
        if (error instanceof BotDeliveryFailure) throw error;

        throw classifyPlatformDeliveryFailure(error);
      }
    });
    this.loggerService.info(`Slack bot is running via Socket Mode`);
  }

  async stop(): Promise<void> {
    this.botDeliveryClient.disconnect('slack_bot');
    await this.app.stop();
  }

  private registerControls(): void {
    this.app.action(/^gaia_control_/, async ({ ack, body, action, client }) => {
      await ack();

      if (body.type !== 'block_actions' || !body.channel || !('value' in action) || !action.value)
        return;

      const threadTs =
        body.message && 'thread_ts' in body.message && typeof body.message.thread_ts === 'string'
          ? body.message.thread_ts
          : this.ephemeralThreads?.resolve(body.channel.id, action.value);
      const responder = createSlackResponder(
        client,
        body.channel.id,
        body.user.id,
        body.channel.id.startsWith('D'),
        threadTs,
        this.ephemeralThreads,
      );

      try {
        await this.controls?.action(action.value, 'slack', body.user.id, responder);
      } catch {
        this.loggerService.warn('[SlackBot] Could not send a private control response');
      }
    });

    this.app.action(/^gaia_open_/, async ({ ack }) => {
      await ack();
    });

    this.app.command('/gaia', async ({ ack, command, client, respond }) => {
      await ack();

      try {
        const lookup = await this.userService.lookupExternalUser('slack', command.user_id);

        if (!lookup.linked) {
          await respond({ text: this.linkRequiredMessage, response_type: 'ephemeral' });

          return;
        }

        const scope = createSlackConversationScope(command.channel_id);
        const responder = createSlackResponder(
          client,
          command.channel_id,
          command.user_id,
          command.channel_id.startsWith('D'),
          undefined,
          this.ephemeralThreads,
        );
        const context = this.controls!.context(lookup.session, scope.reference, responder);
        const control = parseBotControlCommand(`!${command.text.trim() || 'help'}`);

        await this.controls!.command(context, control?.name ?? 'help', control?.argument ?? '');
      } catch {
        await respond({
          text: 'GAIA could not process that control. Please try again later.',
          response_type: 'ephemeral',
        });
      }
    });
  }

  private async getLinkDisplayName(client: App['client'], user: string): Promise<string> {
    try {
      const profile = await client.users.info({ user });

      return profile.user?.real_name || 'Slack User';
    } catch {
      this.loggerService.debug(
        '[SlackBot] Profile unavailable; using a fallback link display name',
      );

      return 'Slack User';
    }
  }

  private isLinkCommand(text: string): boolean {
    const normalized = text.replace(/^<@[^>]+>\s+/, '').trim();

    return normalized.split(/\s+/, 1)[0]?.toLowerCase() === '!link';
  }

  private parseDeliveryTarget(value: string): { channel: string; threadTs?: string } | null {
    const match = /^([^:]+)(?::thread:(.+))?$/.exec(value);

    if (!match?.[1] || (match[2] !== undefined && !match[2])) return null;

    return { channel: match[1], ...(match[2] ? { threadTs: match[2] } : {}) };
  }
}
