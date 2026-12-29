import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import type { PendingRunApproval, RunDto, RunResultResponse } from '@gaia-framework/core-sdk';
import { config } from '../../../../src/config/config.js';
import { AuthService, type BotUserSession } from '../../../../src/services/AuthService.js';
import { UserService } from '../../../../src/services/UserService.js';
import { ConversationService } from '../../../../src/services/ConversationService.js';
import { ModelService } from '../../../../src/services/ModelService.js';
import { RunChatService } from '../../../../src/services/RunChatService.js';
import { BotInteractionService } from '../../../../src/services/BotInteractionService.js';
import type { BotResponder, BotView } from '../../../../src/common/interactive/BotResponder.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

export function captureResponder(isPrivate = false, scopeId = 'scope-one') {
  const posted: BotView[] = [];
  const edits: BotView[] = [];
  const privateReplies: BotView[] = [];
  const delivered: unknown[] = [];
  let rejectDelivery = false;
  const responder: BotResponder = {
    scopeId,
    isPrivate,
    async post(view) {
      posted.push(view);

      return {
        update: async (next) => {
          edits.push(next);
        },
      };
    },
    async replyPrivate(view) {
      privateReplies.push(view);
    },
    async deliver(content) {
      delivered.push(content);

      if (rejectDelivery) throw new Error('Uncertain platform send');
    },
  };

  return {
    responder,
    posted,
    edits,
    privateReplies,
    delivered,
    failDelivery: () => {
      rejectDelivery = true;
    },
  };
}

export async function eventually(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;

    await delay(10);
  }

  assert.fail('Expected asynchronous operation did not complete');
}

