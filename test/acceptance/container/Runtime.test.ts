import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { existsSync, readFileSync, statSync, writeFileSync, unlinkSync } from 'node:fs';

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
  assert.equal(readFileSync(file, 'utf8'), 'non-root acceptance log write');
});

test('production image includes its MIT license and matching package metadata', () => {
  for (const file of ['package.json', 'LICENSE']) {
    assert.equal(statSync(file).mode & 0o777, 0o444, file);
  }

  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { license?: unknown };
  const license = readFileSync('LICENSE', 'utf8');

  assert.equal(manifest.license, 'MIT');
  assert.match(license, /^MIT License\r?\n/);
});

test('production entrypoint starts without contacting any bot platform', () => {
  const result = spawnSync(process.execPath, ['build/index.js'], {
    encoding: 'utf8',
    timeout: 15_000,
    killSignal: 'SIGKILL',
    env: {
      NODE_ENV: 'production',
      GAIA_FRAMEWORK_API_BASE_URL: 'http://127.0.0.1:1',
      GAIA_FRAMEWORK_API_BASE_PATH: '/v1',
      GAIA_FRAMEWORK_API_KEY: 'fixture-only',
      DISCORD_BOT_ENABLED: 'false',
      TELEGRAM_BOT_ENABLED: 'false',
      SLACK_BOT_ENABLED: 'false',
    },
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /No bots enabled/);
});
