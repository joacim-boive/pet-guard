import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';

// Real monitor, mock cameras and speaker, isolated settings directory.
test('outline and speaker tests survive camera switches and restarts',{timeout:30000},async t=>{
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=String(listener.address().port), origin='http://127.0.0.1:'+port;
  listener.close();
  await once(listener,'close');
  const root=mkdtempSync(join(tmpdir(),'pg-saved-')), cwd=join(root,'runtime');
  let child;
  const stop=async()=>{if(child && child.exitCode===null && !child.signalCode){const exit=once(child,'exit');child.kill();await exit;}};
  t.after(async()=>{await stop();rmSync(root,{recursive:true,force:true});});
  mkdirSync(join(cwd,'push'),{recursive:true});
  for (const name of ['server','guard','activity','clips','health','motion'])
    copyFileSync(new URL('../'+name+'.mjs',import.meta.url),join(cwd,name+'.mjs'));
  writeFileSync(join(cwd,'push/index.mjs'),'export class AlertSender{notify(){}}');
  for (const name of ['local-login','ui-key']) writeFileSync(join(root,name),'mock');
  writeFileSync(join(cwd,'bridge.mjs'),`
    const make=id=>({id,info:{model:'VMC4060'},pluginId:'@scrypted/arlo',
      interfaces:['RTCSignalingChannel','VideoCamera','Intercom']});
    const cameras={1:make('1'),2:make('2')};
    export const connectScryptedClient=async()=>({systemManager:{
      getSystemState:()=>cameras,getDeviceById:id=>cameras[id]}});
    export const videoArgs=()=>{throw Error('wrong transport');};
  `);
  writeFileSync(join(cwd,'stream.mjs'),`
    export const play=async()=>{};
    export function stream(args,frame,lost,camera,getTrial){
      const timer=setInterval(()=>frame(Buffer.from('x'),[],performance.now(),getTrial()),100);
      const close=()=>clearInterval(timer);
      close.play=async()=>{};
      return close;
    }
  `);
  const state=async()=>(await fetch(origin+'/state',{headers:{Authorization:'Bearer mock'}})).json();
  const until=async check=>{
    let last;
    for(let i=0;i<100;i++){
      try{last=await state();if(check(last))return last;}catch{}
      await wait(100);
    }
    assert.fail(JSON.stringify(last));
  };
  const change=async data=>{
    const res=await fetch(origin+'/change',{method:'POST',body:JSON.stringify(data),
      headers:{Authorization:'Bearer mock',Origin:origin}});
    assert.ok(res.ok,await res.text());
  };
  const start=()=>{child=fork('server.mjs',{cwd,env:{...process.env,PET_GUARD_PORT:port},stdio:['ignore','ignore','inherit','ipc']});};
  const zone=[[.1,.1],[.9,.1],[.9,.9],[.1,.9]];
  const select=async id=>{await change({action:'preview',id});return until(s=>s.camera===id&&s.live);};

  start();
  await until(s=>s.cameras.length===2);
  await select('1');
  await change({action:'zone',zone});
  await change({action:'profile',profile:'animals'});
  for (const clip of ['hiss','bark']) {
    await change({action:'test',profile:'animals',clip});
    await until(s=>s.testedClips.includes(clip)&&!s.busy);
  }

  const other=await select('2');
  assert.deepEqual([other.zone,other.tested],[[],false]);
  const back=await select('1');
  assert.deepEqual([back.zone,back.profile,back.tested],[zone,'animals',true]);

  await change({action:'profile',profile:'chirp'});
  await change({action:'profile',profile:'animals'});
  assert.equal((await state()).tested,true);

  await stop();
  start();
  await until(s=>s.cameras.length===2);
  const restarted=await select('1');
  assert.deepEqual([restarted.zone,restarted.tested],[zone,true]);
  await change({action:'arm',profile:'animals',level:1});
  assert.equal((await state()).armed,true);
});
