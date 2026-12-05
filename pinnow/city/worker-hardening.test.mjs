import test from 'node:test';
import assert from 'node:assert/strict';
process.env.STREET_WORKER_KEY = 'k';
process.env.PING_MS = '40';
const { runStreets } = await import('./street-worker.mjs');
const { createServer, statusz, handleUnhandledRejection } = await import('./server.mjs');

const origin = { lat: 10.777, lon: 106.7 };
const osm = `<?xml version="1.0"?><osm version="0.6">
<node id="1" lat="10.7770" lon="106.7000"/><node id="2" lat="10.7770" lon="106.7010"/>
<way id="100"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/><tag k="name" v="Test"/></way></osm>`;
const editor = (over = {}) => ({ page: { waitForTimeout: async () => {} }, init: async () => {}, source: async () => ({ scene: {} }), fresh: async () => {}, close: async () => {}, ...over });

test('a browser that died mid-conversion is reported as browser_closed and retried in a fresh browser', async () => {
  let opens = 0;
  const res = await runStreets({ osm, origin, limits: { perWayTimeoutMs: 500, maxAttempts: 2 },
    open: async () => { opens++; return editor({ init: async () => { throw Object.assign(new Error('the browser closed during the conversion'), { code: 'browser_closed' }); } }); } });
  assert.equal(opens, 2);
  assert.equal(res.failed[0].reason, 'browser_closed');
  assert.equal(res.failed[0].attempts, 2);
});

test('a stalled export is a timeout that names the way', async () => {
  let exports = 0;
  const res = await runStreets({ osm, origin, limits: { perWayTimeoutMs: 60, maxAttempts: 1 },
    open: async () => editor({ exportGlb: () => { exports++; return new Promise(() => {}); } }) });
  assert.equal(res.failed[0].reason, 'timeout');
  assert.match(res.failed[0].message, /way 100/);
  assert.equal(exports, 1);
});

test('a browser that finished starting after its attempt timed out is closed, not leaked', async () => {
  let closed = 0;
  const res = await runStreets({ osm, origin, limits: { perWayTimeoutMs: 40, maxAttempts: 1 },
    open: async () => { await new Promise((r) => setTimeout(r, 150)); return editor({ close: async () => { closed++; } }); } });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(res.failed[0].reason, 'timeout');
  assert.equal(closed, 1);
});

const listen = (run) => new Promise((res) => { const s = createServer(run); s.listen(0, '127.0.0.1', () => res(s)); });
const call = (s, extra = {}) => fetch(`http://127.0.0.1:${s.address().port}/streets`, { method: 'POST', headers: { 'X-Service-Key': 'k' }, body: JSON.stringify({ osm: 'x', origin, ...extra }) });

test('a slow run keeps the stream alive with ping lines and /statusz shows it working', async () => {
  const s = await listen(async ({ onStreet }) => {
    await new Promise((r) => setTimeout(r, 250));
    await onStreet({ wayId: '100', glb: 'AA' });
    return { skipped: [], failed: [], stats: { converted: 1 } };
  });
  const run = call(s);
  await new Promise((r) => setTimeout(r, 120));
  const mid = await (await fetch(`http://127.0.0.1:${s.address().port}/statusz`, { headers: { 'X-Service-Key': 'k' } })).json();
  assert.equal(mid.busy, true);
  assert.equal((await fetch(`http://127.0.0.1:${s.address().port}/statusz`)).status, 401);
  const types = (await (await run).text()).trim().split('\n').map((l) => JSON.parse(l).type);
  assert.ok(types.filter((t) => t === 'ping').length >= 2, types.join());
  assert.deepEqual(types.filter((t) => t !== 'ping'), ['street', 'done']);
  assert.equal(statusz().busy, false);
  s.close();
});

test('a stray rejection during a run ends that run with a typed error instead of the process', async () => {
  const s = await listen(async ({ signal }) => {
    setTimeout(() => handleUnhandledRejection(new Error('boom')), 30);
    await new Promise((r) => signal.addEventListener('abort', r, { once: true }));
    throw signal.reason;
  });
  const lines = (await (await call(s)).text()).trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.type !== 'ping');
  assert.deepEqual(lines.map((l) => l.type), ['error']);
  assert.equal(lines[0].code, 'worker_error');
  assert.equal(statusz().busy, false, 'the worker is free for the next run');
  s.close();
});
