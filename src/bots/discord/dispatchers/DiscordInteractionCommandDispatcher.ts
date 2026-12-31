import { inject, injectable, multiInject } from "inversify";
import { MediatorFactory } from "../../../factories/MediatorFactory.js";
import {
  DiscordInteractionCommand,
} from "../commands/interactions/index.js";
import { DiscordInteractionHandlerContext } from "../handlers/contexts/DiscordInteractionHandlerContext.js";
import TYPES from "../../../di/types.js";
import { LoggerService } from "../../../services/interfaces/LoggerService.js";

@injectable()
export class DiscordInteractionCommandDispatcher {
  private readonly commandRegistry: Map<string, DiscordInteractionCommand>;

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.MediatorFactory) private readonly mediatorFactory: MediatorFactory,
    @multiInject(TYPES.DiscordInteractionCommand) commands: DiscordInteractionCommand[],
  ) {
    this.commandRegistry = new Map(
      commands.map(cmd => [cmd.prefix, cmd])
    );
  }

  public getCommand(prefix: string): DiscordInteractionCommand | undefined {
    return this.commandRegistry.get(prefix);
  }

  public hasCommand(prefix: string): boolean {
    return this.commandRegistry.has(prefix);
  }

  async execute(
    prefix: string,
    context: DiscordInteractionHandlerContext,
  ) {
    this.loggerService.debug(`Getting discord interaction command for prefix: ${prefix}`);
    const command = this.getCommand(prefix);

    if (command) {
      this.loggerService.debug(`Executing discord interaction command: ${prefix}`);
      const response = await command.execute(context);

      const mediator = this.mediatorFactory.getDiscordMediator();
      await mediator.sendMessageToClient(response, context);
      return response;
    }
  }
}
