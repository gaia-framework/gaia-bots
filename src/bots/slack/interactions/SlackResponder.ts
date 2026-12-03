import type { WebClient } from '@slack/web-api';
import type { ActionsBlock, SectionBlock } from '@slack/types';
import type { BotResponder, BotView } from '../../../common/interactive/BotResponder.js';
import { sendBotView } from '../../../common/interactive/BotResponder.js';
import { normalizeBotOutput } from '../../../common/mediator/BotOutput.js';
import { sendBotDeliveryText } from '../../../services/BotDeliveryText.js';
import { BotDeliveryFailure } from '../../../services/BotDeliveryClient.js';
import type { SlackEphemeralThreads } from './SlackEphemeralThreads.js';

export function slackView(view: BotView): {
  text: string;
  blocks: (SectionBlock | ActionsBlock)[];
} {
  const blocks: (SectionBlock | ActionsBlock)[] = [
    { type: 'section', text: { type: 'plain_text', text: view.text } },
  ];

  if (view.buttons?.length) {
    blocks.push({
      type: 'actions',
      elements: view.buttons.map((button, index) => ({
        type: 'button',
        text: { type: 'plain_text', text: button.label.slice(0, 75) },
        ...(button.url
          ? { url: button.url, action_id: `gaia_open_${index}` }
          : { action_id: `gaia_control_${button.actionId}`, value: button.actionId }),
        ...(button.danger ? { style: 'danger' as const } : {}),
      })),
    });
  }

  return { text: view.text, blocks };
}

export function createSlackResponder(
  client: WebClient,
  channel: string,
  user: string,
  isPrivate: boolean,
  threadTs?: string,
  ephemeralThreads?: SlackEphemeralThreads,
): BotResponder {
  const thread = threadTs ? { thread_ts: threadTs } : {};

  const post = async (view: BotView) => {
    const result = await client.chat.postMessage({
      channel,
      ...thread,
      ...slackView(view),
      unfurl_links: false,
      unfurl_media: false,
    });

    if (!result.ok || !result.ts) throw new Error('Slack did not accept the message');

    return result.ts;
  };

  return {
    scopeId: threadTs ? `${channel}:thread:${threadTs}` : channel,
    isPrivate,
    async post(view) {
      const ts = await post(view);

      return {
        update: async (next) => {
          const result = await client.chat.update({ channel, ts, ...slackView(next) });

          if (!result.ok) throw new Error('Slack did not accept the status update');
        },
      };
    },
    async replyPrivate(view) {
      await sendBotView(view, 2900, async (part) => {
        if (isPrivate) return post(part);

        const result = await client.chat.postEphemeral({
          channel,
          user,
          ...thread,
          ...slackView(part),
        });

        if (!result.ok) throw new Error('Slack did not accept the private control response');

        if (threadTs) ephemeralThreads?.remember(channel, threadTs, part.buttons);
      });
    },
    async deliver(content) {
      const text = normalizeBotOutput(content)
        .map((item) => (item.type === 'text' ? item.text : item.url))
        .join('\n');

      await sendBotDeliveryText(text || 'No assistant message returned.', 4000, async (chunk) => {
        const result = await client.chat.postMessage({
          channel,
          ...thread,
          text: chunk,
          mrkdwn: false,
          unfurl_links: false,
          unfurl_media: false,
        });

        if (!result.ok || result.response_metadata?.warnings?.includes('message_truncated')) {
          throw new BotDeliveryFailure('platform_incomplete_delivery', false, 'unknown');
        }
      });
    },
  };
}
