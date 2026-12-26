import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,rmSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,randomUUID} from 'node:crypto';
import {AlertSender,subscriptionFor,provision,sealPhoto} from '../push/index.mjs';
import {pairing} from '../alerts/api/pair.js';
import {photoService} from '../alerts/api/photo.js';
const {generateRequestDetails,generateVAPIDKeys}=createRequire(new URL('../push/index.mjs',import.meta.url))('web-push');
const origin='https://alerts.example.org';
const sub=(suffix='first')=>({endpoint:'https://web.push.apple.com/'+suffix,
  keys:{auth:randomBytes(16).toString('base64url'),p256dh:generateVAPIDKeys().publicKey}});

function fake(secret){
  let slot;
  const handle=pairing({
    read:async()=>slot,
    async write(value,etag){
      if(etag&&slot?.etag!==etag)throw Object.assign(Error(),{name:'BlobPreconditionFailedError'});
      slot={value,etag:(slot?.etag||0)+1};
    },
    async remove(etag){if(etag===slot?.etag)slot=null;}
  },secret);
  async function request(url,{body,headers}){
    if(url===origin+'/api/photo'){
      const {action,bytes}=JSON.parse(body);
      assert.equal(action,'put');
      assert.ok(bytes.length>100);
      return new Response(null,{status:204});
    }
    assert.equal(url,origin+'/api/pair');
    let status,response;
    await handle({method:'POST',body:JSON.parse(body),headers:{'content-type':headers['Content-Type'],authorization:headers.Authorization}},
      {status(n){status=n;return this;},setHeader(){},json(data){response=data;}});
    return Response.json(response,{status});
  }
  const guest=body=>request(origin+'/api/pair',{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}});
  return {request,guest,current:()=>slot};
}
async function fixture(t,send){
  const root=mkdtempSync(join(tmpdir(),'pet-push-'));
  const file=join(root,'push.json');
  await provision(file,origin);
  const config=JSON.parse(readFileSync(file));
  const service=fake(config.secret);
  const logs=[];
  const sender=new AlertSender(file,(...a)=>logs.push(a),send,service.request);
  t.after(()=>{clearTimeout(sender.timer);rmSync(root,{recursive:true,force:true});});
  async function joinDevice(label,subscription){
    await sender.pair();
    const code=sender.state.pending.code;
    const joined=await service.guest({action:'join',code,label,subscription});
    assert.equal(joined.status,200);
    await sender.poll();
  }
  return {sender,config,file,logs,joinDevice,...service};
}

test('pairing is opt-in, owner-gated, short-lived, and single use even for concurrent joins',async t=>{
  const {sender,config,guest,current,file}=await fixture(t,()=>assert.fail());
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal((await guest({action:'begin',code:'A'.repeat(16),publicKey:config.vapid.publicKey})).status,403);
  await sender.pair();
  const code=sender.state.pending.code;
  assert.equal(code.length,16);
  assert.ok(!JSON.stringify(current()).includes(code));
  assert.equal((await guest({action:'poll',code})).status,403);
  assert.equal((await guest({action:'remove',code})).status,403);
  assert.equal((await guest({action:'check',code:'X'.repeat(16)})).status,403);
  assert.deepEqual(await (await guest({action:'check',code})).json(),{publicKey:config.vapid.publicKey});
  const join=()=>guest({action:'join',code,label:'Mac',subscription:sub()});
  assert.deepEqual((await Promise.all([join(),join()])).map(r=>r.status).sort(),[200,403]);
  assert.equal((await join()).status,403);
  await sender.poll();
  assert.equal(current(),null);
  assert.equal(sender.state.devices.length,1);
  assert.equal(sender.state.pending,undefined);
  assert.ok(!/endpoint|privateKey|secret|p256dh|auth/.test(JSON.stringify(sender.state)));
  await sender.pair();
  current().value.expires=Date.now()-1;
  assert.equal((await guest({action:'check',code:sender.state.pending.code})).status,403);
  await sender.poll();
  assert.equal(sender.state.pending,undefined);
  assert.equal(current(),null);
});

