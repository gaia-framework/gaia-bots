import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { BotProgress } from '../../../src/common/interactive/BotProgress.js';

test('progress coalesces noisy events, serializes edits and finishes after the in-flight edit', async () => {
  const edits: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const progress = new BotProgress(
    {
      async update(view) {
        edits.push(view.text);

        if (view.text === 'latest') await blocked;
      },
    },
    () => assert.fail('Unexpected edit error'),
    5,
  );

  progress.update({ text: 'discard this' });
  progress.update({ text: 'latest' });
  await delay(15);
  progress.update({ text: 'discard pending' });
  const final = progress.finish({ text: 'complete' });

  assert.deepEqual(edits, ['latest']);
  release();
  await final;
  await delay(15);
  assert.deepEqual(edits, ['latest', 'complete']);
});

test('status-edit failure does not stop completion and a continued Run can show progress again', async () => {
  const edits: string[] = [];
  let errors = 0;
  const progress = new BotProgress(
    {
      async update(view) {
        edits.push(view.text);

        if (view.text === 'approval') throw new Error('Platform unavailable');
      },
    },
    () => {
      errors++;
    },
    5,
  );

  await progress.finish({ text: 'approval' });
  progress.reopen({ text: 'continuing' });
  await delay(15);
  await progress.finish({ text: 'done' });
  assert.equal(errors, 1);
  assert.deepEqual(edits, ['approval', 'continuing', 'done']);
});

test('finishing before a pending timer fires allows progress updates after reopening', async () => {
  const edits: string[] = [];
  const progress = new BotProgress(
    {
      async update(view) {
        edits.push(view.text);
      },
    },
    () => assert.fail('Unexpected edit error'),
    5,
  );

  progress.update({ text: 'discard pending' });
  await progress.finish({ text: 'approval' });
  progress.reopen({ text: 'continuing' });
  await delay(15);
  await progress.finish({ text: 'done' });

  assert.deepEqual(edits, ['approval', 'continuing', 'done']);
});
