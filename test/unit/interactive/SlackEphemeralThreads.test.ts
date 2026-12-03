import assert from 'node:assert/strict';
import test from 'node:test';
import { SlackEphemeralThreads } from '../../../src/bots/slack/interactions/SlackEphemeralThreads.js';

test('ephemeral thread routing is bound to the delivered action and channel', () => {
  let now = 0;
  const threads = new SlackEphemeralThreads(() => now, 100);

  threads.remember('channel-one', '123.45', [{ label: 'Approve', actionId: 'gaia:one' }]);

  assert.equal(threads.resolve('channel-one', 'gaia:one'), '123.45');
  assert.equal(threads.resolve('channel-two', 'gaia:one'), undefined);
  assert.equal(threads.resolve('channel-one', 'gaia:unknown'), undefined);

  now = 100;

  assert.equal(threads.resolve('channel-one', 'gaia:one'), undefined);
});

test('ephemeral thread routing evicts old entries when its capacity is reached', () => {
  const threads = new SlackEphemeralThreads(() => 0, 100, 2);

  for (let index = 0; index < 3; index++) {
    threads.remember('channel', '123.45', [{ label: 'Status', actionId: `gaia:${index}` }]);
  }

  assert.equal(threads.resolve('channel', 'gaia:0'), undefined);
  assert.equal(threads.resolve('channel', 'gaia:1'), '123.45');
  assert.equal(threads.resolve('channel', 'gaia:2'), '123.45');
});
