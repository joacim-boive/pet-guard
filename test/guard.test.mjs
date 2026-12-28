import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {Visit,HandRelease,AlertSequence,onBench,validZone,chirp,pattern} from '../guard.mjs';
import {playInCall} from '../camera-call.mjs';
import {videoArgs,play} from '../stream.mjs';

const zone=[[.1,.2],[.6,.2],[.9,.7],[.2,.7]];
const cat={x:.3,y:.1,w:.2,h:.5,confidence:.85};

test('accepts a bench in either direction and rejects crossed or empty outlines',()=>{
  assert.ok(validZone(zone));
  assert.ok(validZone(zone.toReversed()));
  for (const z of [[],[zone[0],zone[2],zone[1],zone[3]],[[0,0],[1,1],[1,1],[1,2]],null,{}]) assert.equal(validZone(z),false);
});
test('uses the bottom center of the box, ignoring floor overlap and uncertain sightings',()=>{
  assert.equal(onBench(cat,zone),true);
  assert.equal(onBench({...cat,y:.3},zone),false);
  assert.equal(onBench({...cat,confidence:.3},zone),false);
  assert.equal(onBench(cat,[]),false);
});
test('requires consecutive sightings, observed departure and cooldown',()=>{
  const v=new Visit();
  const alerts=[];
  for(let t=0;t<=46000;t+=250){
    const seen=t===0 || (t>500&&t<3000) || (t>=9500&&t<35000) || t>=45000;
    if(v.update(seen,t)) alerts.push(t);
  }
  assert.deepEqual(alerts,[1000,45250]);
});
test('a stream interruption neither proves departure nor joins isolated frames',()=>{
  const v=new Visit();
  assert.equal(v.update(true,0),false);
  assert.equal(v.update(true,10000),false);
  assert.equal(v.update(true,10250),true);
  assert.equal(v.update(false,65000),false);
  assert.equal(v.update(true,65250),false);
  assert.equal(v.update(true,65500),false);
});
test('repeat hand tests require two visible clear seconds and then a new hand',()=>{
  const release=new HandRelease();
  for(let t=0;t<=10000;t+=50) assert.equal(release.update(true,t),false);
  for(let t=10050;t<=12000;t+=50) assert.equal(release.update(false,t),false);
  assert.equal(release.update(true,12050),false);
  for(let t=12100;t<=14100;t+=50) assert.equal(release.update(false,t),false);
  assert.equal(release.ready,true);
  assert.equal(release.update(true,14150),true);
  assert.equal(release.update(true,14200),false);
});
test('a frozen feed cannot count towards release or trigger immediately after a gap',()=>{
  const release=new HandRelease();
  release.update(false,0);
  release.update(false,3000);
  assert.equal(release.ready,false);
  for (let t=3500;t<=5000;t+=500) release.update(false,t);
  assert.equal(release.ready,true);
  assert.equal(release.update(true,6000),false);
  assert.equal(release.ready,false);
});
test('idle camera heartbeats preserve a ready hand trigger without creating a release',()=>{
  const release=new HandRelease();
  for(let t=0;t<4000;t+=100) release.heartbeat(t);
  assert.equal(release.ready,false);
  for(let t=4000;t<=6000;t+=100) release.update(false,t);
  for(let t=6100;t<=30000;t+=100) release.heartbeat(t);
  assert.equal(release.update(true,30100),true);
  for(let t=30200;t<=32500;t+=100) release.update(false,t);
  assert.equal(release.ready,true);
  release.heartbeat(34700);
  assert.equal(release.ready,false);
  assert.equal(release.update(true,34800),false);
});
test('finite two-pulse audio at all five levels, measured as PCM without playback',()=>{
  let last=0;
  for (let level=1;level<=5;level++) {
    const pcm=execFileSync('ffmpeg',['-v','error',...chirp(level).inputArguments.slice(1),'-f','s16le','pipe:1']);
    function peak(from,to) {
      let m=0;
      for(let i=from*48;i<to*48;i++) m=Math.max(m,Math.abs(pcm.readInt16LE(2*i)));
      return m;
    }
    assert.equal(pcm.length,2*48000*2.25);
    assert.equal(peak(0,1450)+peak(1660,1770)+peak(1980,2250),0);
    const amplitude=peak(1450,1660);
    assert.ok(amplitude>last&&amplitude<0.36*32768);
    assert.ok(peak(1770,1980)>last);
    last=amplitude;
  }
  assert.throws(()=>chirp(8));
});
test('new levels are finite, separated pulses with increasing peak levels',()=>{
  for (const [level,count,gain] of [[6,3,.45],[7,4,.55]]) {
    const pcm=execFileSync('ffmpeg',['-v','error',...chirp(level).inputArguments.slice(1),'-f','s16le','pipe:1']);
    let maximum=0, bursts=0, quiet=10000;
    for(let i=0;i<pcm.length;i+=2){
      const sample=Math.abs(pcm.readInt16LE(i));
      maximum=Math.max(maximum,sample);
      if(sample>10){if(quiet>2000) bursts++; quiet=0;} else quiet++;
    }
    assert.ok(Math.abs(maximum/32768-gain)<.001);
    assert.equal(bursts,count);
    assert.equal(pattern(level).tones.length,count);
  }
});
test('starts at 5, takes eight seconds per step and respects the tested ceiling',()=>{
  for(const max of [1,5,6,7]){
    const seq=new AlertSequence(), alerts=[];
    for(let t=0;t<=65000;t+=250){
      const level=seq.update(t===0,true,t,max);
      if(level)alerts.push([level,t]);
    }
    assert.deepEqual(alerts,max<6?[[max,0]]:[[5,0],[6,8000],[7,16000]].slice(0,max-4));
  }
});
test('lost video or a missing detection cancels escalation until a new visit',()=>{
  for(const miss of ['gap','exit','stop']){
    const seq=new AlertSequence();
    assert.equal(seq.update(true,true,0,7),5);
    for(let t=250;t<20000;t+=250){
      if(miss==='gap'&&t>=7000&&t<8500)continue;
      if(miss==='stop'&&t===7000)seq.cancel();
      assert.equal(seq.update(false,miss!=='exit'||t!==7000,t,7),undefined);
    }
    assert.equal(seq.update(true,true,32000,7),5);
  }
});
test('cancelled call disables talk before scheduled sound',async()=>{
  const ctrl=new AbortController(),states=[];
  const call={async setPlayback({audio}){states.push(audio); if(audio)ctrl.abort();}};
  let scheduled=false;
  await assert.rejects(playInCall(call,{async evaluate(fn){if(fn.toString().includes('createBuffer'))scheduled=true;}},7,ctrl.signal));
  assert.deepEqual(states,[true,false]);
  assert.equal(scheduled,false);
});
test('requests named RTSP stream from Scrypted and rejects non-stream sources',async()=>{
  let url='rtsps://example.invalid/sample';
  const camera={getVideoStreamOptions:()=>[{id:'default',container:'rtsp'}],getVideoStream:({id})=>{assert.equal(id,'default');return {};}};
  const sdk={mediaManager:{convertMediaObjectToBuffer:()=>Buffer.from(JSON.stringify({url}))}};
  assert.equal((await videoArgs(sdk,camera)).at(-1),url);
  url='file:///bad';
  await assert.rejects(videoArgs(sdk,camera));
});
test('prefers the cloud session required for SIP audio when a hub offers Local RTSP first',async()=>{
  const camera={getVideoStreamOptions:()=>[
    {id:'default',name:'Local RTSP',container:'rtsp'},
    {id:'rtsp',name:'Cloud RTSP',container:'rtsp'},
    {id:'webrtc',name:'WebRTC',container:'rtsp'}],
    getVideoStream:({id})=>{assert.equal(id,'rtsp');return {};}};
  const sdk={mediaManager:{convertMediaObjectToBuffer:()=>Buffer.from(JSON.stringify({url:'rtsp://localhost/test'}))}};
  assert.equal((await videoArgs(sdk,camera)).at(-1),'rtsp://localhost/test');
});
test('intercom shutdown runs even on failed audio setup',async()=>{
  let stopped=false;
  await assert.rejects(play({mediaManager:{createFFmpegMediaObject:m=>m}},
    {startIntercom:()=>{throw Error('offline');},stopIntercom:()=>{stopped=true;}},1,new AbortController().signal));
  assert.ok(stopped);
});
test('animal mode gives one hiss, three barks four seconds later, then silence until a new visit',()=>{
  const seq=new AlertSequence(), visit=new Visit(), cues=[];
  for(let t=0;t<=65500;t+=250){
    const seen=t<50000 || t>=57000;
    const cue=seq.cue(visit.update(seen,t),seen,t,7,'animals');
    if(cue)cues.push([cue,t]);
  }
  assert.deepEqual(cues,[['hiss',250],['bark',4250],['hiss',57250],['bark',61250]]);
});
test('leaving the worktop or losing visibility after the hiss suppresses the bark',()=>{
  for (const reason of ['left','lost','missing-frame']){
    const seq=new AlertSequence(), visit=new Visit(), cues=[];
    for(let t=0;t<=24000;t+=250){
      if(reason==='lost' && t>=3000 && t<=4500)continue;
      const seen=reason==='left'?t<4000:reason!=='missing-frame'||t!==4250;
      const cue=seq.cue(visit.update(seen,t),seen,t,7,'animals');
      if(cue)cues.push(cue);
    }
    assert.deepEqual(cues,['hiss']);
    if(reason==='left')assert.equal(visit.occupied,false);
  }
});

test('cat alerts repeat without overlapping or exceeding the tested ceiling',async()=>{
  const {CatAlerts}=await import('../guard.mjs');
  for(const [profile,limit,expected] of [
    ['animals',7,['hiss','bark','hiss','bark','hiss']],
    ['chirp',3,[3,3,3,3,3]],['chirp',7,[5,6,7,7,7]]]){
    const seq=new CatAlerts(), played=[];
    const interval=profile==='animals'?4000:8000;
    for(let t=0;t<=interval*4+500;t+=250){
      const cue=seq.cue(t===0,true,t,limit,profile,t===interval,2,false);
      if(cue)played.push([cue,t]);
    }
    assert.deepEqual(played,expected.map((v,i)=>[v,i?i*interval+250:0]));
    seq.cancel();
    assert.equal(seq.cue(false,true,interval*5,limit,profile,false,2,false),undefined);
  }
});
