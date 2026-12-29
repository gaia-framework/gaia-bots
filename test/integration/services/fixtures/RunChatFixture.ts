import 'reflect-metadata';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import type { RunResultResponse } from '@gaia-framework/core-sdk';
import { AuthService, type BotUserSession } from '../../../../src/services/AuthService.js';
import { ConversationService } from '../../../../src/services/ConversationService.js';
import { RunChatService } from '../../../../src/services/RunChatService.js';

export const logger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
};
export const session: BotUserSession = {
  userId: 'linked-user',
  provider: 'discord',
  providerUserId: 'external-user',
  accessToken: 'delegated-fixture-token',
  expiresAt: Date.now() + 3_600_000,
};
export const reference = { source: 'discord', sourceConversationId: 'thread-fixture' };

interface FixtureOptions {
  events?: string;
  status?: string;
  statusDetail?: string;
  disconnect?: boolean;
  failStateLookup?: boolean;
  failResult?: boolean;
  existingConversation?: boolean;
  resultContent?: NonNullable<RunResultResponse['message']>['content'];
  resultWebSources?: unknown;
  emptyResult?: boolean;
}

export async function runChatFixture(t: TestContext, options: FixtureOptions = {}) {
  const requests: {
    method: string;
    path: string;
    body: Record<string, unknown>;
    authorization?: string;
  }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) chunks.push(Buffer.from(chunk));

    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};

    requests.push({
      method: request.method ?? 'GET',
      path,
      body,
      authorization: request.headers.authorization,
    });

    if (path.endsWith('/events')) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(options.events ?? 'event: run.completed\ndata: {}\n\n');

      if (options.disconnect) {
        setTimeout(() => response.destroy(), 30);
      } else {
        response.end();
      }

      return;
    }

    if (path.includes('/file/bot')) {
      response.writeHead(200, { 'content-type': 'image/jpeg' });
      response.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

      return;
    }

    let payload: unknown;

    if (path.endsWith('/conversations')) {
      payload =
        request.method === 'POST'
          ? { id: 'conversation-fixture' }
          : {
            conversations:
              options.existingConversation === false ? [] : [{ id: 'conversation-fixture' }],
          };
    } else if (path.endsWith('/runs') && request.method === 'POST') {
      payload = { runId: 'run-fixture' };
    } else if (path.endsWith('/result')) {
      if (options.failResult) {
        response.writeHead(503);
        response.end();

        return;
      }

      payload = {
        message: options.emptyResult
          ? null
          : {
            content: options.resultContent ?? [{ type: 'text', text: 'Canonical answer' }],
            webSources: options.resultWebSources,
          },
      };
    } else if (options.failStateLookup) {
      response.writeHead(503);
      response.end();

      return;
    } else {
      payload = {
        id: 'run-fixture',
        status: options.status ?? 'running',
        statusDetail: options.statusDetail,
        errorCode: 'fixture_failure',
        errorMessage: 'Fixture execution failed',
        errorRetryable: false,
      };
    }

    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(payload));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const address = server.address();

  if (!address || typeof address === 'string') throw new Error('Expected loopback port');

  const origin = `http://127.0.0.1:${address.port}`;
  const sdk = new GaiaFrameworkClient({ endpoint: `${origin}/api/v1` });
  const auth = new AuthService(logger);
  const conversations = new ConversationService(logger, auth, sdk);

  return {
    origin,
    requests,
    conversations,
    service: new RunChatService(auth, conversations, logger, sdk),
  };
}
