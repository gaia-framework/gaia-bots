import { config } from "../config/config.js";
import { inject, injectable } from "inversify";
import TYPES from "../di/types.js";
import { LoggerService } from "./interfaces/LoggerService.js";
import { AuthService, type BotUserSession } from "./AuthService.js";
import { GaiaFrameworkClient } from "@gaia-framework/node-sdk";
import { Conversation } from "@gaia-framework/core-sdk";
import { BACKEND_REQUEST_TIMEOUT_MS } from "./BackendRequestTimeouts.js";

export interface ExternalConversationReference {
  readonly source: string;
  readonly sourceConversationId: string;
  readonly title?: string;
}

@injectable()
export class ConversationService {
  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.AuthService) private readonly authService: AuthService,
    @inject(TYPES.GaiaFrameworkClient) private readonly gaiaFrameworkClient: GaiaFrameworkClient
  ) { }

  async findOrCreateConversation(
    session: BotUserSession,
    reference: ExternalConversationReference,
  ): Promise<string> {
    const existingConvos = await this.findConversationBySource(session, reference);
    this.loggerService.debug('[BotConversation] Conversation lookup completed', { count: existingConvos.length });
    if (existingConvos?.length > 0) {
      this.loggerService.debug('[BotConversation] Reusing existing conversation');
      return existingConvos[0].id;
    }

    return await this.createConversation(session, reference);
  }

  async createConversation(session: BotUserSession, reference: ExternalConversationReference): Promise<string> {
    try {
      const params = {
        title: reference.title?.trim() || `Conversation from ${reference.source}`,
        model: config.defaultConversationModel,
        source: reference.source,
        sourceConversationId: reference.sourceConversationId,
      };

      const response = await this.authService.withAccessToken(session, token =>
        this.gaiaFrameworkClient.conversations.createConversation(params, { token, signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS) }));

      return response.id;
    } catch (error) {
      this.loggerService.error('[BotConversation] Failed to create conversation');
      throw error;
    }
  }

  async findConversationBySource(session: BotUserSession, reference: ExternalConversationReference): Promise<Conversation[]> {
    try {
      const response = await this.authService.withAccessToken(session, token =>
        this.gaiaFrameworkClient.conversations.getConversations({
          source: reference.source,
          sourceConversationId: reference.sourceConversationId,
        }, { token, signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS) }));

      return response.conversations;
    } catch (error) {
      this.loggerService.error('[BotConversation] Failed to find conversation');
      throw error;
    }
  }

  async clearConversationContext(session: BotUserSession, conversationId: string): Promise<void> {
    try {
      await this.authService.withAccessToken(session, token =>
        this.gaiaFrameworkClient.conversations.clearConversationContext(conversationId, { token, signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS) }));
    } catch (error) {
      this.loggerService.error('[BotConversation] Failed to clear conversation context');
      throw error;
    }
  }

  async updateConversationModel(
    session: BotUserSession,
    conversationId: string,
    model: string
  ) {
    try {
      const response = await this.authService.withAccessToken(session, token =>
        this.gaiaFrameworkClient.conversations.updateConversationModel(conversationId, model, { token, signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS) }));

      return response;
    } catch (error) {
      this.loggerService.error('[BotConversation] Failed to update conversation model');
      throw error;
    }
  }
}
