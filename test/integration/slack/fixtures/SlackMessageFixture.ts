import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { TestContext } from 'node:test';
import type { KnownEventFromType, SayFn } from '@slack/bolt';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { SlackBot } from '../../../../src/bots/slack/SlackBot.js';
import { SlackChatCommand } from '../../../../src/bots/slack/commands/SlackChatCommand.js';
import { SlackLinkCommand } from '../../../../src/bots/slack/commands/SlackLinkCommand.js';
import { SlackCommandDispatcher } from '../../../../src/bots/slack/dispatchers/SlackCommandDispatcher.js';
import { SlackMessageHandler } from '../../../../src/bots/slack/handlers/SlackMessageHandler.js';
import { SlackTextCommandHandler } from '../../../../src/bots/slack/handlers/SlackTextCommandHandler.js';
import type { BotOutput } from '../../../../src/common/mediator/BotOutput.js';
import { config } from '../../../../src/config/config.js';
import { AuthService } from '../../../../src/services/AuthService.js';
import type { BotDeliveryClient } from '../../../../src/services/BotDeliveryClient.js';
import { ConversationService } from '../../../../src/services/ConversationService.js';
import { ExternalIdentityLinkService } from '../../../../src/services/ExternalIdentityLinkService.js';
import type { LoggerService } from '../../../../src/services/interfaces/LoggerService.js';
import { RunChatService } from '../../../../src/services/RunChatService.js';
import { UserService } from '../../../../src/services/UserService.js';

type SlackEvent = KnownEventFromType<'message' | 'app_mention'>;

interface SlackInput {
  message: SlackEvent;
  event: SlackEvent;
  say: SayFn;
  client: {
    users: {
      info(input: { user: string }): Promise<{ user: { real_name: string } }>;
    };
  };
}

type SlackCallback = (input: SlackInput) => Promise<void>;

