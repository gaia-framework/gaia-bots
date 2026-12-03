import type { SayFn } from "@slack/bolt";
import type { ExternalConversationReference } from "../../../services/ConversationService.js";

const DEFAULT_SLACK_CONVERSATION_TITLE = "Conversation from slack";
const DEFAULT_SLACK_THREAD_TITLE = "Slack thread conversation";

export interface SlackConversationScope {
  readonly reference: ExternalConversationReference;
  readonly threadTs?: string;
}

export function createSlackConversationScope(
  channelId: string,
  threadTs?: string | null,
): SlackConversationScope {
  const normalizedChannelId = channelId.trim();
  if (!normalizedChannelId) {
    throw new Error("Slack channel ID is required");
  }

  const normalizedThreadTs = threadTs?.trim();
  const reference = Object.freeze({
    source: "slack",
    sourceConversationId: normalizedThreadTs
      ? `${normalizedChannelId}:thread:${normalizedThreadTs}`
      : normalizedChannelId,
    title: normalizedThreadTs
      ? DEFAULT_SLACK_THREAD_TITLE
      : DEFAULT_SLACK_CONVERSATION_TITLE,
  });

  return Object.freeze({
    reference,
    ...(normalizedThreadTs ? { threadTs: normalizedThreadTs } : {}),
  });
}

export function createSlackScopedSay(
  say: SayFn,
  scope: SlackConversationScope,
): SayFn {
  const threadTs = scope.threadTs;
  if (!threadTs) {
    return say;
  }

  return message => say(
    typeof message === "string"
      ? { text: message, thread_ts: threadTs }
      : { ...message, thread_ts: threadTs },
  );
}
