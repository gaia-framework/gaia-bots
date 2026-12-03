import { MessageHandlerContext } from "./HandlerContext.js";

export interface MessageHandler<T extends MessageHandlerContext> {
  canHandle(context: T): boolean;

  handle(context: T): Promise<unknown>;
}
