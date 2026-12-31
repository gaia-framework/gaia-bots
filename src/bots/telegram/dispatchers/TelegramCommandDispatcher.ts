import { inject, injectable, multiInject } from "inversify";
import { TelegramCommand } from "../commands/base/TelegramCommand.js";
import { TelegramHandlerContext } from "../handlers/contexts/TelegramHandlerContext.js";
import TYPES from "../../../di/types.js";
import { LoggerService } from "../../../services/interfaces/LoggerService.js";
import { CommandDispatcher } from "../../../common/commands/CommandDispatcher.js";
import { MediatorFactory } from "../../../factories/MediatorFactory.js";
import type { BotCommand } from 'node-telegram-bot-api';

@injectable()
export class TelegramCommandDispatcher implements CommandDispatcher<TelegramCommand, TelegramHandlerContext> {
  private readonly commandRegistry: Map<string, TelegramCommand>;
  private readonly commands: TelegramCommand[];

  constructor(
    @multiInject(TYPES.TelegramCommand) commands: TelegramCommand[],
    @inject(TYPES.MediatorFactory) private readonly mediatorFactory: MediatorFactory,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
  ) {
    this.commands = commands;
    this.commandRegistry = new Map();

    for (const command of commands) {
      const keys = [command.prefix, ...(command.aliases ?? [])];
      for (const key of keys) {
        this.commandRegistry.set(this.normalizePrefix(key), command);
      }
    }
  }

  public getCommand(prefix: string): TelegramCommand | undefined {
    return this.commandRegistry.get(this.normalizePrefix(prefix));
  }

  public hasCommand(prefix: string): boolean {
    return this.commandRegistry.has(this.normalizePrefix(prefix));
  }

  public getTelegramMenuCommands(): BotCommand[] {
    return this.commands
      .filter(command => Boolean(command.description))
      .map(command => ({
        command: this.normalizePrefix(command.prefix),
        description: command.description as string,
      }));
  }

  async execute(
    prefix: string,
    context: TelegramHandlerContext,
  ) {
    this.loggerService.debug(`Getting telegram command for prefix: ${prefix}`);
    const command = this.getCommand(prefix);

    if (command) {
      this.loggerService.debug(`Executing telegram command: ${prefix}`);
      const response = await command.execute({ ...context });

      const mediator = this.mediatorFactory.getMediator("telegram");
      await mediator.sendMessageToClient(response, context);
      return response;
    }
  }

  private normalizePrefix(prefix: string): string {
    return prefix.trim().replace(/^[/!]+/, "").split("@")[0].toLowerCase();
  }
}