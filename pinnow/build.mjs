import {
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  cpSync,
  existsSync,
  rmSync
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const envPath = 'config/.env.pinnow';
if (!existsSync(envPath))
  {throw Error('Create config/.env.pinnow from config/.env.template first.');}
const config = Object.fromEntries(
  readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\s*[A-Z_][A-Z0-9_]*\s*=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [
        l.slice(0, i).trim(),
        l
          .slice(i + 1)
          .trim()
          .replace(/^["']|["']$/g, '')
      ];
    })
);
for (const key of [
  'FIREBASE_API_KEY',
  'FIREBASE_AUTH_DOMAIN',
  'FIREBASE_PROJECT_ID',
  'FIREBASE_STORAGE_BUCKET',
  'FIREBASE_MESSAGING_SENDER_ID',
  'FIREBASE_APP_ID'
]) {
  if (!config[key]) throw Error('Missing evaluation setting: ' + key);
}
if (
  ['dstreet-305604', 'dev-3dstreet'].includes(config.FIREBASE_PROJECT_ID) ||
  /dstreet-305604|dev-3dstreet/i.test(
    config.FIREBASE_AUTH_DOMAIN + ' ' + config.FIREBASE_STORAGE_BUCKET
  )
)
  {throw Error('Do not use upstream Firebase.');}
const result = spawnSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['run', 'dist'],
  { stdio: 'inherit', env: { ...process.env, DEPLOY_ENV: 'pinnow' } }
);
if (result.status !== 0) process.exit(result.status ?? 1);
const out = 'pinnow-dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const p of ['index.html', 'dist', 'assets', 'ui_assets', 'LICENSE'])
  {cpSync(p, path.join(out, p), { recursive: true });}
if (config.PINNOW_EMBED === 'true') {
  // Embedded build: A-Frame is served from this origin (no aframe.io CDN) and the
  // Google Fonts @import is dropped, so the frame makes no third-party requests.
  cpSync(
    'node_modules/aframe/dist/aframe-v1.8.0.min.js',
    path.join(out, 'dist/aframe-v1.8.0.min.js')
  );
  const html = path.join(out, 'index.html');
  writeFileSync(
    html,
    readFileSync(html, 'utf8').replace(
      'https://aframe.io/releases/1.8.0/aframe.min.js',
      '/dist/aframe-v1.8.0.min.js'
    )
  );
  for (const name of readdirSync(path.join(out, 'dist')).filter(
    (n) => n.endsWith('.js') || n.endsWith('.css')
  )) {
    const f = path.join(out, 'dist', name);
    if (/aframe-v/.test(name)) continue;
    const text = readFileSync(f, 'utf8');
    const next = text.replace(
      /@import url\((['"]?)https:\/\/fonts\.googleapis\.com[^)]*\);?/g,
      ''
    );
    if (next !== text) writeFileSync(f, next);
  }
  for (const css of ['dist/viewer-styles.css']) {
    const f = path.join(out, css);
    if (existsSync(f))
      {writeFileSync(
        f,
        readFileSync(f, 'utf8').replace(
          /@import url\([^)]*fonts\.googleapis\.com[^)]*\);?/g,
          ''
        )
      );}
  }
}
console.log(
  'Internal evaluation package: pinnow-dist. Run node pinnow/serve.mjs.'
);
