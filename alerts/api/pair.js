// The server holds one short-lived pairing request. Neither notification
// content nor the VAPID private key passes through this endpoint.
import {get,put,del} from '@vercel/blob';
import {timingSafeEqual,createHash} from 'node:crypto';

const file='pairing/current.json';
const storage={
  async read() {
    const res=await get(file,{access:'private',useCache:false});
    if(!res || res.statusCode!==200) return null;
    return {value:await new Response(res.stream).json(),etag:res.blob.etag};
  },
  async write(value,etag) {
    await put(file,JSON.stringify(value),{access:'private',allowOverwrite:true,ttlDays:1,
      addRandomSuffix:false,contentType:'application/json',...(etag?{ifMatch:etag}:{})});
  },
  async remove(etag) { await del(file,{ifMatch:etag}); }
};
const hash=value=>createHash('sha256').update(value).digest();
const equal=(a,b)=>timingSafeEqual(hash(a),hash(b));

export function pairing(store,secret) {
  return async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    const fail=(status,error)=>res.status(status).json({error});
    if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))
      return fail(405,'Use a JSON POST.');
    if(!secret || secret.length<40) return fail(503,'Pairing is unavailable.');
    if(!req.body || JSON.stringify(req.body).length>4096) return fail(400,'Invalid request.');
    const {action,code,publicKey,subscription,label}=req.body;
    const owner=equal(req.headers.authorization||'', 'Bearer '+secret);
    const invalid=()=>fail(403,'Check the pairing code or generate a new one on the Mac.');
    if(!owner && !['check','join'].includes(action)) return invalid();
    if(typeof code!=='string'||!/^[A-Z2-9]{16}$/.test(code))return invalid();
    const digest=hash(code).toString('hex');
    try {
      if(action==='begin'){
        if(typeof publicKey!=='string'||!/^[a-zA-Z0-9_-]{87}$/.test(publicKey))return fail(400,'Invalid sender.');
        const expires=Date.now()+600000;
        await store.write({digest,expires,publicKey});
        return res.status(200).json({expires});
      }
      const slot=await store.read();
      if(!slot || !equal(digest,slot.value.digest))return invalid();
      const {value,etag}=slot;
      if(action==='remove' || Date.now()>value.expires){
        await store.remove(etag);
        return action==='remove'?res.status(200).json({ok:true}):invalid();
      }
      if(action==='poll')return res.status(200).json({device:value.device||null});
      if(value.device)return invalid();
      if(action==='check')return res.status(200).json({publicKey:value.publicKey});
      if(action!=='join'||typeof subscription?.endpoint!=='string'||
         !subscription.endpoint.startsWith('https://')||!subscription.keys?.auth||!subscription.keys?.p256dh||
         !['Mac','iPhone','iPad','Android','Browser'].includes(label))return fail(400,'Invalid subscription.');
      await store.write({...value,device:{label,subscription}},etag);
      return res.status(200).json({ok:true});
    } catch(e) {
      if(e.name==='BlobPreconditionFailedError')return invalid();
      return fail(503,'Pairing is temporarily unavailable. Try again.');
    }
  };
}
export default function handle(req,res) {
  return pairing(storage,process.env.PET_GUARD_PAIRING_SECRET)(req,res);
}
