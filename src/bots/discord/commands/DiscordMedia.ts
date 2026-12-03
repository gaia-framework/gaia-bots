import type { Attachment } from "discord.js";

const IMAGE_EXTENSION = /\.(?:avif|gif|jpe?g|png|webp)$/i;

export function isDiscordImageAttachment(attachment: Attachment): boolean {
  if (attachment.contentType?.toLowerCase().startsWith("image/")) return true;
  if (attachment.name && IMAGE_EXTENSION.test(attachment.name)) return true;
  try {
    return IMAGE_EXTENSION.test(new URL(attachment.url).pathname);
  } catch {
    return false;
  }
}
