import { injectable, multiInject } from 'inversify';
import TYPES from '../../../di/types.js';
import { CommandDispatcher } from '../../../common/commands/CommandDispatcher.js';
import { SlackMessageHandlerContext } from '../commands/contexts/SlackMessageHandlerContext.js';
import { SlackMessageCommand } from '../commands/SlackMessageCommand.js';

@injectable()
export class SlackCommandDispatcher implements CommandDispatcher<SlackMessageCommand, SlackMessageHandlerContext> {
  private readonly commandRegistry: Map<string, SlackMessageCommand>;

  constructor(
    @multiInject(TYPES.SlackMessageCommand) commands: SlackMessageCommand[]
  ) {
    this.commandRegistry = new Map(
      commands.map(cmd => [cmd.prefix, cmd])
    );
  }

  getCommand(prefix: string): SlackMessageCommand | undefined {
    return this.commandRegistry.get(prefix);
  }

  hasCommand(prefix: string): boolean {
    return this.commandRegistry.has(prefix);
  }

  async execute(prefix: string, context: SlackMessageHandlerContext) {
    const command = this.getCommand(prefix);
    if (command) {
      await command.execute(context);
    }
  }
}
