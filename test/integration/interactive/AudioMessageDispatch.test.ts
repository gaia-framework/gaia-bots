import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { AuthService, type BotUserSession } from '../../../src/services/AuthService.js';
import { AudioTranscriptionService } from '../../../src/services/AudioTranscriptionService.js';
import { TelegramChatCommand } from '../../../src/bots/telegram/commands/TelegramChatCommand.js';
import { SlackChatCommand } from '../../../src/bots/slack/commands/SlackChatCommand.js';
import { SlackTextCommandHandler } from '../../../src/bots/slack/handlers/SlackTextCommandHandler.js';
import { SlackCommandDispatcher } from '../../../src/bots/slack/dispatchers/SlackCommandDispatcher.js';
import { TelegramTextCommandHandler } from '../../../src/bots/telegram/handlers/TelegramTextCommandHandler.js';
import { TelegramCommandDispatcher } from '../../../src/bots/telegram/dispatchers/TelegramCommandDispatcher.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import type { TelegramServiceImpl } from '../../../src/bots/telegram/services/TelegramServiceImpl.js';
import type { RunChatService } from '../../../src/services/RunChatService.js';
import type { BotInteractionContext } from '../../../src/common/interactive/BotResponder.js';
import { config } from '../../../src/config/config.js';
import { captureResponder } from './fixtures/InteractiveBotFixture.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const session: BotUserSession = {
  provider: 'telegram',
  providerUserId: '123',
  userId: 'canonical-user',
  accessToken: 'delegated-fixture',
  expiresAt: Date.now() + 60_000,
};

for (const { provider, voice } of [
  { provider: 'telegram', voice: true },
  { provider: 'telegram', voice: false },
  { provider: 'slack', voice: false },
] as const) {
  test(`${provider} attachment-only ${voice ? 'voice' : 'audio'} dispatch uploads bytes with delegated auth and sends only the transcript to chat`, async (t) => {
    const prompts: string[] = [];
    const notices: string[] = [];
    const downloads: string[] = [];
    const uploads: File[] = [];
    const originalFetch = global.fetch;
    const previousToken = config.slackBotToken;

    t.after(() => {
      global.fetch = originalFetch;
      config.slackBotToken = previousToken;
    });

    config.slackBotToken = 'slack-download-fixture';
    global.fetch = async (input, init) => {
      const url = String(input);

      if (!url.startsWith('https://backend.invalid/')) {
        downloads.push(url);
        assert.ok(init?.signal instanceof AbortSignal);
        assert.equal(
          new Headers(init?.headers).get('authorization'),
          provider === 'slack' ? 'Bearer slack-download-fixture' : null,
        );

        return new Response('fixture audio bytes');
      }

      assert.equal(url, 'https://backend.invalid/api/v1/audio/speech/stt/recognize');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer delegated-fixture');

      const file = (init?.body as FormData).get('file') as File;

      uploads.push(file);
      assert.equal(await file.text(), 'fixture audio bytes');

      return Response.json({ text: 'Transcribed voice input' });
    };

    const transcription = new AudioTranscriptionService(
      new AuthService(logger),
      new GaiaFrameworkClient({ endpoint: 'https://backend.invalid/api/v1' }),
    );
    const interactive: BotInteractionContext = {
      session,
      reference: { source: provider, sourceConversationId: 'scope' },
      responder: captureResponder(true).responder,
      async chat(prompt) {
        prompts.push(prompt);
      },
    };
    const unavailableLegacyChat = {} as RunChatService;

    if (provider === 'telegram') {
      const service = {
        getBot: () => ({
          getFileLink: async () => 'https://api.telegram.org/file/botfixture-secret/voice.ogg',
        }),
      } as unknown as TelegramServiceImpl;
      const command = new TelegramChatCommand(
        service,
        logger,
        unavailableLegacyChat,
        transcription,
      );
      const mediator = {
        sendMessageToClient: async (value: unknown) => {
          if (value) notices.push(String(value));
        },
      };
      const mediators = new MediatorFactory(undefined, mediator);
      const dispatcher = new TelegramCommandDispatcher([command], mediators, logger);
      const handler = new TelegramTextCommandHandler(dispatcher, mediators, logger);
      const context = {
        message: {
          message_id: 1,
          date: 1,
          chat: { id: 123, type: 'private' as const },
          ...(voice
            ? { voice: { file_id: 'file-id', file_unique_id: 'unique', duration: 1 } }
            : {
                audio: {
                  file_id: 'file-id',
                  file_unique_id: 'unique',
                  duration: 1,
                  file_name: 'clip.MP3',
                },
              }),
        },
        userId: session.userId,
        botSession: session,
        interactive,
      };

      assert.equal(handler.canHandle(context), true);
      await handler.handle(context);
      assert.equal(uploads[0].name, voice ? 'voice.ogg' : 'clip.MP3');
      assert.equal(uploads[0].type, voice ? 'audio/ogg' : 'audio/mpeg');
    } else {
      const command = new SlackChatCommand(logger, unavailableLegacyChat, transcription);
      const handler = new SlackTextCommandHandler(new SlackCommandDispatcher([command]));
      const context = {
        message: {
          type: 'message',
          channel: 'D123',
          user: 'U123',
          files: [
            {
              mimetype: 'audio/webm',
              name: 'clip.webm',
              url_private_download: 'https://files.slack.com/files-pri/fixture/audio.webm',
            },
          ],
        },
        userId: session.userId,
        botSession: { ...session, provider: 'slack' },
        interactive,
        conversationScope: { channel: 'D123', reference: interactive.reference },
        say: async (value: unknown) => {
          notices.push(String(value));
          return { ok: true };
        },
      };

      assert.equal(handler.canHandle(context as never), true);
      await handler.handle(context as never);
      assert.equal(uploads[0].name, 'clip.webm');
      assert.equal(uploads[0].type, 'audio/webm');
    }

    assert.equal(downloads.length, 1);
    assert.equal(uploads.length, 1);
    assert.deepEqual(notices, []);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /Transcribed voice input/);
    assert.doesNotMatch(prompts[0], /https:|fixture-secret|slack-download-fixture/);
  });
}