test('direct push uses encrypted, minimal payloads and deduplicates installations',async t=>{
  const sent=[];
  const {sender,joinDevice,file,logs}=await fixture(t,async(subscription,payload,options)=>{
    const req=generateRequestDetails(subscription,payload,options);
    assert.ok(!req.body.includes(payload));
    assert.equal(req.headers.TTL,3600);
    assert.equal(req.headers.Urgency,'high');
    sent.push({subscription,payload:JSON.parse(payload)});
  });
  const a=sub(),b=sub('second');
  await joinDevice('Mac',a);
  await joinDevice('Mac',a);
  await joinDevice('iPhone',b);
  assert.equal(sender.state.devices.length,2);
  assert.deepEqual(new AlertSender(file,()=>{}).state.devices,sender.state.devices);
  const time=Date.now();
  sender.notify('cat',time,'alert-1');
  assert.equal(sent.length,0);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent.map(e=>e.payload),Array(2).fill({kind:'cat',id:'alert-1',time}));
  assert.equal(await sender.test(sender.state.devices[1].id),1);
  assert.equal(sent.length,3);
  assert.equal(sent.at(-1).payload.kind,'test');
  assert.ok(sent.at(-1).payload.photo.key);
  assert.deepEqual(sent.at(-1).payload.photo.expires,sent.at(-1).payload.time+48*3600000);
  assert.equal(sent.at(-1).subscription.endpoint,b.endpoint);
  sender.send=async d=>{if(d.endpoint===a.endpoint)throw {statusCode:410};};
  assert.equal(await sender.deliver({kind:'hand',id:'alert-2',time}),1);
  assert.deepEqual(sender.state.devices.map(d=>d.label),['iPhone']);
  assert.ok(!JSON.stringify(logs).includes('https:'));
  assert.equal(new AlertSender(file,()=>{}).state.devices.length,1);
});
test('untrusted destinations and malformed keys stay out of the sender',()=>{
  const s=sub();
  for(const endpoint of ['https://127.0.0.1/admin','http://web.push.apple.com/x','https://web.push.apple.com.bad.example/x',
    'https://web.push.apple.com:4000/foo','https://a@web.push.apple.com/foo']){
    assert.throws(()=>subscriptionFor({...s,endpoint}));
  }
  assert.throws(()=>subscriptionFor({...s,keys:{auth:'bad'}}));
  for (const host of ['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'])
    assert.ok(subscriptionFor({...s,endpoint:'https://'+host+'/valid'}));
});

test('encrypted photos are event-specific, expire after 48h, and support owner deletion',async t=>{
  const sent=[];
  const {sender,joinDevice,config}=await fixture(t,async(_,payload)=>sent.push(JSON.parse(payload)));
  await joinDevice('Mac',sub());
  await joinDevice('iPhone',sub('phone'));
  const storage=new Map();
  const api=photoService({
    async save(path,data){storage.set(path,data);},
    async load(path){return storage.get(path);},
    async remove(path){storage.delete(path);}
  },config.secret);
  async function post(body,authorization){
    let status,data;
    await api({method:'POST',body,headers:{'content-type':'application/json',authorization}},
      {setHeader(){},status(s){status=s;return this;},end(d){data=d;}});
    return {status,data};
  }
  let upload;
  const jpeg=readFileSync('docs/images/alert.jpg');
  sender.request=async(url,{body,headers})=>{
    assert.equal(url,origin+'/api/photo');
    const payload=JSON.parse(body);
    if(payload.action==='put')upload=payload;
    const r=await post(payload,headers.Authorization);
    return new Response(null,{status:r.status});
  };
  const id=randomUUID(),time=Date.now();
  assert.equal(await sender.sendAlert({kind:'hand',id,time},jpeg),2);
  assert.equal(storage.size,1);
  assert.deepEqual(sent[0],sent[1]);
  const {photo}=sent[0];
  assert.ok(!JSON.stringify(upload).includes(photo.key));
  assert.equal(photo.expires,time+48*3600000);
  assert.equal((await post(upload)).status,403);
  const link={action:'read',id,expires:photo.expires,proof:photo.proof};
  const {status,data}=await post(link);
  assert.equal(status,200);
  assert.ok(!data.includes(jpeg.subarray(0,200)));
  const aes=await crypto.subtle.importKey('raw',Buffer.from(photo.key,'base64url'),'AES-GCM',false,['decrypt']);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData:Buffer.from(id)},aes,data.subarray(12));
  assert.deepEqual(Buffer.from(plain),jpeg);
  assert.equal((await post({...link,proof:null})).status,403);
  assert.equal((await post({...link,id:randomUUID()})).status,403);
  assert.equal((await post({...link,expires:photo.expires+50000})).status,403);
  const expired=sealPhoto(jpeg,id,time-49*3600000,config.secret).photo;
  assert.equal((await post({...link,expires:expired.expires,proof:expired.proof})).status,410);
  assert.equal((await post({action:'delete',id})).status,403);
  await sender.forgetPhoto(id+'.jpg');
  assert.equal(storage.size,0);
  assert.equal((await post(link)).status,404);
});

test('push goes out while the upload is pending, and delete waits for the upload',async t=>{
  let released;
  const pending=new Promise(resolve=>{released=resolve;});
  const events=[];
  const {sender,joinDevice}=await fixture(t,async()=>events.push('push'));
  await joinDevice('Mac',sub());
  const id=randomUUID();
  sender.request=async(url,{body})=>{
    const {action}=JSON.parse(body);
    events.push(action);
    if(action==='put')await pending;
    return new Response(null,{status:204});
  };
  const sent=sender.sendAlert({id,kind:'cat',time:Date.now()},Buffer.from('fake frame'));
  const deleted=sender.forgetPhoto(id+'.jpg');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events,['put','push']);
  released();
  await Promise.all([sent,deleted]);
  assert.deepEqual(events,['put','push','delete']);
});
