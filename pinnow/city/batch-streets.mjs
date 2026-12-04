// Measures a batch of OSM ways converted into ONE scene: load, export, GLB, memory. Informs worker bounds.
import { readFileSync, writeFileSync } from 'node:fs';
import { openEditor } from './harness.mjs';
import { inspectGlb } from './inspect-glb.mjs';
import { parseOsmWays, streetEntitiesForWay, sceneDocument } from './osm-street-adapter.js';

const [osmPath, countArg, outDir = '/tmp/city-out'] = process.argv.slice(2);
const origin = { lat: 10.7770, lon: 106.7009 };
const ways = parseOsmWays(readFileSync(osmPath, 'utf8')).filter((w) => w.tags.highway);
const entities = []; const failed = []; let ok = 0;
for (const w of ways) {
  if (ok >= Number(countArg)) break;
  const r = streetEntitiesForWay(w, origin);
  if (!r.ok) { failed.push({ id: w.id, reason: r.reason }); continue; }
  entities.push(...r.entities); ok++;
}
console.log({ requested: countArg, converted: ok, failedSoft: failed.length });
const ed = await openEditor();
const t0 = Date.now();
await ed.init(sceneDocument(entities, 'batch'));
const loadMs = Date.now() - t0;
await ed.page.waitForTimeout(5000);
const heap = async () => ed.page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null));
const heapMb = await heap();
const t1 = Date.now();
const g = await ed.exportGlb();
const exportMs = Date.now() - t1;
const m = await inspectGlb(Buffer.from(g.glbBase64, 'base64'));
const rep = { converted: ok, failedSoft: failed, loadMs, exportMs, heapMbAfterLoad: heapMb, glb: m, warnings: g.warnings, problems: ed.problems.filter((p) => !/CORS|ERR_FAILED|xr-spatial|Permissions policy/.test(p)).slice(0, 10) };
writeFileSync(`${outDir}/batch-${countArg}.json`, JSON.stringify(rep, null, 1));
console.log(JSON.stringify(rep, null, 1));
await ed.close();
