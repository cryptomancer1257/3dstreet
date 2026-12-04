// CLI: node run-streets.mjs <area.osm> <outDir> [maxWays] [wayId,wayId,...]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { runStreets } from './street-worker.mjs';
const [osmPath, outDir, maxWays, ids] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const origin = { lat: 10.7770, lon: 106.7009 };
const res = await runStreets({
  osm: readFileSync(osmPath, 'utf8'), origin, wayIds: ids ? ids.split(',') : null,
  limits: { ...(maxWays ? { maxWays: Number(maxWays) } : {}), ...(process.env.MAX_RUN_MS ? { maxRunMs: Number(process.env.MAX_RUN_MS) } : {}), ...(process.env.PER_WAY_MS ? { perWayTimeoutMs: Number(process.env.PER_WAY_MS) } : {}) },
  log: (e) => console.log(JSON.stringify(e))
});
for (const s of res.streets) { writeFileSync(`${outDir}/${s.wayId}.glb`, Buffer.from(s.glb, 'base64')); writeFileSync(`${outDir}/${s.wayId}.scene.json`, Buffer.from(s.native, 'base64')); }
const slim = { ...res, streets: res.streets.map(({ glb, native, ...rest }) => rest) };
writeFileSync(`${outDir}/report.json`, JSON.stringify(slim, null, 1));
console.log(JSON.stringify(slim.stats), 'failed', JSON.stringify(slim.failed));
