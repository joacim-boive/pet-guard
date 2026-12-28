import {VideoHealth} from './health.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';
import { chirp } from './guard.mjs';
import { startCall } from './camera-call.mjs';

export const mediaType = 'x-scrypted/x-ffmpeg-input';

export async function videoArgs(sdk, camera) {
  const options = await camera.getVideoStreamOptions();
  // When a base station is present, "default" may be Local RTSP. Arlo SIP
  // intercom needs the session associated with the running Cloud RTSP stream.
  const choice = options.find(s => s.container === 'rtsp' && s.name === 'Cloud RTSP')
    ?? options.find(s => s.container === 'rtsp' && s.id === 'default')
    ?? options.find(s => s.container === 'rtsp');
  if (!choice) throw Error('RTSP stream unavailable');
  const media = await camera.getVideoStream({id:choice.id});
  const input = JSON.parse((await sdk.mediaManager.convertMediaObjectToBuffer(media,mediaType)).toString());
  const url = input.url || input.inputArguments.at(-1);
  if (!/^rtsps?:\/\//i.test(url)) throw Error('Expected RTSP');
  return ['-rtsp_transport','tcp','-analyzeduration','500000','-probesize','1000000','-i',url];
}

// Retain only the newest complete frame if inference falls behind the camera.
export function stream(args, frame, failed, camera, handTest=()=>null, fullRate=()=>true,
    {clips,idle=()=>{},wantsPreview=()=>false,motion=()=>{}}={}) {
  const ff = camera ? null : spawn('/opt/homebrew/bin/ffmpeg', ['-nostdin','-loglevel','error',...args,
    '-an','-vf','fps=4,scale=960:-2','-q:v','4','-f','mjpeg','pipe:1'], {stdio:['ignore','pipe','ignore']});
  const vision = spawn('./detect', [], {stdio:['pipe','pipe','ignore']});
  const health=new VideoHealth();
  let pending, processing, stopped = false, buffer = Buffer.alloc(0);
  let deadline = performance.now() + (camera ? 65000 : 25000);
  const timer = setInterval(() => { if (performance.now() > deadline) lost(health.report(performance.now()).issue || 'Video timeout'); }, 1000);
  const call = camera && startCall(camera,(jpeg,quiet,motionStart)=>{
    const time=performance.now();
    health.received=time;
    clips?.add(jpeg,false,time);
    if (quiet) {
      // A quiet stream must not mask a stuck detector or overtake a
      // positive result that is still in flight.
      if (processing || pending || stopped || fullRate()) return;
      deadline=time+8000;
      idle(time,jpeg);
      return;
    }
    pending={jpeg,time};
    send();
    if (motionStart) motion(time);
  },lost,()=>({fullRate:fullRate(),backpressure:!!processing && !!pending,preview:wantsPreview() || !!clips && performance.now()-(clips.frames.at(-1)?.t??-Infinity)>=240,record:!!clips}),data=>clips?.add(data,true),
    stats=>health.stats(stats,performance.now()));
  close.health=()=>health.report(performance.now());
  if (call) close.play=call.play;
  function close() {
    if(stopped)return;
    clips?.close();
    stopped = true;
    clearInterval(timer);
    call?.close();
    ff?.kill('SIGKILL');
    vision.kill('SIGKILL');
  }
  function lost(reason) {
    if (stopped) return;
    close();
    failed(typeof reason==='string'?reason:'Video process stopped');
  }
  for (const child of [ff,vision].filter(Boolean)) {
    child.once('error',lost);
    child.once('exit',lost);
    child.stdout.on('error',lost);
  }
  vision.stdin.on('error',lost);
  function send() {
    if (!pending || processing || stopped) return;
    processing = pending;
    health.processing=performance.now();
    pending = null;
    const size = Buffer.alloc(4);
    processing.handTest=handTest();
    size.writeUInt32BE(processing.jpeg.length+(processing.handTest?0x80000000:0));
    vision.stdin.write(size);
    vision.stdin.write(processing.jpeg);
  }
  ff?.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer,chunk]);
    for (;;) {
      const end = buffer.indexOf('\xff\xd9',0,'latin1');
      if (end < 0) break;
      pending = {jpeg:buffer.subarray(0,end+2), time:performance.now()};
      health.received=pending.time;
      clips?.add(pending.jpeg,false,pending.time);
      buffer = buffer.subarray(end+2);
    }
    if (buffer.length > 8000000) return lost();
    send();
  });
  createInterface({input:vision.stdout}).on('line', line => {
    if (stopped) return;
    let cats;
    try { cats = JSON.parse(line); } catch { return lost(); }
    if (!Array.isArray(cats) || !processing) return lost();
    health.analysis=Math.round(performance.now()-health.processing);
    health.processing=undefined;
    if (performance.now() - processing.time < 1000) {
      deadline = performance.now() + 8000;
      frame(processing.jpeg,cats,processing.time,processing.handTest);
    }
    else health.dropped++;
    processing = null;
    send();
  });
  return close;
}

export async function play(sdk, camera, level, signal) {
  const media = await sdk.mediaManager.createFFmpegMediaObject(chirp(level));
  signal.throwIfAborted();
  try {
    await camera.startIntercom(media);
    signal.throwIfAborted();
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 4200);
      signal.addEventListener('abort', () => {clearTimeout(timer); resolve();}, {once:true});
    });
    signal.throwIfAborted();
  } finally {
    await camera.stopIntercom();
  }
}
