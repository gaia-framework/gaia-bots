import assert from "node:assert/strict";
import { createServer } from "node:http";
import { afterEach, test } from "node:test";
import { AddressInfo } from "node:net";
import { once } from 'node:events';
import { TelegramPollingClient } from '../../../src/bots/telegram/services/TelegramPollingClient.js';
import { WebSocket, WebSocketServer } from "ws";
import { config } from "../../../src/config/config.js";
import { sendBotDeliveryText } from '../../../src/services/BotDeliveryText.js';
import {
  BotDeliveryClient,
  BotDeliveryFailure,
} from "../../../src/services/BotDeliveryClient.js";

const clients: BotDeliveryClient[] = [];
const originalUrl = config.gaiaFrameworkApiBaseUrl;
const originalKey = config.gaiaFrameworkApiKey;

afterEach(() => {
  for (const client of clients.splice(0)) client.disconnectAll();
  config.gaiaFrameworkApiBaseUrl = originalUrl;
  config.gaiaFrameworkApiKey = originalKey;
});

test("authenticates in the header, acknowledges delivery, and deduplicates an attempt", async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = "scoped-test-key";
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  let sends = 0;
  client.connect("discord_bot", async payload => {
    sends += 1;
    assert.equal(payload.text, "scheduled hello");
  });

  const socket = await harness.connection;
  assert.equal(harness.authorization(), "Bearer scoped-test-key");
  assert.equal(harness.path(), "/bot?platform=discord_bot");
  const invocation = (id: string) => JSON.stringify({
    id,
    action: "scheduled_delivery.deliver",
    payload: {
      version: 1,
      deliveryId: "delivery-1",
      conversationId: "conversation-1",
      sourceConversationId: "channel-1",
      text: "scheduled hello",
    },
  });
  socket.send(invocation("invocation-1"));
  const first = await nextJson(socket);
  socket.send(invocation("invocation-2"));
  const second = await nextJson(socket);

  assert.deepEqual(first, { id: "invocation-1", ok: true, result: { outcome: "delivered" } });
  assert.deepEqual(second, { id: "invocation-2", ok: true, result: { outcome: "delivered" } });
  assert.equal(sends, 1);
  await harness.close();
});

test("returns a bounded retryable not-sent failure", async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = "scoped-test-key";
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  client.connect("slack_bot", async () => {
    throw new BotDeliveryFailure("platform_rate_limited", true, "not_sent");
  });

  const socket = await harness.connection;
  socket.send(JSON.stringify({
    id: "attempt-2",
    action: "scheduled_delivery.deliver",
    payload: {
      version: 1,
      deliveryId: "delivery-2",
      conversationId: "conversation-1",
      sourceConversationId: "channel-1:thread:123.456",
      text: "scheduled hello",
    },
  }));

  assert.deepEqual(await nextJson(socket), {
    id: "attempt-2",
    ok: false,
    error: { code: "platform_rate_limited", retryable: true, outcome: "not_sent" },
  });
  await harness.close();
});

test("retries a delivery ID after an explicit retryable not-sent failure", async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = "scoped-test-key";
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  let attempts = 0;
  client.connect("telegram_bot", async () => {
    attempts += 1;
    if (attempts === 1) {
      throw new BotDeliveryFailure("platform_rate_limited", true, "not_sent");
    }
  });

  const socket = await harness.connection;
  const invocation = (id: string) => JSON.stringify({
    id,
    action: "scheduled_delivery.deliver",
    payload: {
      version: 1,
      deliveryId: "delivery-retryable",
      conversationId: "conversation-1",
      sourceConversationId: "123456",
      text: "scheduled hello",
    },
  });
  socket.send(invocation("invocation-retryable-1"));
  assert.deepEqual(await nextJson(socket), {
    id: "invocation-retryable-1",
    ok: false,
    error: { code: "platform_rate_limited", retryable: true, outcome: "not_sent" },
  });

  socket.send(invocation("invocation-retryable-2"));
  assert.deepEqual(await nextJson(socket), {
    id: "invocation-retryable-2",
    ok: true,
    result: { outcome: "delivered" },
  });
  assert.equal(attempts, 2);
  await harness.close();
});

