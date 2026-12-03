import { ApplicationCommandOptionType } from 'discord.js';
import { BOT_MENU_COMMANDS } from '../../../../../common/commands/BotCommands.js';

const controlDescriptions = {
  models: 'List available GAIA conversation models',
  model: 'Show or change the model for this conversation',
  clear: 'Review clearing your GAIA conversation context',
  stop: 'Stop your current GAIA request',
  open: 'Open this conversation in GAIA',
  help: 'Show GAIA commands',
};

export interface InteractionCommandOption {
  name: string;
  type: ApplicationCommandOptionType.String;
  description: string;
  required: boolean;
}

export interface InteractionCommandSchema {
  name: string;
  description: string;
  options: InteractionCommandOption[];
}

export const InteractionCommandSchemas: InteractionCommandSchema[] = [
  ...BOT_MENU_COMMANDS.map((name) => ({
    name,
    description: controlDescriptions[name],
    options:
      name === 'model'
        ? [
            {
              name: 'value',
              type: ApplicationCommandOptionType.String as const,
              description: 'Model ID; omit to show the current model and available choices',
              required: false,
            },
          ]
        : [],
  })),
  {
    name: 'chat',
    description: 'Sends a message to the chatbot',
    options: [
      {
        name: 'message',
        type: ApplicationCommandOptionType.String,
        description: 'The message to send to GAIA',
        required: true,
      },
    ],
  },
  {
    name: 'image',
    description: 'Generates an image from the bot',
    options: [
      {
        name: 'prompt',
        type: ApplicationCommandOptionType.String,
        description: 'The image prompt to use',
        required: true,
      },
    ],
  },
];
