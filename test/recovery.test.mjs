import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

// Advance wall time only in this isolated child. No real camera, network or push.
test('monitor renews once, releases the old call and notifies once across busy retries',{timeout:24000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'pg-renew-')),cwd=join(root,'runtime');
  mkdirSync(cwd);
  mkdirSync(join(cwd,'push'));
  for(const name of ['server','activity','guard','motion','health','clips'])
    copyFileSync(new URL('../'+name+'.mjs',import.meta.url),join(cwd,name+'.mjs'));
  writeFileSync(join(root,'local-login'),'mock');
  writeFileSync(join(root,'settings.json'),JSON.stringify({armed:true,camera:'1',profile:'animals',zone:[]}));
  writeFileSync(join(cwd,'push/index.mjs'),`
    export class AlertSender {notify(kind){process.send(kind);}}
  `);
  writeFileSync(join(cwd,'bridge.mjs'),`
    let now=Date.now();
    Date.now=()=>now;
    process.on('message',ms=>{now+=ms;globalThis.refresh?.()});
    const camera={id:'1',info:{model:'VMC4060'},pluginId:'@scrypted/arlo',interfaces:['VideoCamera','RTCSignalingChannel']};
    export const connectScryptedClient=async()=>({systemManager:{getSystemState:()=>({'1':{}}),getDeviceById:()=>camera}});
    export const videoArgs=()=>{throw Error('wrong transport')};
  `);
  writeFileSync(join(cwd,'stream.mjs'),`
    export function play(){throw Error('unexpected playback')}
    let attempts=0;
    export function stream(args,frame,lost,camera,getTrial){
      attempts++;
      if(attempts===1){
        globalThis.refresh=()=>frame(Buffer.from('test'),[],performance.now(),getTrial());
        setImmediate(()=>{globalThis.refresh();process.send('live')});
      }else setImmediate(()=>{lost('Camera busy');process.send('busy')});
      return ()=>{globalThis.refresh=null;process.send('closed')};
    }
  `);
  const child=fork('server.mjs',{cwd,env:{...process.env,PET_GUARD_PORT:'0'}});
  t.after(async()=>{
    if(child.exitCode===null && !child.signalCode){const exit=once(child,'exit');child.kill();await exit;}
    rmSync(root,{recursive:true,force:true});
  });
  const events=[];
  child.on('message',s=>events.push(s));
  const until=async kind=>{
    for(let i=0;i<80 && !events.includes(kind);i++)await wait(50);
    assert.ok(events.includes(kind),JSON.stringify(events));
  };
  await until('live');
  child.send(29*60000);
  await until('closed');
  child.send(1100);
  await until('busy');
  // 1.1 s elapsed waiting to retry. Check just before and just after five minutes.
  child.send(298000);
  await wait(1300);
  assert.ok(!events.includes('outage'));
  child.send(1000);
  await until('outage');
  child.send(120000);
  await wait(1400);
  assert.equal(events.filter(x=>x==='outage').length,1);
  assert.ok(events.filter(x=>x==='busy').length>=3);
  assert.deepEqual(events.slice(0,2),['live','closed']);
});