test("does not reconnect after a policy authorization close", async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = "revoked-scoped-key";
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  client.connect("discord_bot", async () => undefined);

  const socket = await harness.connection;
  socket.close(1008, "policy_violation");
  await new Promise(resolve => setTimeout(resolve, 2_500));

  assert.equal(harness.connectionCount(), 1);
  await harness.close();
});

async function createHarness() {
  const server = createServer();
  const webSocketServer = new WebSocketServer({ server });
  let authorizationHeader: string | undefined;
  let requestPath: string | undefined;
  let connections = 0;
  const connection = new Promise<WebSocket>(resolve => {
    webSocketServer.on("connection", (socket, request) => {
      connections += 1;
      if (connections !== 1) return;
      authorizationHeader = request.headers.authorization;
      requestPath = request.url;
      resolve(socket);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    connection,
    authorization: () => authorizationHeader,
    path: () => requestPath,
    connectionCount: () => connections,
    close: async () => {
      for (const client of webSocketServer.clients) client.close();
      await new Promise<void>(resolve => webSocketServer.close(() => resolve()));
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function nextJson(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("response timeout")), 2_000);
    socket.once("message", data => {
      clearTimeout(timeout);
      resolve(JSON.parse(data.toString()));
    });
  });
}

function silentLogger() {
  return {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  };
}

test('partial chunk delivery is acknowledged as unknown and stays deduplicated across invocation IDs', async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = 'scoped-test-key';
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  let sends = 0;
  client.connect('discord_bot', payload => sendBotDeliveryText(payload.text, 2000, async () => {
    if (++sends === 2) throw { status: 429 };
  }));
  try {
    const socket = await harness.connection;
    for (const id of ['partial-invocation-1', 'partial-invocation-2']) {
      socket.send(JSON.stringify({
        id, action: 'scheduled_delivery.deliver',
        payload: { version: 1, deliveryId: 'same-durable-attempt', conversationId: 'conversation', sourceConversationId: 'channel', text: 'x'.repeat(4001) },
      }));
      assert.deepEqual(await nextJson(socket), {
        id, ok: false,
        error: { code: 'platform_partial_delivery', retryable: false, outcome: 'unknown' },
      });
    }
    assert.equal(sends, 2);
  } finally { await harness.close(); }
});

test('disconnect during the WebSocket handshake consumes the asynchronous abort error', async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = 'scoped-test-key';
  const warnings: string[] = [];
  const client = new BotDeliveryClient({ ...silentLogger(), warn: message => { warnings.push(message); } });
  clients.push(client);
  try {
    client.connect('discord_bot', async () => { throw new Error('Stopped client must not deliver'); });
    client.disconnect('discord_bot');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(harness.connectionCount(), 0);
    assert.deepEqual(warnings, ['[BotDelivery] Receiver connection error']);
  } finally { await harness.close(); }
});

for (const escaped of [false, true]) {
  test(`accepts maximum non-ASCII delivery fields with JSON escaping=${escaped}`, async () => {
    const harness = await createHarness();
    config.gaiaFrameworkApiBaseUrl = harness.url;
    config.gaiaFrameworkApiKey = 'scoped-test-key';
    const client = new BotDeliveryClient(silentLogger());
    clients.push(client);
    const text = '中'.repeat(8000);
    const id = '中'.repeat(160);
    const chunks: string[] = [];
    client.connect('discord_bot', payload => sendBotDeliveryText(payload.text, 2000, async chunk => { chunks.push(chunk); }));
    try {
      const socket = await harness.connection;
      const invocation = JSON.stringify({
        id, action: 'scheduled_delivery.deliver',
        payload: { version: 1, deliveryId: id, conversationId: id, sourceConversationId: '中'.repeat(512), text },
      });
      const frame = escaped ? invocation.replace(/中/g, '\\u4e2d') : invocation;
      assert.ok(Buffer.byteLength(frame) > 16_384);
      socket.send(frame);
      assert.deepEqual(await nextJson(socket), { id, ok: true, result: { outcome: 'delivered' } });
      assert.equal(chunks.join(''), text);
      assert.deepEqual(chunks.map(chunk => chunk.length), [2000, 2000, 2000, 2000]);
    } finally { client.disconnectAll(); await harness.close(); }
  });
}

