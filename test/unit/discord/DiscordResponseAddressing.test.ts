import assert from "node:assert/strict";
import test from "node:test";
import { createDiscordGuildResponsePayload } from "../../../src/bots/discord/messages/DiscordResponseAddressing.js";

test("creates a native reply without notifying the invoking user", () => {
  assert.deepEqual(
    createDiscordGuildResponsePayload("Hello"),
    {
      content: "Hello",
      allowedMentions: { parse: [], repliedUser: false },
    },
  );
});

test("prevents model-generated mention markup from notifying other users", () => {
  assert.deepEqual(
    createDiscordGuildResponsePayload("Ask <@user-2> about it"),
    {
      content: "Ask <@user-2> about it",
      allowedMentions: { parse: [], repliedUser: false },
    },
  );
});
