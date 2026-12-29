import 'reflect-metadata';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { TestContext } from 'node:test';
import type { Message } from 'node-telegram-bot-api';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { TelegramBot } from '../../../../src/bots/telegram/TelegramBot.js';
import { TelegramChatCommand } from '../../../../src/bots/telegram/commands/TelegramChatCommand.js';
import { TelegramLinkCommand } from '../../../../src/bots/telegram/commands/TelegramLinkCommand.js';
import { TelegramCommandDispatcher } from '../../../../src/bots/telegram/dispatchers/TelegramCommandDispatcher.js';
import { TelegramMessageHandler } from '../../../../src/bots/telegram/handlers/TelegramMessageHandler.js';
import { TelegramTextCommandHandler } from '../../../../src/bots/telegram/handlers/TelegramTextCommandHandler.js';
import { TelegramMediator } from '../../../../src/bots/telegram/mediators/TelegramMediator.js';
import { TelegramServiceImpl } from '../../../../src/bots/telegram/services/TelegramServiceImpl.js';
import { config } from '../../../../src/config/config.js';
import { MediatorFactory } from '../../../../src/factories/MediatorFactory.js';
import { AuthService } from '../../../../src/services/AuthService.js';
import type { BotDeliveryClient } from '../../../../src/services/BotDeliveryClient.js';
import { ConversationService } from '../../../../src/services/ConversationService.js';
import { ExternalIdentityLinkService } from '../../../../src/services/ExternalIdentityLinkService.js';
import { RunChatService } from '../../../../src/services/RunChatService.js';
import { UserService } from '../../../../src/services/UserService.js';
import { logger } from '../../services/fixtures/RunChatFixture.js';

interface BackendRequest {
  method: string;
  url: URL;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

interface FixtureOptions {
  linked?: boolean;
  failExchange?: boolean;
  responseContent?: readonly { type: string; text?: string; url?: string }[];
  failDeliveryAt?: readonly number[];
  typingFailure?: 'rejected' | 'pending' | 'synchronous';
}

export async function createTelegramMessageFixture(t: TestContext, options: FixtureOptions = {}) {
  const requests: BackendRequest[] = [];
  const sent: { chatId: string; text: string }[] = [];
  const deliveryAttempts: { chatId: string; type: 'text' | 'image'; value: string }[] = [];
  const typing: string[] = [];
  let linked = options.linked !== false;
  let replyReceived: (() => void) | undefined;
  let releaseTyping: (() => void) | undefined;

  t.after(() => releaseTyping?.());

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) chunks.push(Buffer.from(chunk));

    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const method = request.method ?? 'GET';

    requests.push({ method, url, headers: request.headers, body });

