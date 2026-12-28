import {existsSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {createCipheriv,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

export function sealPhoto(jpeg,id,time,secret){
  const key=randomBytes(32),iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(id));
  const bytes=Buffer.concat([iv,cipher.update(jpeg),cipher.final(),cipher.getAuthTag()]).toString('base64');
  const expires=time+48*3600000;
  const proof=createHmac('sha256',secret).update('photo:'+id+':'+expires).digest('base64url');
  return {bytes,photo:{expires,proof,key:key.toString('base64url')}};
}

export function subscriptionFor(input) {
  // A browser-supplied URL is never a general purpose HTTP destination.
  if(typeof input?.endpoint!=='string'||input.endpoint.length>2200)throw Error('Invalid push endpoint');
  const url=new URL(input.endpoint);
  const known=['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'];
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash||url.pathname==='/'||
    !(known.includes(url.hostname)||url.hostname.endsWith('.push.apple.com')||
      url.hostname.endsWith('.notify.windows.com')))throw Error('Unsupported push provider');
  const {p256dh,auth}=input.keys??{};
  if(typeof p256dh!=='string'||typeof auth!=='string'||!/^[\w-]{87}$/.test(p256dh)||
    !/^[\w-]{22}$/.test(auth)||Buffer.from(p256dh,'base64url')[0]!==4)throw Error('Invalid push keys');
  return {endpoint:url.href,keys:{auth,p256dh}};
}

function write(file,config) {
  writeFileSync(file+'.tmp',JSON.stringify(config),{mode:0o600});
  renameSync(file+'.tmp',file);
}
export async function provision(file,origin){
  const site=new URL(origin);
  if(site.protocol!=='https:' || site.origin!==origin)throw Error('Use an HTTPS origin.');
  const {generateVAPIDKeys}=await import('web-push');
  const config=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):
    {devices:[],secret:randomBytes(32).toString('base64url'),vapid:generateVAPIDKeys()};
  if(config.origin&&config.origin!==origin)throw Error('This sender is already paired with another origin.');
  config.origin=origin;
  write(file,config);
}

