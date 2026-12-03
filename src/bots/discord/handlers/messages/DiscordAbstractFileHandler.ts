import { Message } from "discord.js";
import { injectable } from "inversify";
import { MessageHandler, MessageHandlerContext } from "../../../../common/handlers/index.js";

@injectable()
export default abstract class DiscordAbstractFileHandler<T extends MessageHandlerContext> implements MessageHandler<T> {
  abstract canHandle(context: T): boolean;

  abstract handle(context: T): Promise<void>;

  protected getAttachmentsByType(message: Message, extension: string) {
    const attachments = [...message.attachments.values()];
    const filteredAttachments = attachments
      .filter(attachment => attachment.name.toLowerCase().endsWith(extension));

    return filteredAttachments.length > 0 ? filteredAttachments : null;
  }
}
