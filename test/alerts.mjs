import {chromium} from '../.build/node_modules/playwright-core/index.mjs';
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {sealPhoto} from '../push/index.mjs';
const example=readFileSync('docs/images/alert.jpg');
const id=randomUUID(),time=Date.now();
const {bytes,photo}=sealPhoto(example,id,time,'test-secret');
let downloads=0;
let corrupt=false;
const {generateVAPIDKeys}=createRequire(new URL('../push/index.mjs',import.meta.url))('web-push');
const {publicKey}=generateVAPIDKeys();
const headers=JSON.parse(readFileSync('alerts/vercel.json')).headers[0].headers;
const types={js:'text/javascript',html:'text/html',css:'text/css',svg:'image/svg+xml',webmanifest:'application/manifest+json',png:'image/png'};
let joins=0;
let release=1;
const workerSource=readFileSync('alerts/public/sw.js','utf8');
const initialVersion=Number(workerSource.match(/const version=(\d+);/)[1]);
const server=createServer(async(req,res)=>{
  for(const h of headers)res.setHeader(h.key,h.value);
  if(req.url==='/api/photo'){
    assert.equal(req.method,'POST');
    let body='';
    for await(const chunk of req)body+=chunk;
    assert.deepEqual(JSON.parse(body),{action:'read',id,expires:photo.expires,proof:photo.proof});
    if(++downloads===1){res.statusCode=404;res.end();return;}
    res.setHeader('content-type','application/octet-stream');
    res.setHeader('cache-control','no-store');
    const data=Buffer.from(bytes,'base64');
    if(corrupt)data[data.length-1]^=1;
    res.end(data);
    return;
  }
  if(req.url==='/api/pair'){
    let body='';
    for await(const chunk of req)body+=chunk;
    const {action,code,label}=JSON.parse(body);
    res.setHeader('content-type','application/json');
    if(code!=='ABCDEF23456789GH'){res.statusCode=403;return res.end('{"error":"Invalid code."}');}
    if(action==='join'){assert.equal(label,'Mac');joins++;}
    return res.end(JSON.stringify(action==='check'?{publicKey}:{ok:true}));
  }
  const file='alerts/public'+(req.url==='/'?'/index.html':req.url);
  if(!existsSync(file)){res.statusCode=404;res.end();return;}
  res.setHeader('content-type',types[file.split('.').at(-1)]);
  if(req.url==='/sw.js'){
    const source=workerSource.replace('const version='+initialVersion,'const version='+(initialVersion+release-1));
    if(release===1)return res.end(source);
    // Observe notification and badge calls from the very start of activation.
    return res.end(source+`
      self.banners=[];
      self.badges=[];
      self.registration.showNotification=async title=>self.banners.push(title);
      navigator.setAppBadge=async n=>self.badges.push(n);
      navigator.clearAppBadge=async()=>self.badges.push(0);
    `);
  }
  if(req.url==='/app.js')return res.end(readFileSync(file,'utf8')+'\nwindow.testRelease='+release+';');
  res.end(readFileSync(file));
}).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const phone=await browser.newPage({userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',viewport:{width:375,height:720}});
  await phone.goto(origin);
  assert.match(await phone.innerText('#install'),/Add to Home Screen/);
  assert.equal(await phone.isVisible('#pairing'),false);
  assert.ok(await phone.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await phone.close();
  const context=await browser.newContext({viewport:{width:420,height:880}});
  // Only device permission, push registration and visible OS notifications are mocked.
  // The actual service worker, offline cache, IndexedDB and app UI run in Chrome.
  await context.addInitScript(()=>{
    Object.defineProperty(navigator,'platform',{value:'MacIntel'});
    Object.defineProperty(Notification,'permission',{value:'granted'});
    Notification.requestPermission=async()=>'granted';
    PushManager.prototype.subscribe=async options=>{
      if(!options.userVisibleOnly||options.applicationServerKey.byteLength!==65)throw Error('Missing subscription options');
      return {endpoint:'https://test.invalid/device',toJSON(){return {endpoint:this.endpoint};}};
    };
    PushManager.prototype.getSubscription=async()=>localStorage.getItem('connected')?{endpoint:'https://test.invalid/device',getKey:()=>new Uint8Array(16).buffer}:null;
  });
  const errors=[];
  const page=await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  const cdp=await context.newCDPSession(page);
  let registrationId;
  cdp.on('ServiceWorker.workerRegistrationUpdated',({registrations})=>{
    registrationId=registrations.find(r=>r.scopeURL===origin+'/')?.registrationId||registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  await page.goto(origin);
  await page.waitForSelector('#pairing');
  await page.locator('#version').getByText('v'+initialVersion,{exact:true}).waitFor();
  assert.equal(await page.locator('#alerts .update').count(),0);
  assert.equal(await page.isVisible('#dashboard'),false);
  const worker=context.serviceWorkers()[0];
  await worker.evaluate(()=>{
    self.events=[];
    self.registration.showNotification=async(title,opts)=>{self.events.push({title,...opts});};
    self.registration.getNotifications=async()=>[];
    navigator.setAppBadge=async n=>{self.badge=n;};
    navigator.clearAppBadge=async()=>{self.badge=0;};
  });
  assert.match(await page.innerText('#install'),/Add to Dock/);
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  if(process.env.PG_TEST_IMAGES)await page.screenshot({path:'.build/alerts-pair.png',fullPage:true});
  await page.fill('#code','AAAA AAAA AAAA AAAA');
  await page.click('#pair');
  await page.getByText('Invalid code.').waitFor();
  await page.fill('#code','abcd ef23 4567 89gh');
  await page.click('#pair');
  await page.click('#enable');
  await page.waitForSelector('#empty');
  assert.equal(await page.getAttribute('#dashboard','href'),'petguard://dashboard');
  const mobile=await context.newPage();
  await mobile.addInitScript(()=>Object.defineProperty(navigator,'maxTouchPoints',{value:5}));
  await mobile.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true}));
  await mobile.goto(origin);
  await mobile.click('#dashboard');
  await mobile.fill('#address','https://private.example/#unsafe');
  await mobile.click('#vpn button');
  assert.equal(await mobile.evaluate(()=>localStorage.getItem('dashboard')),null);
  await mobile.fill('#address','https://private.example');
  await mobile.click('#vpn button');
  await mobile.reload();
  await mobile.waitForSelector('#dashboard');
  assert.equal(await mobile.getAttribute('#dashboard','href'),'https://private.example/');
  await mobile.click('#options');
  assert.equal(await mobile.getAttribute('#address','autocorrect'),'off');
  await mobile.fill('#address','Studio.local');
  await mobile.click('#vpn button');
  await mobile.waitForSelector('#dashboard[href*="#"]');
  assert.equal(await mobile.inputValue('#address'),'Studio.local');
  await mobile.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async text=>{if(window.deny)throw Error('Denied');window.copied=text;}
  }}));
  await mobile.click('#homeCode summary');
  const expected=(await mobile.innerText('#digits')).replace(' ','');
  assert.equal(await mobile.evaluate(()=>window.copied),undefined);
  assert.equal(await mobile.innerText('#copyStatus'),'Tap to copy');
  await mobile.click('#digits');
  assert.equal(await mobile.evaluate(()=>window.copied),expected);
  assert.equal(await mobile.innerText('#copyStatus'),'Code copied');
  await mobile.evaluate(()=>{window.copied='unchanged';});
  await mobile.click('#homeCode summary');
  await mobile.click('#homeCode summary');
  assert.equal(await mobile.evaluate(()=>window.copied),'unchanged');
  assert.equal(await mobile.innerText('#copyStatus'),'Tap to copy');
  await mobile.evaluate(()=>{window.deny=true;});
  await mobile.click('#digits');
  assert.match(await mobile.innerText('#copyStatus'),/Copy unavailable/);
  assert.match(await mobile.innerText('#digits'),/^\d{4} \d{4}$/);
  const signed=await mobile.getAttribute('#dashboard','href');
  assert.match(signed,/^https:\/\/studio\.local:9717\/#\d{13}\.[a-f0-9]{32}\.[a-f0-9]{64}$/);
  const [stamp,nonce,proof]=signed.split('#')[1].split('.');
  const {createHmac}=await import('node:crypto');
  assert.equal(proof,createHmac('sha256',Buffer.alloc(16)).update(['petguard-lan-v1','https://studio.local:9717',stamp,nonce].join('\n')).digest('hex'));
  await mobile.evaluate(({id,time,photo})=>showPhoto({id,time,kind:'hand',photo}),{id,time,photo});
  const watch=await mobile.getAttribute('#watchVideo','href');
  assert.equal(watch,signed+'&visit='+id+'.'+time);
  await mobile.click('#closePhoto');
  await mobile.waitForFunction(()=>!document.querySelector('#watchVideo').hasAttribute('href'));
  await mobile.evaluate(({id,time,photo})=>showPhoto({id,time,kind:'test',photo}),{id,time,photo});
  assert.equal(await mobile.isVisible('#watchVideo'),false);
  await mobile.evaluate(({id,time,photo})=>showPhoto({id,time,kind:'hand',photo,video:false}),{id,time,photo});
  assert.equal(await mobile.isVisible('#watchVideo'),false);
  await mobile.close();
  downloads=0;
  assert.equal(joins,1);
  const push=(id,kind,time=Date.now(),photo)=>cdp.send('ServiceWorker.deliverPushMessage',{origin,registrationId,data:JSON.stringify({id,kind,time,photo})});
  const count=async n=>{
    await page.getByText(n+' unread',{exact:true}).waitFor();
    assert.equal(await worker.evaluate(()=>self.badge),n);
  };
  await push('first','cat');
  await count(1);
  await push('second','hand');
  await count(2);
  await push('first','cat');
  await wait(150);
  assert.equal(await worker.evaluate(()=>self.events.length),2);
  assert.deepEqual(await page.locator('#alerts strong').allTextContents(),['Hand detected','Cat on the bench']);
  if(process.env.PG_TEST_IMAGES)await page.screenshot({path:'.build/alerts-inbox.png',fullPage:true});
  await page.locator('#alerts button').first().click();
  await count(1);
  await context.setOffline(true);
  await page.reload();
  await count(1);
  await page.click('#markAll');
  await count(0);
  await context.setOffline(false);
  await push('third','hand');
  await count(1);
  const tap=target=>worker.evaluate(target=>{
    const event=new Event('notificationclick');
    event.notification={close(){},data:{id:target}};
    // A synthetic click cannot bring a browser window forward.
    event.waitUntil=work=>work.catch(e=>{if(e.name!=='InvalidAccessError')throw e;});
    self.dispatchEvent(event);
  },target);
  await tap('third');
  await count(0);
  await push('old','cat',Date.now()-50*3600000);
  await wait(150);
  assert.equal(await page.locator('#alerts button').count(),3);
  await push(id,'cat',time,photo);
  await count(1);
  assert.equal(downloads,0);
  const link=await worker.evaluate(()=>self.events.at(-1).navigate);
  assert.equal(link,origin+'/?alert='+id);
  // iOS may follow the native notification URL with no notificationclick.
  await page.goto(link);
  await count(0);
  await page.waitForSelector('#viewer[open] #photo');
  assert.equal(page.url(),origin+'/');
  assert.ok(await page.locator('#photo').evaluate(image=>image.naturalWidth>300&&image.src.startsWith('blob:')));
  assert.equal(downloads,2);
  assert.equal(await page.innerText('#photoTitle'),'Cat on the bench');
  assert.equal(await page.getAttribute('#watchVideo','href'),'petguard://dashboard/'+id+'.'+time);
  if(process.env.PG_TEST_IMAGES)await page.screenshot({path:'.build/view-notification.png'});
  await page.click('#closePhoto');
  await page.waitForFunction(()=>!document.querySelector('#photo').getAttribute('src'));
  await tap(id);
  await page.waitForSelector('#viewer[open] #photo');
  await page.click('#closePhoto');
  corrupt=true;
  await page.click('#alerts .withPhoto');
  await page.waitForSelector('#retryPhoto');
  assert.equal(await page.isVisible('#photo'),false);
  corrupt=false;
  await page.click('#retryPhoto');
  await page.waitForSelector('#photo');
  await page.click('#closePhoto');
  await page.reload();
  await page.click('#alerts .withPhoto');
  await page.waitForSelector('#photo');
  await page.click('#closePhoto');
  await page.goto('about:blank');
  await tap(id);
  await page.goto(origin);
  await page.waitForSelector('#viewer[open] #photo');
  assert.ok(await page.evaluate(()=>document.querySelector('#viewer').scrollWidth<=innerWidth));
  assert.ok(await page.evaluate(async version=>{
    const files=await (await caches.open('pet-guard-v'+version)).keys();
    return files.length>0&&files.every(r=>!r.url.includes('/api/')&&!r.url.includes('?alert='));
  },initialVersion));
  await page.click('#closePhoto');
  await push('down','outage');
  await page.getByText('Monitoring unavailable',{exact:true}).waitFor();
  assert.match(await worker.evaluate(()=>self.events.at(-1).body),/^No live video\. Pet Guard is reconnecting\./);
  // Leave the origin entirely. The existing worker must install the new
  // release from a push before any navigation can trigger an update check.
  await page.goto('about:blank');
  assert.equal(await worker.evaluate(async()=>(await self.clients.matchAll({type:'window'})).length),0);
  release=2;
  const replacement=context.waitForEvent('serviceworker',{timeout:10000});
  await push('background','hand');
  const next=await replacement;
  for(let i=0;i<100 && await next.evaluate(v=>caches.has('pet-guard-v'+v),initialVersion);i++)await wait(50);
  assert.deepEqual(await next.evaluate(()=>caches.keys()),['pet-guard-v'+(initialVersion+1)]);
  assert.deepEqual(await next.evaluate(()=>[self.banners,self.badges]),[[],[]]);
  await context.setOffline(true);
  await page.goto(origin);
  await page.waitForSelector('#dashboard');
  assert.equal(await page.evaluate(()=>window.testRelease),2);
  await page.locator('[data-id="background"]').waitFor();
  await page.locator('[data-id="down"]').waitFor();
  assert.equal(await page.innerText('#version'),'v'+(initialVersion+1));
  assert.equal(await page.innerText('#unread'),'2 unread');
  assert.equal(await page.locator('#unread.empty').count(),0);
  assert.equal(await next.evaluate(()=>self.badges.at(-1)),2);
  const updates=page.locator('#alerts .update');
  assert.equal(await updates.count(),1);
  assert.ok((await updates.innerText()).includes('Updated to v'+(initialVersion+1)));
  assert.match(await updates.innerText(),/In the background/);
  assert.ok(await updates.locator('time').getAttribute('datetime'));
  await page.click('#markAll');
  await page.getByText('0 unread',{exact:true}).waitFor();
  // Returning online updates the open inbox without discarding edits.
  await page.click('#options');
  await page.fill('#code','AAAA BBBB');
  release=3;
  await context.setOffline(false);
  await page.waitForFunction(async v=>await caches.has('pet-guard-v'+(v+2)) && !await caches.has('pet-guard-v'+(v+1)),initialVersion);
  assert.equal(await page.inputValue('#code'),'AAAA BBBB');
  assert.equal(await page.evaluate(()=>window.testRelease),2);
  await page.click('#options');
  await page.waitForFunction(()=>window.testRelease===3);
  await page.locator('[data-id="background"]').waitFor();
  assert.equal(await page.innerText('#version'),'v'+(initialVersion+2));
  assert.equal(await updates.count(),2);
  assert.match(await updates.first().innerText(),/While the app was open/);
  assert.equal(await page.innerText('#unread'),'0 unread');
  assert.equal(await page.locator('#unread.empty').count(),1);
  assert.equal(await page.locator('#alerts .new').count(),0);
  const latest=context.serviceWorkers().at(-1);
  assert.deepEqual(await latest.evaluate(()=>[self.banners,self.badges.filter(Boolean)]),[[],[]]);
  await page.setViewportSize({width:320,height:680});
  await page.reload();
  await page.locator('#alerts .update').first().waitFor();
  assert.equal(await updates.count(),2);
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  if(process.env.PG_TEST_IMAGES)await page.screenshot({path:'.build/view-updates.png',fullPage:true});
  assert.equal(joins,1);
  assert.deepEqual(errors,[]);
  console.log('PASS push-driven upgrade with no open app, offline launch, retained pairing and inbox, online upgrade after settings close.');
  console.log('PASS install, pairing, push, duplicate suppression, badge, offline reload, expiry, tap with and without a window, encrypted photo, retry, read history and cache isolation.');
}finally{
  await browser.close();
  server.close();
}
