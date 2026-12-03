import { Container } from 'inversify';
import { DiscordBot } from '../bots/discord/DiscordBot.js';
import { TelegramBot } from '../bots/telegram/TelegramBot.js';
import TYPES from './types.js';
import { config } from '../config/config.js';
import {
  DiscordChatInteractionCommand,
  DiscordImageInteractionCommand,
  DiscordInteractionCommand,
} from '../bots/discord/commands/interactions/index.js';
import {
  DiscordChatCommand,
  DiscordImageCommand,
  DiscordMessageCommand,
  DiscordUnlinkCommand,
} from '../bots/discord/commands/messages/index.js';
import { DiscordCommandInteractionHandler } from '../bots/discord/handlers/interactions/DiscordCommandInteractionHandler.js';
import { DiscordInteractionHandler } from '../bots/discord/handlers/interactions/DiscordInteractionHandler.js';
import { DiscordAudioFileHandler } from '../bots/discord/handlers/messages/DiscordAudioFileHandler.js';
import { DiscordMessageHandler } from '../bots/discord/handlers/messages/DiscordMessageHandler.js';
import { DiscordTextCommandHandler } from '../bots/discord/handlers/messages/DiscordTextCommandHandler.js';
import { DiscordTextFileHandler } from '../bots/discord/handlers/messages/DiscordTextFileHandler.js';
import { DiscordCommandDispatcher } from '../bots/discord/dispatchers/DiscordCommandDispatcher.js';
import { DiscordInteractionCommandDispatcher } from '../bots/discord/dispatchers/DiscordInteractionCommandDispatcher.js';
import { DiscordMediator } from '../bots/discord/mediators/DiscordMediator.js';
import { TelegramChatCommand } from '../bots/telegram/commands/TelegramChatCommand.js';
import { TelegramImageCommand } from '../bots/telegram/commands/TelegramImageCommand.js';
import { TelegramLinkCommand } from '../bots/telegram/commands/TelegramLinkCommand.js';
import { TelegramMessageHandler } from '../bots/telegram/handlers/TelegramMessageHandler.js';
import { TelegramTextCommandHandler } from '../bots/telegram/handlers/TelegramTextCommandHandler.js';
import { TelegramCommandDispatcher } from '../bots/telegram/dispatchers/TelegramCommandDispatcher.js';
import { TelegramMediator } from '../bots/telegram/mediators/TelegramMediator.js';
import { TelegramServiceImpl } from '../bots/telegram/services/TelegramServiceImpl.js';
import { MediatorFactory } from '../factories/MediatorFactory.js';
import { BotDeliveryClient } from '../services/BotDeliveryClient.js';
import { ConfiguredBot } from '../bots/ConfiguredBot.js';
import { BotInitializer } from '../bots/BotInitializer.js';
import { WinstonLoggerService } from '../services/WinstonLoggerService.js';
import { LoggerService } from '../services/interfaces/LoggerService.js';
import { ConversationService } from '../services/ConversationService.js';
import { UserService } from '../services/UserService.js';
import { ImageService } from '../services/ImageService.js';
import { AudioTranscriptionService } from '../services/AudioTranscriptionService.js';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { ModelService } from '../services/ModelService.js';
import { AuthService } from '../services/AuthService.js';
import { Bot } from '../types/index.js';
import { Mediator } from '../common/mediator/index.js';
import { SlackBot } from '../bots/slack/SlackBot.js';
import { SlackChatCommand } from '../bots/slack/commands/SlackChatCommand.js';
import { SlackLinkCommand } from '../bots/slack/commands/SlackLinkCommand.js';
import { SlackCommandDispatcher } from '../bots/slack/dispatchers/SlackCommandDispatcher.js';
import { SlackMessageHandler } from '../bots/slack/handlers/SlackMessageHandler.js';
import { SlackTextCommandHandler } from '../bots/slack/handlers/SlackTextCommandHandler.js';
import { DiscordVoiceManagerService } from '../bots/discord/services/DiscordVoiceManagerService.js';
import { DiscordJoinCommand } from '../bots/discord/commands/messages/DiscordJoinCommand.js';
import { DiscordLeaveCommand } from '../bots/discord/commands/messages/DiscordLeaveCommand.js';
import { TelegramCommand } from '../bots/telegram/commands/base/TelegramCommand.js';
import { SlackMessageCommand } from '../bots/slack/commands/SlackMessageCommand.js';
import { RunChatService } from '../services/RunChatService.js';
import { DiscordLinkCommand } from '../bots/discord/commands/messages/DiscordLinkCommand.js';
import { ExternalIdentityLinkService } from '../services/ExternalIdentityLinkService.js';
import { BotInteractionService } from '../services/BotInteractionService.js';

