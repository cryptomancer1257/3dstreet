// PINNOW optional reduced geometry variant. Existing library dependencies only.
export async function makePinnowLod(blob) {
  if (!(blob instanceof Blob) || blob.size > 8*1024*1024) return null;
  try {
    const [{WebIO}, {ALL_EXTENSIONS}, {weld,simplify,dedup,prune}, {MeshoptSimplifier}] = await Promise.all([
      import('@gltf-transform/core'), import('@gltf-transform/extensions'),
      import('@gltf-transform/functions'), import('meshoptimizer')
    ]);
    await MeshoptSimplifier.ready;
    const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
    const document = await io.readBinary(new Uint8Array(await blob.arrayBuffer()));
    const root = document.getRoot();
    // Avoid destructive processing of dynamic assets; this MVP is static city geometry.
    if (root.listAnimations().length || root.listSkins().length ||
        root.listMeshes().some(m=>m.listPrimitives().some(p=>p.listTargets().length))) return null;
    await document.transform(weld(), simplify({simplifier:MeshoptSimplifier,
      ratio:0.35,error:0.003,lockBorder:true}), dedup(), prune());
    const bytes = await io.writeBinary(document);
    if (bytes.byteLength > 2*1024*1024 || bytes.byteLength >= blob.size*0.85) return null;
    return new Blob([bytes], {type:'model/gltf-binary'});
  } catch (error) {
    console.warn('Optional PINNOW LOD generation failed',error);
    return null;
  }
}
