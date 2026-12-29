import { inject, injectable } from "inversify";
import TYPES from "../di/types.js";
import { ApiClientError } from "@gaia-framework/node-sdk";
import { LoggerService } from "./interfaces/LoggerService.js";
import type {
  ExternalIdentityClaimTokenResponse,
  ExternalIdentityUnlinkTokenResponse,
  GaiaFrameworkClient
} from "@gaia-framework/node-sdk";
import { BACKEND_REQUEST_TIMEOUT_MS } from "./BackendRequestTimeouts.js";

@injectable()
export class ExternalIdentityLinkService {
  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.GaiaFrameworkClient) private readonly gaiaFrameworkClient: GaiaFrameworkClient
  ) {}

  async createClaimUrl(
    provider: string,
    providerUserId: string,
    providerUsername?: string
  ): Promise<ExternalIdentityClaimTokenResponse> {
    try {
      return await this.gaiaFrameworkClient.externalIdentities.createClaimToken({
        provider,
        providerUserId,
        providerUsername
      }, { signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS) });
    } catch (error) {
      this.logTokenFailure(error, provider, 'claim');
      throw new Error(`Failed to create ${provider} link URL`);
    }
  }

  async createUnlinkUrl(
    provider: string,
    providerUserId: string,
    providerUsername?: string
  ): Promise<ExternalIdentityUnlinkTokenResponse> {
    try {
      return await this.gaiaFrameworkClient.externalIdentities.createUnlinkToken({
        provider,
        providerUserId,
        providerUsername
      }, { signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS) });
    } catch (error) {
      this.logTokenFailure(error, provider, 'unlink');
      throw new Error(`Failed to create ${provider} unlink URL`);
    }
  }

  private logTokenFailure(error: unknown, provider: string, operation: 'claim' | 'unlink'): void {
    const candidate = error instanceof ApiClientError ? error.status : undefined;
    const status = typeof candidate === 'number' && Number.isInteger(candidate)
      && candidate >= 100 && candidate <= 599 ? candidate : undefined;
    const diagnostic = getTokenFailureDiagnostic(status);
    this.loggerService.error(`[BotAuth] ${diagnostic.message}`, {
      provider: ['discord', 'slack', 'telegram'].includes(provider) ? provider : 'unknown',
      operation,
      status,
      reason: diagnostic.reason,
    });
  }
}

// Only fixed diagnostics are logged: SDK messages/details can contain credentials or claim URLs.
function getTokenFailureDiagnostic(status: number | undefined): { reason: string; message: string } {
  switch (status) {
    case 401:
      return {
        reason: 'bot_authentication_rejected',
        message: 'Backend rejected bot authentication. Check GAIA_FRAMEWORK_API_KEY: it may be invalid, expired, revoked, or issued by a different backend/database. Use a Bot Service key for the configured backend, then restart the bot. No account link change was completed.',
      };
    case 403:
      return {
        reason: 'bot_authorization_denied',
        message: 'Backend denied the bot token operation. Verify the Bot Service is active and its key has bot:create-link-token or bot:create-unlink-token for the requested operation.',
      };
    case 400:
      return { reason: 'invalid_token_request', message: 'Backend rejected the external identity token request. Check bot/backend compatibility and request configuration.' };
    case 404:
      return { reason: 'token_endpoint_not_found', message: 'Backend identity token endpoint was not found. Check GAIA_FRAMEWORK_API_BASE_URL, GAIA_FRAMEWORK_API_BASE_PATH, and backend version.' };
    case 429:
      return { reason: 'token_request_rate_limited', message: 'Backend rate-limited the external identity token request. Wait before retrying.' };
    default:
      return status !== undefined && status >= 500
        ? { reason: 'backend_token_failure', message: 'Backend could not process the external identity token request. Check backend health and server logs.' }
        : { reason: 'token_request_failed', message: 'External identity token request failed. Check backend connectivity and bot/backend compatibility; raw error details are omitted for security.' };
  }
}
