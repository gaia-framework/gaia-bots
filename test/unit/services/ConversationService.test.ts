import assert from "node:assert/strict";
import test from "node:test";
import type { GaiaFrameworkClient } from "@gaia-framework/node-sdk";
import { ConversationService } from "../../../src/services/ConversationService.js";
import type { AuthService } from "../../../src/services/AuthService.js";
import type { BotUserSession } from "../../../src/services/AuthService.js";
import type { LoggerService } from "../../../src/services/interfaces/LoggerService.js";

function createService(clearConversationContext: () => Promise<void>) {
  const loggedErrors: string[] = [];
  const logger: LoggerService = {
    info: () => undefined,
    warn: () => undefined,
    error: (message: string) => { loggedErrors.push(message); },
    debug: () => undefined,
  };
  const authService = {
    getAccessToken: async () => ({
      access_token: "test-token",
      token_type: "Bearer",
      expires_in: 3600,
    }),
    withAccessToken: async <T>(_userId: string, operation: (token: string) => Promise<T>) =>
      operation('test-token'),
  } as unknown as AuthService;
  const gaiaFrameworkClient = {
    conversations: { clearConversationContext },
  } as unknown as GaiaFrameworkClient;

  return {
    loggedErrors,
    service: new ConversationService(logger, authService, gaiaFrameworkClient),
  };
}

const session: BotUserSession = {
  userId: 'user-1',
  provider: 'discord',
  providerUserId: 'external-1',
  accessToken: 'test-token',
  expiresAt: Date.now() + 60_000,
};

test("clears a conversation with the linked user's delegated token", async () => {
  const calls: unknown[][] = [];
  const { service, loggedErrors } = createService(async (...args: unknown[]) => {
    calls.push(args);
  });

  await service.clearConversationContext(session, "conversation-1");

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'conversation-1');
  assert.equal((calls[0][1] as { token: string }).token, 'test-token');
  assert.ok((calls[0][1] as { signal: AbortSignal }).signal instanceof AbortSignal);
  assert.deepEqual(loggedErrors, []);
});

test("rethrows a clear failure so the command cannot report false success", async () => {
  const failure = new Error("backend unavailable");
  const { service, loggedErrors } = createService(async () => {
    throw failure;
  });

  await assert.rejects(
    service.clearConversationContext(session, "conversation-1"),
    error => error === failure,
  );
  assert.deepEqual(loggedErrors, ["[BotConversation] Failed to clear conversation context"]);
});
