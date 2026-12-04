// Drives the built PINNOW embed editor (pinnow-dist) in headless Chromium through its postMessage bridge, the way the
// PINNOW host does. Used by the OSM -> managed-street adapter demo and its acceptance run.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = path.join(root, 'pinnow-dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

export function serveDist(port) {
  const server = http.createServer((req, res) => {
    let p = path.join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(dist)) { res.writeHead(403).end(); return; }
    if (!existsSync(p) || statSync(p).isDirectory()) p = path.join(dist, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
    res.end(readFileSync(p));
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

const HOST_PAGE = (engine) => `<!doctype html><meta charset=utf-8><iframe id=f src="${engine}" style="width:1280px;height:800px;border:0" allow="fullscreen"></iframe>
<script>
const CH='pinnow.street', V=1, f=document.getElementById('f');
const waiters=[]; window.log=[];
addEventListener('message',e=>{ if(e.source!==f.contentWindow||!e.data||e.data.channel!==CH)return; log.push(e.data.type);
  const d=e.data; if(d.glb instanceof ArrayBuffer){ const u=new Uint8Array(d.glb); let b=''; for(let i=0;i<u.length;i+=32768)b+=String.fromCharCode.apply(null,u.subarray(i,i+32768)); d.glbBase64=btoa(b); d.glb=null; d.glbBytes=u.length; }
  for(const w of [...waiters]) if(w.pred(d)){waiters.splice(waiters.indexOf(w),1);w.res(d);} });
window.wait=(pred,ms=120000)=>new Promise((res,rej)=>{const w={pred,res};waiters.push(w);setTimeout(()=>rej(new Error('timeout waiting for bridge message; saw '+log.join(','))),ms);});
window.send=(m)=>f.contentWindow.postMessage({channel:CH,v:V,...m},'${engine}');
</script>`;

/** Opens the editor inside a host page whose origin is on the build's PINNOW_PARENT_ORIGINS. */
export async function openEditor({ enginePort = 3344, hostPort = 3399, headless = true } = {}) {
  const engine = `http://127.0.0.1:${enginePort}`;
  const server = await serveDist(enginePort);
  const browser = await chromium.launch({ headless, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`[pageerror] ${String(e).slice(0, 300)}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`[console.error] ${m.text().slice(0, 300)}`); });
  await page.route(`http://127.0.0.1:${hostPort}/**`, (r) => r.fulfill({ contentType: 'text/html', body: HOST_PAGE(engine) }));
  await page.goto(`http://127.0.0.1:${hostPort}/`);
  await page.evaluate(() => window.wait((m) => m.type === 'ready'));
  const frame = page.frames().find((f) => f.url().startsWith(engine));
  return {
    page, frame, problems,
    async init(scene, extra = {}) {
      const loaded = page.evaluate(() => window.wait((m) => m.type === 'loaded'));
      await page.evaluate((m) => window.send(m), { type: 'init', scene, readOnly: false, projectId: 'harness', geo: null, ...extra });
      return loaded;
    },
    async source() {
      const id = 'src' + Math.random();
      const r = page.evaluate((id) => window.wait((m) => m.type === 'source' && m.requestId === id), id);
      await page.evaluate((id) => window.send({ type: 'request-source', requestId: id }), id);
      return r;
    },
    async exportGlb() {
      const id = 'glb' + Math.random();
      const r = page.evaluate((id) => window.wait((m) => (m.type === 'glb' || m.type === 'error') && m.requestId === id, 240000), id);
      await page.evaluate((id) => window.send({ type: 'export-glb', requestId: id }), id);
      const m = await r;
      if (m.type === 'error') throw new Error(`export failed: ${m.code} ${m.message}`);
      return m;
    },
    async close() { await browser.close(); server.close(); }
  };
}
