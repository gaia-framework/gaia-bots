import { InteractionHandlerContext } from "./HandlerContext.js";

export interface InteractionHandler<T extends InteractionHandlerContext> {
  canHandle(context: T): boolean;

  handle(context: T): Promise<unknown>;
}
