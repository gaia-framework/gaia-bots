import assert from 'node:assert/strict';
import test from 'node:test';
import { commandArguments, commandPrefix } from '../../../src/common/commands/CommandInput.js';

for (const [input, expected] of [
  ['hello world', 'hello world'],
  ['!chat hello world', 'hello world'],
  [' \t!CHAT\nhello\n  world ', 'hello\n  world'],
  ['!chatty hello', '!chatty hello'],
  ['!unknown hello', '!unknown hello'],
]) {
  test(`command arguments only remove an actual command token: ${JSON.stringify(input)}`, () => {
    assert.equal(commandArguments(input, '!chat'), expected);
  });
}

test('command dispatch uses the first whitespace-delimited token and defaults plain chat', () => {
  assert.equal(commandPrefix('hello world'), '!chat');
  assert.equal(commandPrefix(' !CHAT\thello'), '!chat');
  assert.equal(commandPrefix('!unknown\nhello'), '!unknown');
});
