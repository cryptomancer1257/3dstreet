// Bounded street worker: OSM ways -> native Managed Streets -> one verified GLB per street.
//
// Every way is its own unit of work and its own verdict. A way that cannot become a street (too short, unsupported,
// timeout, crash, GLB that does not sit on the way) is reported with a reason and NOTHING else changes: the caller keeps
// the original OSM geometry for it. The browser is recycled every `recycleEvery` streets and after any failure, so one
// bad street cannot poison the rest or grow memory without bound.
import { createHash } from 'node:crypto';
import { openEditor } from './harness.mjs';
import { inspectGlb } from './inspect-glb.mjs';
import { optimizeGlb } from './optimize-glb.mjs';
import { parseOsmWays, sceneDocument, streetEntitiesForWay } from './osm-street-adapter.js';
import { latLonToLocal, localToLatLon } from '../../src/tested/osm-street-import.js';

export const DEFAULT_LIMITS = Object.freeze({
  maxWays: 250, // refuse a run larger than this instead of silently truncating
  maxOsmBytes: 40 * 1024 * 1024,
  perWayTimeoutMs: 90_000,
  recycleEvery: 20,
  maxRunMs: 25 * 60_000,
  maxGlbBytes: 12 * 1024 * 1024,
  maxAttempts: 2
});

// Ways the street's own cross-section already draws (sidewalks, crossings) or that have no ground footprint.
const NOT_A_STREET = new Set(['steps', 'proposed', 'construction', 'corridor', 'elevator', 'bus_stop', 'platform', 'raceway', 'services', 'rest_area']);
export function skipReason(tags) {
  if (!tags.highway) return 'not-a-highway';
  if (NOT_A_STREET.has(tags.highway)) return 'unsupported-class';
  if (tags.highway === 'footway' && ['crossing', 'sidewalk', 'traffic_island'].includes(tags.footway)) return 'drawn-by-street-section';
  if (tags.area === 'yes') return 'area-feature';
  if (['no', 'private'].includes(tags.access) && tags.highway === 'service') return 'private-service';
  return null;
}

