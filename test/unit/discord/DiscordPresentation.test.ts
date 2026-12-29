import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { discordView } from '../../../src/bots/discord/interactions/DiscordResponder.js';
import { discordText, sendDiscordText } from '../../../src/bots/discord/messages/DiscordText.js';
import { botTextLinks } from '../../../src/common/mediator/BotTextLinks.js';
import { slackView } from '../../../src/bots/slack/interactions/SlackResponder.js';

const url = 'https://example.com/';
const mask = `[${url}](${url})`;

test('Discord presents the captured redundant URL citation without changing canonical text', () => {
  const canonical = 'The retrieved content from [https://example.com/](https://example.com/) does not include its page title, so I can’t verify the exact title.';
  const view = { text: canonical };

  assert.equal(discordView(view).content,
    'The retrieved content from <https://example.com/> does not include its page title, so I can’t verify the exact title.');
  assert.equal(view.text, canonical);
  assert.equal(slackView(view).text, canonical);
  assert.deepEqual(discordView(view).allowedMentions, { parse: [], repliedUser: false });
});

test('Discord preserves the exact destination, surrounding prose and named labels', () => {
  for (const destination of [url, 'HTTPS://EXAMPLE.COM/世界?q=a&v=(b)#part', 'https://example.com/a_b?q=one&v=two']) {
    for (const link of [`[${destination}](${destination})`, `[${destination}](<${destination}>)`]) {
      const text = `Before ${link}, after ${link}.`;
      const result = discordText(text);

      assert.equal(result, `Before <${destination}>, after <${destination}>.`);
      assert.deepEqual(botTextLinks(result).map(link => link.url), [destination, destination]);
      assert.equal(discordText(result), result);
    }
  }

  for (const text of [
    `[Example source](${url})`, `[${url}](https://example.org/)`,
    `[${url}](${url} "tooltip")`, `\\${mask}`, `!${mask}`,
    `<${url}>`, url, `[ ${url}](${url})`,
  ]) assert.equal(discordText(text), text);
});

test('Discord preserves inline, fenced and indented code literals byte-for-byte', () => {
  for (const literal of [
    '`' + mask + '`', '``one ` ' + mask + '``',
    '```text\n' + mask + '\n```', '  ````text\n```\n' + mask + '\n`````',
    '~~~text\r\n' + mask + '\r\n~~~',
    '    ' + mask, '\t' + mask, '  \t' + mask,
    '    first code line\n    ' + mask + '\n\n    continued ' + mask,
  ]) {
    assert.equal(discordText(`${mask}\n${literal}\n${mask}`), `<${url}>\n${literal}\n<${url}>`);
  }

  assert.equal(discordText('```text\n' + mask), '```text\n' + mask);
  assert.equal(discordText('~~~\n' + mask), '~~~\n' + mask);
  assert.equal(discordText('\\` ' + mask + ' \\`'), '\\` <' + url + '> \\`');
});

test('Discord resumes after indented code and preserves a final line without a newline', () => {
  const input = `    ${mask}\r\n${mask}\n\t${mask}`;

  assert.equal(discordText(input), `    ${mask}\r\n<${url}>\n\t${mask}`);
});

for (const limit of [1800, 2000]) {
  test(`Discord presentation preserves URLs, UTF-16 and code across ${limit}-unit chunks`, async () => {
    const destination = 'https://example.com/' + 'x'.repeat(limit - 40);
    const longMask = `[${destination}](${destination})`;
    const literal = '```text\n' + 'z'.repeat(limit + 10) + mask + '\n```';
    const canonical = '😀'.repeat(limit) + ' \n' + longMask + '\n' + literal + '\n' + mask;
    const expected = '😀'.repeat(limit) + ` \n<${destination}>\n` + literal + `\n<${url}>`;
    const chunks: string[] = [];

    await sendDiscordText(canonical, limit, async chunk => { chunks.push(chunk); });

    assert.equal(chunks.join(''), expected);
    assert.ok(chunks.every(chunk => chunk.length <= limit && !/[\uD800-\uDBFF]$/.test(chunk)));
    assert.ok(chunks.some(chunk => chunk.includes(`<${destination}>`)));
    assert.ok(chunks.join('').includes(literal));
  });
}
