// Local-only browser test with synthetic hand landmarks and a silent intercom.
import {chromium} from '../.build/node_modules/playwright-core/index.mjs';
import {mkdtempSync,writeFileSync,readFileSync,symlinkSync,copyFileSync,mkdirSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {handFixture} from './hand-fixture.mjs';

const root=mkdtempSync(resolve('.build/hand-')),cwd=root+'/runtime';
mkdirSync(cwd);
writeFileSync(root+'/local-login','test-only');
writeFileSync(root+'/ui-key','test-key');
writeFileSync(root+'/settings.json',JSON.stringify({camera:'1',profile:'animals',armed:true,
  softHandTones:false,level:7,zone:[[.1,.1],[.9,.1],[.9,.9],[.1,.9]]}));
for(const f of ['web','push','guard.mjs','motion.mjs','activity.mjs','clips.mjs','health.mjs'])symlinkSync(resolve(f),cwd+'/'+f);
copyFileSync('server.mjs',cwd+'/server.mjs');
writeFileSync(cwd+'/bridge.mjs',`
const device={id:'1',name:'Simulation',info:{model:'VMC4060'},pluginId:'@scrypted/arlo',interfaces:['Intercom','VideoCamera','RTCSignalingChannel']};
export const videoArgs=()=>{throw Error('wrong transport')};
export const connectScryptedClient=async()=>({systemManager:{getSystemState:()=>({'1':{}}),getDeviceById:()=>device}});
`);
writeFileSync(cwd+'/stream.mjs',`
import {readFileSync,appendFileSync} from 'node:fs';
const jpeg=readFileSync('push/sample.jpg');
export function play(){throw Error('wrong speaker')}
export function stream(args,frame,lost,camera,getTrial,fullRate,{clips}){
  let hands=[];
  process.on('message',next=>hands=next);
  const timer=setInterval(()=>{
    const t=performance.now();
    clips.add(jpeg,false,t);
    frame(jpeg,hands,t,getTrial());
  },200);
  const close=()=>clearInterval(timer);
  close.play=async(level,signal,queued)=>{
    appendFileSync('speaker.log',level+' ');
    queued(performance.now());
  };
  return close;
}
`);
const child=fork('server.mjs',[],{cwd,env:{...process.env,PET_GUARD_PORT:'19717'}});
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:393,height:852}});
  page.on('dialog',dialog=>dialog.accept());
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:19717/#test-key');
  await page.getByText('Enable hand debugging',{exact:true}).click();
  await page.getByText('End hand debugging',{exact:true}).waitFor();
  await page.waitForTimeout(5000);
  child.send([handFixture()]);
  await page.click('#photos');
  await page.getByText('Review hand test',{exact:false}).first().click();
  await page.waitForSelector('#visitReview');
  const file=(await page.evaluate(async()=> (await (await fetch('/photos',{headers:{authorization:'Bearer test-key'}})).json()).items[0].photo.file));
  const linked=await browser.newPage({viewport:{width:393,height:852}});
  await linked.goto('http://127.0.0.1:19717/#test-key&visit='+file.slice(0,-4)+'.'+Date.now());
  await linked.getByText('Recording or processing…',{exact:false}).first().waitFor();
  assert.ok(!linked.url().includes('#'));
  await page.bringToFront();
  assert.equal(await page.isVisible('#catTags'),false);
  await page.waitForFunction(()=>document.querySelector('#visitDetails').textContent.includes('Hiss sent × 2'));
  child.send([]);
  await page.waitForFunction(()=>document.querySelector('#visitDetails').textContent.includes('Hand lifted'));
  await page.waitForSelector('#loadClip',{timeout:40000});
  assert.equal(readFileSync(cwd+'/speaker.log','utf8'),'hiss bark hiss ');
  await page.click('#loadClip');
  await page.waitForFunction(()=>document.querySelector('#visitClip').currentTime>0);
  assert.ok(await page.locator('#visitClip').evaluate(v=>v.duration>=34&&v.duration<=36));
  await page.click('#closePhoto');
  await linked.bringToFront();
  await linked.waitForSelector('#alertPlayer[src]');
  assert.equal(await linked.isVisible('#alertVideo'),true);
  await linked.click('#alertVideo button');
  await linked.waitForFunction(()=>!document.querySelector('#alertPlayer').hasAttribute('src'));
  await linked.close();
  assert.equal(await page.locator('.photoPreview').count(),1);
  assert.equal(await page.textContent('#catCount'),'0');
  assert.equal(await page.textContent('#handCount'),'1');
  await page.click('#hand');
  await page.getByText('Enable hand debugging',{exact:true}).waitFor();
  assert.equal(JSON.parse(readFileSync(root+'/settings.json')).armed,true);
  assert.deepEqual(errors,[]);
  console.log('PASS mobile hand debugging, repeating sounds, summary, one playable clip, separate counts and disarm safety');
}finally{
  const exit=once(child,'exit');
  child.kill();
  await exit;
  await browser?.close();
  rmSync(root,{recursive:true,force:true});
}
