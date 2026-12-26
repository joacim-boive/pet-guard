// Local-only Chrome media test. Neither camera nor speakers are connected.
import {chromium} from '../.build/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import {grabFrame,playInCall,prepareSounds} from '../camera-call.mjs';

const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--autoplay-policy=no-user-gesture-required']});
try {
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
    assert.ok(frame.startsWith('/9j/'));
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
  console.log('PASS frame callbacks, preloaded clips, talk shutdown and cancellation. Mean frame interval',period.toFixed(1),'ms');
} finally {
  await browser.close();
}
