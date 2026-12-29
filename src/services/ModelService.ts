import { injectable, inject } from "inversify";
import TYPES from "../di/types.js";
import { LoggerService } from "./interfaces/LoggerService.js";
import { AuthService, type BotUserSession } from "./AuthService.js";
import { GaiaFrameworkClient } from "@gaia-framework/node-sdk";
import { BACKEND_REQUEST_TIMEOUT_MS } from "./BackendRequestTimeouts.js";

@injectable()
export class ModelService {
  constructor(
    @inject(TYPES.AuthService) private readonly authService: AuthService,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.GaiaFrameworkClient) private readonly gaiaFrameworkClient: GaiaFrameworkClient
  ) { }

  async getModels(session: BotUserSession, type: 'llm') {
    try {
      const response = await this.authService.withAccessToken(session, token =>
        this.gaiaFrameworkClient.models.getModels(type, { token, signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS) }));

      return response;
    } catch (error) {
      this.loggerService.error('[BotModels] Failed to get models');
      throw error;
    }
  }
}
