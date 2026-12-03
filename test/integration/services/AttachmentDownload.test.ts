import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { downloadImage, AttachmentDownloadError } from '../../../src/services/AttachmentDownload.js';

for (const mode of ['valid', 'declared-large', 'chunked-large', 'slow', 'empty', 'failed'] as const) {
  test(`image downloads enforce byte and time limits: ${mode}`, { timeout: 5000 }, async t => {
    let authorization: string | undefined;
    const server = createServer((request, response) => {
      authorization = request.headers.authorization;

      if (mode === 'slow') {
        response.writeHead(200);
        response.write('a');
        return;
      }

      response.writeHead(mode === 'failed' ? 403 : 200, {
        'content-type': 'image/jpeg',
        ...(mode === 'declared-large' ? { 'content-length': '1024' } : {}),
      });
      response.end(mode === 'empty' ? '' : mode === 'chunked-large' ? '123456789' : '1234');
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const pending = downloadImage(`http://127.0.0.1:${address.port}/botfixture-secret`, {
      maxBytes: 8,
      timeoutMs: mode === 'slow' ? 100 : 2000,
      headers: { Authorization: 'Bearer fixture-download-token' },
    });

    if (mode === 'valid') {
      assert.equal((await pending).toString(), '1234');
    } else {
      await assert.rejects(pending, error => {
        assert.ok(error instanceof AttachmentDownloadError);
        assert.doesNotMatch(error.message, /fixture-secret|fixture-download-token|127.0.0.1/);
        assert.match(error.message, mode === 'slow' ? /timed out/ : mode === 'empty' ? /empty/ : mode === 'failed' ? /could not/ : /10 MiB/);
        return true;
      });
    }

    assert.equal(authorization, 'Bearer fixture-download-token');
  });
}
