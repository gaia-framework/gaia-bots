import { inject, injectable, named, optional } from "inversify";
import TYPES from "../di/types.js";
import { Mediator } from "../common/mediator/index.js";

@injectable()
export class MediatorFactory {
  constructor(
    @inject(TYPES.Mediator) @named("discord") @optional() private readonly discordMediator?: Mediator,
    @inject(TYPES.Mediator) @named("telegram") @optional() private readonly telegramMediator?: Mediator
  ) { }

  getMediator(clientType: 'discord' | 'telegram') {
    switch (clientType) {
      case 'discord':
        return this.getDiscordMediator();
      case 'telegram':
        return this.getTelegramMediator();
      default:
        throw new Error('Invalid client type');
    }
  }

  getDiscordMediator() {
    if (!this.discordMediator) {
      throw new Error('Discord bot is not enabled');
    }
    return this.discordMediator;
  }

  getTelegramMediator() {
    if (!this.telegramMediator) {
      throw new Error('Telegram bot is not enabled');
    }
    return this.telegramMediator;
  }
}
