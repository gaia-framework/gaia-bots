import assert from "node:assert/strict";
import test from "node:test";
import type { SayFn } from "@slack/bolt";
import {
  createSlackConversationScope,
  createSlackScopedSay,
} from "../../../src/bots/slack/conversations/SlackConversationScope.js";

test("uses the Slack channel ID for messages outside a thread", () => {
  assert.deepEqual(createSlackConversationScope("channel-1"), {
    reference: {
      source: "slack",
      sourceConversationId: "channel-1",
      title: "Conversation from slack",
    },
  });
});

test("uses channel and thread timestamp as an independent thread conversation key", () => {
  const scope = createSlackConversationScope("channel-1", "1712345678.123456");

  assert.deepEqual(scope, {
    reference: {
      source: "slack",
      sourceConversationId: "channel-1:thread:1712345678.123456",
      title: "Slack thread conversation",
    },
    threadTs: "1712345678.123456",
  });
  assert.notEqual(
    scope.reference.sourceConversationId,
    createSlackConversationScope("channel-1", "1712345679.123456").reference.sourceConversationId,
  );
  assert.notEqual(
    scope.reference.sourceConversationId,
    createSlackConversationScope("channel-2", "1712345678.123456").reference.sourceConversationId,
  );
});

test("normalizes identifiers and rejects a missing channel ID", () => {
  assert.equal(
    createSlackConversationScope("  channel-1  ", "  1712345678.123456  ").reference.sourceConversationId,
    "channel-1:thread:1712345678.123456",
  );
  assert.throws(() => createSlackConversationScope("   "), /channel ID is required/);
});

test("routes string and structured replies to the originating Slack thread", async () => {
  const sent: unknown[] = [];
  const say: SayFn = async message => {
    sent.push(message);
    return { ok: true } as Awaited<ReturnType<SayFn>>;
  };
  const scopedSay = createSlackScopedSay(
    say,
    createSlackConversationScope("channel-1", "1712345678.123456"),
  );

  await scopedSay("Hello");
  await scopedSay({ text: "Structured", thread_ts: "wrong-thread" });

  assert.deepEqual(sent, [
    { text: "Hello", thread_ts: "1712345678.123456" },
    { text: "Structured", thread_ts: "1712345678.123456" },
  ]);
});

test("preserves the original say function outside a thread", () => {
  const say: SayFn = async () => ({ ok: true }) as Awaited<ReturnType<SayFn>>;
  assert.equal(createSlackScopedSay(say, createSlackConversationScope("channel-1")), say);
});
