// Drives the built PINNOW embed editor (pinnow-dist) in headless Chromium through its postMessage bridge, the way the
// PINNOW host does. Used by the OSM -> managed-street adapter demo and its acceptance run.
import http from 'node:http';
import { accessSync, constants, createReadStream, readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = path.join(root, 'pinnow-dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

export function assertWorkerRuntime() {
  accessSync(path.join(dist, 'index.html'), constants.R_OK);
  accessSync(path.join(dist, 'dist/aframe-street-component.js'), constants.R_OK);
  accessSync(path.join(dist, 'assets/materials/asphalt_Base_Color.jpg'), constants.R_OK);
  accessSync(chromium.executablePath(), constants.X_OK);
}

// What Playwright says when Chromium dies under a call. The worker names it, so a dead browser is never reported as a slow one.
const GONE = /has been closed|Target (page|closed|crashed)|Execution context was destroyed|browser has disconnected|page crashed|Connection closed/i;
export const isBrowserGone = (e) => GONE.test(String(e?.message ?? e));
const browserClosed = (cause) => Object.assign(new Error(`the browser closed during the conversion: ${String(cause?.message ?? cause).split('\n')[0].slice(0, 160)}`), { code: 'browser_closed' });

export function serveDist(port) {
  const server = http.createServer((req, res) => {
    let p = path.join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(dist + path.sep)) { res.writeHead(403).end(); return; }
    if (p === dist + path.sep) p = path.join(dist, 'index.html');
    if (!existsSync(p) || !statSync(p).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
    createReadStream(p).pipe(res);
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server)); });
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
// enginePort 0 asks the OS for a free port, so a leftover server or a second worker never blocks the next conversion. The host
// origin is intercepted inside the browser and never listens, so it can stay fixed.
export async function openEditor({ enginePort = 0, hostPort = 3399, headless = true, signal } = {}) {
  signal?.throwIfAborted();
  const server = await serveDist(enginePort);
  const engine = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] }).catch((error) => {
    server.close();
    throw error;
  });
  const close = async () => {
    signal?.removeEventListener('abort', abortBrowser);
    server.close();
    await browser.close().catch(() => {});
  };
  const abortBrowser = () => void close();
  signal?.addEventListener('abort', abortBrowser, { once: true });
  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  // Rejects the moment Chromium disappears, so a call waits for the browser's death instead of its own long timeout.
  let markGone;
  const gone = new Promise((_, reject) => { markGone = reject; });
  gone.catch(() => {});
  browser.on('disconnected', () => markGone(browserClosed('the browser disconnected')));
  const guard = async (op) => {
    try { return await Promise.race([op, gone]); } catch (e) {
      if (e?.code) throw e;
      throw isBrowserGone(e) ? browserClosed(e) : e;
    }
  };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  // Keep upstream URLs in the native editor, but resolve assets from the pinned checkout.
  await ctx.route((url) => url.origin !== engine, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'assets.3dstreet.app' || !['https:', 'http:'].includes(url.protocol)) return route.abort();
    const file = path.join(dist, 'assets', decodeURIComponent(url.pathname));
    if (!file.startsWith(path.join(dist, 'assets') + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({ path: file, contentType: TYPES[path.extname(file)] || 'application/octet-stream',
      headers: { 'access-control-allow-origin': engine } });
  });
  const problems = [];
  const api = { page: null, frame: null, problems };
  // The embed accepts one project per page instance. A navigation inside the same page leaves the previous WebGL scene and its
  // GPU process busy, so every unit of work gets a NEW page and the old one is closed (assets stay cached by the browser).
  const openPage = async () => {
    const page = await ctx.newPage();
    page.on('crash', () => markGone(browserClosed('the page crashed')));
    page.on('pageerror', (e) => problems.push(`[pageerror] ${String(e).slice(0, 300)}`));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`[console.error] ${m.text().slice(0, 300)}`); });
    await page.route(`http://127.0.0.1:${hostPort}/**`, (r) => r.fulfill({ contentType: 'text/html', body: HOST_PAGE(engine) }));
    await page.goto(`http://127.0.0.1:${hostPort}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.log.includes('ready'), null, { timeout: 60000 });
    api.page = page;
    api.frame = page.frames().find((f) => f.url().startsWith(engine));
  };
  try {
    await openPage();
  } catch (error) {
    await close();
    throw error;
  }
  Object.assign(api, {
    async fresh() {
      const old = api.page;
      problems.length = 0;
      await openPage();
      await old.close({ runBeforeUnload: false }).catch(() => {});
    },
    async init(scene, extra = {}) {
      const [loaded] = await guard(Promise.all([
        api.page.evaluate(() => window.wait((m) => m.type === 'loaded')),
        api.page.evaluate((m) => window.send(m), { type: 'init', scene, readOnly: false, projectId: 'harness', geo: null, ...extra })
      ]));
      return loaded;
    },
    async source() {
      const id = 'src' + Math.random();
      const [r] = await guard(Promise.all([
        api.page.evaluate((id) => window.wait((m) => m.type === 'source' && m.requestId === id), id),
        api.page.evaluate((id) => window.send({ type: 'request-source', requestId: id }), id)
      ]));
      return r;
    },
    async exportGlb(profile, timeoutMs = 240000) {
      const id = 'glb' + Math.random();
      const [m] = await guard(Promise.all([
        api.page.evaluate(([id, ms]) => window.wait((m) => (m.type === 'glb' || m.type === 'error') && m.requestId === id, ms), [id, timeoutMs]),
        api.page.evaluate(({ id, profile }) => window.send({ type: 'export-glb', requestId: id, profile }), { id, profile })
      ]));
      if (m.type === 'error') throw Object.assign(new Error(`export failed: ${m.code} ${m.message}`), { code: 'export_failed' });
      return m;
    },
    close
  });
  return api;
}
