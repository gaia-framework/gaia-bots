import { MessageHandlerContext, InteractionHandlerContext } from "../handlers/HandlerContext.js";

export interface Mediator {
  sendMessageToClient(
    outputMessage: unknown,
    context: MessageHandlerContext | InteractionHandlerContext
  ): Promise<void>;
}
