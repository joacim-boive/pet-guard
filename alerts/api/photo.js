import {get,put,del} from '@vercel/blob';
import {createHmac,timingSafeEqual} from 'node:crypto';

// The browser sends the signed read permission only. The decryption key
// travels inside the encrypted Web Push payload, never through this route.
const blobs={
  async save(path,data){
    await put(path,data,{access:'private',contentType:'application/octet-stream',
      addRandomSuffix:false,ttlDays:2,allowOverwrite:true});
  },
  async load(path){
    const item=await get(path,{access:'private',useCache:false});
    if(!item||item.statusCode!==200)return null;
    return Buffer.from(await new Response(item.stream).arrayBuffer());
  },
  async remove(path){await del(path);}
};
function matches(a,b){
  if(typeof a!=='string')return false;
  const x=Buffer.from(a),y=Buffer.from(b);
  return x.length===y.length&&timingSafeEqual(x,y);
}
export function photoService(store,secret){
  return async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    const fail=status=>res.status(status).end();
    if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))return fail(405);
    if(!secret||secret.length<40)return fail(503);
    const {action,id,expires,proof,bytes}=req.body??{};
    if(typeof id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))return fail(400);
    const path='alerts/'+id+'.bin';
    try{
      if(action==='read'){
        if(!Number.isSafeInteger(expires))return fail(403);
        const expected=createHmac('sha256',secret).update('photo:'+id+':'+expires).digest('base64url');
        if(!matches(proof,expected))return fail(403);
        if(Date.now()>=expires)return fail(410);
        const data=await store.load(path);
        if(!data)return fail(404);
        res.setHeader('Content-Type','application/octet-stream');
        res.status(200).end(data);
        return;
      }
      if(!matches(req.headers.authorization,'Bearer '+secret))return fail(403);
      if(action==='put'){
        if(typeof bytes!=='string'||bytes.length>4200000)return fail(400);
        const data=Buffer.from(bytes,'base64');
        if(data.length<32)return fail(400);
        await store.save(path,data);
      }else if(action==='delete')await store.remove(path);
      else return fail(400);
      res.status(204).end();
    }catch{return fail(503);}
  };
}
export default function handle(req,res){
  return photoService(blobs,process.env.PET_GUARD_PAIRING_SECRET)(req,res);
}
