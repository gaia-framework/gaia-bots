import { inject, injectable } from "inversify";
import { DiscordCommandContext } from "../contexts/DiscordCommandContext.js";
import TYPES from "../../../../di/types.js";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import { ExternalIdentityLinkService } from "../../../../services/ExternalIdentityLinkService.js";
import { Command } from "../../../../common/commands/index.js";

@injectable()
export class DiscordLinkCommand implements Command<DiscordCommandContext> {
  public readonly prefix = "!link";

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.ExternalIdentityLinkService) private readonly externalIdentityLinkService: ExternalIdentityLinkService
  ) {}

  async execute(context: DiscordCommandContext): Promise<string> {
    const discordUserId = context.message.author.id;
    const discordUsername =
      context.message.author.globalName ||
      context.message.author.username ||
      "Discord User";

    try {
      const result = await this.externalIdentityLinkService.createClaimUrl(
        "discord",
        discordUserId,
        discordUsername
      );

      const linkMessage = [
        "Open this link to connect your Discord account to your GAIA account:",
        result.claimUrl,
        "",
        "Sign in to your GAIA account and confirm the link.",
        "If you're already signed in, the link will attach Discord to that account."
      ].join("\n");

      if (context.message.guild) {
        await context.message.author.send(linkMessage);
        return "I sent your GAIA account link URL in a direct message.";
      }

      return linkMessage;
    } catch {
      this.loggerService.error('[BotAuth] Failed to generate Discord link URL');
      return "Failed to generate a link URL right now. Please try again in a moment.";
    }
  }
}
