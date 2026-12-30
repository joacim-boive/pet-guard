import {failureKind} from './health.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {pattern} from './guard.mjs';

// The Arlo Pro 5 accepts video and talk in the same call. The speaker-only
// endpoint can acknowledge an offer without actually producing any sound.
export class Signaling {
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
        if(track.kind==='audio'){
          // Only the remote camera track. Never mix in the outgoing cue.
          try {
            if(!window.recordAudio)return;
            // Keep a playback sink attached so Chrome pulls the remote WebRTC
            // stream even when the video element only carries video.
            const stream=new MediaStream([track]);
            const sink=window.remoteAudio=new Audio();
            sink.muted=true;
            sink.srcObject=stream;
            sink.play().catch(()=>{});
            const input=ctx.createMediaStreamSource(stream);
            const tap=ctx.createScriptProcessor(4096,1,1);
            tap.onaudioprocess=e=>{
              if(track.muted || track.readyState!=='live' || !window.recordAudio)return;
              const pcm=Int16Array.from(e.inputBuffer.getChannelData(0),v=>32767*Math.max(-1,Math.min(1,v)));
              window.audioBlocks=(window.audioBlocks??0)+1;
              for(const sample of pcm)window.audioPeak=Math.max(window.audioPeak??0,Math.abs(sample));
              window.receiveAudio(btoa(String.fromCharCode(...new Uint8Array(pcm.buffer)))).catch(()=>{});
            };
            input.connect(tap);
            tap.connect(ctx.destination);
          } catch { /* Video remains usable without camera audio. */ }
          return;
        }
        if (track.kind!=='video') return;
        video.srcObject=new MediaStream([track]);
        video.play().catch(()=>{});
      };
      pc.addTransceiver(dest.stream.getAudioTracks()[0],{direction:'sendrecv'});
      pc.addTransceiver('video',{direction:'recvonly'});
      pc.onicecandidate=e=>{if(e.candidate)window.sendIce(e.candidate.toJSON());};
      const local=await pc.createOffer();
      await pc.setLocalDescription(local);
      // Under load the bridge's offer deadline can expire before Chrome
      // delivers its first candidate. Include it directly when available.
      if(!pc.localDescription.sdp.includes('a=candidate:') && pc.iceGatheringState!=='complete'){
        await new Promise(resolve=>{
          const done=()=>{
            clearTimeout(timer);
            pc.removeEventListener('icecandidate',done);
            resolve();
          };
          const timer=setTimeout(done,10000);
          pc.addEventListener('icecandidate',done);
        });
      }
      return pc.localDescription.toJSON();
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
export async function grabFrame({fullRate=true,preview=false,backpressure=false}={}) {
  const {video,pc}=window;
  // Limit quiet-scene scans and cross-process calls. Motion bursts, tracking,
  // preview setup and active speaker checks run at the camera's native rate.
  if(!fullRate && window.motion?.until<=performance.now()){
    const delay=110-(performance.now()-(window.lastScan??-Infinity));
    if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
  }
  await new Promise(resolve=>video.requestVideoFrameCallback(resolve));
  window.lastScan=performance.now();
  if (pc.connectionState==='failed'||pc.connectionState==='closed') throw Error('Video disconnected');
  if (pc.connectionState!=='connected'||video.readyState<2||!video.videoWidth) return null;
  // Run in the call page, before JPEG encoding, transfer and Vision. Compare
  // with the last sample sent for analysis so slow changes can accumulate.
  let idle=false, motionStart=false;
  if (fullRate) {
    window.motion=null;
  } else {
    const scan=window.motion??={surface:new OffscreenCanvas(128,72),until:0};
    const now=performance.now();
    const ctx=scan.surface.getContext('2d',{alpha:false,willReadFrequently:true});
    ctx.globalCompositeOperation='copy';
    ctx.imageSmoothingQuality='medium';
    ctx.drawImage(video,0,0,128,72);
    const pixels=ctx.getImageData(0,0,128,72).data;
    if (scan.reference) {
      // Scattered codec noise is common on the Arlo stream. Require a
      // small cluster within this same frame, never a second motion event.
      const blocks=new Uint8Array(32*18);
      let changes=0,cluster=0;
      for (let i=0;i<pixels.length;i+=4) {
        const delta=Math.abs(pixels[i]-scan.reference[i])+
          Math.abs(pixels[i+1]-scan.reference[i+1])+Math.abs(pixels[i+2]-scan.reference[i+2]);
        if (delta<45) continue;
        const x=(i/4)%128, y=Math.floor(i/(4*128));
        const block=Math.floor(y/4)*32+Math.floor(x/4);
        cluster=Math.max(cluster,++blocks[block]);
        if (++changes>=8 && cluster>=4) {
          // Feed this frame AND subsequent still frames to the detector.
          motionStart=now>=scan.until;
          scan.until=now+1200;
          break;
        }
      }
    }
    // Keep the baseline across quiet frames, including dashboard refreshes.
    // A decoded idle frame is proof of live video, never a Vision request.
    idle=!!scan.reference && now>=scan.until;
    if (idle && !preview) return {idle};
    if (!idle) scan.reference=pixels;
  }
  // Never encode a frame that would immediately be discarded by Vision.
  if(backpressure && !preview && !motionStart)return {skipped:true};
  const canvas=window.canvas??=document.createElement('canvas');
  const height=Math.round(960*video.videoHeight/video.videoWidth);
  if (canvas.width!==960) canvas.width=960;
  if (canvas.height!==height) canvas.height=height;
  canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
  return {idle,motionStart,jpeg:canvas.toDataURL('image/jpeg',0.88).split(',')[1]};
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

// Playwright's own headless shell, never the installed Google Chrome: macOS
// would treat that as already open and clicking it would show no window.
export const browserOptions={headless:true,
  args:['--autoplay-policy=no-user-gesture-required'],timeout:45000};

export function startCall(camera,onFrame,onFailure,capturePlan,onAudio=()=>{},onStats=()=>{}) {
  let browser,page,control,statsTimer,measuring=false,closed=false;
  async function measure(){
    if(measuring||closed)return;
    measuring=true;
    try{
      const data=await page.evaluate(async()=>{
        const pc=window.pc;
        const stats=await pc.getStats();
        const video=[...stats.values()].find(s=>s.type==='inbound-rtp' && s.kind==='video');
        const audio=[...stats.values()].find(s=>s.type==='inbound-rtp' && s.kind==='audio');
        const peak=window.audioPeak;
        window.audioPeak=0;
        return {state:pc.connectionState,cameraAudio:{packets:audio?.packetsReceived,energy:audio?.totalAudioEnergy,
          blocks:window.audioBlocks??0,peakDb:peak?Math.round(20*Math.log10(peak/32767)):null},bytes:video?.bytesReceived,frames:video?.framesDecoded,
          loss:video?.packetsLost,jitter:Math.round((video?.jitter??0)*1000)};
      });
      if(!closed)onStats(data);
    }catch{ /* The stream watchdog handles a closed or stalled browser. */ }
    finally{measuring=false;}
  }
  async function close(){
    if (closed) return;
    closed=true;
    clearInterval(statsTimer);
    await Promise.allSettled([browser?.close(),control?.endSession()]);
  }
  async function start(){
    const {chromium}=await import('playwright-core');
    browser=await chromium.launch(browserOptions);
    if (closed) return browser.close();
    page=await browser.newPage();
    if (closed) return;
    await page.exposeFunction('receiveAudio',data=>{if(!closed)onAudio(Buffer.from(data,'base64'));});
    await page.evaluate(enabled=>{window.recordAudio=enabled;},!!capturePlan().record);
    control=await camera.startRTCSignalingSession(new Signaling(page));
    if (closed) return control?.endSession();
    if (!control) throw Error('No Arlo call controls');
    await prepareSounds(page);
    if(closed)return;
    statsTimer=setInterval(measure,1000);
    while(!closed){
      const sample=await page.evaluate(grabFrame,capturePlan());
      if(sample?.skipped)continue;
      if (sample&&!closed) onFrame(sample.jpeg && Buffer.from(sample.jpeg,'base64'),sample.idle,sample.motionStart);
    }
  }
  start().catch(error=>{
    if(closed)return;
    // Never log signaling payloads or credentials.
    console.error('Camera call failed',error.name,control?'stream':page?'signaling':browser?'page':'launch');
    onFailure(failureKind(error,control?'Camera call failed':page?'Camera signaling failed':'Browser startup failed'));
  });
  return {close,play:(...args)=>playInCall(control,page,...args)};
}
