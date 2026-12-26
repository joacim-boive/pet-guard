import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';

// Use the real monitor with an isolated settings directory, synthetic detections
// and an intercom spy. Nothing in this process accesses Scrypted or a camera.
test('armed hand debugging persists and can be ended independently of cat alerts',{timeout:24000},async t=>{
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=String(listener.address().port);
  const origin='http://127.0.0.1:'+port;
  listener.close();
  await once(listener,'close');
  const root=mkdtempSync(join(tmpdir(),'pet-guard-'));
  const cwd=join(root,'runtime');
  let child;
  t.after(()=>{ child?.kill();rmSync(root,{recursive:true,force:true}); });
  mkdirSync(cwd);
  for (const name of ['server.mjs','guard.mjs','activity.mjs']) copyFileSync(new URL('../'+name,import.meta.url),join(cwd,name));
  for (const name of ['local-login','ui-key']) writeFileSync(join(root,name),'mock');
  const settings=join(root,'settings.json');
  writeFileSync(settings,JSON.stringify({armed:true,camera:'1',profile:'animals',level:7,
    zone:[[.1,.1],[.9,.1],[.9,.9],[.1,.9]]}));
  writeFileSync(join(cwd,'bridge.mjs'),`
    const camera={id:'1',info:{model:'VMC4060'},pluginId:'@scrypted/arlo',
      interfaces:['RTCSignalingChannel','VideoCamera','Intercom']};
    export const connectScryptedClient=async()=>({systemManager:{
      getSystemState:()=>({'1':{}}),getDeviceById:()=>camera}});
    export const videoArgs=()=>{throw Error('wrong transport');};
  `);
  writeFileSync(join(cwd,'stream.mjs'),`
    export const play=()=>{throw Error('wrong speaker');};
    export function stream(args,frame,lost,camera,getTest){
      const cues=[];
      let stamp=0;
      let holdHiss=false,complete;
      function input({items,count,step,hold}){
        if(items===null) { lost();return; }
        if(hold!==undefined) holdHiss=hold;
        if(!holdHiss) complete?.();
        for(let i=0;i<count;i++) {
          stamp+=step;
          frame(Buffer.from(String(stamp)),items.map(hand=>({x:.3,y:.1,w:.25,h:.4,hand,confidence:.95})),stamp,getTest());
        }
        setImmediate(()=>process.send(cues));
      }
      function close(){process.off('message',input);}
      close.play=async (clip,signal,scheduled)=>{
        cues.push(clip);
        scheduled?.(performance.now());
        if(holdHiss && clip==='hiss') await new Promise(resolve=>{
          complete=resolve;
          signal.addEventListener('abort',()=>{cues.push('aborted');resolve();},{once:true});
        });
      };
      process.on('message',input);
      process.send('ready');
      return close;
    }
  `);
  const headers={Authorization:'Bearer mock',origin};
  const state=()=>fetch(origin+'/state',{headers}).then(r=>r.json());
  const history=()=>fetch(origin+'/activity',{headers}).then(r=>r.json()).then(data=>data.rows);
  const gallery=()=>fetch(origin+'/photos',{headers}).then(r=>r.json());
  const action=async action=>{
    const res=await fetch(origin+'/change',{headers,method:'POST',body:JSON.stringify({action})});
    assert.equal(res.status,204,await res.text());
  };
  const start=async()=>{
    child=fork('server.mjs',[],{cwd,env:{...process.env,PET_GUARD_PORT:port}});
    assert.equal((await once(child,'message'))[0],'ready');
  };
  async function frames(items,count=1,step=100,hold) {
    const reply=once(child,'message');
    child.send({items,count,step,hold});
    return (await reply)[0];
  }
  await start();
  await frames([]);
  await action('debugHand');
  assert.equal(JSON.parse(readFileSync(settings)).handDebug,true);
  const exit=once(child,'exit');
  child.kill();
  await exit;
  await start();
  const live=await state();
  assert.ok(live.armed && live.hand && live.handDebug);
  assert.equal(live.repeatUntil,null);
  // Every item marks either a hand (true) or a cat (false).
  assert.deepEqual(await frames([],22),[]);
  assert.deepEqual(await frames([true],2),['hiss']);
  assert.deepEqual(await frames([true],40),['hiss','bark']);
  assert.deepEqual(await frames([true],20),['hiss','bark']);
  await frames([],23);
  assert.deepEqual(await frames([true],2),['hiss','bark','hiss']);
  await frames([],25);
  assert.deepEqual(await frames([true,false],2),['hiss','bark','hiss','hiss']);
  assert.equal((await state()).nextLevel,6);
  await action('cancelHand');
  const catOnly=await state();
  assert.ok(catOnly.armed && !catOnly.hand && !catOnly.handDebug);
  assert.deepEqual(await frames([false],40),['hiss','bark','hiss','hiss','bark']);
  for(let n=0;n<50 && (await gallery()).total<3;n++) await wait(20);
  const rows=await history();
  assert.equal(rows.filter(row=>row.event==='trigger').length,2);
  assert.equal(rows.filter(row=>row.event==='visit').length,1);
  assert.equal(rows.filter(row=>row.photo).length,3);
  const alert=rows.find(row=>row.kind==='cat'&&row.photo);
  assert.equal(alert.event,'visit');
  assert.equal(alert.photo.boxes.length,1);
  const handAlerts=rows.filter(row=>row.kind==='hand' && row.photo);
  assert.equal(handAlerts.length,2);
  assert.notEqual(handAlerts[0].photo.file,handAlerts[1].photo.file);
  assert.equal((await gallery()).total,3);
  for (const [row,stamp] of [[handAlerts[1],'2400'],[handAlerts[0],'10900'],[alert,'13600']]) {
    const res=await fetch(origin+'/photo/'+row.photo.file,{headers});
    assert.equal(await res.text(),stamp);
  }
  assert.ok(rows.some(row=>row.kind==='hand' && row.title==='Barks cancelled'));
  assert.ok(rows.some(row=>row.kind==='control' && row.title==='Hand detection turned off'));
  for(const source of ['cat','hand']){
    assert.ok(rows.some(row=>row.source===source && row.event==='hiss' && Number.isFinite(row.delayMs)));
    assert.ok(rows.some(row=>row.source===source && row.title==='Three barks sent'));
  }
  await action('debugHand');
  assert.equal(await frames(null),'ready');
  assert.deepEqual(await frames([true],20),[]);
  assert.ok((await state()).handDebug);
  await frames([],80);
  assert.deepEqual(await frames([true],2),['hiss']);
  await frames([true],40);
  assert.deepEqual(await frames([],24),['hiss','bark']);
  // Second placement, then the short loss of tracking seen in the live log.
  assert.deepEqual(await frames([true],2,60,true),['hiss','bark','hiss']);
  assert.deepEqual(await frames([],1,94),['hiss','bark','hiss']);
  assert.equal((await state()).nextLevel,6);
  assert.equal((await state()).busy,true);
  await frames([],3,100);
  await frames([true],35,100,false);
  // Missing at the four-second mark must never play barks from stale evidence.
  assert.deepEqual(await frames([],2,100),['hiss','bark','hiss']);
  assert.deepEqual(await frames([true],2),['hiss','bark','hiss','bark']);
  assert.deepEqual(await frames([true],30),['hiss','bark','hiss','bark']);
  // A real release must reliably allow the next placement within a second.
  await frames([],11);
  assert.equal((await state()).status,'Ready for another hand test');
  assert.deepEqual(await frames([true],2,60,true),['hiss','bark','hiss','bark','hiss']);
  await frames([],7);
  assert.equal((await state()).nextLevel,undefined);
  assert.deepEqual(await frames([],50,100,false),['hiss','bark','hiss','bark','hiss']);
  // A real camera gap still cancels the in-flight sound and escalation.
  await frames([true],2,50,true);
  assert.equal((await frames([true],1,1000)).at(-1),'aborted');
  assert.equal((await state()).nextLevel,undefined);
  await action('stop');
  const off=JSON.parse(readFileSync(settings));
  assert.ok(!off.armed && !off.handDebug);
});
