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
  return contains(zone,[cat.x + cat.w / 2, cat.y + cat.h]);
}

function contains(zone,point) {
  const sides = zone.map((p,i) => cross(p, zone[(i+1)%4], point));
  return sides.every(v => v >= 0) || sides.every(v => v <= 0);
}

const distance=([x,y],[u,v])=>Math.hypot(x-u,y-v);
const mean=points=>[0,1].map(axis=>points.reduce((sum,p)=>sum+p[axis],0)/points.length);
const fingers=[5,9,13,17]; // MCP, PIP, DIP, tip for each finger in Detector.swift

// For a bench receding into the picture, use its converging sides to
// approximate the horizon and undo foreshortening at the palm. With a
// top-down or ambiguous outline, measure the pose in image pixels instead.
function benchPlane(zone,aspect,palm) {
  const [a,b,c,d]=zone.toSorted((p,q)=>p[1]-q[1]);
  const far=Math.abs(a[0]-b[0]), near=Math.abs(c[0]-d[0]);
  const top=(a[1]+b[1])/2, bottom=(c[1]+d[1])/2;
  const depth=bottom-top;
  if (near<1.5*far || !far || depth<.1 ||
      b[1]-a[1]>.2*depth || d[1]-c[1]>.2*depth) return ([x,y])=>[x*aspect,y];
  const horizon=top-depth*far/(near-far);
  const stretch=Math.min(3.5,Math.max(1,.8/(palm[1]-horizon)));
  return ([x,y])=> {
    const scale=(palm[1]-horizon)/(y-horizon);
    return [(x-.5)*aspect*scale,(y-palm[1])*stretch*scale];
  };
}

// A flat, splayed hand is a visual approximation of contact. A single
// camera cannot distinguish every case of hovering just above the surface.
export function checkHand({pose,aspect,...box},zone) {
  const reject=reason=>({...box,inside:false,reason});
  if (!validZone(zone) || !(box.confidence>=.60) || !Number.isFinite(aspect) || aspect<=0 ||
      !Array.isArray(pose) || pose.length!==21 ||
      !pose.every(p=>Array.isArray(p) && p.length===3 && p.every(v=>Number.isFinite(v) && v>=0 && v<=1)) ||
      ![0,4,...fingers.flatMap(i=>[i,i+1,i+3])].every(i=>pose[i][2]>=.3))
    return reject('Show all five fingers');
  const wrist=pose[0], knuckles=mean(fingers.map(i=>pose[i]));
  const palm=box.palm=mean([wrist,knuckles]);
  if (![wrist,palm,pose[4],...fingers.map(i=>pose[i+3])].every(p=>contains(zone,p)))
    return reject('Place the whole hand inside the outline');

  const p=pose.map(benchPlane(zone,aspect,palm));
  const base=mean(fingers.map(i=>p[i]));
  const length=distance(p[0],base), width=distance(p[5],p[17]);
  if (length<.015 || width<.38*length || width>1.45*length || distance(p[0],p[12])>4.1*width ||
      Math.abs(cross(p[5],p[17],p[0]))<.55*length*width)
    return reject('Rest your hand flat');
  // A curled finger doubles back, even when Vision reports every joint.
  for (const i of fingers) {
    const [root,pip,dip,tip]=p.slice(i,i+4);
    const reach=distance(root,tip);
    const path=distance(root,pip)+distance(pip,dip)+distance(dip,tip);
    if (reach<length*(i===17 ? .32 : .45) || reach<.9*path ||
        distance(p[0],tip)<distance(p[0],root)+.65*reach)
      return reject('Straighten your fingers');
  }
  // Check lateral separation along the knuckle line. A difference in
  // finger length alone must not count as a gap between fingertips.
  const across=([x,y])=>((x-p[5][0])*(p[17][0]-p[5][0])+
    (y-p[5][1])*(p[17][1]-p[5][1]))/width**2;
  const tips=fingers.map(i=>across(p[i+3]));
  if (tips[3]-tips[0]<1.45 || tips.slice(1).some((t,i)=>t-tips[i]<.36) ||
      across(p[4])>-.28 || distance(p[4],p[8])<.6*width ||
      distance(p[1],p[4])<.82*(distance(p[1],p[2])+distance(p[2],p[3])+distance(p[3],p[4])))
    return reject('Spread all five fingers');
  return {...box,inside:true,placement:{palm,tip:mean(fingers.map(i=>pose[i+3])),aspect}};
}

// Match two frames of the same resting hand. Scale the allowed jitter with
// its apparent size so a sweep across the worktop cannot confirm a placement.
export function samePlacement(a,b) {
  const pixels=([x,y])=>[x*a.aspect,y];
  const shift=(p,q)=>distance(pixels(p),pixels(q));
  const size=shift(a.palm,a.tip);
  return shift(a.palm,b.palm)<=.16*size && shift(a.tip,b.tip)<=.24*size;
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
  // Quiet video can preserve an existing release. Only analyzed frames
  // can establish a new release, including after a genuine stream gap.
  heartbeat(time) {
    if (!this.ready) return;
    if (time<this.last || time-this.last>900) {
      this.since=null;
      this.ready=false;
    }
    this.last=time;
  }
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

// Cat alerts stay scheduled for one visit. A missed frame can never fire a cue.
export class CatAlerts {
  next=null;
  lastSeen=-Infinity;
  paused=false;
  absent(t){return t-this.lastSeen>900;}
  cancel(){this.next=null;this.paused=false;}
  cue(entered,seen,time,ceiling,profile,busy,hits,videoGap){
    const animal=profile==='animals';
    if(this.next && (videoGap || this.absent(time)))this.paused=true;
    if(!seen)return;
    this.lastSeen=time;
    if(entered){
      this.next={level:animal?5:Math.min(5,ceiling),at:time};
      this.paused=false;
    }
    if(this.paused && hits>=2)this.paused=false;
    if(!this.next || this.paused || busy || time<this.next.at)return;
    const {level}=this.next;
    this.next={level:animal?(level===5?6:5):Math.min(ceiling,level+1),
      at:time+(animal?4000:8000)};
    return animal?(level===5?'hiss':'bark'):level;
  }
}

// The selected level is always a hard ceiling. At 1–5 use the original single
// cue. At 6 or 7 start at 5 and advance only on uninterrupted positive frames.
export class AlertSequence {
  constructor(grace=0){ this.grace=grace; }
  lastSeen=-Infinity;
  absent(t){ return !this.grace || t-this.lastSeen>this.grace; }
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
    if (gap>900 || gap<0 || (this.grace ? this.absent(time) : !seen)) this.cancel();
    if(seen)this.lastSeen=time;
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
