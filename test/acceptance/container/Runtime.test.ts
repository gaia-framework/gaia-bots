import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';

test('production image runs as non-root without build tools or credential files', () => {
  assert.equal(process.platform, 'linux');
  assert.ok(process.getuid);
  assert.ok(process.getuid() > 0);
  assert.equal(process.env.NODE_ENV, 'production');
  assert.equal(existsSync('node_modules/typescript'), false);

  for (const path of ['.yarnrc.yml', '.npmrc', '.env', '.secrets', '/run/secrets/npm_token']) {
    assert.equal(existsSync(path), false, `unexpected credential/config file: ${path}`);
  }
});

test('production user can write runtime logs', t => {
  const file = `logs/acceptance-${process.pid}`;

  t.after(() => {
    if (existsSync(file)) unlinkSync(file);
  });

  writeFileSync(file, 'non-root acceptance log write');
});

test('production image includes its MIT license and matching package metadata', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { license?: unknown };
  const license = readFileSync('LICENSE', 'utf8');

  assert.equal(manifest.license, 'MIT');
  assert.match(license, /^MIT License\r?\n/);
});
