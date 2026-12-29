import { inject, injectable } from "inversify";
import { DiscordCommandContext } from "../contexts/DiscordCommandContext.js";
import TYPES from "../../../../di/types.js";
import { LoggerService } from "../../../../services/interfaces/LoggerService.js";
import { ExternalIdentityLinkService } from "../../../../services/ExternalIdentityLinkService.js";
import { UserService } from "../../../../services/UserService.js";
import { Command } from "../../../../common/commands/index.js";

@injectable()
export class DiscordUnlinkCommand implements Command<DiscordCommandContext> {
  public readonly prefix = "!unlink";

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.ExternalIdentityLinkService) private readonly externalIdentityLinkService: ExternalIdentityLinkService,
    @inject(TYPES.UserService) private readonly userService: UserService
  ) {}

  async execute(context: DiscordCommandContext): Promise<string> {
    const discordUserId = context.message.author.id;
    const discordUsername =
      context.message.author.globalName ||
      context.message.author.username ||
      "Discord User";

    try {
      const lookup = await this.userService.lookupExternalUser("discord", discordUserId);
      if (!lookup.linked) {
        return "This Discord account is not linked to a GAIA account.";
      }

      const result = await this.externalIdentityLinkService.createUnlinkUrl(
        "discord",
        discordUserId,
        discordUsername
      );

      const unlinkMessage = [
        "Open this link to unlink your Discord account from your GAIA account:",
        result.unlinkUrl,
        "",
        "You will need to be signed in to GAIA and confirm the unlink in Account Access."
      ].join("\n");

      if (context.message.guild) {
        await context.message.author.send(unlinkMessage);
        return "I sent your GAIA account unlink confirmation URL in a direct message.";
      }

      return unlinkMessage;
    } catch {
      this.loggerService.error('[BotAuth] Failed to generate Discord unlink URL');
      return "Failed to generate an unlink URL right now. Please try again in a moment.";
    }
  }
}