    const reply = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };

    function exchange() {
      if (options.failExchange) {
        reply({ message: 'private fixture detail' }, 503);
      } else {
        reply(linked ? {
          linked: true,
          user: { id: `gaia-${body.providerUserId}` },
          access_token: `delegated-${body.providerUserId}`,
          expires_in: 3600,
        } : { linked: false });
      }
    }

    if (url.pathname === '/api/v1/auth/external-session-exchanges') return exchange();

    if (url.pathname === '/api/v1/auth/external-link-tokens') {
      reply({ claimUrl: 'https://gaia.example.test/link/fixture-only' });
      return;
    }

    if (!request.headers.authorization?.startsWith('Bearer delegated-')) {
      reply({ message: 'delegated session required' }, 403);
      return;
    }

    if (url.pathname === '/api/v1/conversations') {
      reply({ conversations: [{ id: 'conversation-fixture' }] });
    } else if (url.pathname === '/api/v1/runs') {
      reply({ runId: 'run-fixture' });
    } else if (url.pathname === '/api/v1/runs/run-fixture') {
      reply({ runId: 'run-fixture', status: 'completed' });
    } else if (url.pathname === '/api/v1/runs/run-fixture/result') {
      reply({ message: { content: options.responseContent ?? [{ type: 'text', text: 'Fixture response' }] } });
    } else {
      reply({ message: 'unexpected fixture request' }, 404);
    }
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const address = server.address();

  if (!address || typeof address === 'string') throw new Error('Expected a local HTTP fixture port');

  const original = { ...config };

  t.after(() => Object.assign(config, original));
  Object.assign(config, {
    gaiaFrameworkApiBaseUrl: `http://127.0.0.1:${address.port}`,
    gaiaFrameworkApiBasePath: '/api/v1',
    gaiaFrameworkApiKey: 'fixture-bot-service-key',
    telegramApiKey: 'fixture-token',
  });

  const sdk = new GaiaFrameworkClient({
    endpoint: `${config.gaiaFrameworkApiBaseUrl}/api/v1`,
    auth: { credential: { apiKey: config.gaiaFrameworkApiKey } },
  });
  const auth = new AuthService(logger);
  const conversations = new ConversationService(logger, auth, sdk);
  const runs = new RunChatService(auth, conversations, logger, sdk);
  const links = new ExternalIdentityLinkService(logger, sdk);
  const telegram = new TelegramServiceImpl(logger);
  const client = telegram.getBot();
  const mediator = new TelegramMediator(telegram, logger);
  const mediators = new MediatorFactory(undefined, mediator);
  const dispatcher = new TelegramCommandDispatcher([
    new TelegramChatCommand(telegram, logger, runs),
    new TelegramLinkCommand(logger, links),
  ], mediators, logger);
  const handler = new TelegramMessageHandler(new TelegramTextCommandHandler(dispatcher, mediators, logger));
  const delivery = { connect() { }, disconnect() { } } as unknown as BotDeliveryClient;
  const bot = new TelegramBot(handler, dispatcher, telegram, logger, new UserService(logger, auth), delivery);

  // Replace Telegram transport only; registered message handling and GAIA HTTP/SDK calls are real.
  t.mock.method(client.api, 'getMe', () => Promise.resolve({ id: 999, is_bot: true, first_name: 'Fixture Bot' }));
  t.mock.method(client.api, 'setMyCommands', () => Promise.resolve(true));
  t.mock.method(client, 'startPolling', async () => { });
  t.mock.method(client, 'stopPolling', async () => { });
  t.mock.method(client.api, 'sendChatAction', ({ chat_id: chatId }: { chat_id: number | string }) => {
    typing.push(String(chatId));

    if (options.typingFailure === 'synchronous') throw new Error('private typing failure');
    if (options.typingFailure === 'rejected') return Promise.reject(new Error('private typing failure'));
    if (options.typingFailure === 'pending') {
      return new Promise<boolean>(resolve => { releaseTyping = () => resolve(true); });
    }

    return Promise.resolve(true);
  });
  function rateLimited(): Promise<never> {
    const error = Object.assign(new Error('Fixture rate limit'), { response: { statusCode: 429 } });

    return Promise.reject(error);
  }

  t.mock.method(client.api, 'sendMessage', ({ chat_id: chatId, text }: { chat_id: number | string; text: string }) => {
    deliveryAttempts.push({ chatId: String(chatId), type: 'text', value: text });

    if (options.failDeliveryAt?.includes(deliveryAttempts.length)) return rateLimited();

    sent.push({ chatId: String(chatId), text });
    replyReceived?.();
    replyReceived = undefined;

    return Promise.resolve({ message_id: sent.length, date: 1, chat: { id: Number(chatId), type: 'private' }, text });
  });
  t.mock.method(client.api, 'sendPhoto', ({ chat_id: chatId, photo }: { chat_id: number | string; photo: string }) => {
    deliveryAttempts.push({ chatId: String(chatId), type: 'image', value: photo });
    replyReceived?.();
    replyReceived = undefined;

    if (options.failDeliveryAt?.includes(deliveryAttempts.length)) return rateLimited();

    return Promise.resolve({ message_id: deliveryAttempts.length, date: 1, chat: { id: Number(chatId), type: 'private' } });
  });

  const download = t.mock.method(telegram, 'downloadPhoto', () =>
    Promise.reject(new Error('Unlinked photos must not be downloaded')),
  );

  t.after(() => bot.stop());
  await bot.start();

  async function emit(message: Message, expectReply = true) {
    const replied = expectReply ? new Promise<void>(resolve => { replyReceived = resolve; }) : undefined;

    client.processUpdate({ update_id: message.message_id, message });
    await replied;
    await new Promise(resolve => setImmediate(resolve));
  }

  return {
    emit,
    requests,
    sent,
    deliveryAttempts,
    typing,
    download,
    setLinked(value: boolean) {
      linked = value;
    },
  };
}
