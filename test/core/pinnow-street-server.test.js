/* global describe, it, before, after */

/**
 * PINNOW street worker HTTP contract: key auth, one run at a time, NDJSON outcome stream that ends in "done",
 * and a refusal that carries a typed error and no "done". The browser run itself is faked; the real one is
 * measured by pinnow/city/run-streets.mjs.
 */

import assert from 'assert';

process.env.STREET_WORKER_KEY = 'test-key';
const { createServer } = await import('../../pinnow/city/server.mjs');

const post = (base, body, key = 'test-key') =>
  fetch(`${base}/streets`, { method: 'POST', headers: { 'x-service-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('PINNOW street worker server', function () {
  let server;
  let base;
  let release;
  const fake = async ({ onStreet, wayIds }) => {
    await onStreet({ wayId: '1', glb: 'AAAA' });
    if (wayIds && wayIds[0] === '999') await new Promise((r) => { release = r; });
    return { streets: [], skipped: [{ wayId: '2', reason: 'too-short' }], failed: [{ wayId: '3', reason: 'timeout' }], stats: { converted: 1 } };
  };

  before(async () => {
    server = createServer(fake);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  const ok = { osm: '<osm/>', origin: { lat: 10.77, lon: 106.7 } };

  it('refuses a wrong key', async () => {
    assert.strictEqual((await post(base, ok, 'nope')).status, 401);
  });

  it('refuses a malformed request', async () => {
    assert.strictEqual((await post(base, { osm: 1 })).status, 400);
    assert.strictEqual((await post(base, { ...ok, wayIds: ['x; drop'] })).status, 400);
  });

  it('streams every outcome and ends with done', async () => {
    const res = await post(base, ok);
    assert.strictEqual(res.status, 200);
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual(lines.map((l) => l.type), ['street', 'skip', 'fail', 'done']);
    assert.strictEqual(lines[3].stats.converted, 1);
  });

  it('answers 429 while a run is in progress and recovers afterwards', async () => {
    const first = post(base, { ...ok, wayIds: ['999'] });
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual((await post(base, ok)).status, 429);
    release();
    assert.strictEqual((await first).status, 200);
    assert.strictEqual((await post(base, ok)).status, 200);
  });

  it('reports a refused run as one error line without done', async () => {
    const s2 = createServer(async () => { throw Object.assign(new Error('too many'), { code: 'too_many_ways', count: 900 }); });
    await new Promise((r) => s2.listen(0, '127.0.0.1', r));
    const res = await post(`http://127.0.0.1:${s2.address().port}`, ok);
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
    s2.close();
    assert.deepStrictEqual(lines.map((l) => l.type), ['error']);
    assert.strictEqual(lines[0].code, 'too_many_ways');
  });
});
