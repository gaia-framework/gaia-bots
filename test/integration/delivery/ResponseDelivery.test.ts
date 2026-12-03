import 'reflect-metadata';
import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { config } from '../../../src/config/config.js';
import { createServer } from 'node:http';
import { Collection, CommandInteraction } from 'discord.js';
import { DiscordMediator } from '../../../src/bots/discord/mediators/DiscordMediator.js';
import { DiscordTextFileHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextFileHandler.js';
import { DiscordAudioFileHandler } from '../../../src/bots/discord/handlers/messages/DiscordAudioFileHandler.js';
import { TelegramServiceImpl } from '../../../src/bots/telegram/services/TelegramServiceImpl.js';
import { TelegramMediator } from '../../../src/bots/telegram/mediators/TelegramMediator.js';
import { BotDeliveryFailure } from '../../../src/services/BotDeliveryClient.js';
import { sendBotDeliveryText } from '../../../src/services/BotDeliveryText.js';
import type { DiscordMessageHandlerContext } from '../../../src/bots/discord/handlers/contexts/DiscordMessageHandlerContext.js';

const logger = {
  info() { },
  warn() { },
  debug() { },
  error() { }
};

const originalTelegramToken = config.telegramApiKey;

beforeEach(() => { config.telegramApiKey = 'fixture-token'; });
afterEach(() => { config.telegramApiKey = originalTelegramToken; });

test('Discord interaction delivers mixed Run output and legacy envelopes in order without mentions', async () => {
  const sent: { content?: string; embeds?: unknown[]; allowedMentions: unknown }[] = [];
  const interaction = Object.assign(Object.create(CommandInteraction.prototype), {
    async followUp(payload: typeof sent[number]) {
      sent.push(payload);
    },
  });
  const mediator = new DiscordMediator(logger);

  await mediator.sendMessageToClient([
    { type: 'text', text: 'Run result <@123>' },
    { type: 'image', url: 'https://example.com/image.png' },
    { type: 'reasoning', text: 'must not be delivered' },
    { type: 'reasoning', content: [{ type: 'text', text: 'hidden nested reasoning' }] },
  ], { interaction, userId: 'linked-user' });
  await mediator.sendMessageToClient(
    { type: 'array', content: [[{ type: 'text', text: { value: 'legacy nested' } }]] },
    { interaction, userId: 'linked-user' }
  );
  await mediator.sendMessageToClient(
    { type: 'text', message: 'legacy text' },
    { interaction, userId: 'linked-user' }
  );
  await mediator.sendMessageToClient(
    { type: 'image', message: { images: ['https://example.com/legacy.png'] } },
    { interaction, userId: 'linked-user' }
  );

  assert.deepEqual(
    sent.map(item => item.content ?? 'image'),
    ['Run result <@123>', 'image', 'legacy nested', 'legacy text', 'image']
  );
  assert.ok(sent.every(item => JSON.stringify(item.allowedMentions) === '{"parse":[]}'));
});

test('Discord long interaction output preserves all whitespace and surrogate pairs', async () => {
  const sent: string[] = [];
  const interaction = Object.assign(Object.create(CommandInteraction.prototype), {
    async followUp(payload: { content: string }) {
      sent.push(payload.content);
    },
  });
  const text = 'a'.repeat(1799) + '😀  \n' + 'b'.repeat(2000);

  await new DiscordMediator(logger).sendMessageToClient(
    [{ type: 'text', text }],
    { interaction, userId: 'linked-user' }
  );

  assert.equal(sent.join(''), text);
  assert.ok(sent.every(chunk => chunk.length <= 1800 && !/[\uD800-\uDBFF]$/.test(chunk)));
});

test('Telegram construction is offline and interactive Run replies split without losing text', async t => {
  const service = new TelegramServiceImpl(logger);
  const client = service.getBot();

  assert.equal(client.isPolling(), false);

  const sent: string[] = [];

  t.mock.method(client.api, 'sendMessage', async ({ text }: { text: string }) => {
    sent.push(text);
  });

  const text = 'a'.repeat(4095) + '😀' + '\n'.repeat(300);
  const mediator = new TelegramMediator(service, logger);

  await mediator.sendMessageToClient(
    [{ type: 'text', text }],
    { message: { chat: { id: 123 } }, userId: 'linked-user' } as never
  );

  assert.equal(sent.join(''), text);
  assert.ok(sent.every(chunk => chunk.length <= 4096 && !/[\uD800-\uDBFF]$/.test(chunk)));
});

for (const failSecond of [false, true]) {
  test(`Telegram interactive send failure propagates after partial delivery=${failSecond}`, async t => {
    const service = new TelegramServiceImpl(logger);
    let accepted = 0;

    t.mock.method(service.getBot().api, 'sendMessage', async () => {
      if (!failSecond || accepted === 1) throw { response: { statusCode: 429 } };

      accepted++;
    });

    await assert.rejects(service.sendMessageToClient('123', 'a'.repeat(5000)), error => {
      assert.ok(error instanceof BotDeliveryFailure);
      assert.equal(error.outcome, failSecond ? 'unknown' : 'not_sent');
      assert.equal(error.retryable, !failSecond);

      return true;
    });
    assert.equal(accepted, failSecond ? 1 : 0);
  });
}

for (const [failure, outcome, retryable] of [
  [{ response: { statusCode: 429 } }, 'not_sent', true],
  [{ response: { statusCode: 403 } }, 'not_sent', false],
  [{ code: 'ECONNRESET' }, 'unknown', false],
] as const) {
  test(`Telegram first-photo failure is classified as ${outcome}; retryable=${retryable}`, async t => {
    const service = new TelegramServiceImpl(logger);
    const sendPhoto = t.mock.method(service.getBot().api, 'sendPhoto', async () => {
      throw failure;
    });
    const mediator = new TelegramMediator(service, logger);

    await assert.rejects(mediator.sendMessageToClient(
      [{ type: 'image', url: 'https://gaia.example.test/image.png' }],
      { message: { chat: { id: 123 } }, userId: 'linked-user' } as never,
    ), error => {
      assert.ok(error instanceof BotDeliveryFailure);
      assert.equal(error.outcome, outcome);
      assert.equal(error.retryable, retryable);

      return true;
    });
    assert.equal(sendPhoto.mock.callCount(), 1);
  });
}

for (const [failure, outcome, retryable] of [
  [{ status: 429 }, 'not_sent', true],
  [{ status: 403 }, 'not_sent', false],
  [{ code: 'ECONNRESET' }, 'unknown', false],
] as const) {
  test(`Discord first-image failure is classified as ${outcome}; retryable=${retryable}`, async () => {
    let attempts = 0;
    const interaction = Object.assign(Object.create(CommandInteraction.prototype), {
      async followUp() {
        attempts++;
        throw failure;
      },
    });

    await assert.rejects(new DiscordMediator(logger).sendMessageToClient(
      [{ type: 'image', url: 'https://gaia.example.test/image.png' }],
      { interaction, userId: 'linked-user' },
    ), error => {
      assert.ok(error instanceof BotDeliveryFailure);
      assert.equal(error.outcome, outcome);
      assert.equal(error.retryable, retryable);

      return true;
    });
    assert.equal(attempts, 1);
  });
}

for (const scenario of ['embedded', 'append', 'unsupported', 'declared-large', 'actual-large'] as const) {
  test(`Discord text attachments: ${scenario}`, async t => {
    let requests = 0;
    const body = scenario === 'actual-large' ? 'x'.repeat(1024 * 1024 + 1)
      : scenario === 'unsupported' ? 'unsupported text' : '!chat\nsummarize this';
    const server = createServer((_req, res) => {
      requests++;
      res.end(body);
    });

    server.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const message = {
      content: scenario === 'append' ? '!chat explain' : '<@123>',
      attachments: new Collection([['file', {
        name: 'notes.TXT',
        size: scenario === 'declared-large' ? 1024 * 1024 + 1 : 1,
        url: `http://127.0.0.1:${address.port}/file`
      }]]),
      channel: {
        isSendable: () => true,
        async sendTyping() { }
      },
    };
    const context = {
      message,
      userId: 'linked-user',
      botSession: {}
    } as unknown as DiscordMessageHandlerContext;
    const dispatched: string[] = [];
    const errors: unknown[] = [];
    const handler = new DiscordTextFileHandler({
      hasCommand(prefix: string) {
        return prefix === '!chat';
      },
      async execute(prefix: string, received: unknown) {
        assert.equal(received, context);

        dispatched.push(prefix);
      },
    } as never, logger, {
      async sendMessageToClient(output, received) {
        errors.push(output);

        assert.equal(received.botSession, context.botSession);
      }
    });

    assert.equal(handler.canHandle(context), true);

    await handler.handle(context);

    if (scenario === 'embedded' || scenario === 'append') {
      assert.deepEqual(dispatched, ['!chat']);
      assert.equal(
        message.content,
        scenario === 'embedded' ? '!chat summarize this' : '!chat explain !chat\nsummarize this'
      );
      assert.deepEqual(errors, []);
    } else {
      assert.deepEqual(dispatched, []);
      assert.deepEqual(errors, ['GAIA could not process that text attachment.']);
    }

    assert.equal(requests, scenario === 'declared-large' ? 0 : 1);
  });
}

test('Discord text download deadline cancels a continuously streaming response', { timeout: 2000 }, async t => {
  const deadline = new AbortController();

  // Fire the deadline after the response is active; leave Axios's idle timeout intact.
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);

  let chunks = 0;
  const server = createServer((_req, res) => {
    res.write('!chat ');

    const timer = setInterval(() => {
      chunks++;
      res.write('x');

      if (chunks === 3) deadline.abort();
    }, 2);

    res.on('close', () => clearInterval(timer));
  });

  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const errors: unknown[] = [];
  const handler = new DiscordTextFileHandler({
    hasCommand() {
      return true;
    },
    async execute() {
      assert.fail('incomplete download must not dispatch');
    },
  } as never, logger, {
    async sendMessageToClient(output) {
      errors.push(output);
    }
  });

  await handler.handle({
    message: {
      content: '!chat',
      attachments: new Collection([['file', {
        name: 'slow.txt',
        size: 1,
        url: `http://127.0.0.1:${address.port}/slow`
      }]])
    },
    userId: 'linked-user',
  } as never);

  assert.ok(chunks > 1, 'response was active when the deadline fired');
  assert.deepEqual(errors, ['GAIA could not process that text attachment.']);
});

