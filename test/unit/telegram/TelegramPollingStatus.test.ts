import assert from 'node:assert/strict';
import test from 'node:test';
import { NetworkError, ParseError, TelegramApiError, TimeoutError } from 'node-telegram-bot-api';
import { classifyTelegramPollingError, TelegramPollingStatus } from '../../../src/bots/telegram/services/TelegramPollingStatus.js';

function fixture() {
  let now = 0;
  const warnings: { message: string; metadata: unknown }[] = [];
  const recovered: unknown[] = [];
  const delays: number[] = [];
  const status = new TelegramPollingStatus({
    warn(message, metadata) { warnings.push({ message, metadata }); },
    info(_message, metadata) { recovered.push(metadata); },
    error() { }, debug() { },
  }, value => { delays.push(value); }, () => now);

  return { status, warnings, recovered, delays, advance(value: number) { now += value; } };
}

const conflict = { code: 'ETELEGRAM', response: { statusCode: 409, body: { error_code: 409 } } };

test('polling warnings summarize identical errors and report recovery once', () => {
  const f = fixture();

  f.status.failed(conflict);

  for (let i = 0; i < 9; i++) f.status.failed(conflict);

  assert.equal(f.warnings.length, 1);
  assert.equal(f.delays[0], 30_000);
  f.advance(60_000);
  f.status.failed(conflict);

  assert.equal(f.warnings.length, 2);
  assert.equal((f.warnings[1].metadata as { suppressedFailures: number }).suppressedFailures, 9);
  f.status.succeeded();
  f.status.succeeded();

  assert.equal(f.recovered.length, 1);
  assert.equal(f.delays.at(-1), 300);
  f.status.failed(conflict);

  assert.equal(f.warnings.length, 3);
});

test('rate limits honor retry_after even beyond the exponential backoff cap', () => {
  const f = fixture();

  f.status.failed({ code: 'ETELEGRAM', response: { statusCode: 429, body: { error_code: 429, parameters: { retry_after: 120 } } } });

  assert.deepEqual(f.delays, [120_000]);
});

test('transport failures back off and changed failures are logged immediately', () => {
  const f = fixture();

  for (let i = 0; i < 10; i++) f.status.failed({ code: 'EFATAL' });

  assert.deepEqual(f.delays.slice(0, 4), [1000, 2000, 4000, 8000]);
  assert.equal(f.delays.at(-1), 60_000);
  f.status.failed(conflict);

  assert.equal(f.warnings.length, 2);
});

test('polling classification logs bounded fields without request, response, or token details', () => {
  const f = fixture();
  const sensitive = 'private-bot-token';

  f.status.failed({ code: sensitive, message: sensitive, request: { uri: sensitive }, response: { body: { description: sensitive } } });

  assert.ok(!JSON.stringify(f.warnings).includes(sensitive));
  assert.equal(classifyTelegramPollingError(null).reason, 'telegram_request_failed');
  assert.equal(classifyTelegramPollingError({ code: 'EFATAL' }).reason, 'transport_failure');
  assert.equal(classifyTelegramPollingError({ code: 'EPARSE' }).reason, 'invalid_response');
  assert.equal(classifyTelegramPollingError({ response: { statusCode: 401 } }).reason, 'invalid_bot_token');
  assert.equal(classifyTelegramPollingError({ response: { statusCode: 403 } }).reason, 'forbidden');
  assert.equal(classifyTelegramPollingError({ response: { statusCode: 503 } }).reason, 'telegram_unavailable');
  assert.equal(classifyTelegramPollingError({ response: { body: { error_code: 429, parameters: { retry_after: -10 } } } }).retryAfterMs, 0);
});

test('polling classifies v2 structured API, network, timeout, and parse failures without private details', () => {
  const f = fixture();

  f.status.failed(new TelegramApiError(429, 'private token-bearing detail', { retry_after: 120 }));

  assert.deepEqual(f.delays, [120_000]);
  assert.doesNotMatch(JSON.stringify(f.warnings), /private token-bearing detail/);
  assert.equal(classifyTelegramPollingError(new TelegramApiError(409, 'conflict')).reason, 'polling_conflict');
  assert.equal(classifyTelegramPollingError(new TelegramApiError(401, 'unauthorized')).reason, 'invalid_bot_token');
  assert.equal(classifyTelegramPollingError(new NetworkError('private URL')).reason, 'transport_failure');
  assert.equal(classifyTelegramPollingError(new TimeoutError()).reason, 'transport_failure');
  assert.equal(classifyTelegramPollingError(new ParseError('invalid JSON')).reason, 'invalid_response');
});
