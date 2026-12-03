import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Logger } from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { WinstonLoggerService } from '../../../src/services/WinstonLoggerService.js';

test('file logging rotates large output in an isolated log directory', { timeout: 10_000 }, async t => {
  const originalDirectory = process.cwd();
  const temporaryRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(join(temporaryRoot, 'gaia-bots-log-test-'));

  process.chdir(directory);

  const service = new WinstonLoggerService();
  const logger = (service as unknown as { logger: Logger }).logger;
  const files = logger.transports.filter((transport): transport is DailyRotateFile => transport instanceof DailyRotateFile);
  const combined = files.find(transport => transport.options.filename?.includes('combined-'));

  let filesClosed = false;
  const closeFiles = async () => {
    if (filesClosed) return;

    filesClosed = true;
    await Promise.all(files.map(transport => {
      const finished = once(transport, 'finish');

      assert.ok(transport.close);
      transport.close();
      return finished;
    }));
  };

  t.after(async () => {
    await closeFiles();
    logger.close();
    process.chdir(originalDirectory);
    assert.equal(dirname(directory), temporaryRoot);
    rmSync(directory, { recursive: true, force: true });
  });

  for (const transport of [...logger.transports]) {
    if (!(transport instanceof DailyRotateFile)) logger.remove(transport);
  }

  assert.ok(combined);

  const rotated = once(combined, 'rotate');
  const message = 'x'.repeat(8 * 1024 * 1024);

  for (let index = 0; index < 4; index++) service.info(message);

  const [previous, current] = await rotated as [string, string];

  // Rotation ends the old write stream asynchronously; wait for its file to close.
  const deadline = Date.now() + 2000;

  while ((!existsSync(previous) || statSync(previous).size < 24 * 1024 * 1024) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  await closeFiles();

  assert.notEqual(previous, current);
  assert.ok(statSync(previous).size >= 20 * 1024 * 1024);
  assert.ok(statSync(current).size > 0);
});
