import {createServer} from 'node:https';
import {request} from 'node:http';
import {readFileSync} from 'node:fs';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {BlockList} from 'node:net';

const {address,hostname,iface}=JSON.parse(readFileSync('../lan.json'));
const host=hostname+':9717',origin='https://'+host;
const local='127.0.0.1:9716';
const read=name=>readFileSync('../'+name,'utf8');
const internal=read('ui-key');
const subnet=new BlockList();
subnet.addSubnet(address.split('.').slice(0,3).join('.')+'.0',24);
const used=new Set();
let attempts=[];
const mac=(secret,text)=>createHmac('sha256',Buffer.from(secret,'base64url')).update(text).digest();
const equals=(a,b)=>a.length===b.length&&timingSafeEqual(a,b);
function authorize(req,res,code){
  const now=Date.now(),slot=Math.floor(now/120000);
  const {devices,secret}=JSON.parse(read('push.json'));
  const cookie=req.headers.cookie?.match(/(?:^|; *)__Host-pg=([\w-]+)\.(\d{13})\.([a-f0-9]{64})(?:;|$)/);
  if(code===undefined && cookie && Number(cookie[2])>now && devices.some(d=>d.id===cookie[1]) &&
    equals(mac(secret,'dashboard-session-v1:'+cookie[1]+'.'+cookie[2]),Buffer.from(cookie[3],'hex')))return true;
  const token=req.headers.authorization?.match(/^Bearer (\d{13})\.([a-f0-9]{32})\.([a-f0-9]{64})$/);
  if(code!==undefined){
    attempts=attempts.filter(t=>now-t<60000);
    if(attempts.length>=8||!/^\d{8}$/.test(code))return false;
    attempts.push(now);
  }else if(!token||Math.abs(Number(token[1])-now)>120000)return false;
  for(const d of devices){
    const auth=d.subscription.keys.auth;
    if(code!==undefined){
      const valid=[slot,slot-1].find(n=>{
        const signature=mac(auth,['petguard-home-v1',origin,n].join('\n'));
        return equals(Buffer.from(code),Buffer.from(String(signature.readUInt32BE(0)%100000000).padStart(8,'0')));
      });
      if(!valid||used.has(d.id+':'+valid))continue;
      const key=d.id+':'+valid;
      used.add(key);
      setTimeout(()=>used.delete(key),240000).unref();
    }else{
      const proof=mac(auth,['petguard-lan-v1',origin,token[1],token[2]].join('\n'));
      if(!equals(proof,Buffer.from(token[3],'hex')))continue;
    }
    const value=d.id+'.'+(now+2592000000);
    const signature=mac(secret,'dashboard-session-v1:'+value).toString('hex');
    res.setHeader('Set-Cookie','__Host-pg='+value+'.'+signature+'; Max-Age=2592000; Path=/; Secure; HttpOnly; SameSite=Strict');
    return true;
  }
  return false;
}
const pwa=new Map([['/manifest.webmanifest','application/manifest+json'],['/dashboard.svg','image/svg+xml'],
  ...[180,192,512].map(size=>['/dashboard-'+size+'.png','image/png'])]);
// Safari also probes conventional Web Clip paths before dashboard login.
const touchIcons=new Set(['/apple-touch-icon.png','/apple-touch-icon-precomposed.png',
  '/apple-touch-icon-180x180.png','/apple-touch-icon-180x180-precomposed.png','/favicon.ico']);
const files=new Set(['/','/app.js','/style.css','/photos.js','/dashboard.js']);
const server=createServer({key:read('lan.key'),cert:read('lan.crt'),minVersion:'TLSv1.2'},(req,res)=>{
  const deny=(code=403)=>{res.writeHead(code);res.end();};
  const {headers,method,url}=req;
  if(!subnet.check(req.socket.remoteAddress)||headers.host!==host||
    (headers.origin && headers.origin!==origin))return deny();
  const path=url.split('?')[0];
  const icon=touchIcons.has(path)?'/dashboard-180.png':path;
  if((method==='GET'||method==='HEAD')&&pwa.has(icon)){
    try{
      const bytes=readFileSync('web'+icon);
      res.writeHead(200,{'Content-Type':pwa.get(icon),'Content-Length':bytes.length,'Cache-Control':'no-cache'});
      return res.end(method==='HEAD'?undefined:bytes);
    }catch{return deny(404);}
  }
  if(method==='POST'&&url==='/session'&&headers.origin===origin){
    res.setHeader('Cache-Control','no-store');
    try{return deny(authorize(req,res,headers['x-dashboard-code']??'')?204:403);}catch{return deny();}
  }
  const post=method==='POST'&&url==='/change'&&headers.origin===origin;
  const install=method==='GET'&&url==='/install-dashboard';
  const asset=install || (method==='GET'&&files.has(url));
  if(!asset){
    if(!post&&!(method==='GET'&&/^\/(state|frame|activity|cats|photos(\?limit=\d+)?|(?:photo|clip)\/[\w-]+\.jpg)$/.test(url)))return deny();
    try{if(!authorize(req,res))return deny();}catch{return deny();}
  }
  const proxy=request({hostname:'127.0.0.1',port:9716,path:install?'/':url,method,
    headers:{host:local,origin:'http://'+local,...(asset?{}:{authorization:'Bearer '+internal})}},up=>{
      // Only public artwork may load outside the local dashboard.
      if(install||url==='/'){
        const policy=up.headers['content-security-policy'];
        const icons=[180,192,512].map(size=>'https://pet-guard-alerts.vercel.app/dashboard-'+size+'.png');
        if(policy)up.headers['content-security-policy']=policy.replace("img-src 'self' blob:", "img-src 'self' blob: "+icons.join(' '));
      }
      res.writeHead(up.statusCode,up.headers);
      up.pipe(res);
    });
  proxy.on('error',()=>res.headersSent?res.destroy():deny(502));
  res.on('close',()=>proxy.destroy());
  req.pipe(proxy);
});
function available(){
  return networkInterfaces()[iface]?.some(x=>x.address===address&&x.netmask==='255.255.255.0');
}
if(!available())process.exit(1);
setInterval(()=>{if(!available())process.exit(1);},5000);
server.listen(9717,address);