const container = new Container();

container.bind<LoggerService>(TYPES.LoggerService).to(WinstonLoggerService).inSingletonScope();

container.bind<GaiaFrameworkClient>(TYPES.GaiaFrameworkClient).toDynamicValue(() => {
  const endpoint = `${config.gaiaFrameworkApiBaseUrl}${config.gaiaFrameworkApiBasePath}`;

  return new GaiaFrameworkClient({
    endpoint: endpoint,
    auth: {
      credential: {
        apiKey: config.gaiaFrameworkApiKey,
      },
    },
  });
});

container.bind<AuthService>(TYPES.AuthService).to(AuthService).inSingletonScope();
container
  .bind<ConversationService>(TYPES.ConversationService)
  .to(ConversationService)
  .inSingletonScope();
container.bind<UserService>(TYPES.UserService).to(UserService).inSingletonScope();
container.bind<ImageService>(TYPES.ImageService).to(ImageService).inSingletonScope();
container
  .bind<AudioTranscriptionService>(TYPES.AudioTranscriptionService)
  .to(AudioTranscriptionService)
  .inSingletonScope();
container.bind<ModelService>(TYPES.ModelService).to(ModelService).inSingletonScope();
container.bind<BotDeliveryClient>(TYPES.BotDeliveryClient).to(BotDeliveryClient).inSingletonScope();
container.bind<RunChatService>(TYPES.RunChatService).to(RunChatService).inSingletonScope();
container
  .bind<ExternalIdentityLinkService>(TYPES.ExternalIdentityLinkService)
  .to(ExternalIdentityLinkService)
  .inSingletonScope();
container
  .bind<BotInteractionService>(TYPES.BotInteractionService)
  .to(BotInteractionService)
  .inSingletonScope();

if (config.telegramBotEnabled) {
  container
    .bind<TelegramServiceImpl>(TYPES.TelegramService)
    .to(TelegramServiceImpl)
    .inSingletonScope();

  container.bind<TelegramCommand>(TYPES.TelegramCommand).to(TelegramChatCommand).inSingletonScope();
  container
    .bind<TelegramCommand>(TYPES.TelegramCommand)
    .to(TelegramImageCommand)
    .inSingletonScope();
  container.bind<TelegramCommand>(TYPES.TelegramCommand).to(TelegramLinkCommand).inSingletonScope();

  container
    .bind<TelegramMessageHandler>(TYPES.TelegramMessageHandler)
    .to(TelegramMessageHandler)
    .inSingletonScope();
  container
    .bind<TelegramTextCommandHandler>(TYPES.TelegramTextCommandHandler)
    .to(TelegramTextCommandHandler)
    .inSingletonScope();
  container
    .bind<TelegramCommandDispatcher>(TYPES.TelegramCommandDispatcher)
    .to(TelegramCommandDispatcher)
    .inSingletonScope();

  container.bind<Mediator>(TYPES.Mediator).to(TelegramMediator).whenNamed('telegram');

  container
    .bind<Bot>(TYPES.Bot)
    .toDynamicValue(
      (context) =>
        new ConfiguredBot('telegram', true, () => context.get(TelegramBot, { autobind: true })),
    )
    .inSingletonScope();
}

