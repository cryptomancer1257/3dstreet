// Spatial partition of STATIC AR-ready user geometry. Preserve mesh/material
// transforms, do not clip triangles, and do not silently omit any mesh.
const MiB=1024*1024;
export const cellSize=200;
export function geoOffset(lat,lng,north,east){
  if(![lat,lng,north,east].every(Number.isFinite)||Math.abs(lat)>80||Math.abs(lng)>180||
    Math.hypot(north,east)>2500)throw Error('Scene exceeds the supported local geographic extent.');
  const phi=lat*Math.PI/180, a=6378137, e2=0.00669437999014;
  const d=Math.sqrt(1-e2*Math.sin(phi)**2);
  const M=a*(1-e2)/d**3,N=a/d;
  return {lat:lat+north/M*180/Math.PI,lng:((lng+east/(N*Math.cos(phi))*180/Math.PI+540)%360)-180};
}
export function groupSpatialBounds(bounds){
  const groups=new Map();
  for(const [index,b] of bounds.entries()){
    if(![...b.min,...b.max].every(Number.isFinite))throw Error('Invalid mesh bounds.');
    if(b.min.some((v,i)=>v>b.max[i]))throw Error('Invalid mesh bounds.');
    if(Math.max(b.max[0]-b.min[0],b.max[2]-b.min[2])>400 ||
      Math.hypot(Math.max(Math.abs(b.min[0]),Math.abs(b.max[0])),Math.max(Math.abs(b.min[2]),Math.abs(b.max[2])))>2000)
      throw Error('A mesh is too large to partition without clipping. Split it in the editor first.');
    const north=Math.floor((b.min[0]+b.max[0])/2/cellSize)*cellSize+cellSize/2;
    const east=Math.floor((b.min[2]+b.max[2])/2/cellSize)*cellSize+cellSize/2;
    const key=north+':'+east;
    if(!groups.has(key))groups.set(key,{north,east,indices:[]});
    groups.get(key).indices.push(index);
  }
  return [...groups.values()];
}

export async function partitionPinnowScene(blob,geo){
  if(!(blob instanceof Blob)||blob.size>48*MiB)throw Error('Scene exceeds 48 MiB preparation limit.');
  const [{WebIO},{ALL_EXTENSIONS},{flatten,getBounds,prune,dedup}, {addGLBMetadata}]=await Promise.all([
    import('@gltf-transform/core'),import('@gltf-transform/extensions'),
    import('@gltf-transform/functions'),import('../components/modals/ScreenshotModal/gltfTransforms')
  ]);
  const io=new WebIO().registerExtensions(ALL_EXTENSIONS);
  const doc=await io.readBinary(new Uint8Array(await blob.arrayBuffer()));
  const root=doc.getRoot();
  if(root.listScenes().length!==1||root.listAnimations().length||root.listSkins().length||
    root.listMeshes().some(m=>m.listPrimitives().some(p=>p.listTargets().length))||
    root.listExtensionsUsed().some(e=>e.extensionName==='EXT_mesh_gpu_instancing'))
    throw Error('Only single-scene static non-instanced geometry can be partitioned.');
  await doc.transform(flatten());
  const scene=root.listScenes()[0];
  const nodes=scene.listChildren().filter(n=>n.getMesh());
  if(nodes.length===0||nodes.length>2000||nodes.some(n=>n.listChildren().length)||
    root.listNodes().filter(n=>n.getMesh()).length!==nodes.length)
    throw Error('Scene hierarchy cannot be partitioned safely.');
  const groups=groupSpatialBounds(nodes.map(n=>getBounds(n)));
  if(groups.length<2||groups.length>8)throw Error('Partition requires 2–8 occupied 200 m cells. Export a smaller region.');
  const flattened=await io.writeBinary(doc), results=[];
  let total=0;
  for(const g of groups){
    const part=await io.readBinary(flattened), local=part.getRoot().listScenes()[0];
    const children=local.listChildren().filter(n=>n.getMesh()),keep=new Set(g.indices);
    if(children.length!==nodes.length)throw Error('Mesh serialization changed the scene hierarchy.');
    children.forEach((n,i)=>{
      if(!keep.has(i)){local.removeChild(n);n.dispose();return;}
      const t=n.getTranslation();n.setTranslation([t[0]-g.north,t[1],t[2]-g.east]);
    });
    // Drop nonmesh camera/light scene nodes from the city asset.
    for(const n of local.listChildren())if(!n.getMesh()){local.removeChild(n);n.dispose();}
    await part.transform(prune(),dedup());
    const origin=geoOffset(geo.latitude,geo.longitude,g.north,g.east);
    // Remove old packet before attaching the rebased origin.
    const extension=part.getRoot().listExtensionsUsed().find(e=>e.extensionName==='KHR_xmp_json_ld');
    extension?.dispose();
    const bytes=await io.writeBinary(part);
    const anchored=await addGLBMetadata(bytes,{latitude:origin.lat,longitude:origin.lng,orientation:270});
    const file=new Blob([anchored],{type:'model/gltf-binary'});
    total+=file.size;
    if(file.size>8*MiB||total>24*MiB)throw Error('Partition exceeds 8 MiB per cell or 24 MiB total. Simplify the source.');
    results.push({blob:file,lat:origin.lat,lng:origin.lng,north:g.north,east:g.east,meshCount:g.indices.length});
  }
  return results;
}
