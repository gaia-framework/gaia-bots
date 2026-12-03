import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { AuthService, type BotUserSession } from '../../../src/services/AuthService.js';
import {
  BACKEND_REQUEST_TIMEOUT_MS,
  IMAGE_GENERATION_TIMEOUT_MS,
} from '../../../src/services/BackendRequestTimeouts.js';
import { ConversationService } from '../../../src/services/ConversationService.js';
import { ExternalIdentityLinkService } from '../../../src/services/ExternalIdentityLinkService.js';
import { ImageService } from '../../../src/services/ImageService.js';
import { ModelService } from '../../../src/services/ModelService.js';
import {
  RunChatFailure,
  RunChatService,
  botRunFailureMessage,
} from '../../../src/services/RunChatService.js';

function createServices(endpoint: string) {
  const logger = { info() {}, warn() {}, debug() {}, error() {} };
  const session: BotUserSession = {
    provider: 'slack',
    providerUserId: 'external-user',
    userId: 'gaia-user',
    accessToken: 'delegated-token',
    expiresAt: Date.now() + 3_600_000,
  };
  const sdk = new GaiaFrameworkClient({ endpoint, auth: { credential: { apiKey: 'bot-key' } } });
  const auth = new AuthService(logger);
  const conversations = new ConversationService(logger, auth, sdk);

  return {
    session,
    conversations,
    links: new ExternalIdentityLinkService(logger, sdk),
    images: new ImageService(auth, sdk),
    models: new ModelService(auth, logger, sdk),
    runs: new RunChatService(auth, conversations, logger, sdk),
  };
}

type Services = ReturnType<typeof createServices>;

const reference = { source: 'slack', sourceConversationId: 'channel-id' };
const operations: Array<{
  name: string;
  invoke(services: Services): Promise<unknown>;
  timeout?: number;
  submitsRun?: boolean;
  readsBody?: boolean;
}> = [
  { name: 'models', invoke: (s) => s.models.getModels(s.session, 'llm') },
  {
    name: 'image generation',
    invoke: (s) => s.images.generateImage('fixture', s.session),
    timeout: IMAGE_GENERATION_TIMEOUT_MS,
  },
  {
    name: 'conversation lookup',
    invoke: (s) => s.conversations.findConversationBySource(s.session, reference),
  },
  {
    name: 'conversation creation',
    invoke: (s) => s.conversations.createConversation(s.session, reference),
  },
  {
    name: 'conversation clear',
    readsBody: false,
    invoke: (s) => s.conversations.clearConversationContext(s.session, 'conversation-id'),
  },
  {
    name: 'conversation model',
    readsBody: false,
    invoke: (s) =>
      s.conversations.updateConversationModel(s.session, 'conversation-id', 'fixture-model'),
  },
  { name: 'claim token', invoke: (s) => s.links.createClaimUrl('slack', 'external-user') },
  { name: 'unlink token', invoke: (s) => s.links.createUnlinkUrl('slack', 'external-user') },
  {
    name: 'polling Run creation',
    invoke: (s) => s.runs.sendMessageWithRunDetailed(s.session, reference, 'fixture'),
    submitsRun: true,
  },
  {
    name: 'streaming Run creation',
    invoke: (s) => s.runs.sendMessageWithRunStream(s.session, reference, 'fixture'),
    submitsRun: true,
  },
];

for (const operation of operations) {
  for (const stall of ['headers', 'body'] as const) {
    if (stall === 'body' && operation.readsBody === false) continue;

    test(
      `${operation.name} cancels stalled ${stall} without replaying the request`,
      { timeout: 5_000 },
      async (t) => {
        let resolveClosed!: () => void;
        const closed = new Promise<void>((resolve) => {
          resolveClosed = resolve;
        });
        const requests: string[] = [];
        const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
        const deadlines: number[] = [];
        const server = createServer((request, response) => {
          request.resume();
          requests.push(`${request.method} ${request.url}`);

          if (
            operation.submitsRun &&
            request.method === 'GET' &&
            request.url?.startsWith('/api/v1/conversations?')
          ) {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ conversations: [{ id: 'conversation-id' }] }));
            return;
          }

          response.on('close', () => resolveClosed());

          if (stall === 'body') {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.write('{');
          }
        });

        t.after(() => {
          server.closeAllConnections();
          server.close();
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');

        const address = server.address();

        assert.ok(address && typeof address !== 'string');

        t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
          deadlines.push(milliseconds);

          return nativeTimeout(300);
        });

        const services = createServices(`http://127.0.0.1:${address.port}/api/v1`);

        await assert.rejects(operation.invoke(services), (error: unknown) => {
          if (operation.submitsRun) {
            assert.ok(error instanceof RunChatFailure);
            assert.equal(error.code, 'run_submission_uncertain');
            assert.equal(error.retryable, false);
            assert.match(
              botRunFailureMessage(error),
              /may still be running.*Check the conversation/,
            );
            assert.doesNotMatch(botRunFailureMessage(error), /Please try again/);
          }

          return true;
        });
        await closed;

        assert.equal(requests.length, operation.submitsRun ? 2 : 1);
        assert.deepEqual(
          deadlines,
          operation.submitsRun
            ? [BACKEND_REQUEST_TIMEOUT_MS, BACKEND_REQUEST_TIMEOUT_MS]
            : [operation.timeout ?? BACKEND_REQUEST_TIMEOUT_MS],
        );
      },
    );
  }
}
