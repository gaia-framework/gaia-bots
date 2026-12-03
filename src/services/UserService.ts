import { inject, injectable } from 'inversify';
import TYPES from '../di/types.js';
import type { BotExternalProvider, BotUserSession } from './AuthService.js';
import { AuthService } from './AuthService.js';
import type { LoggerService } from './interfaces/LoggerService.js';

export type ExternalUserLookup =
  | { linked: true; id: string; session: BotUserSession }
  | { linked: false };

@injectable()
export class UserService {
  constructor(
    @inject(TYPES.LoggerService) private readonly logger: LoggerService,
    @inject(TYPES.AuthService) private readonly auth: AuthService,
  ) {}

  async lookupExternalUser(source: string, sourceUserId: string): Promise<ExternalUserLookup> {
    if (!this.isSupportedProvider(source)) throw new Error('Unsupported external identity provider');
    const session = await this.auth.exchangeExternalUser(source, sourceUserId);
    this.logger.info('[BotAuth] External session exchange completed', {
      provider: source,
      outcome: session ? 'linked' : 'not_linked',
    });
    return session ? { linked: true, id: session.userId, session } : { linked: false };
  }

  private isSupportedProvider(source: string): source is BotExternalProvider {
    return source === 'discord' || source === 'slack' || source === 'telegram';
  }
}
