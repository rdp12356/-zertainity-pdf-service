const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
async function withServer(secret, fn) {
  if (secret) process.env.PDF_SERVICE_SECRET = secret; else delete process.env.PDF_SERVICE_SECRET;
  delete require.cache[require.resolve('../index.js')];
  const app = require('../index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await fn('http://127.0.0.1:' + server.address().port); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
test('unconfigured renderer fails closed', async () => {
  await withServer('', async url => {
    const r = await fetch(url + '/generate-pdf', {method:'POST'});
    assert.equal(r.status,503);
  });
});
test('configured renderer rejects missing and incorrect secret', async () => {
  await withServer('test-only-fixture-not-a-production-secret', async url => {
    for (const headers of [{}, {'x-pdf-secret':'incorrect'}]) {
      const r = await fetch(url + '/generate-pdf', {method:'POST',headers});
      assert.equal(r.status,403);
      assert.equal(r.headers.get('cache-control'),'no-store');
    }
  });
});
test('authenticated invalid request is rejected without launching Chromium', async () => {
  const secret = 'test-only-fixture-not-a-production-secret';
  await withServer(secret, async url => {
    const r = await fetch(url + '/generate-pdf', {method:'POST',headers:{'content-type':'application/json','x-pdf-secret':secret},body:'{}'});
    assert.equal(r.status,400);
  });
});
