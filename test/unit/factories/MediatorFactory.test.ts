import assert from "node:assert/strict";
import { test } from "node:test";
import { Container } from "inversify";
import type { Mediator } from "../../../src/common/mediator/index.js";
import TYPES from "../../../src/di/types.js";
import { MediatorFactory } from "../../../src/factories/MediatorFactory.js";

test("resolves with only the enabled mediator binding", () => {
  const container = new Container();
  const discordMediator = createMediator();
  container.bind<Mediator>(TYPES.Mediator).toConstantValue(discordMediator).whenNamed("discord");
  container.bind<MediatorFactory>(TYPES.MediatorFactory).to(MediatorFactory);

  const factory = container.get<MediatorFactory>(TYPES.MediatorFactory);

  assert.equal(factory.getMediator("discord"), discordMediator);
  assert.throws(() => factory.getMediator("telegram"), /Telegram bot is not enabled/);
});

function createMediator(): Mediator {
  return {
    async sendMessageToClient(): Promise<void> {},
  };
}
