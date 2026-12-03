import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

test('every emitted bot module imports under native Node ESM, including the DI graph', async () => {
  const root = fileURLToPath(new URL('../../../src/', import.meta.url));
  const entries = await readdir(root, { recursive: true });
  const modules = entries.filter(entry => entry.endsWith('.js') && entry !== 'index.js');
  assert.ok(modules.length > 50);
  for (const entry of modules) {
    const path = join(root, entry);
    const source = await readFile(path, 'utf8');
    assert.doesNotMatch(source, /\brequire\s*\(|module\.exports|\b__dirname\b/, entry);
    await import(pathToFileURL(path).href);
  }
});
