export interface Command<TContext> {
  execute(context: TContext): Promise<unknown>;
}
