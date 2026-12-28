// Local loopback. The oscillator feeds only the synthetic camera peer.
import {chromium} from '../.build/node_modules/playwright-core/index.mjs';
import {Signaling} from '../camera-call.mjs';
import {encode} from '../clips.mjs';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--autoplay-policy=no-user-gesture-required']});
const root=mkdtempSync(join(tmpdir(),'camera-loop-'));
try{
  const page=await browser.newPage();
  const samples=[];
  await page.exposeFunction('receiveAudio',encoded=>{
    samples.push({data:Buffer.from(encoded,'base64'),t:performance.now()});
  });
  await page.evaluate(()=>{window.recordAudio=true;});
  const session=new Signaling(page);
  const offer=await session.createLocalDescription('offer',{configuration:{}});
  const answer=await page.evaluate(async offer=>{
    const camera=window.camera=new RTCPeerConnection();
    const out=ctx.createMediaStreamDestination();
    const tone=ctx.createOscillator();
    tone.frequency.value=700;
    tone.connect(out);
    tone.start();
    await camera.setRemoteDescription(offer);
    camera.addTrack(out.stream.getAudioTracks()[0]);
    await camera.setLocalDescription(await camera.createAnswer());
    return camera.localDescription.toJSON();
  },offer);
  await session.setRemoteDescription(answer);
  await page.waitForFunction(()=>window.audioPeak>1000,null,{timeout:10000});
  const start=performance.now();
  await page.waitForTimeout(1200);
  const data=readFileSync('push/sample.jpg');
  const path=join(root,'clip.mp4');
  const clip=await encode(path,Array.from({length:4},(_,i)=>({t:start+i*250,data})),samples,start+1000);
  assert.ok(clip.audio);
  const pcm=execFileSync('/opt/homebrew/bin/ffmpeg',['-v','error','-i',path,'-f','s16le','-ac','1','-ar','48000','-']);
  // Ignore low-level AAC ringing around brief packet boundaries.
  let crossings=0,negative=false;
  for(let i=0;i<96000;i+=2){
    const value=pcm.readInt16LE(i);
    if(value<-1000)negative=true;
    if(negative && value>1000){crossings++;negative=false;}
  }
  assert.ok(Math.abs(crossings-700)<50,'Decoded tone crossings '+crossings);
  console.log('PASS remote WebRTC → recorded MP4 → decoded tone',crossings);
}finally{
  await browser.close();
  rmSync(root,{recursive:true,force:true});
}
