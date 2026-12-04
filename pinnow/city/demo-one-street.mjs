// Phase 2 proof: ONE real OSM way -> native Managed Street -> editor -> GLB.
import { readFileSync, writeFileSync } from 'node:fs';
import { openEditor } from './harness.mjs';
import { inspectGlb } from './inspect-glb.mjs';
import { latLonToLocal } from '../../src/tested/osm-street-import.js';
import { parseOsmWays, streetEntitiesForWay, sceneDocument } from './osm-street-adapter.js';

const [osmPath, wayId, outDir = '/tmp/city-out'] = process.argv.slice(2);
const origin = { lat: 10.7770, lon: 106.7009 };
const ways = parseOsmWays(readFileSync(osmPath, 'utf8'));
const way = ways.find((w) => w.id === wayId);
if (!way) throw new Error('way not found ' + wayId);
const r = streetEntitiesForWay(way, origin);
if (!r.ok) throw new Error('adapter: ' + r.reason);
console.log('adapter', { lengthM: r.lengthM, width: r.street.width, controlPoints: r.points.length, segments: r.street.segments.map((s) => `${s.type}:${s.width}`) });
const doc = sceneDocument(r.entities);
writeFileSync(`${outDir}/scene-${wayId}.json`, JSON.stringify(doc, null, 1));

const ed = await openEditor();
const t0 = Date.now();
const loaded = await ed.init(doc);
console.log('loaded', loaded.entityCount, 'in', Date.now() - t0, 'ms');
await ed.page.waitForTimeout(8000);
await ed.page.screenshot({ path: `${outDir}/editor-${wayId}.png` });
const src = await ed.source();
writeFileSync(`${outDir}/roundtrip-${wayId}.json`, JSON.stringify(src.scene, null, 1));
console.log('roundtrip top-level entities', JSON.stringify(src.scene.data).length, 'bytes');
const t1 = Date.now();
const g = await ed.exportGlb();
console.log('glb', { bytes: g.glbBytes, filename: g.filename, warnings: g.warnings, ms: Date.now() - t1 });
const buf = Buffer.from(g.glbBase64, 'base64');
writeFileSync(`${outDir}/street-${wayId}.glb`, buf);
const m = await inspectGlb(buf);
// Fidelity: horizontal GLB bounds must sit inside the way's own bbox grown by half the street width (+ curb/ground margin).
const loc = way.nodes.map((n) => latLonToLocal(origin, n));
const pad = r.street.width / 2 + 2;
const exp = { x: [Math.min(...loc.map((p) => p.x)) - pad, Math.max(...loc.map((p) => p.x)) + pad], z: [Math.min(...loc.map((p) => p.z)) - pad, Math.max(...loc.map((p) => p.z)) + pad] };
const inside = m.bounds.min[0] >= exp.x[0] && m.bounds.max[0] <= exp.x[1] && m.bounds.min[2] >= exp.z[0] && m.bounds.max[2] <= exp.z[1];
const spans = way.nodes.length > 1;
const report = { wayId, tags: way.tags, adapter: { lengthM: r.lengthM, width: r.street.width, controlPoints: r.points.length, segments: r.street.segments.map((s) => `${s.type}:${s.width}`), facts: r.facts }, glb: m, expectedBoundsXZ: exp, boundsInsideWay: inside, exportMs: Date.now() - t1, exportWarnings: g.warnings, editorProblems: ed.problems.filter((p) => !/CORS|ERR_FAILED|xr-spatial|Permissions policy/.test(p)) };
writeFileSync(`${outDir}/report-${wayId}.json`, JSON.stringify(report, null, 1));
console.log('GLB', JSON.stringify(m), 'insideWayBounds=', inside);
console.log('problems:\n' + ed.problems.filter((p) => !/CORS|ERR_FAILED|xr-spatial/.test(p)).join('\n').slice(0, 1500));
await ed.close();