// Failures a fresh browser may not repeat. Anything else is a verdict on the street itself.
const TRANSIENT = new Set(['timeout', 'error', 'browser_closed']);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
async function withTimeout(promise, ms, what) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${what} timed out after ${ms} ms`), { code: 'timeout' })), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Horizontal GLB bounds must sit inside the way's bbox grown by half the street width (+ curb/ground margin). */
export function boundsFitWay(bounds, localLine, widthM, slackM = 2) {
  const pad = widthM / 2 + slackM;
  const xs = localLine.map((p) => p.x);
  const zs = localLine.map((p) => p.z);
  const tol = 0.6; // the street's own ground skirt
  return (
    bounds.min[0] >= Math.min(...xs) - pad - tol && bounds.max[0] <= Math.max(...xs) + pad + tol &&
    bounds.min[2] >= Math.min(...zs) - pad - tol && bounds.max[2] <= Math.max(...zs) + pad + tol &&
    // and the street really spans the way: it must cover at least 60% of the way's own extent
    (bounds.max[0] - bounds.min[0]) + (bounds.max[2] - bounds.min[2]) >= 0.6 * ((Math.max(...xs) - Math.min(...xs)) + (Math.max(...zs) - Math.min(...zs)))
  );
}

/**
 * @param {{osm: string, origin: {lat:number, lon:number}, wayIds?: string[], limits?: object, log?: Function, openEditor?: Function}} input
 * @returns {Promise<{streets: Array, skipped: Array, failed: Array, stats: object}>}
 */
export async function runStreets({ osm, origin, wayIds = null, limits = {}, log = () => {}, open = openEditor, onStreet = null, signal }) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (Buffer.byteLength(osm) > lim.maxOsmBytes) throw Object.assign(new Error('osm too large'), { code: 'input_too_large' });
  const all = parseOsmWays(osm).filter((w) => !wayIds || wayIds.includes(w.id));
  const todo = [];
  const skipped = [];
  for (const w of all) {
    const why = skipReason(w.tags);
    if (why) { if (why !== 'not-a-highway') skipped.push({ wayId: w.id, reason: why }); continue; }
    const r = streetEntitiesForWay(w, origin);
    if (!r.ok) { skipped.push({ wayId: w.id, reason: r.reason }); continue; }
    todo.push({ way: w, adapt: r });
  }
  if (todo.length > lim.maxWays) throw Object.assign(new Error(`${todo.length} streets exceed the limit of ${lim.maxWays}`), { code: 'too_many_ways', count: todo.length });

  const streets = [];
  const failed = [];
  let converted = 0;
  const t0 = Date.now();
  let ed = null;
  let sinceOpen = 0;
  let browserStarts = 0;
  const close = async () => { if (ed) { try { await ed.close(); } catch { /* already gone */ } ed = null; } };
  const ensure = async (attempt) => {
    if (ed && sinceOpen >= lim.recycleEvery) await close();
    if (!ed) {
      const opened = await open({ signal });
      // The attempt may have timed out while the browser started: a late browser belongs to nobody, so it is closed here.
      if (attempt.aborted) { await opened.close().catch(() => {}); attempt.throwIfAborted(); }
      ed = opened; sinceOpen = 0; browserStarts++;
    } else await ed.fresh();
    return ed;
  };

  const convertWay = async (way, adapt, started) => {
    // `editor` and `attempt` belong to ONE attempt: when it times out it stops instead of driving the next way's editor.
    const attemptCtl = new AbortController();
    const attempt = attemptCtl.signal;
    const onRunAbort = () => attemptCtl.abort(signal.reason);
    signal?.addEventListener('abort', onRunAbort, { once: true });
    let result;
    try {
      result = await withTimeout((async () => {
        const editor = await ensure(attempt);
        attempt.throwIfAborted();
        sinceOpen++;
        const doc = sceneDocument(adapt.entities, adapt.street.name);
        await editor.init(doc);
        attempt.throwIfAborted();
        await editor.page.waitForTimeout(1500); // generated children (segments, clones) settle after `loaded`
        const src = await editor.source();
        attempt.throwIfAborted();
        const g = await editor.exportGlb('premium', Math.max(5000, lim.perWayTimeoutMs));
        return { src, g };
      })(), Math.min(lim.perWayTimeoutMs, Math.max(1, lim.maxRunMs - (Date.now() - t0))), `way ${way.id}`);
    } finally {
      attemptCtl.abort(); // stops work that outlived its timeout
      signal?.removeEventListener('abort', onRunAbort);
    }
    const rawGlb = Buffer.from(result.g.glbBase64, 'base64');
    const glb = (await optimizeGlb(rawGlb)).glb;
    if (glb.length > lim.maxGlbBytes) throw Object.assign(new Error(`glb ${glb.length} bytes over limit`), { code: 'glb_too_large' });
    const m = await inspectGlb(glb);
    const line = way.nodes.map((n) => latLonToLocal(origin, n));
    if (m.triangles === 0) throw Object.assign(new Error('empty glb'), { code: 'empty_glb' });
    if (!boundsFitWay(m.bounds, line, adapt.street.width)) throw Object.assign(new Error('glb does not sit on the way'), { code: 'geometry_mismatch' });
    const native = Buffer.from(JSON.stringify(result.src.scene));
    return {
      wayId: way.id, name: adapt.street.name, class: adapt.facts.class, lengthM: adapt.lengthM, widthM: adapt.street.width,
      facts: adapt.facts,
      // The registry's corridor: centreline [lat, lng] (at most 64 points) and full street width in metres.
      corridor: { centerline: adapt.points.map((p) => { const g = localToLatLon(origin, p); return [Math.round(g.lat * 1e7) / 1e7, Math.round(g.lon * 1e7) / 1e7]; }), widthM: adapt.street.width },
      native: native.toString('base64'), nativeSha256: sha256(native),
      glb: glb.toString('base64'), glbSha256: sha256(glb),
      metrics: { glbBytes: glb.length, rawGlbBytes: rawGlb.length, triangles: m.triangles, meshes: m.meshes, materials: m.materials, textures: m.textures, skins: m.skins, elapsedMs: Date.now() - started },
      warnings: result.g.warnings || []
    };
  };

  try {
    for (const { way, adapt } of todo) {
      signal?.throwIfAborted();
      if (Date.now() - t0 > lim.maxRunMs) { failed.push({ wayId: way.id, reason: 'run-budget-exhausted' }); continue; }
      const started = Date.now();
      // A browser that stalls (a busy machine, a crashed tab) is a transient failure: the way is tried once more in a fresh
      // browser. A verdict about the street itself (empty, off the way, too large) is final: the same input gives it again.
      let attempts = 0;
      for (;;) {
        attempts++;
        try {
          const item = await convertWay(way, adapt, started);
          item.metrics.attempts = attempts;
          converted++;
          // A streaming caller takes each street as it is done and nothing is kept here (a city must not be held in memory).
          if (onStreet) await onStreet(item); else streets.push(item);
          log({ wayId: way.id, ok: true, ms: Date.now() - started, attempts });
          break;
        } catch (e) {
          await close(); // a failed or hung page is never reused
          signal?.throwIfAborted();
          if (attempts < lim.maxAttempts && TRANSIENT.has(e.code || 'error') && Date.now() - t0 < lim.maxRunMs) continue;
          failed.push({ wayId: way.id, reason: e.code || 'error', message: String(e.message).slice(0, 200), attempts });
          log({ wayId: way.id, ok: false, reason: e.code || 'error', message: String(e.message).slice(0, 160), ms: Date.now() - started, attempts });
          break;
        }
      }
    }
  } finally {
    await close();
  }
  return {
    streets, skipped, failed,
    stats: { candidates: all.length, converted, skipped: skipped.length, failed: failed.length, browserStarts, elapsedMs: Date.now() - t0, limits: lim }
  };
}
