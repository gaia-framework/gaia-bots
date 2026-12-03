import assert from "node:assert/strict";
import test from "node:test";
import { createDiscordConversationReference } from "../../../src/bots/discord/conversations/DiscordConversationReference.js";

test("uses the parent channel ID as the stable Discord conversation key", () => {
  assert.deepEqual(createDiscordConversationReference("channel-1"), {
    source: "discord",
    sourceConversationId: "channel-1",
    title: "Conversation from discord",
  });
});

test("uses each thread ID as an independent conversation key", () => {
  assert.deepEqual(createDiscordConversationReference("thread-1", "Redis incident"), {
    source: "discord",
    sourceConversationId: "thread-1",
    title: "Discord thread: Redis incident",
  });

  assert.notEqual(
    createDiscordConversationReference("thread-1", "First thread").sourceConversationId,
    createDiscordConversationReference("thread-2", "Second thread").sourceConversationId,
  );
});

test("normalizes references and rejects a missing channel ID", () => {
  assert.deepEqual(createDiscordConversationReference("  thread-1  ", "  Redis incident  "), {
    source: "discord",
    sourceConversationId: "thread-1",
    title: "Discord thread: Redis incident",
  });
  assert.throws(() => createDiscordConversationReference("   "), /channel ID is required/);
});
