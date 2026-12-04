// Standard-profile GLB optimisation for a street: merge duplicate materials/textures, drop unused data and cap
// texture size. No extensions are introduced (no webp/KTX2/Draco) so every viewer and the server's GLB check accept it.
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, textureCompress } from '@gltf-transform/functions';
import sharp from 'sharp';

export const MAX_TEXTURE_PX = 512;

export async function optimizeGlb(bytes, { maxTexturePx = MAX_TEXTURE_PX } = {}) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(new Uint8Array(bytes));
  await doc.transform(dedup(), prune(), textureCompress({ encoder: sharp, resize: [maxTexturePx, maxTexturePx] }));
  const out = Buffer.from(await io.writeBinary(doc));
  return { glb: out, before: bytes.length, after: out.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await optimizeGlb(readFileSync(process.argv[2]));
  writeFileSync(process.argv[3], r.glb);
  console.log(JSON.stringify({ before: r.before, after: r.after }));
}