for (const kind of ['text', 'audio'] as const) {
  test(`Discord ${kind} attachments preserve partial response delivery failures`, async t => {
    const server = createServer((_req, response) => response.end('attachment text'));

    server.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const notices: unknown[] = [];
    let chunks = 0;
    const mediator = {
      async sendMessageToClient(output: unknown) {
        notices.push(output);
      },
    };
    const dispatcher = {
      hasCommand: () => true,
      async execute() {
        await sendBotDeliveryText('abcdef', 2, async () => {
          chunks++;

          if (chunks === 2) throw { status: 403 };
        });
      },
    };
    const handler = kind === 'text'
      ? new DiscordTextFileHandler(dispatcher as never, logger, mediator)
      : new DiscordAudioFileHandler(dispatcher as never, logger, mediator, {
        async transcribe() { return 'Fixture transcript'; },
      } as never);
    const context = {
      userId: 'linked-user',
      botSession: {
        userId: 'linked-user',
        provider: 'discord',
        providerUserId: 'external-user',
        accessToken: 'delegated-fixture-token',
        expiresAt: Date.now() + 3600_000,
      },
      message: {
        content: '!chat explain',
        attachments: new Collection([['file', {
          name: kind === 'text' ? 'notes.txt' : 'sample.wav',
          size: 1,
          url: `http://127.0.0.1:${address.port}/file`,
        }]]),
        channel: { isSendable: () => true, async sendTyping() { } },
      },
    } as unknown as DiscordMessageHandlerContext;

    await assert.rejects(handler.handle(context), error => {
      assert.ok(error instanceof BotDeliveryFailure);
      assert.equal(error.code, 'platform_partial_delivery');
      assert.equal(error.outcome, 'unknown');
      return true;
    });

    assert.equal(chunks, 2);
    assert.deepEqual(notices, []);
  });
}
