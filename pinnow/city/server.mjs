// HTTP street worker: POST /streets {osm, origin, wayIds?, limits?} -> NDJSON stream, one line per outcome.
//
//   {"type":"street", ...}   a converted street (native scene + GLB, base64) -- sent as soon as it is done
//   {"type":"skip", "wayId", "reason"}     the way is not a street; the caller keeps its OSM geometry
//   {"type":"fail", "wayId", "reason"}     the conversion failed; the caller keeps its OSM geometry
//   {"type":"done", "stats"}               always the last line of a run that completed
//
//   {"type":"ping"}                        every few seconds while a run is alive; silence means a hung process
//
// A stream that ends without "done" is an interrupted run: the caller must treat every way without an outcome as failed.
// One run at a time (a headless editor is heavy); a second request is answered 429 and may be retried.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { DEFAULT_LIMITS, runStreets } from './street-worker.mjs';
import { assertWorkerRuntime } from './harness.mjs';

const PORT = Number(process.env.PORT || 8080);
const KEY = process.env.STREET_WORKER_KEY || '';
const MAX_BODY = DEFAULT_LIMITS.maxOsmBytes + 64 * 1024;
// Callers may only tighten the limits, never raise them past what this instance was sized for.
const CEILING = { ...DEFAULT_LIMITS, maxRunMs: Number(process.env.MAX_RUN_MS || DEFAULT_LIMITS.maxRunMs) };

const authorised = (req) => {
  const got = Buffer.from(String(req.headers['x-service-key'] || ''));
  const want = Buffer.from(KEY);
  return KEY !== '' && got.length === want.length && timingSafeEqual(got, want);
};
const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

function clampLimits(asked = {}) {
  const out = {};
  for (const k of Object.keys(CEILING)) if (Number.isFinite(asked[k]) && asked[k] > 0) out[k] = Math.min(asked[k], CEILING[k]);
  return out;
}

async function readBody(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413, code: 'input_too_large' });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

let busy = false;
const PING_MS = Number(process.env.PING_MS || 5000);
const started = Date.now();
// Counters for /statusz: what the worker has done and what the current run is doing, for the operator.
const stats = { runs: 0, converted: 0, failed: 0, skipped: 0, interrupted: 0, unhandled: 0, current: null, last: null };
const note = (msg, extra = {}) => console.log(JSON.stringify({ msg, ...extra }));

export function statusz() {
  const m = process.memoryUsage();
  return { ok: true, busy, uptimeS: Math.round((Date.now() - started) / 1000), rssMb: Math.round(m.rss / 1048576), heapMb: Math.round(m.heapUsed / 1048576), ...stats,
    current: stats.current && { ...stats.current, elapsedMs: Date.now() - stats.current.startedAt } };
}

// Set while a run is alive so a stray rejection ends that run (reported, retryable) instead of the whole process.
let abortCurrent = null;
export function handleUnhandledRejection(reason) {
  stats.unhandled++;
  note('unhandled rejection', { error: String(reason?.stack || reason).slice(0, 600) });
  abortCurrent?.(Object.assign(new Error('the worker hit an unexpected error'), { code: 'worker_error' }));
}
export function installProcessHandlers() {
  process.on('unhandledRejection', handleUnhandledRejection);
  // State after an uncaught exception is unknown: exit and let the container's restart policy bring a clean worker back.
  process.on('uncaughtException', (error) => { note('uncaught exception', { error: String(error?.stack || error).slice(0, 600) }); process.exit(1); });
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { note('shutting down', { signal: sig }); process.exit(0); });
}

// A refusal of the input is not an interrupted run.
const isRefusal = (e) => e?.code === 'too_many_ways' || e?.code === 'input_too_large';

export function createServer(run = runStreets) {
  return http.createServer(async (req, res) => {
    // /ready is the same probe under a name Cloud Run's frontend does not swallow (it answers paths ending in "z" itself).
    if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/ready')) return send(res, 200, { ok: true, busy });
    if (req.method === 'GET' && req.url === '/statusz') return authorised(req) ? send(res, 200, statusz()) : send(res, 401, { code: 'unauthorised' });
    if (req.method !== 'POST' || req.url !== '/streets') return send(res, 404, { code: 'not_found' });
    if (!authorised(req)) return send(res, 401, { code: 'unauthorised' });
    if (busy) {
      req.resume();
      return send(res, 429, { code: 'busy', error: 'a run is already in progress' });
    }
    busy = true;
    const runAbort = new AbortController();
    let pinger = null;
    abortCurrent = (reason) => runAbort.abort(reason);
    res.on('close', () => { if (!res.writableEnded) runAbort.abort(); });
    try {
      let input;
      try { input = JSON.parse(await readBody(req)); } catch (e) { return send(res, e.status || 400, { code: e.code || 'bad_request', error: String(e.message) }); }
      const { osm, origin, wayIds = null } = input || {};
      if (typeof osm !== 'string' || !Number.isFinite(origin?.lat) || !Number.isFinite(origin?.lon)) return send(res, 400, { code: 'bad_request', error: 'osm and origin{lat,lon} are required' });
      if (wayIds !== null && !(Array.isArray(wayIds) && wayIds.every((w) => /^\d+$/.test(String(w))))) return send(res, 400, { code: 'bad_request', error: 'wayIds must be numeric ids' });

      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      const line = (o) => new Promise((ok) => {
        // Only a closed connection suppresses the line: a run aborted by the worker itself still reports why it ended.
        if (res.destroyed || res.writableEnded) return ok();
        const finish = () => { res.off('close', finish); ok(); };
        res.once('close', finish);
        res.write(JSON.stringify(o) + '\n', finish);
      });
      stats.runs++;
      stats.current = { startedAt: Date.now(), features: wayIds ? wayIds.length : null, converted: 0 };
      pinger = setInterval(() => { if (!res.destroyed && !res.writableEnded) res.write('{"type":"ping"}\n'); }, PING_MS);
      try {
        const out = await run({
          osm, origin, wayIds: wayIds && wayIds.map(String), limits: clampLimits(input.limits), signal: runAbort.signal,
          onStreet: async (s) => {
            runAbort.signal.throwIfAborted();
            stats.converted++;
            if (stats.current) stats.current.converted++;
            await line({ type: 'street', ...s });
          }
        });
        stats.failed += out.failed.length;
        stats.skipped += out.skipped.length;
        for (const s of out.skipped) await line({ type: 'skip', ...s });
        for (const f of out.failed) await line({ type: 'fail', ...f });
        await line({ type: 'done', stats: out.stats });
      } catch (e) {
        // Input refused before any work (too many ways, too large), or a run that died: a single typed error line and no "done".
        const reason = runAbort.signal.reason?.code ? runAbort.signal.reason : e;
        if (!isRefusal(reason)) stats.interrupted++;
        note('run ended with an error', { code: reason.code || 'error', message: String(reason.message).slice(0, 200) });
        await line({ type: 'error', code: reason.code || 'error', message: String(reason.message).slice(0, 200), count: reason.count });
      }
      res.end();
    } finally {
      clearInterval(pinger);
      abortCurrent = null;
      stats.last = stats.current && { ...stats.current, elapsedMs: Date.now() - stats.current.startedAt, finishedAt: new Date().toISOString() };
      stats.current = null;
      busy = false;
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!KEY) { console.error('STREET_WORKER_KEY is required'); process.exit(1); }
  assertWorkerRuntime();
  installProcessHandlers();
  createServer().listen(PORT, '0.0.0.0', () => console.log(JSON.stringify({ msg: 'street-worker listening', port: PORT })));
}
