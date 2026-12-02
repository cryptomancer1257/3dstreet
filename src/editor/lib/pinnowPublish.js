import { generateGlbBlob } from './exportUtils';
import { makePinnowLod } from './pinnowLod';
import { partitionPinnowScene } from './pinnowPartition';

export function pinnowPublishUrl(raw) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if ((u.protocol !== 'https:' && !(local && u.protocol === 'http:')) ||
        u.username || u.password || u.search || u.hash || u.pathname !== '/spatial-publish') return null;
    return u;
  } catch { return null; }
}

// The caller must enforce the existing 3DStreet export entitlement.
export async function publishToPinnow(raw, name = '3DStreet scene', partition = false) {
  const target = pinnowPublishUrl(raw);
  if (!target) throw Error('PINNOW publishing is not configured.');
  const geo = document.getElementById('reference-layers')?.getAttribute('street-geo');
  if (!geo || !Number.isFinite(geo.latitude) || !Number.isFinite(geo.longitude) ||
      Math.abs(geo.latitude)>85 || Math.abs(geo.longitude)>180) throw Error('Set a geographic scene origin first.');
  const sceneOrigin = {latitude:geo.latitude,longitude:geo.longitude};
  const nonce = crypto.randomUUID();
  target.hash = new URLSearchParams({nonce}).toString();
  // Must happen synchronously inside the user's click, before export awaits.
  const popup = window.open(target.href, 'pinnow-publish-' + nonce, 'popup,width=660,height=820');
  if (!popup) throw Error('Allow the PINNOW publishing popup.');
  let blob, lowBlob, parts, ready = false, sent = false, timer, poll, listener;
  try {
    return await new Promise((resolve,reject) => {
      const send = () => {
        if (!ready || (!blob && !parts) || sent) return;
        sent = true;
        popup.postMessage({type:'pinnow:scene', nonce, blob, lowBlob, parts, name:String(name).slice(0,200)},target.origin);
      };
      listener = (e) => {
        if(e.origin !== target.origin || e.source !== popup || e.data?.nonce !== nonce) return;
        if(e.data.type === 'pinnow:ready'){ready=true;send();}
        if(e.data.type === 'pinnow:published' && e.data.id === nonce && sent) resolve(e.data.id);
        if(e.data.type === 'pinnow:error') reject(Error('PINNOW rejected the scene. Check the review window.'));
      };
      window.addEventListener('message',listener);
      timer=setTimeout(()=>reject(Error('Publishing session expired. Check PINNOW before retrying.')), 10*60*1000);
      poll=setInterval(()=>{if(popup.closed)reject(Error('Publishing window closed. Check PINNOW before retrying.'));},1000);
      // AR-ready exports only user layers, not the basemap.
      void generateGlbBlob(true).then(async result=>{
        if(result.uvTransformSkipped) throw Error('AR-ready texture conversion failed.');
        if(!result.blob) throw Error('GLB export failed.');
        if(partition){
          const prepared=await partitionPinnowScene(result.blob,sceneOrigin);
          const complete=[];
          let bytes=0;
          for(const part of prepared){
            const lod=await makePinnowLod(part.blob);
            bytes+=part.blob.size;
            complete.push({...part,lowBlob:lod});
          }
          // Limit aggregate multipart request, keeping original geometry.
          for(const part of complete){
            if(part.lowBlob && bytes+part.lowBlob.size<=24*1024*1024)bytes+=part.lowBlob.size;
            else part.lowBlob=null;
          }
          parts=complete; // expose only the fully prepared batch to the popup
        }else{
          if(result.blob.size>8*1024*1024)throw Error('Scene exceeds 8 MiB. Select partitioned publishing or simplify the scene.');
          lowBlob=await makePinnowLod(result.blob);blob=result.blob;
        }
        send();
      }).catch(reject);
    });
  } finally {
    clearTimeout(timer);clearInterval(poll);
    if(listener)window.removeEventListener('message',listener);
  }
}
