import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
if(!existsSync(path.join(root,'pinnow-dist/index.html')))throw Error('Run node pinnow/build.mjs first.');
const bin=path.join(root,'node_modules/serve/build/main.js');
const child=spawn(process.execPath,[bin,'pinnow-dist','--single','--listen','tcp://127.0.0.1:3333'],{cwd:root,stdio:'inherit'});
child.on('exit',code=>process.exitCode=code??1);
