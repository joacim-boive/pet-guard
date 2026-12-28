import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {Clips,readClip,encode} from '../clips.mjs';
import {Activity} from '../activity.mjs';
import {AlertSequence} from '../guard.mjs';
import {randomUUID} from 'node:crypto';

test('cat follow-up waits for positive evidence and expires on prolonged absence',()=>{
  for(const delay of [500,1000]){
    const seq=new AlertSequence(900);
    assert.equal(seq.cue(true,true,0,7,'animals'),'hiss');
    for(let t=250;t<4000;t+=250)assert.equal(seq.cue(false,t!==250,t,7,'animals'),undefined);
    assert.equal(seq.cue(false,false,4000,7,'animals'),undefined);
    assert.equal(seq.cue(false,true,3750+delay,7,'animals'),delay===500?'bark':undefined);
  }
});
for(const kind of ['hand','cat'])for(const audio of [true,false])test(kind+' 35 second visit, scoped access and deletion, audio='+audio,async t=>{
  const root=mkdtempSync(join(tmpdir(),'visit-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=new Activity(join(root,'activity.json'));
  const jpeg=readFileSync('push/sample.jpg');
  const id=randomUUID(),file=id+'.jpg';
  await store.capture(store.add('1',kind,'Visit','',{event:kind==='hand'?'trigger':'visit'}),jpeg,[{hand:kind==='hand',inside:true,x:.2,y:.2,w:.3,h:.3}],Date.now(),id);
  if(kind==='hand')await assert.rejects(store.updateCat('1',file,{label:'cat1'}));
  const clips=new Clips(store,'1');
  for(let n=0;n<36000;n+=250){
    if(n===6000)clips.begin(file,n);
    clips.add(jpeg,false,n);
    if(audio)clips.add(Buffer.alloc(24000,1),true,n);
  }
  await clips.finish([...clips.jobs][0],36000);
  assert.deepEqual(store.album.get(file).photo.clip,{seconds:35,audio,partial:false});
  assert.equal(await readClip(store,'2',file),undefined);
  assert.ok((await readClip(store,'1',file)).length);
  const path=join(store.photos,file+'.mp4');
  const info=JSON.parse(execFileSync('/opt/homebrew/bin/ffprobe',['-v','error','-show_streams','-of','json',path]));
  assert.deepEqual(info.streams.map(s=>s.codec_name),audio?['h264','aac']:['h264']);
  assert.equal(Number(info.streams[0].duration),35);
  await store.deletePhoto('1',file);
  assert.throws(()=>readFileSync(path),{code:'ENOENT'});
});

test('zero-filled camera audio is identified and omitted',async t=>{
  const root=mkdtempSync(join(tmpdir(),'silent-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const data=readFileSync('push/sample.jpg');
  const path=join(root,'clip.mp4');
  const clip=await encode(path,[{t:0,data},{t:250,data}],[{t:250,data:Buffer.alloc(24000)}],500);
  assert.deepEqual(clip,{audio:false,silent:true,seconds:.5});
  const streams=execFileSync('/opt/homebrew/bin/ffprobe',['-v','error','-show_streams',path]);
  assert.ok(!streams.includes('codec_type=audio'));
});
