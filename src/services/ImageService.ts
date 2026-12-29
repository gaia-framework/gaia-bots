import { inject } from "inversify";
import TYPES from "../di/types.js";
import { AuthService, type BotUserSession } from "./AuthService.js";
import { GaiaFrameworkClient } from "@gaia-framework/node-sdk";
import { IMAGE_GENERATION_TIMEOUT_MS } from "./BackendRequestTimeouts.js";

export class ImageService {
  constructor(
    @inject(TYPES.AuthService) private readonly authService: AuthService,
    @inject(TYPES.GaiaFrameworkClient) private readonly gaiaFrameworkClient: GaiaFrameworkClient
  ) { }

  async generateImage(prompt: string, session: BotUserSession) {
    return this.authService.withAccessToken(session, token =>
      this.gaiaFrameworkClient.images.generateImage({ prompt }, { token, signal: AbortSignal.timeout(IMAGE_GENERATION_TIMEOUT_MS) }));
  }
}
