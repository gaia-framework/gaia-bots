import { Message } from "discord.js";
import { MessageHandlerContext } from "../../../../common/handlers/index.js";

export interface DiscordMessageHandlerContext extends MessageHandlerContext {
  message: Message;
  userId: string;
  argsText?: string;
}