export class AlertSender {
  pairing=false;
  uploads=new Map();
  message='';
  constructor(file,log,send,request=fetch) {
    this.file=file;
    this.log=log;
    this.request=request;
    this.send=send??(async(...args)=>(await import('web-push')).sendNotification(...args));
    if(existsSync(file)) {
      try { this.config=JSON.parse(readFileSync(file,'utf8')); }
      catch {this.message='Check the push settings file.';}
    }
    if(this.config?.pending)this.schedule();
  }
  get state(){
    if(!this.config)return null;
    const {origin,devices,pending}=this.config;
    return {origin,devices:devices.map(({id,label,added})=>({id,label,added})),pending,message:this.message};
  }
  async relay(action,code,extra={}) {
    const {origin,secret}=this.config;
    const res=await this.request(origin+'/api/pair',{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
      body:JSON.stringify({action,code,...extra}),signal:AbortSignal.timeout(9000)});
    if(!res.ok)throw Object.assign(Error('Pairing service unavailable.'),{status:res.status});
    return res.json();
  }
  async pair(){
    if(!this.config||this.pairing)throw Error('Pairing is unavailable.');
    this.pairing=true;
    try {
      const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const code=Array.from(randomBytes(16),v=>alphabet[v%32]).join('');
      const {expires}=await this.relay('begin',code,{publicKey:this.config.vapid.publicKey});
      this.config.pending={code,expires};
      write(this.file,this.config);
      this.message='';
      this.schedule();
    } finally { this.pairing=false; }
  }
  schedule(){
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.poll(),4000);
    this.timer.unref();
  }
  cancel(message=''){
    const pending=this.config?.pending;
    if(!pending)return;
    clearTimeout(this.timer);
    delete this.config.pending;
    write(this.file,this.config);
    this.message=message;
    this.relay('remove',pending.code).catch(()=>{});
  }
  async poll(){
    const current=this.config?.pending;
    if(!current)return;
    try{
      if(current.expires<=Date.now())return this.cancel('Pairing code expired.');
      const {device}=await this.relay('poll',current.code);
      if(this.config.pending!==current)return;
      if(!device)return this.schedule();
      let subscription;
      try { subscription=subscriptionFor(device.subscription); }
      catch {return this.cancel('The browser returned an unsupported subscription.');}
      const {devices}=this.config;
      const same=devices.find(d=>d.subscription.endpoint===subscription.endpoint);
      const entry={id:same?.id??randomUUID(),label:device.label,added:Date.now(),subscription};
      if(same)Object.assign(same,entry);
      else devices.push(entry);
      this.cancel(entry.label+' connected.');
      this.log('Device paired',entry.label);
    }catch(error){
      if(this.config.pending!==current)return;
      if(error.status===403)return this.cancel('Request a new pairing code.');
      this.message='Retrying the pairing service…';
      this.schedule();
    }
  }
  remove(id){
    const devices=this.config.devices;
    const index=devices.findIndex(d=>d.id===id);
    if(index<0)return;
    const [old]=devices.splice(index,1);
    write(this.file,this.config);
    this.message='';
    this.log('Device removed',old.label);
  }
  notify(kind,time,id=randomUUID(),jpeg,video){
    if(!this.config?.devices.length)return;
    // Do all network and payload work after the realtime camera callback.
    setImmediate(()=>this.sendAlert({id,kind,time,video},jpeg).catch(()=>this.log('Push delivery failed','Check notification settings.')));
  }
  async photoRequest(action,id,bytes){
    const {origin,secret}=this.config;
    for(let attempt=0;attempt<2;attempt++){
      try{
        const res=await this.request(origin+'/api/photo',{method:'POST',redirect:'error',
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
          body:JSON.stringify({action,id,bytes}),signal:AbortSignal.timeout(10000)});
        if(res.status===204)return true;
        if(res.status<500&&res.status!==429)break;
      }catch{/* Retry transient connection failures once. */}
      if(!attempt)await delay(600);
    }
    this.log(action==='put'?'Push photo unavailable':'Push photo removal failed',
      action==='put'?'Check the private photo service.':'Remote access still expires automatically.');
    return false;
  }
  async sendAlert(payload,jpeg,onlyId){
    if(!this.config?.devices.some(d=>!onlyId||d.id===onlyId))return 0;
    if(!jpeg)return this.deliver(payload,onlyId);
    const {id,time}=payload;
    let sealed;
    try {
      if(jpeg.length>3100000)throw Error('Oversize frame');
      sealed=sealPhoto(jpeg,id,time,this.config.secret);
    }catch{
      this.log('Push photo unavailable','Sending a text alert.');
      return this.deliver(payload,onlyId);
    }
    // Send in parallel. A slow upload must never delay the notification.
    const upload=this.photoRequest('put',id,sealed.bytes).finally(()=>this.uploads.delete(id));
    this.uploads.set(id,upload);
    const [count,saved]=await Promise.all([this.deliver({...payload,photo:sealed.photo},onlyId),upload]);
    if(payload.kind==='test'&&!saved)throw Error('Sample photo upload failed. Check the private photo service.');
    return count;
  }
  async forgetPhoto(file){
    if(!this.config)return;
    const id=file.slice(0,-4);
    await this.uploads.get(id);
    await this.photoRequest('delete',id);
  }
  test(id){
    if(!id)throw Error('Select one device.');
    // The test uses the generated documentation scene. Never read a live frame here.
    const jpeg=readFileSync(new URL('./sample.jpg',import.meta.url));
    return this.sendAlert({id:randomUUID(),kind:'test',time:Date.now()},jpeg,id);
  }
  async deliver(payload,onlyId){
    const {devices,origin,vapid}=this.config;
    const targets=devices.filter(d=>!onlyId||d.id===onlyId);
    if(onlyId&&!targets.length)throw Error('Unknown device.');
    const options={TTL:3600,urgency:'high',timeout:10000,
      vapidDetails:{subject:origin,...vapid}};
    const results=await Promise.all(targets.map(async device=>{
      try {
        await this.send(subscriptionFor(device.subscription),JSON.stringify(payload),options);
        return true;
      } catch(error) {
        if([404,410].includes(error.statusCode)) this.remove(device.id);
        else this.log('Push delivery failed',device.label+' · Check notification permission.');
        return false;
      }
    }));
    const count=results.filter(Boolean).length;
    if(count)this.log('Push accepted',payload.kind+' · '+count+' of '+targets.length+' devices');
    return count;
  }
}
