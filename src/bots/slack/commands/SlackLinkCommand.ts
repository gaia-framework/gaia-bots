import { injectable, inject } from 'inversify';
import { SlackMessageHandlerContext } from './contexts/SlackMessageHandlerContext.js';
import { SlackMessageCommand } from './SlackMessageCommand.js';
import TYPES from '../../../di/types.js';
import { LoggerService } from '../../../services/interfaces/LoggerService.js';
import { ExternalIdentityLinkService } from '../../../services/ExternalIdentityLinkService.js';

@injectable()
export class SlackLinkCommand implements SlackMessageCommand {
  public readonly prefix = '!link';

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.ExternalIdentityLinkService) private readonly externalIdentityLinkService: ExternalIdentityLinkService
  ) { }

  async execute(context: SlackMessageHandlerContext): Promise<void> {
    if (context.message.type !== 'message' || context.message.channel_type !== 'im') {
      await context.say('Send !link in a direct message to this bot to link your GAIA account.');
      return;
    }

    const slackUserId = 'user' in context.message && typeof context.message.user === 'string'
      ? context.message.user
      : undefined;

    if (!slackUserId) {
      this.loggerService.warn('Slack link command missing user ID');
      await context.say('Failed to determine your Slack user. Please try again.');
      return;
    }

    const slackUsername = context.providerUsername || 'Slack User';

    try {
      const result = await this.externalIdentityLinkService.createClaimUrl(
        'slack',
        slackUserId,
        slackUsername
      );

      await context.say([
        'Open this link to connect your Slack account to your GAIA account:',
        result.claimUrl,
        '',
        'Sign in to your GAIA account and confirm the link.',
        'If you are already signed in, the link will attach Slack to that account.'
      ].join('\n'));
    } catch {
      this.loggerService.error('[BotAuth] Failed to generate Slack link URL');
      await context.say('Failed to generate a Slack link URL right now. Please try again in a moment.');
    }
  }
}
