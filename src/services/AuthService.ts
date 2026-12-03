import { inject, injectable } from 'inversify';
import type { TokenResponse } from '@gaia-framework/node-sdk';
import { config } from '../config/config.js';
import TYPES from '../di/types.js';
import type { LoggerService } from './interfaces/LoggerService.js';

export const EXTERNAL_SESSION_TIMEOUT_MS = 30_000;

export type BotExternalProvider = 'discord' | 'slack' | 'telegram';

export interface BotUserSession {
  userId: string;
  provider: BotExternalProvider;
  providerUserId: string;
  accessToken: string;
  expiresAt: number;
}

export function requireBotUserSession(session: BotUserSession | undefined): BotUserSession {
  if (!session) throw new Error('A linked bot user session is required');
  return session;
}

@injectable()
export class AuthService {
  private readonly sessions = new Map<string, BotUserSession>();
  private readonly exchanges = new Map<string, Promise<BotUserSession | null>>();
  private static readonly REFRESH_SKEW_MS = 30_000;
  private static readonly MAX_SESSIONS = 1_000;

  constructor(@inject(TYPES.LoggerService) private readonly logger: LoggerService) { }

  async exchangeExternalUser(provider: BotExternalProvider, providerUserId: string): Promise<BotUserSession | null> {
    const key = `${provider}:${providerUserId}`;
    const existing = this.exchanges.get(key);
    if (existing) return existing;

    const exchange = this.performExchange(provider, providerUserId).finally(() => this.exchanges.delete(key));
    this.exchanges.set(key, exchange);
    return exchange;
  }

  async getAccessToken(session: BotUserSession): Promise<TokenResponse> {
    const key = this.sessionKey(session.provider, session.providerUserId);
    const current = this.sessions.get(key) ?? session;

    const active = current.expiresAt - Date.now() > AuthService.REFRESH_SKEW_MS
      ? current
      : await this.exchangeExternalUser(current.provider, current.providerUserId);
    if (!active) throw new Error('The external identity is no longer linked');
    if (active.userId !== session.userId) throw new Error('The linked GAIA account changed');

    return {
      access_token: active.accessToken,
      token_type: 'bearer',
      expires_in: Math.max(0, Math.floor((active.expiresAt - Date.now()) / 1000)),
    };
  }

  invalidateAccessToken(session: BotUserSession): void {
    session.expiresAt = 0;
    const current = this.sessions.get(this.sessionKey(session.provider, session.providerUserId));
    if (current) current.expiresAt = 0;
  }

  async withAccessToken<T>(session: BotUserSession, operation: (accessToken: string) => Promise<T>): Promise<T> {
    const first = await this.getAccessToken(session);
    try {
      return await operation(first.access_token);
    } catch (error) {
      if (!this.isUnauthorized(error)) throw error;
      this.invalidateAccessToken(session);
      const refreshed = await this.getAccessToken(session);
      return operation(refreshed.access_token);
    }
  }

  private async performExchange(provider: BotExternalProvider, providerUserId: string): Promise<BotUserSession | null> {
    const signal = AbortSignal.timeout(EXTERNAL_SESSION_TIMEOUT_MS);

    try {
      const response = await fetch(`${config.gaiaFrameworkApiBaseUrl}${config.gaiaFrameworkApiBasePath}/auth/external-session-exchanges`, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': config.gaiaFrameworkApiKey,
        },
        body: JSON.stringify({ provider, providerUserId }),
      });

      if (!response.ok) {
        this.logger.error('[BotAuth] External session exchange failed', { provider, status: response.status });
        throw new Error('GAIA external session exchange failed');
      }

      const result = await response.json() as
        | { linked: false }
        | { linked: true; user: { id: string }; access_token: string; expires_in: number };

      if (!result.linked) return null;

      const session: BotUserSession = {
        userId: result.user.id,
        provider,
        providerUserId,
        accessToken: result.access_token,
        expiresAt: Date.now() + result.expires_in * 1000,
      };

      this.remember(session);
      return session;
    } catch (error: unknown) {
      if (!signal.aborted) throw error;

      this.logger.error('[BotAuth] External session exchange timed out', { provider });
      throw new Error('GAIA external session exchange timed out');
    }
  }

  private remember(session: BotUserSession): void {
    const key = this.sessionKey(session.provider, session.providerUserId);
    if (!this.sessions.has(key) && this.sessions.size >= AuthService.MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value as string | undefined;
      if (oldest) this.sessions.delete(oldest);
    }
    this.sessions.set(key, session);
  }

  private sessionKey(provider: BotExternalProvider, providerUserId: string): string {
    return `${provider}:${providerUserId}`;
  }

  private isUnauthorized(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'status' in error && (error as { status?: unknown }).status === 401;
  }
}
