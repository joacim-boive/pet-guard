// Use monotonic time for call diagnostics. Only outage history crosses restarts.
export function failureKind(error,stage='Connection failed'){
  const message=String(error?.message??'');
  if(/alertStreamActive|camera is busy|one stream or snapshot/i.test(message))return 'Camera busy';
  if(/ICE candidate|ICE connection/i.test(message))return 'WebRTC negotiation failed';
  if(/Video disconnected/i.test(message))return 'Video disconnected';
  return stage;
}

export function retryDelay(reason,attempt){
  // Let Arlo release an occupied stream. Bound the wait after repeated failures.
  const base=reason==='Camera busy'?8000:reason==='WebRTC negotiation failed'?4000:2000;
  return Math.min(reason==='Camera busy'?20000:15000,base*2**Math.min(4,attempt));
}

export function canRenew(age,{armed,integrated,live,active,recording}){
  return age>=29*60000 && armed && integrated && live && !active && !recording;
}

const outageDelayMs=5*60_000;

export class Outage {
  constructor(saved={}){this.since=saved.since;this.sent=!!saved.sent;}
  update(armed,live,now,lastVideo){
    if(!armed){
      this.since=this.healthy=undefined;
      this.sent=false;
      return;
    }
    if(live){
      this.healthy??=now;
      if(!this.sent || now-this.healthy>=10000){
        const recovered=this.sent;
        this.since=undefined;
        this.sent=false;
        if(recovered)return 'recovered';
      }
      return;
    }
    this.healthy=undefined;
    // A frame can arrive and the stream close again between availability checks.
    if(this.since==null || (!this.sent && lastVideo>this.since))this.since=lastVideo||now;
    if(!this.sent && now-this.since>=outageDelayMs){
      this.sent=true;
      return 'outage';
    }
  }
}

export class VideoHealth {
  dropped=0;
  stats(sample,t){
    if(sample.bytes>0 && sample.bytes!==this.bytes)this.packetAt=t;
    if(sample.frames>0 && sample.frames!==this.frames)this.decodedAt=t;
    Object.assign(this,sample);
    this.statsAt=t;
  }
  report(t){
    const age=v=>v==null?null:Math.max(0,Math.round(t-v));
    const received=age(this.received),network=age(this.packetAt),decode=age(this.decodedAt);
    const detector=age(this.processing);
    let issue='';
    if(detector>=1000)issue='Detector delayed';
    else if(this.state==='failed'||this.state==='disconnected')issue='WebRTC disconnected';
    else if(this.statsAt!=null && age(this.statsAt)>3500)issue='Browser unresponsive';
    else if(network>=2500)issue='Incoming video stopped';
    else if(network!=null && network<2500 && (decode??Infinity)>=2500)issue='Video decoder stalled';
    else if(received>=2500)issue='Frame delivery delayed';
    return {issue,received,network,decode,detector,analysis:this.analysis,dropped:this.dropped,
      cameraAudio:this.cameraAudio,loss:this.loss,jitter:this.jitter,state:this.state};
  }
}
