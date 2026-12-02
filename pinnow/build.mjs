import { readFileSync, mkdirSync, cpSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const envPath = 'config/.env.pinnow';
if (!existsSync(envPath)) throw Error('Create config/.env.pinnow from config/.env.template first.');
const config = Object.fromEntries(readFileSync(envPath, 'utf8').split(/\r?\n/).filter(l=>/^\s*[A-Z_][A-Z0-9_]*\s*=/.test(l)).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim().replace(/^["']|["']$/g,'')];}));
for (const key of ['FIREBASE_API_KEY','FIREBASE_AUTH_DOMAIN','FIREBASE_PROJECT_ID','FIREBASE_STORAGE_BUCKET','FIREBASE_MESSAGING_SENDER_ID','FIREBASE_APP_ID']) {
 if (!config[key]) throw Error('Missing evaluation setting: '+key);
}
if (['dstreet-305604','dev-3dstreet'].includes(config.FIREBASE_PROJECT_ID) || /dstreet-305604|dev-3dstreet/i.test(config.FIREBASE_AUTH_DOMAIN+' '+config.FIREBASE_STORAGE_BUCKET)) throw Error('Do not use upstream Firebase.');
const result=spawnSync(process.platform==='win32'?'npm.cmd':'npm',['run','dist'],{stdio:'inherit',env:{...process.env,DEPLOY_ENV:'pinnow'}});
if(result.status!==0)process.exit(result.status??1);
const out='pinnow-dist';
rmSync(out,{recursive:true,force:true});mkdirSync(out,{recursive:true});
for(const p of ['index.html','dist','assets','ui_assets','LICENSE'])cpSync(p,path.join(out,p),{recursive:true});
console.log('Internal evaluation package: pinnow-dist. Run node pinnow/serve.mjs.');