test('Telegram rejects unknown filenames and explicitly unsupported MIME types before downloading audio', async () => {
  let downloads = 0;
  const service = {
    getBot: () => ({
      async getFileLink() {
        downloads++;

        throw new Error('Unsupported audio must not be downloaded');
      },
    }),
  } as unknown as TelegramServiceImpl;
  const command = new TelegramChatCommand(
    service,
    logger,
    {} as RunChatService,
    {} as AudioTranscriptionService,
  );

  for (const metadata of [
    { file_name: 'clip.flac' },
    { file_name: 'clip.mp3', mime_type: 'audio/flac' },
    { file_name: 'clip.mp3', mime_type: '' },
    {},
  ]) {
    const response = await command.execute({
      message: {
        message_id: 1,
        date: 1,
        chat: { id: 123, type: 'private' },
        audio: { file_id: 'file-id', file_unique_id: 'unique', duration: 1, ...metadata },
      },
      userId: session.userId,
      botSession: session,
    });

    assert.match(String(response), /audio attachment/);
  }

  assert.equal(downloads, 0);
});

test('Slack rejects unsupported audio and excess attachments before downloads or Run creation', async () => {
  const notices: string[] = [];
  const command = new SlackChatCommand(logger, {} as RunChatService);

  for (const files of [
    [{ mimetype: 'audio/flac', url_private_download: 'https://files.slack.com/file.flac' }],
    Array.from({ length: 5 }, () => ({
      mimetype: 'audio/mpeg',
      url_private_download: 'https://files.slack.com/file.mp3',
    })),
    [{ mimetype: 'audio/mpeg', url_private_download: 'https://attacker.invalid/file.mp3' }],
  ]) {
    await command.execute({
      message: { user: 'U123', files },
      botSession: session,
      conversationScope: { reference: { source: 'slack', sourceConversationId: 'D123' } },
      say: async (value: unknown) => {
        notices.push(String(value));
        return { ok: true };
      },
    } as never);
  }

  assert.match(notices[0], /audio attachment/);
  assert.match(notices[1], /at most four/);
  assert.match(notices[2], /Slack-hosted/);
});

for (const interactiveEnabled of [false, true]) {
  test(`Slack ignores unsupported attachment-only messages; interactive=${interactiveEnabled}`, async () => {
    const prompts: string[] = [];
    const notices: string[] = [];
    const legacyChat = {
      async sendMessageWithRun(_session: BotUserSession, _reference: unknown, prompt: string) {
        prompts.push(prompt);

        return [{ type: 'text', text: 'Fixture reply' }];
      },
    } as RunChatService;
    const command = new SlackChatCommand(logger, legacyChat);
    const handler = new SlackTextCommandHandler(new SlackCommandDispatcher([command]));
    const botSession = { ...session, provider: 'slack' as const };
    const interactive: BotInteractionContext = {
      session: botSession,
      reference: { source: 'slack', sourceConversationId: 'D123' },
      responder: captureResponder(true).responder,
      async chat(prompt) {
        prompts.push(prompt);
      },
    };

    for (const text of [undefined, '   ', 'Explain this upload']) {
      const context = {
        message: {
          type: 'message',
          channel: 'D123',
          user: 'U123',
          text,
          files: [{ mimetype: 'application/pdf', name: 'fixture.pdf' }],
        },
        userId: botSession.userId,
        botSession,
        interactive: interactiveEnabled ? interactive : undefined,
        conversationScope: { channel: 'D123', reference: interactive.reference },
        say: async (value: unknown) => {
          notices.push(String(value));

          return { ok: true };
        },
      };

      assert.equal(handler.canHandle(context as never), true);
      await handler.handle(context as never);
    }

    assert.deepEqual(prompts, ['Explain this upload']);
    assert.deepEqual(notices, interactiveEnabled ? [] : ['Fixture reply']);
  });
}
