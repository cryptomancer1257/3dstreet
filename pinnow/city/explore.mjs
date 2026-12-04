import { openEditor } from './harness.mjs';
const ed = await openEditor();
const loaded = await ed.init(null);
console.log('loaded', JSON.stringify(loaded).slice(0, 200));
const src = await ed.source();
console.log(JSON.stringify(src.scene, null, 1).slice(0, 6000));
console.log(ed.problems.join('\n').slice(0, 800));
await ed.close();
