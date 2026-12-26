import {setTimeout as wait} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {pattern} from './guard.mjs';

// The Arlo Pro 5 accepts video and talk in the same call. The speaker-only
// endpoint can acknowledge an offer without actually producing any sound.
class Signaling {
  options = {};
  __proxy_props = {options:this.options};
  constructor(page) { this.page=page; }
  async getOptions() { return this.options; }
  async createLocalDescription(type,setup,sendIce) {
    if (type!=='offer') throw Error('Expected an Arlo offer request');
    await this.page.exposeFunction('sendIce',async ice=>{ if (sendIce) await sendIce(ice).catch(()=>{}); });
    return this.page.evaluate(async config=>{
      const pc=window.pc=new RTCPeerConnection(config);
      window.held=[];
      const ctx=window.ctx=new AudioContext({sampleRate:48000});
      const dest=window.dest=ctx.createMediaStreamDestination();
      // Keep the outgoing track silent outside a cue. No microphone request.
      const silence=ctx.createConstantSource();
      silence.offset.value=0;
      silence.connect(dest);
      silence.start();
      await ctx.resume();
      const video=window.video=document.createElement('video');
      video.muted=true;
      video.playsInline=true;
      document.body.append(video);
      pc.ontrack=({track})=>{
        if (track.kind!=='video') return;
        video.srcObject=new MediaStream([track]);
        video.play().catch(()=>{});
      };
      pc.addTransceiver(dest.stream.getAudioTracks()[0],{direction:'sendrecv'});
      pc.addTransceiver('video',{direction:'recvonly'});
      pc.onicecandidate=e=>{if(e.candidate)window.sendIce(e.candidate.toJSON());};
      const local=await pc.createOffer();
      await pc.setLocalDescription(local);
      return local;
    },JSON.parse(JSON.stringify(setup.configuration)));
  }
  async setRemoteDescription({sdp,type}) {
    await this.page.evaluate(async desc=>{
      await window.pc.setRemoteDescription(desc);
      for(const ice of window.held) await window.pc.addIceCandidate(ice);
    },{type,sdp:sdp.trim().replace(/\r*\n/g,'\r\n')+'\r\n'});
  }
  async addIceCandidate(ice) {
    await this.page.evaluate(async candidate=>{
      if (window.pc.remoteDescription) await window.pc.addIceCandidate(candidate);
      else window.held.push(candidate);
    },JSON.parse(JSON.stringify(ice)));
  }
}

// Only request another frame once the previous JPEG has left the page.
// The stream watchdog closes the page if fresh frames stop arriving.
export async function grabFrame() {
  const {video,pc}=window;
  await new Promise(resolve=>video.requestVideoFrameCallback(resolve));
  if (pc.connectionState==='failed'||pc.connectionState==='closed') throw Error('Video disconnected');
  if (pc.connectionState!=='connected'||video.readyState<2||!video.videoWidth) return null;
  const canvas=window.canvas??=document.createElement('canvas');
  const height=Math.round(960*video.videoHeight/video.videoWidth);
  if (canvas.width!==960) canvas.width=960;
  if (canvas.height!==height) canvas.height=height;
  canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg',0.88).split(',')[1];
}

// Decode once per call, before accepting any detections.
export async function prepareSounds(page) {
  const clips=await Promise.all(['hiss','bark'].map(async name=>
    [name,await readFile(new URL('./sounds/'+name+'.wav',import.meta.url),'base64')]));
  await page.evaluate(async entries=>{
    window.clips=Object.fromEntries(await Promise.all(entries.map(async ([name,wav])=>{
      const bytes=Uint8Array.from(atob(wav),c=>c.charCodeAt(0));
      return [name,await window.ctx.decodeAudioData(bytes.buffer)];
    })));
  },clips);
}

export async function playInCall(control,page,level,signal,scheduled) {
  const sound=level==='hiss'||level==='bark' ? {clip:level} : pattern(level);
  signal.throwIfAborted();
  try {
    await control.setPlayback({audio:true,video:true});
    signal.throwIfAborted();
    const duration=await page.evaluate(({gain,tones,clip})=>{
      const {pc,ctx,dest}=window;
      if(pc.connectionState!=='connected'||ctx.state!=='running') throw Error('Call unavailable');
      let buffer;
      if(clip) {
        buffer=window.clips[clip];
      } else {
        const rate=ctx.sampleRate;
        buffer=ctx.createBuffer(1,Math.ceil(rate*tones.length*.32),rate);
        const samples=buffer.getChannelData(0);
        for(const [index,hz] of tones.entries()) {
          for(let i=0;i<rate*.21;i++) {
            samples[Math.round(index*.32*rate)+i]=gain*Math.sin(2*Math.PI*hz*i/rate)*Math.sin(Math.PI*i/rate/.21)**2;
          }
        }
      }
      const source=window.cueSource=ctx.createBufferSource();
      source.buffer=buffer;
      source.connect(dest);
      source.start();
      return buffer.duration;
    },sound);
    scheduled?.(performance.now());
    // Keep talk open briefly after the final samples, never before the cue.
    await wait(Math.ceil(duration*1000)+160,undefined,{signal});
  } finally {
    if (signal.aborted) await page.evaluate(()=>window.cueSource?.stop()).catch(()=>{});
    await control.setPlayback({audio:false,video:true});
  }
}

export function startCall(camera,onFrame,onFailure) {
  let browser,page,control,closed=false;
  async function close(){
    if (closed) return;
    closed=true;
    await Promise.allSettled([browser?.close(),control?.endSession()]);
  }
  async function start(){
    const {chromium}=await import('playwright-core');
    browser=await chromium.launch({channel:'chrome',headless:true,
      args:['--autoplay-policy=no-user-gesture-required'],timeout:10000});
    if (closed) return browser.close();
    page=await browser.newPage();
    if (closed) return;
    control=await camera.startRTCSignalingSession(new Signaling(page));
    if (closed) return control?.endSession();
    if (!control) throw Error('No Arlo call controls');
    await prepareSounds(page);
    while(!closed){
      const jpeg=await page.evaluate(grabFrame);
      if (jpeg&&!closed) onFrame(Buffer.from(jpeg,'base64'));
    }
  }
  start().catch(()=>{if(!closed)onFailure();});
  return {close,play:(...args)=>playInCall(control,page,...args)};
}
