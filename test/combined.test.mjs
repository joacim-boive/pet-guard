import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import {handFixture} from './hand-fixture.mjs';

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
  for (const name of ['server.mjs','guard.mjs','activity.mjs','clips.mjs','health.mjs','motion.mjs']) copyFileSync(new URL('../'+name,import.meta.url),join(cwd,name));
  mkdirSync(join(cwd,'push'));
  writeFileSync(join(cwd,'push','index.mjs'),`
    import {appendFileSync} from 'node:fs';
    export class AlertSender{
      notify(kind,time,id,jpeg){appendFileSync('push.log',JSON.stringify({kind,time,id,frame:jpeg.toString()})+'\\n');}
    }
  `);
  for (const name of ['local-login','ui-key']) writeFileSync(join(root,name),'mock');
  const settings=join(root,'settings.json');
  writeFileSync(settings,JSON.stringify({armed:true,camera:'1',profile:'animals',level:7,
    zone:[[.1,.1],[.9,.1],[.9,.9],[.1,.9]]}));
  writeFileSync(join(cwd,'bridge.mjs'),`
    const camera={id:'1',info:{model:'VMC4060'},pluginId:'@scrypted/arlo',
      interfaces:['RTCSignalingChannel','VideoCamera','Intercom','MotionSensor'],
      listen(opts,cb){this.notify=cb;return {removeListener:()=>{this.notify=null;}};}};
    export const connectScryptedClient=async()=>({systemManager:{
      getSystemState:()=>({'1':{}}),getDeviceById:()=>camera}});
    export const videoArgs=()=>{throw Error('wrong transport');};
  `);
  writeFileSync(join(cwd,'stream.mjs'),`
    export const play=()=>{throw Error('wrong speaker');};
    export function stream(args,frame,lost,camera,getTest,fullRate,{idle,wantsPreview,motion}){
      const cues=[];
      let stamp=0;
      let holdHiss=false,complete;
      function input({items,count,step,hold,quiet,signal}){
        if(items===null) { lost();return; }
        if(signal==='Arlo') camera.notify?.(camera,{},true);
        if(signal==='Mac') motion(performance.now());
        if(hold!==undefined) holdHiss=hold;
        if(!holdHiss) complete?.();
        for(let i=0;i<count;i++) {
          stamp+=step;
          if (quiet) {
            if (fullRate()) throw Error('Idle requested while following a subject');
            idle(stamp,wantsPreview()?Buffer.from(String(stamp)):undefined);
          } else frame(Buffer.from(String(stamp)),items,stamp,getTest());
        }
        setImmediate(()=>process.send({cues,fast:fullRate()}));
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
  const action=async (action,options={},expected=204)=>{
    const res=await fetch(origin+'/change',{headers,method:'POST',body:JSON.stringify({action,...options})});
    assert.equal(res.status,expected,await res.text());
  };
  const start=async()=>{
    child=fork('server.mjs',[],{cwd,env:{...process.env,PET_GUARD_PORT:port}});
    assert.equal((await once(child,'message'))[0],'ready');
  };
  let fast;
  async function frames(items,count=1,step=100,hold) {
    const reply=once(child,'message');
    const detections=items?.map(item=>item===true?handFixture():item===false?
      {x:.3,y:.1,w:.25,h:.4,hand:false,confidence:.95}:item)??null;
    child.send({items:detections,count,step,hold});
    const [result]=await reply;
    if (result==='ready') return result;
    fast=result.fast;
    return result.cues;
  }
  async function idleVideo(count) {
    const reply=once(child,'message');
    child.send({items:[],count,step:100,quiet:true});
    return (await reply)[0].cues;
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
  assert.equal(fast,false);
  assert.deepEqual(await frames([true]),[]);
  assert.equal(fast,true);
  assert.deepEqual(await frames([true]),['hiss']);
  assert.deepEqual(await frames([true],40),['hiss','bark']);
  assert.deepEqual(await frames([true],20),['hiss','bark']);
  await frames([],23);
  assert.deepEqual(await frames([true],2),['hiss','bark','hiss']);
  await frames([],25);
  assert.deepEqual(await frames([true,false],2),['hiss','bark','hiss','hiss']);
  assert.equal(fast,true);
  assert.equal((await state()).nextLevel,6);
  await action('cancelHand');
  const catOnly=await state();
  assert.ok(catOnly.armed && !catOnly.hand && !catOnly.handDebug);
  assert.deepEqual(await frames([false],40),['hiss','bark','hiss','hiss','bark']);
  const repeated=['hiss','bark','hiss','hiss','bark','hiss','bark'];
  assert.deepEqual(await frames([false],40),repeated.slice(0,-1));
  assert.deepEqual(await frames([false],40),repeated);
  assert.deepEqual(await frames([],42),repeated);
  assert.deepEqual(await frames([false]),repeated);
  assert.deepEqual(await frames([false]),[...repeated,'hiss']);
  assert.deepEqual(await frames([],65),[...repeated,'hiss']);
  for(let n=0;n<50 && (await gallery()).total<3;n++) await wait(20);
  const rows=await history();
  const notices=()=>readFileSync(join(cwd,'push.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(notices().map(({kind})=>kind),['hand','hand','cat']);
  assert.deepEqual(notices().map(({time})=>time),rows.filter(r=>['trigger','visit'].includes(r.event)).reverse().map(r=>r.time));
  for(const {id,frame} of notices()){
    assert.ok(rows.some(r=>r.photo?.file===id+'.jpg'));
    assert.equal(readFileSync(join(root,'alert-photos',id+'.jpg'),'utf8'),frame);
  }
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
  assert.equal(fast,false);
  const before=(await gallery()).total;
  for (const shape of ['fist','together','curled'])
    assert.deepEqual(await frames([handFixture({shape})],8),[]);
  // Palm at .86 is inside, little finger at .93 crosses the .90 edge.
  assert.deepEqual(await frames([handFixture({x:.86})],4),[]);
  assert.deepEqual(await frames([handFixture({x:.32})]),[]);
  assert.deepEqual(await frames([handFixture({x:.67})]),[]);
  assert.deepEqual(await frames([handFixture({shape:'fist'})],6),[]);
  assert.equal((await gallery()).total,before);
  assert.equal(notices().length,3);
  assert.equal((await history()).filter(row=>row.event==='trigger').length,2);
  await frames([],10);
  const lastFrame=(await state()).latest;
  await action('compareMotion',{id:'1',enabled:true});
  assert.deepEqual(await idleVideo(180),[]);
  const quiet=await state();
  assert.ok(quiet.live && quiet.handDebug && quiet.armed);
  assert.equal(quiet.latest,lastFrame);
  assert.equal(quiet.fps,0);
  assert.ok(quiet.comparison.ready);
  for (const signal of ['Arlo','Arlo','Mac']) {
    const reply=once(child,'message');
    child.send({signal,count:0});
    assert.deepEqual((await reply)[0].cues,[]);
  }
  const measured=await state();
  assert.equal(measured.comparison.arloFirst+measured.comparison.tied,1);
  assert.ok(measured.armed && measured.handDebug);
  assert.equal((await gallery()).total,before);
  assert.equal((await history()).filter(r=>r.event==='motionArlo').length,1);
  // The first two matching frames after a long quiet period still count.
  assert.deepEqual(await frames([true],2),['hiss']);
  await frames([true],40);
  await action('compareMotion',{id:'1',enabled:false});
  assert.equal((await state()).comparison,undefined);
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
  // Abort on a gap, then resume the same sequence after two fresh frames.
  await frames([true],2,50,true);
  assert.equal((await frames([true],1,1000)).at(-1),'aborted');
  assert.equal((await state()).nextLevel,undefined);
  const paused=await frames([true],1,4100,false);
  assert.equal(paused.at(-1),'aborted');
  assert.deepEqual(await frames([true],1,100,false),[...paused,'bark']);
  const noticesBeforeReconnect=notices().length;
  assert.equal(await frames(null),'ready');
  assert.deepEqual(await frames([true],1,100000),[]);
  assert.deepEqual(await frames([true],1),['hiss']);
  assert.equal(notices().length,noticesBeforeReconnect);
  await frames([],25,100,false);
  const held=await frames([true],2);
  assert.equal(held.at(-1),'hiss');
  assert.deepEqual(await frames([handFixture({shape:'fist'})],50),held);
  assert.equal((await state()).nextLevel,undefined);
  // Quiet hand tests share the same speaker, timing and photo rules. They
  // must not change cat alerts or count as testing the real animal clips.
  await action('softHandTones',{enabled:'yes'},400);
  await action('softHandTones',{enabled:true});
  assert.equal(JSON.parse(readFileSync(settings)).softHandTones,true);
  const done=once(child,'exit');
  child.kill();
  await done;
  // Forget the earlier speaker results, so soft tones alone cannot pass for them.
  const {saved,...untested}=JSON.parse(readFileSync(settings));
  writeFileSync(settings,JSON.stringify(untested));
  await start();
  await frames([],23);
  const soft=await state();
  assert.ok(soft.armed && soft.handDebug && soft.softHandTones);
  const savedBeforeSoft=(await gallery()).total;
  assert.deepEqual(await frames([true],2),[2]);
  assert.ok((await state()).handSoundBusy);
  await action('softHandTones',{enabled:false},400);
  assert.deepEqual(await frames([true],39),[2]);
  assert.deepEqual(await frames([true]),[2,2]);
  const afterTone=await state();
  assert.ok(afterTone.handResult.soft && afterTone.handSoundBusy);
  assert.equal(afterTone.nextLevel,5);
  await action('softHandTones',{enabled:false},400);
  assert.equal(afterTone.tested,false);
  assert.deepEqual(afterTone.testedClips,[]);
  const countBeforeRepeat=notices().length;
  assert.deepEqual(await frames([true],40),[2,2,2]);
  assert.deepEqual(await frames([true],40),[2,2,2,2]);
  assert.equal(notices().length,countBeforeRepeat);
  await frames([],12);
  assert.deepEqual(await frames([true],2),[2,2,2,2,2]);
  assert.deepEqual(await frames([],42),[2,2,2,2,2]);
  assert.deepEqual(await frames([true,false],2,100,true),[2,2,2,2,2,'hiss']);
  assert.deepEqual(await frames([],2),[2,2,2,2,2,'hiss']);
  assert.deepEqual(await frames([false],1,100,false),[2,2,2,2,2,'hiss']);
  assert.deepEqual(await frames([false],40),[2,2,2,2,2,'hiss','bark']);
  // The speaker spy returns immediately. Allow the photo writes to settle.
  for(let n=0;n<50 && (await gallery()).total<savedBeforeSoft+3;n++) await wait(20);
  assert.equal((await gallery()).total,savedBeforeSoft+3);
  const handFile=notices()[countBeforeRepeat-1].id+'.jpg';
  const review=async()=> (await gallery()).items.find(i=>i.photo.file===handFile).photo;
  for(let n=0;n<50 && (await review()).nextVisitMs==null;n++)await wait(20);
  const handReview=await review();
  assert.ok(handReview.handTest && handReview.spanMs>=12000);
  assert.equal(handReview.interrupted,false);
  assert.ok(Number.isFinite(handReview.nextVisitMs));
  assert.deepEqual(handReview.results.map(r=>r.state),Array(4).fill('sent'));
  assert.deepEqual(handReview.cues,['hiss','bark','hiss','bark']);
  const catData=await fetch(origin+'/cats',{headers}).then(r=>r.json());
  assert.ok(!catData.photos.some(p=>p.handTest||p.file===handFile));
  const soundLog=await history();
  assert.ok(soundLog.some(r=>r.source==='hand' && r.event==='softTone' && r.title==='Soft double tone queued'));
  assert.ok(soundLog.some(r=>r.source==='hand' && r.title==='Soft follow-up sent'));
  assert.ok(soundLog.some(r=>r.kind==='hand' && r.title==='Soft follow-up cancelled'));
  assert.ok(soundLog.find(r=>r.event==='trigger').photo);
  await frames([],76);
  // Another confirmed visit within the 30 second sound cooldown has its own frame.
  const visits=notices().length;
  assert.deepEqual(await frames([false],2),[2,2,2,2,2,'hiss','bark']);
  assert.equal(notices().length,visits+1);
  const cooldown=notices().at(-1);
  const completed=notices().at(-2);
  const previousVisit=async()=> (await gallery()).items.find(v=>v.photo.file===completed.id+'.jpg').photo;
  for(let n=0;n<50 && !(await previousVisit()).nextVisitMs;n++) await wait(20);
  const summary=await previousVisit();
  assert.ok(summary.spanMs>=4000);
  assert.deepEqual(summary.results,[{name:'Hiss',state:'sent'},{name:'Three barks',state:'sent'}]);
  assert.ok(Number.isFinite(summary.nextVisitMs));
  assert.equal(cooldown.kind,'cat');
  for(let n=0;n<50 && (await gallery()).total<savedBeforeSoft+4;n++) await wait(20);
  assert.equal(readFileSync(join(root,'alert-photos',cooldown.id+'.jpg'),'utf8'),cooldown.frame);
  await frames([],76);
  await action('softHandTones',{enabled:false});
  assert.equal((await state()).softHandTones,false);
  assert.deepEqual((await frames([true],2)).slice(-1),['hiss']);
  await action('stop');
  const off=JSON.parse(readFileSync(settings));
  assert.ok(!off.armed && !off.handDebug);
  await action('preview',{id:'1'});
  assert.equal((await once(child,'message'))[0],'ready');
  await frames([]);
  await action('softHandTones',{enabled:true});
  await action('hand');
  assert.deepEqual(await frames([true],2),[2]);
  assert.deepEqual(await frames([true],40),[2,2]);
  assert.equal((await state()).hand,false);
  await action('arm',{profile:'animals'},400);
});
