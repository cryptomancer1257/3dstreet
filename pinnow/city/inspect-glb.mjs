// Measures an exported GLB: bounds, triangle/mesh/material/texture counts, rigs. Used for export-fidelity evidence.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';

const r2 = (v) => Math.round(v * 100) / 100;

export async function inspectGlb(bytes) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(new Uint8Array(bytes));
  const root = doc.getRoot();
  const b = getBounds(root.listScenes()[0]);
  const tris = (m) =>
    m.listPrimitives().reduce((s, p) => s + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0);
  const meshes = root.listMeshes();
  return {
    bytes: bytes.length,
    bounds: { min: b.min.map(r2), max: b.max.map(r2), size: b.max.map((v, i) => r2(v - b.min[i])) },
    nodes: root.listNodes().length,
    meshes: meshes.length,
    triangles: Math.round(meshes.reduce((s, m) => s + tris(m), 0)),
    materials: root.listMaterials().length,
    textures: root.listTextures().length,
    textureBytes: root.listTextures().reduce((s, t) => s + (t.getImage()?.byteLength ?? 0), 0),
    skins: root.listSkins().length,
    animations: root.listAnimations().length,
    extensionsUsed: root.listExtensionsUsed().map((e) => e.extensionName)
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await inspectGlb(readFileSync(process.argv[2])), null, 1));
}