export async function interactiveFixture(
  t: TestContext,
  mode: 'complete' | 'approval' | 'held' | 'interrupted' = 'complete',
  options: {
    existingConversation?: boolean;
    conversationModel?: string;
    models?: string[];
    stallCancellation?: boolean;
    resultContent?: NonNullable<RunResultResponse['message']>['content'];
    resultWebSources?: unknown;
    recoveryWebSources?: unknown;
    failResult?: boolean;
    holdAfterResume?: boolean;
    recoveryText?: string;
    omitRecoveryOnCancel?: boolean;
    closeResumedStream?: boolean;
    cancelBeforeResume?: boolean;
    cancelOnRecovery?: boolean;
    failRecoveryAt?: number;
    resumedCloseText?: string;
    omitRecoveryAfterSequence?: number;
  } = {},
) {
  const requests: {
    path: string;
    method: string;
    url: URL;
    body: Record<string, unknown>;
    authorization?: string;
  }[] = [];
  const streams = new Set<ServerResponse>();
  const run: RunDto = { id: 'run-one', conversationId: 'conversation-one', status: 'running' };
  const approval: PendingRunApproval = {
    approvalRequestId: 'approval-one',
    checkpointId: 'checkpoint-one',
    summary: 'Confirm this fixture action',
    status: 'pending',
    createdAt: new Date().toISOString(),
    gatedToolCalls: [
      {
        providerCallId: 'call-one',
        toolName: 'fixture.write',
        summary: 'Write the approved fixture value',
        displayArguments: {
          value: { value: 'private-approval-detail', key: '[redacted]' },
          redactions: [],
          collapsed: [],
        },
      },
    ],
  };
  let linked = true;
  let canonicalUserId = 'canonical-user';
  let firstStream = true;
  let disconnectCancellation = false;
  let partialText = options.recoveryText ?? '';
  let latestSequence = 3;
  let recoveryReads = 0;
  let conversationExists = options.existingConversation ?? true;
  let conversationModel = options.conversationModel ?? 'provider/model-0';

  const event = (name: string, data: unknown) =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const complete = () => {
    run.status = 'completed';
    run.statusDetail = undefined;

    for (const response of streams) response.end(event('run.completed', {}));

    streams.clear();
  };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) chunks.push(Buffer.from(chunk));

    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = request.method ?? 'GET';
    const body = chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>)
      : {};

    requests.push({ path, method, url, body, authorization: request.headers.authorization });

    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };

    function exchange() {
      json(
        linked
          ? {
            linked: true,
            user: { id: canonicalUserId },
            access_token: 'delegated-fixture',
            expires_in: 3600,
          }
          : { linked: false },
      );
    }

    function conversation() {
      if (method === 'POST') {
        conversationExists = true;
        conversationModel = String(body.model);
      }

      const current = { id: 'conversation-one', model: conversationModel };
      const conversations = conversationExists ? [current] : [];

      json(method === 'GET' ? { conversations } : current);
    }

    function models() {
      json({
        models: (
          options.models ?? Array.from({ length: 12 }, (_, index) => `provider/model-${index}`)
        ).map((id) => ({
          id,
          name: id,
        })),
        defaultModel: 'provider/model-0',
      });
    }

    function updateConversation() {
      if (path.endsWith('/model')) conversationModel = String(body.model);

      json({});
    }

    function runs() {
      json(
        method === 'POST' ? { runId: run.id, conversationId: run.conversationId } : { runs: [run] },
      );
    }

    function decide() {
      approval.status = path.endsWith('/approve') ? 'approved' : 'rejected';

      if (options.holdAfterResume) {
        run.statusDetail = undefined;
      } else {
        complete();
      }

      json({ status: approval.status });
    }

    function cancel() {
      if (options.stallCancellation) return;

      run.status = 'cancelled';

      for (const stream of streams) stream.end(event('run.cancelled', {}));

      streams.clear();

      if (disconnectCancellation) {
        response.destroy();

        return;
      }

      json({ runId: run.id, status: run.status });
    }

    function recover() {
      recoveryReads++;

      if (options.cancelOnRecovery) run.status = 'cancelled';

      if (options.failRecoveryAt && recoveryReads >= options.failRecoveryAt) {
        json({}, 503);

        return;
      }

      json({
        ...run,
        runId: run.id,
        latestSequence,
        partialMessage:
          partialText &&
            !(options.omitRecoveryOnCancel && run.status === 'cancelled') &&
            !(
              options.omitRecoveryAfterSequence && latestSequence >= options.omitRecoveryAfterSequence
            )
            ? { contentItems: [{ type: 'text', text: partialText }], webSources: options.recoveryWebSources }
            : null,
        pendingApproval:
          run.statusDetail === 'waiting_for_approval' && approval.status === 'pending'
            ? approval
            : null,
      });
    }

    function result() {
      if (options.failResult) {
        response.writeHead(503);
        response.end();

        return;
      }

      json({
        runId: run.id,
        status: run.status,
        message: {
          content: options.resultContent ?? [{ type: 'text', text: 'Canonical fixture answer' }],
          webSources: options.resultWebSources,
        },
      });
    }

    function events() {
      response.writeHead(200, { 'content-type': 'text/event-stream' });

      if (mode === 'approval' && approval.status === 'pending') {
        firstStream = false;
        run.statusDetail = 'waiting_for_approval';
        response.end(event('approval.required', approval));
        return;
      }

      if (mode === 'interrupted' && firstStream) {
        firstStream = false;

        if (options.cancelBeforeResume) run.status = 'cancelled';

        response.end();
        return;
      }

      if (options.closeResumedStream) {
        const delta = options.resumedCloseText;

        if (delta) {
          partialText += delta;
          latestSequence++;
          response.end(`id: ${latestSequence}\n${event('message.delta', { delta })}`);
        } else {
          response.end();
        }
        return;
      }

      if (mode === 'held' || options.holdAfterResume) {
        partialText += 'Retained partial answer';
        latestSequence++;
        response.write(
          `id: ${latestSequence}\n${event('message.delta', { delta: 'Retained partial answer' })}`,
        );
        streams.add(response);
        response.on('close', () => streams.delete(response));
      } else {
        complete();
        response.end(event('run.completed', {}));
      }
    }

    if (path.endsWith('/auth/external-session-exchanges')) return exchange();
    if (path.endsWith('/conversations')) return conversation();
    if (path.endsWith('/models')) return models();
    if (path.endsWith('/model') || path.endsWith('/clear')) return updateConversation();
    if (path.endsWith('/runs')) return runs();
    if (path.endsWith('/approve') || path.endsWith('/reject')) return decide();
    if (path.endsWith('/cancel')) return cancel();
    if (path.endsWith('/recovery')) return recover();
    if (path.endsWith('/result')) return result();
    if (path.endsWith('/events')) return events();

    json({
      ...run,
      ...(path.includes('/run-other') ? { conversationId: 'another-conversation' } : {}),
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const previous = { ...config };

  config.gaiaFrameworkApiBaseUrl = `http://127.0.0.1:${address.port}`;
  config.gaiaFrameworkApiBasePath = '/api/v1';
  config.gaiaFrameworkApiKey = 'fixture-service-key';
  config.gaiaWebBaseUrl = 'https://gaia.example';

  const client = new GaiaFrameworkClient({ endpoint: `${config.gaiaFrameworkApiBaseUrl}/api/v1` });
  const auth = new AuthService(logger);
  const users = new UserService(logger, auth);
  const conversations = new ConversationService(logger, auth, client);
  const models = new ModelService(auth, logger, client);
  const chat = new RunChatService(auth, conversations, logger, client);
  const service = new BotInteractionService(
    auth,
    users,
    conversations,
    models,
    chat,
    client,
    logger,
  );
  const session: BotUserSession = {
    provider: 'discord',
    providerUserId: 'external-owner',
    userId: 'canonical-user',
    accessToken: 'delegated-fixture',
    expiresAt: Date.now() + 3_600_000,
  };

  t.after(async () => {
    service.stop();
    Object.assign(config, previous);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return {
    service,
    session,
    requests,
    run,
    approval,
    complete,
    loseCancellationResponse: () => {
      disconnectCancellation = true;
    },
    unlink: () => {
      linked = false;
    },
    relink: () => {
      canonicalUserId = 'another-account';
    },
  };
}
