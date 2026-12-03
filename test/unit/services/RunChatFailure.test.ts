import assert from "node:assert/strict";
import test from "node:test";
import {
  botRunFailureMessage,
  RunChatFailure,
  runChatImageUrl,
  runChatFailureFromPayload,
} from "../../../src/services/RunChatService.js";
import { isDiscordImageAttachment } from "../../../src/bots/discord/commands/DiscordMedia.js";
import type { Attachment } from "discord.js";

test("renders a bounded retry notice for retryable typed failures", () => {
  const failure = new RunChatFailure(
    "provider_unavailable",
    "The selected AI provider is temporarily unavailable.",
    true,
    "run-1",
  );

  assert.equal(
    botRunFailureMessage(failure),
    "The selected AI provider is temporarily unavailable. Please try again.",
  );
});

test("converts base64 bot images into provider-safe data URLs", () => {
  assert.equal(
    runChatImageUrl({ type: "base64", data: "aGVsbG8=", mimeType: "image/png" }),
    "data:image/png;base64,aGVsbG8=",
  );
  assert.equal(
    runChatImageUrl({ type: "url", data: "https://cdn.example/image.png" }),
    "https://cdn.example/image.png",
  );
});

test("recognizes Discord image attachments without requiring a filename", () => {
  assert.equal(isDiscordImageAttachment({
    contentType: "image/png",
    name: null,
    url: "https://cdn.discord.example/attachments/object",
  } as unknown as Attachment), true);
  assert.equal(isDiscordImageAttachment({
    contentType: null,
    name: null,
    url: "https://cdn.discord.example/attachments/photo.webp?token=temporary",
  } as unknown as Attachment), true);
});

test("does not expose unknown exception text to bot users", () => {
  const failure = new Error("upstream payload containing private provider details");

  assert.equal(
    botRunFailureMessage(failure),
    "GAIA could not complete that request. Please try again later.",
  );
});

test("preserves a non-retryable typed failure message without retry guidance", () => {
  const failure = new RunChatFailure(
    "llm_context_window_exceeded",
    "The selected model context window is too small for this request.",
    false,
  );

  assert.equal(
    botRunFailureMessage(failure),
    "The selected model context window is too small for this request.",
  );
});

test("reconstructs typed failure metadata from a terminal Run payload", () => {
  const failure = runChatFailureFromPayload({
    errorCode: "provider_timeout",
    errorMessage: "The model provider did not respond in time.",
    errorRetryable: true,
  }, "run-2");

  assert.equal(failure.code, "provider_timeout");
  assert.equal(failure.message, "The model provider did not respond in time.");
  assert.equal(failure.retryable, true);
  assert.equal(failure.runId, "run-2");
});
