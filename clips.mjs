import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {readFile,unlink,rename} from 'node:fs/promises';

// Keep only the rolling lead-in and shared samples for overlapping visits.
export class Clips {
  frames=[];
  audio=[];
  jobs=new Set();
  constructor(activity,camera){ this.activity=activity; this.camera=camera; }
  add(data,audio=false,t=performance.now()){
    const list=audio?this.audio:this.frames;
    if(!data || (!audio && t-(list.at(-1)?.t??-Infinity)<180))return;
    list.push({t,data});
    const oldest=Math.min(t-5000,...Array.from(this.jobs,j=>j.start));
    while(list[0]?.t<oldest)list.shift();
  }
  begin(file,t){
    const job={file,start:t-5000};
    this.jobs.add(job);
    job.timer=setTimeout(()=>this.finish(job,t+30000),30000);
  }
  close(){
    for(const job of this.jobs)this.finish(job,performance.now(),true);
  }
  async finish(job,end,partial=false){
    clearTimeout(job.timer);
    this.jobs.delete(job);
    const {file,start}=job;
    const dest=join(this.activity.photos,file+'.mp4');
    let clip;
    try {
      clip=await encode(dest+'.tmp',this.frames.filter(f=>f.t>=start && f.t<=end),this.audio,end);
      if(!this.activity.album.has(file))throw Error('Deleted');
      await rename(dest+'.tmp',dest);
      await this.activity.updateVisit(this.camera,file,{clip:{...clip,partial}});
    } catch {
      await unlink(dest+'.tmp').catch(()=>{});
      await unlink(dest).catch(()=>{});
      await this.activity.updateVisit(this.camera,file,{clip:{failed:true}}).catch(()=>{});
    }
  }
}

export async function encode(path,frames,samples,end){
  if(frames.length<2)throw Error('Insufficient video');
  const start=frames[0].t;
  end=Math.min(end,frames.at(-1).t+250);
  const count=Math.ceil((end-start)/250);
  const pcm=Buffer.alloc(count*24000);
  let received=false;
  for(const {t,data} of samples){
    const offset=Math.round((t-start)*48)*2-data.length;
    if(offset>=pcm.length || offset+data.length<=0)continue;
    data.copy(pcm,Math.max(0,offset),Math.max(0,-offset));
    received=true;
  }
  // A negotiated track can produce only zeroes throughout a visit.
  const audio=received && pcm.some(byte=>byte!==0);
  const ff=spawn('/opt/homebrew/bin/ffmpeg',['-loglevel','error','-y','-f','mjpeg','-framerate','4','-i','pipe:0',
    ...(audio?['-f','s16le','-ar','48000','-ac','1','-i','pipe:3','-c:a','aac']:[]),
    '-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-c:v','libx264','-preset','veryfast','-threads','2','-pix_fmt','yuv420p','-movflags','+faststart','-f','mp4',path],
    {stdio:['pipe','ignore','ignore','pipe'],timeout:60000});
  const done=new Promise((resolve,reject)=>{
    ff.once('error',reject);
    ff.once('close',code=>code===0?resolve():reject(Error('Encoding failed')));
  });
  for(const pipe of [ff.stdin,ff.stdio[3]])pipe.on('error',()=>{});
  ff.stdio[3].end(audio?pcm:undefined);
  let i=0;
  for(let n=0;n<count;n++){
    while(frames[i+1]?.t<=start+n*250)i++;
    ff.stdin.write(frames[i].data);
  }
  ff.stdin.end();
  await done;
  return {audio,seconds:count/4,...(received && !audio?{silent:true}:{})};
}

export async function readClip(activity,camera,file){
  const item=activity.album.get(file);
  if(!item?.photo.clip?.seconds || item.camera!==camera || !/^[a-f0-9-]+\.jpg$/.test(file))return;
  const data=await readFile(join(activity.photos,file+'.mp4')).catch(()=>null);
  if(activity.album.get(file)===item)return data;
}