test('larger transport frames retain text and target field length validation', async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = 'scoped-test-key';
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  const delivered: string[] = [];
  client.connect('discord_bot', async payload => { delivered.push(payload.text); });
  try {
    const socket = await harness.connection;
    for (const [id, text, target] of [
      ['too-much-text', '中'.repeat(8001), 'channel'],
      ['too-long-target', 'valid', '中'.repeat(513)],
      ['valid', 'valid', 'channel'],
    ]) {
      socket.send(JSON.stringify({
        id, action: 'scheduled_delivery.deliver',
        payload: { version: 1, deliveryId: id, conversationId: 'conversation', sourceConversationId: target, text },
      }));
    }
    assert.deepEqual(await nextJson(socket), { id: 'valid', ok: true, result: { outcome: 'delivered' } });
    assert.deepEqual(delivered, ['valid']);
  } finally { client.disconnectAll(); await harness.close(); }
});

test('transport still rejects frames larger than 64 KiB without invoking a platform', async () => {
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = 'scoped-test-key';
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  let calls = 0;
  client.connect('discord_bot', async () => { calls++; });
  try {
    const socket = await harness.connection;
    const closed = once(socket, 'close');
    socket.send('x'.repeat(65_537));
    const [code] = await closed;
    assert.equal(code, 1009);
    assert.equal(calls, 0);
  } finally { client.disconnectAll(); await harness.close(); }
});

test('real Telegram 429 responses are retryable before any send and stay unknown after a partial send', async () => {
  let requests = 0;
  let acceptedChunks = 0;
  let rejectNext = true;
  const api = createServer((request, response) => {
    request.resume();
    requests++;
    response.setHeader('Content-Type', 'application/json');
    if (rejectNext) {
      rejectNext = false;
      response.writeHead(429);
      response.end(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } }));
    } else {
      acceptedChunks++;
      response.end(JSON.stringify({ ok: true, result: { message_id: requests } }));
    }
  });
  await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
  const telegram = new TelegramPollingClient('test-bot-token', silentLogger(), { apiRoot: `http://127.0.0.1:${(api.address() as AddressInfo).port}` });
  const harness = await createHarness();
  config.gaiaFrameworkApiBaseUrl = harness.url;
  config.gaiaFrameworkApiKey = 'scoped-test-key';
  const client = new BotDeliveryClient(silentLogger());
  clients.push(client);
  client.connect('telegram_bot', payload => sendBotDeliveryText(payload.text, 4096, async text => {
    await telegram.api.sendMessage({ chat_id: payload.sourceConversationId, text });
    // After the first successful chunk of the later delivery, simulate a real rate limit.
    if (acceptedChunks === 3) rejectNext = true;
  }));
  const invocation = (id: string, deliveryId: string) => JSON.stringify({
    id, action: 'scheduled_delivery.deliver',
    payload: { version: 1, deliveryId, conversationId: 'conversation', sourceConversationId: '123456', text: 'x'.repeat(8000) },
  });
  try {
    const socket = await harness.connection;
    socket.send(invocation('try-1', 'retry-before-send'));
    assert.deepEqual(await nextJson(socket), {
      id: 'try-1', ok: false, error: { code: 'platform_rate_limited', retryable: true, outcome: 'not_sent' },
    });
    socket.send(invocation('try-2', 'retry-before-send'));
    assert.deepEqual(await nextJson(socket), { id: 'try-2', ok: true, result: { outcome: 'delivered' } });
    assert.equal(requests, 3);
    assert.equal(acceptedChunks, 2);
    for (const id of ['partial-1', 'partial-2']) {
      socket.send(invocation(id, 'partial-no-retry'));
      assert.deepEqual(await nextJson(socket), {
        id, ok: false, error: { code: 'platform_partial_delivery', retryable: false, outcome: 'unknown' },
      });
    }
    assert.equal(requests, 5);
    assert.equal(acceptedChunks, 3);
  } finally {
    client.disconnectAll();
    await harness.close();
    await new Promise<void>(resolve => api.close(() => resolve()));
  }
});
