// Coordinates are fractions of the uncropped image measured from the top left.
function cross([ax,ay], [bx,by], [cx,cy]) {
  return (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
}

export function validZone(zone) {
  if (!Array.isArray(zone) || zone.length !== 4 ||
      !zone.every(p => Array.isArray(p) && p.length === 2 &&
        p.every(n => Number.isFinite(n) && n >= 0 && n <= 1))) return false;
  const turns = zone.map((p,i) => cross(p, zone[(i+1)%4], zone[(i+2)%4]));
  return turns.every(v => v > 0.001) || turns.every(v => v < -0.001);
}

export function onBench(cat, zone) {
  if (!(cat.confidence >= 0.60) || !validZone(zone)) return false;
  const foot = [cat.x + cat.w / 2, cat.y + cat.h];
  const sides = zone.map((p,i) => cross(p, zone[(i+1)%4], foot));
  return sides.every(v => v >= 0) || sides.every(v => v <= 0);
}

// A dropout in the video is not proof the cat left. Only count observed clear frames.
export class Visit {
  last = -Infinity;
  lastAlert = -Infinity;
  occupied = false;
  hits = 0;
  clearMs = 0;
  update(seen, time) {
    const dt = time - this.last;
    this.last = time;
    if (dt > 900 || dt < 0) this.hits = this.clearMs = 0;
    if (!seen) {
      if (!this.hits && dt >= 0 && dt <= 900) this.clearMs += dt;
      this.hits = 0;
      if (this.clearMs >= 5000) this.occupied = false;
      return false;
    }
    this.clearMs = 0;
    if (++this.hits < 2 || this.occupied) return false;
    this.occupied = true;
    if (time - this.lastAlert < 30000) return false;
    this.lastAlert = time;
    return true;
  }
}

// A repeatable hand test needs a fresh, visible release between attempts.
// Keep the longer reset for startup and reconnects. Ordinary hand tests
// can count the clear frames already used to confirm departure.
export class HandRelease {
  constructor(clearFor=2000) { this.clearFor=clearFor; }
  since = null;
  last = null;
  ready = false;
  update(seen,time) {
    if (time<this.last || time-this.last>900) this.since=null;
    this.last=time;
    if (seen) {
      const released=this.since!==null && this.ready;
      this.since=null;
      this.ready=false;
      return released;
    }
    this.since??=time;
    this.ready=time-this.since>=this.clearFor;
    return false;
  }
}

// The selected level is always a hard ceiling. At 1–5 use the original single
// cue. At 6 or 7 start at 5 and advance only on uninterrupted positive frames.
export class AlertSequence {
  lastFrame = -Infinity;
  next = null;
  cancel() { this.next=null; }
  cue(entered,seen,time,ceiling,profile) {
    if (profile!=='animals') return this.update(entered,seen,time,ceiling);
    const level=this.update(entered,seen,time,6,4000);
    if (level===5) return 'hiss';
    if (level===6) return 'bark';
  }
  update(entered,seen,time,ceiling,interval=8000) {
    const gap=time-this.lastFrame;
    this.lastFrame=time;
    if (!seen || gap>900 || gap<0) this.cancel();
    if (!seen) return;
    if (entered) {
      this.cancel();
      const first=Math.min(5,ceiling);
      if (first<ceiling) this.next={level:6,at:time+interval};
      return first;
    }
    if (!this.next || time<this.next.at) return;
    const {level}=this.next;
    this.next=level<ceiling && level<7 ? {level:level+1,at:time+interval} : null;
    if (level<=ceiling) return level;
  }
}

export function pattern(level) {
  if (!Number.isInteger(level) || level<1 || level>7) throw Error('Invalid level');
  const gain=[0,.03,.06,.12,.21,.35,.45,.55][level];
  const tones=level===7?[820,1260,820,1260]:level===6?[820,1120,820]:[820,820];
  return {gain,tones};
}

// The original FFmpeg transport is still used by cameras without integrated talk.
export function chirp(level) {
  const {gain,tones}=pattern(level);
  const pulses=tones.map((hz,index)=>{
    const start=(1.45+index*.32).toFixed(2), end=(1.66+index*.32).toFixed(2);
    return 'between(t,'+start+','+end+')*pow(sin(PI*(t-'+start+')/0.21),2)*sin(2*PI*'+hz+'*t)';
  });
  const duration=(2.25+(tones.length-2)*.32).toFixed(2);
  const filter="aevalsrc='"+gain+"*("+pulses.join('+')+")':s=48000:d="+duration;
  return {inputArguments:['-re','-f','lavfi','-i',filter]};
}
