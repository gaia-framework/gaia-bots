import { inject, injectable } from "inversify";
import { TelegramCommandContext } from "./contexts/TelegramCommandContext.js";
import { TelegramCommand } from "./base/TelegramCommand.js";
import TYPES from "../../../di/types.js";
import { LoggerService } from "../../../services/interfaces/LoggerService.js";
import { ExternalIdentityLinkService } from "../../../services/ExternalIdentityLinkService.js";

@injectable()
export class TelegramLinkCommand implements TelegramCommand {
  public readonly prefix = "link";
  public readonly aliases = ["/link", "!link"];
  public readonly description = "Link your Telegram account";

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.ExternalIdentityLinkService) private readonly externalIdentityLinkService: ExternalIdentityLinkService
  ) { }

  async execute(context: TelegramCommandContext): Promise<string> {
    if (context.message.chat.type !== 'private') {
      return 'Send /link in a private chat with this bot to link your GAIA account.';
    }

    const telegramUserId = context.message.from?.id?.toString();
    if (!telegramUserId) {
      this.loggerService.warn('Telegram link command missing user ID');
      return 'Failed to determine your Telegram user. Please try again.';
    }

    const telegramUsername = context.message.from?.username
      || [context.message.from?.first_name, context.message.from?.last_name].filter(Boolean).join(' ')
      || 'Telegram User';

    try {
      const result = await this.externalIdentityLinkService.createClaimUrl(
        'telegram',
        telegramUserId,
        telegramUsername
      );

      return [
        'Open this link to connect your Telegram account to your GAIA account:',
        result.claimUrl,
        '',
        'Sign in to your GAIA account and confirm the link.',
        'If you are already signed in, the link will attach Telegram to that account.'
      ].join('\n');
    } catch {
      this.loggerService.error('[BotAuth] Failed to generate Telegram link URL');
      return 'Failed to generate a Telegram link URL right now. Please try again in a moment.';
    }
  }
}
