// A passive comparison of events as received by this Mac. Both timestamps
// use the monitor's monotonic clock. The camera's own clock is irrelevant.
const windowMs=5000;
const durationMs=15*60*1000;

export class MotionTrial {
  counts={macFirst:0,arloFirst:0,tied:0,macOnly:0,arloOnly:0};
  pending=null;
  last='';
  quiet=false;
  stopped=false;
  constructor(device,log,now=()=>performance.now()) {
    this.log=log;
    this.now=now;
    this.started=now();
    this.until=Date.now()+durationMs;
    this.raised=device.motionDetected===true;
    this.resume=this.started;
    this.listener=device.listen({event:'MotionSensor',watch:true},(_source,_details,value)=>{
      if (this.stopped || typeof value!=='boolean' || value===this.raised) return;
      const t=now();
      if (value) this.record('Arlo',t);
      else this.log('system','Arlo motion cleared','', {event:'motionClear'});
      this.raised=value;
    });
    this.log('system','Motion comparison started','15 minutes · Alerts unchanged',{event:'motionStart'});
  }
  get ready() {
    return !this.stopped && !this.raised && this.quiet && !this.pending && this.now()>=this.resume;
  }
  get state() {
    return {until:this.until,raised:this.raised,ready:this.ready,first:this.pending?.source,
      last:this.last,...this.counts};
  }
  // Match each rising edge at most once. A device can hold its motion
  // flag for many seconds. Extra video bursts then belong to the same bout.
  record(source,t) {
    if (this.stopped) return;
    this.tick(t);
    if (this.stopped) return;
    const pending=this.pending;
    const comparing=pending?pending.source!==source:this.ready;
    this.log('system',source+' motion',comparing?'Comparing arrival times':'Waiting for a fresh movement',
      {event:source==='Mac'?'motionMac':'motionArlo'});
    if (source==='Mac') this.quiet=false;
    if (!comparing) return;
    if (!pending) {
      this.pending={source,t};
      return;
    }
    const delayMs=Math.round(t-pending.t);
    const key=delayMs===0?'tied':pending.source==='Mac'?'macFirst':'arloFirst';
    this.counts[key]++;
    this.last=delayMs===0?'Same millisecond':pending.source+' first by '+delayMs+' ms';
    this.log('system',this.last,'Motion comparison · Both signals received',{event:'motionPair',delayMs});
    this.pending=null;
    this.resume=t+windowMs;
  }
  tick(t=this.now()) {
    if (this.stopped) return;
    if (this.pending && t-this.pending.t>windowMs) {
      const first=this.pending.source;
      this.counts[first==='Mac'?'macOnly':'arloOnly']++;
      this.last=first+' only';
      this.log('system',this.last,'No second signal within 5 seconds',{event:'motionSingle'});
      this.pending=null;
      this.resume=t+windowMs;
    }
    if (t-this.started>=durationMs) this.stop('Time elapsed');
  }
  stop(reason) {
    if (this.stopped) return;
    this.stopped=true;
    this.listener.removeListener();
    const c=this.counts;
    this.log('system','Motion comparison ended',reason+' · Mac first '+c.macFirst+
      ' · Arlo first '+c.arloFirst+' · Ties '+c.tied+' · Mac only '+c.macOnly+' · Arlo only '+c.arloOnly,
      {event:'motionEnd'});
  }
}