export interface BackendRequest {
  method: string;
  url: URL;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

interface FixtureOptions {
  linked?: boolean;
  imageBytes?: number;
  failure?: 'exchange' | 'run';
  profileFailure?: boolean;
  responseText?: string;
  responseContent?: BotOutput[];
  failSendAt?: number | readonly number[];
  warningSendAt?: number;
}

const silentLogger: LoggerService = {
  info() { },
  warn() { },
  debug() { },
  error() { },
};

export async function createSlackMessageFixture(t: TestContext, options: FixtureOptions = {}) {
  const requests: BackendRequest[] = [];
  const runs = new Map<string, Record<string, unknown>>();
  const sent: Parameters<SayFn>[0][] = [];
  const attempted: Parameters<SayFn>[0][] = [];
  const errors: string[] = [];
  const userLookups: string[] = [];
  const content = options.responseContent ?? [
    { type: 'text', text: options.responseText ?? 'Fixture response' },
  ];
  const logger: LoggerService = {
    ...silentLogger,
    error(message) {
      errors.push(message);
    },
  };

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk));
    }

    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const method = request.method ?? 'GET';

    requests.push({ method, url, headers: request.headers, body });

    const reply = (value: unknown, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };

    function sendFile() {
      if (request.headers.authorization !== 'Bearer xoxb-fixture-only') {
        reply({ message: 'Slack file token required' }, 403);
        return;
      }

      response.writeHead(200, { 'Content-Type': 'image/png' });
      response.end(options.imageBytes ? Buffer.alloc(options.imageBytes) : 'fixture image');
    }

    function exchange() {
      if (options.failure === 'exchange') {
        reply({ message: 'private fixture authentication detail' }, 401);
      } else if (options.linked === false) {
        reply({ linked: false });
      } else {
        reply({
          linked: true,
          user: { id: `gaia-${body.providerUserId}` },
          access_token: `delegated-${body.providerUserId}`,
          expires_in: 3600,
        });
      }
    }

    if (method === 'GET' && url.pathname === '/slack-image') return sendFile();
    if (method === 'POST' && url.pathname === '/api/v1/auth/external-session-exchanges') return exchange();

    if (method === 'POST' && url.pathname === '/api/v1/auth/external-link-tokens') {
      reply({ claimUrl: 'https://gaia.example.test/link/fixture-only' });
      return;
    }

    const bearer = request.headers.authorization;

    if (!bearer?.startsWith('Bearer delegated-')) {
      reply({ message: 'delegated session required' }, 403);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/v1/conversations') {
      const scope = url.searchParams.get('sourceConversationId');

      reply({ conversations: [{ id: `${bearer.slice(7)}:${scope}` }] });
      return;
    }

    serveRun();

    function serveRun() {
      if (method === 'POST' && url.pathname === '/api/v1/runs') {
        if (options.failure === 'run') {
          reply({ message: 'private fixture Run detail' }, 500);
          return;
        }

        const runId = `run-${runs.size + 1}`;

        runs.set(runId, body);
        reply({ runId });
        return;
      }

      const match = /^\/api\/v1\/runs\/(run-\d+)(\/result)?$/.exec(url.pathname);
      const run = match ? runs.get(match[1]) : undefined;

      if (method === 'GET' && match && run) {
        if (match[2]) {
          reply({ message: { content } });
        } else {
          reply({ runId: match[1], status: 'completed' });
        }

        return;
      }

      reply({ message: 'unexpected fixture request' }, 404);
    }
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  });

  const address = server.address();

  if (!address || typeof address === 'string') {
    throw new Error('Expected a local HTTP fixture port');
  }

  const original = { ...config };

  t.after(() => Object.assign(config, original));

  Object.assign(config, {
    gaiaFrameworkApiBaseUrl: `http://127.0.0.1:${address.port}`,
    gaiaFrameworkApiBasePath: '/api/v1',
    gaiaFrameworkApiKey: 'fixture-bot-service-key',
    slackBotToken: 'xoxb-fixture-only',
    slackAppToken: 'xapp-fixture-only',
  });

  const sdk = new GaiaFrameworkClient({
    endpoint: `${config.gaiaFrameworkApiBaseUrl}/api/v1`,
    auth: { credential: { apiKey: config.gaiaFrameworkApiKey } },
  });
  const auth = new AuthService(logger);
  const conversations = new ConversationService(logger, auth, sdk);
  const runChat = new RunChatService(auth, conversations, logger, sdk);
  const identityLinks = new ExternalIdentityLinkService(logger, sdk);
  const dispatcher = new SlackCommandDispatcher([
    new SlackChatCommand(logger, runChat),
    new SlackLinkCommand(logger, identityLinks),
  ]);
  const handler = new SlackMessageHandler(new SlackTextCommandHandler(dispatcher));
  const userService = new UserService(logger, auth);
  const delivery = {
    connect() { },
    disconnect() { },
  } as unknown as BotDeliveryClient;
  const bot = new SlackBot(logger, userService, handler, delivery);

  let dm: SlackCallback | undefined;
  let mention: SlackCallback | undefined;

  // Replace only Bolt's transport; the bot, handlers, commands, and GAIA SDK are real.
  Object.assign(bot, {
    app: {
      async init() { },
      async start() { },
      async stop() { },
      message(callback: SlackCallback) {
        dm = callback;
      },
      event(name: string, callback: SlackCallback) {
        if (name === 'app_mention') {
          mention = callback;
        }
      },
    },
  });

  t.after(() => bot.stop());

  await bot.start();

  let sendAttempts = 0;
  const failedAttempts = typeof options.failSendAt === 'number'
    ? [options.failSendAt] : options.failSendAt ?? [];
  const say: SayFn = payload => {
    sendAttempts++;
    attempted.push(payload);

    if (failedAttempts.includes(sendAttempts)) return Promise.reject(new Error('Fixture send failed'));

    sent.push(payload);
    return Promise.resolve({
      ok: true,
      ...(sendAttempts === options.warningSendAt ? { response_metadata: { warnings: ['message_truncated'] } } : {}),
    } as Awaited<ReturnType<SayFn>>);
  };

  async function emit(event: SlackEvent): Promise<void> {
    const callback = event.type === 'app_mention' ? mention : dm;

    if (!callback) {
      throw new Error(`Slack listener was not registered for ${event.type}`);
    }

    await callback({
      message: event,
      event,
      say,
      client: {
        users: {
          async info({ user }) {
            userLookups.push(user);

            if (options.profileFailure) throw new Error('Fixture profile lookup failed');

            return { user: { real_name: 'Fixture User' } };
          },
        },
      },
    });
  }

  return {
    emit,
    requests,
    sent,
    attempted,
    errors,
    userLookups,
    imageUrl: `${config.gaiaFrameworkApiBaseUrl}/slack-image`,
  };
}
