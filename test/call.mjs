// Local-only Chrome media test. Neither camera nor speakers are connected.
import {chromium} from '../.build/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import {grabFrame,playInCall,prepareSounds} from '../camera-call.mjs';

const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--autoplay-policy=no-user-gesture-required']});
try {
  // Drive the real sampling function with a deterministic clock and the
  // same stationary frame after a single small change.
  const sampler=await browser.newPage();
  await sampler.evaluate(()=>{
    const surface=window.video=document.createElement('canvas');
    surface.width=surface.videoWidth=960;
    surface.height=surface.videoHeight=540;
    surface.readyState=4;
    window.pc={connectionState:'connected'};
    window.now=0;
    performance.now=()=>window.now;
    surface.requestVideoFrameCallback=fn=>fn();
    window.paint=color=>{
      const ctx=surface.getContext('2d');
      ctx.fillStyle=color;
      ctx.fillRect(400,370,33,30);
    };
    window.paint('#101010');
  });
  async function sample(time,color,fullRate=false,preview=false,motionStart=false) {
    await sampler.evaluate(([t,c])=>{window.now=t;if(c)window.paint(c);},[time,color]);
    const result=await sampler.evaluate(grabFrame,{fullRate,preview});
    assert.ok(result);
    assert.equal(!!result.motionStart,motionStart);
    if(result.idle && !preview) assert.equal(result.jpeg,undefined);
    else assert.ok(result.jpeg.startsWith('/9j/'));
    return !result.idle;
  }
  assert.ok(await sample(0));
  assert.equal(await sample(60),false);
  assert.equal(await sample(180,'#131313'),false);
  await sampler.evaluate(()=>{
    const ctx=window.video.getContext('2d');
    ctx.fillStyle='#777';
    for (let i=0;i<12;i++) ctx.fillRect(60*i,60,7,7);
  });
  assert.equal(await sample(320),false); // isolated pixels across the image
  assert.equal(await sample(470),false);
  // Idle heartbeats, including live preview requests, never feed Vision.
  for(let t=520;t<=12520;t+=100)
    assert.equal(await sample(t,null,false,t%500===20),false);
  assert.ok(await sample(12580,'#eeeeee',false,true,true)); // motion takes priority over preview
  assert.ok(await sample(12640)); // immediately confirm a still subject
  assert.ok(await sample(12710));
  for (let t=12770;t<=17000;t+=65) assert.ok(await sample(t,null,true));
  assert.ok(await sample(17100));
  assert.equal(await sample(17160),false);
  assert.ok(await sample(17220,'#101010',false,false,true));
  assert.equal(await sample(18500),false);
  assert.equal(await sample(30500,null,false,true),false);
  await sampler.evaluate(()=>{window.pc.connectionState='connecting';});
  assert.equal(await sampler.evaluate(grabFrame,{fullRate:false}),null);
  await sampler.evaluate(()=>{window.pc.connectionState='connected';});
  assert.deepEqual(await sampler.evaluate(grabFrame,{fullRate:true,backpressure:true}),{skipped:true});
  assert.ok((await sampler.evaluate(grabFrame,{fullRate:true,backpressure:true,preview:true})).jpeg);
  await sampler.close();
  console.log('PASS idle sampling, immediate motion, stationary confirmation and full-rate follow-up');
  const page=await browser.newPage();
  await page.evaluate(async ()=>{
    window.pc={connectionState:'connected'};
    window.ctx=new AudioContext({sampleRate:48000});
    window.dest=ctx.createMediaStreamDestination();
    await ctx.resume();
    const surface=document.createElement('canvas');
    const draw=surface.getContext('2d');
    const video=window.video=document.createElement('video');
    video.muted=true;
    document.body.append(video);
    video.srcObject=surface.captureStream(20);
    let c=0;
    setInterval(()=>{
      draw.fillStyle='rgb('+(++c%255)+',0,0)';
      draw.fillRect(0,0,surface.width,surface.height);
    },50);
    await video.play();
  });
  await prepareSounds(page);
  const durations=await page.evaluate(()=>{
    ctx.decodeAudioData=()=>{throw Error('Decoded during playback');};
    return Object.values(window.clips).map(buffer=>buffer.duration);
  });
  assert.ok(durations[0]>1 && durations[1]>1.4);
  const samples=[];
  for(let i=0;i<8;i++){
    const frame=await page.evaluate(grabFrame);
    assert.ok(!frame.idle && frame.jpeg.startsWith('/9j/'));
    samples.push(performance.now());
  }
  const period=(samples.at(-1)-samples[0])/(samples.length-1);
  assert.ok(period>10 && period<180);
  const states=[];
  const call={async setPlayback({audio}){states.push(audio);}};
  for(const clip of ['hiss','bark']){
    const start=performance.now();
    let latency;
    await playInCall(call,page,clip,new AbortController().signal,t=>{latency=t-start;});
    assert.ok(latency>=0 && latency<200);
    assert.ok(await page.evaluate(name=>window.cueSource.buffer===window.clips[name],clip));
    console.log(clip,'queued in',latency.toFixed(1),'ms with simulated talk acknowledgement');
  }
  const ctrl=new AbortController();
  await assert.rejects(playInCall(call,page,'hiss',ctrl.signal,()=>ctrl.abort()),{name:'AbortError'});
  assert.deepEqual(states,[true,false,true,false,true,false]);
  await playInCall(call,page,2,new AbortController().signal);
  const pulses=await page.evaluate(()=>{
    const buffer=window.cueSource.buffer, samples=buffer.getChannelData(0);
    const peak=(from,to)=>samples.slice(from*48,to*48).reduce((max,x)=>Math.max(max,Math.abs(x)),0);
    return [peak(0,210),peak(210,320),peak(320,530)];
  });
  assert.ok(Math.abs(pulses[0]-.06)<.001 && Math.abs(pulses[2]-.06)<.001);
  assert.equal(pulses[1],0);
  assert.deepEqual(states.slice(-2),[true,false]);
  console.log('PASS frame callbacks, preloaded clips, talk shutdown and cancellation. Mean frame interval',period.toFixed(1),'ms');
} finally {
  await browser.close();
}