if (config.discordBotEnabled) {
  container
    .bind<DiscordInteractionCommand>(TYPES.DiscordInteractionCommand)
    .to(DiscordChatInteractionCommand)
    .inSingletonScope();
  container
    .bind<DiscordInteractionCommand>(TYPES.DiscordInteractionCommand)
    .to(DiscordImageInteractionCommand)
    .inSingletonScope();

  container
    .bind<DiscordMessageCommand>(TYPES.DiscordMessageCommand)
    .to(DiscordJoinCommand)
    .inSingletonScope();
  container
    .bind<DiscordMessageCommand>(TYPES.DiscordMessageCommand)
    .to(DiscordLeaveCommand)
    .inSingletonScope();
  container
    .bind<DiscordMessageCommand>(TYPES.DiscordMessageCommand)
    .to(DiscordChatCommand)
    .inSingletonScope();
  container
    .bind<DiscordMessageCommand>(TYPES.DiscordMessageCommand)
    .to(DiscordImageCommand)
    .inSingletonScope();
  container
    .bind<DiscordMessageCommand>(TYPES.DiscordMessageCommand)
    .to(DiscordLinkCommand)
    .inSingletonScope();
  container
    .bind<DiscordMessageCommand>(TYPES.DiscordMessageCommand)
    .to(DiscordUnlinkCommand)
    .inSingletonScope();

  container
    .bind<DiscordCommandDispatcher>(TYPES.DiscordCommandDispatcher)
    .to(DiscordCommandDispatcher)
    .inSingletonScope();
  container
    .bind<DiscordInteractionCommandDispatcher>(TYPES.DiscordInteractionCommandDispatcher)
    .to(DiscordInteractionCommandDispatcher)
    .inSingletonScope();

  container
    .bind<DiscordMessageHandler>(TYPES.DiscordMessageHandler)
    .to(DiscordMessageHandler)
    .inSingletonScope();
  container
    .bind<DiscordTextCommandHandler>(TYPES.DiscordTextCommandHandler)
    .to(DiscordTextCommandHandler)
    .inSingletonScope();
  container
    .bind<DiscordAudioFileHandler>(TYPES.DiscordAudioFileHandler)
    .to(DiscordAudioFileHandler)
    .inSingletonScope();
  container
    .bind<DiscordTextFileHandler>(TYPES.DiscordTextFileHandler)
    .to(DiscordTextFileHandler)
    .inSingletonScope();
  container
    .bind<DiscordInteractionHandler>(TYPES.DiscordInteractionHandler)
    .to(DiscordInteractionHandler)
    .inSingletonScope();
  container
    .bind<DiscordCommandInteractionHandler>(TYPES.DiscordCommandInteractionHandler)
    .to(DiscordCommandInteractionHandler)
    .inSingletonScope();

  container.bind<Mediator>(TYPES.Mediator).to(DiscordMediator).whenNamed('discord');

  container
    .bind<DiscordVoiceManagerService>(TYPES.DiscordVoiceManagerService)
    .to(DiscordVoiceManagerService)
    .inSingletonScope();
  container
    .bind<Bot>(TYPES.Bot)
    .toDynamicValue(
      (context) =>
        new ConfiguredBot('discord', true, () => context.get(DiscordBot, { autobind: true })),
    )
    .inSingletonScope();
}

if (config.slackBotEnabled) {
  container.bind<SlackMessageCommand>(TYPES.SlackMessageCommand).to(SlackChatCommand);
  container.bind<SlackMessageCommand>(TYPES.SlackMessageCommand).to(SlackLinkCommand);
  container
    .bind<SlackTextCommandHandler>(TYPES.SlackTextCommandHandler)
    .to(SlackTextCommandHandler);
  container.bind<SlackCommandDispatcher>(TYPES.SlackCommandDispatcher).to(SlackCommandDispatcher);
  container.bind<SlackMessageHandler>(TYPES.SlackMessageHandler).to(SlackMessageHandler);

  container
    .bind<Bot>(TYPES.Bot)
    .toDynamicValue(
      (context) =>
        new ConfiguredBot('slack', true, () => context.get(SlackBot, { autobind: true })),
    )
    .inSingletonScope();
}

container.bind<MediatorFactory>(TYPES.MediatorFactory).to(MediatorFactory).inSingletonScope();

container.bind<BotInitializer>(TYPES.BotInitializer).to(BotInitializer).inSingletonScope();

export { container };
