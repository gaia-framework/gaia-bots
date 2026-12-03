export interface CommandDispatcher<TCommand, TContext> {
  getCommand(prefix: string): TCommand | undefined;

  hasCommand(prefix: string): boolean;

  execute(prefix: string, context: TContext): Promise<unknown>;
}
