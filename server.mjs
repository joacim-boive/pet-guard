import {Outage,retryDelay,canRenew,failureKind} from './health.mjs';
import {Clips,readClip} from './clips.mjs';
import {createServer} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync, writeFileSync, existsSync, renameSync} from 'node:fs';
import {connectScryptedClient,videoArgs} from './bridge.mjs';
import {Visit,HandRelease,CatAlerts,AlertSequence,onBench,validZone,checkHand,samePlacement} from './guard.mjs';
import {stream,play} from './stream.mjs';
import {Activity,Observations} from './activity.mjs';
import {MotionTrial} from './motion.mjs';
import {AlertSender} from './push/index.mjs';

// The SDK normally logs its login response, which contains a local session token.
console.log = () => {};
process.umask(0o077);
const port = Number(process.env.PET_GUARD_PORT || 9716);
const origin = 'http://127.0.0.1:'+port;
if (!existsSync('../ui-key')) writeFileSync('../ui-key',randomBytes(32).toString('hex'),{flag:'wx'});
const key = readFileSync('../ui-key','utf8');
const prefs = '../settings.json';
const cfg = existsSync(prefs) ? JSON.parse(readFileSync(prefs)) :
  {camera:'', zone:[], level:1, armed:false};
cfg.profile??='chirp';
cfg.softHandTones=cfg.softHandTones===true;
cfg.handDebug=cfg.handDebug===true && cfg.armed===true && cfg.profile==='animals' && validZone(cfg.zone);
// Outline and speaker tests are remembered per camera, across restarts.
const remembered=()=>cfg.saved?.[cfg.camera];
const testedClips=new Set(remembered()?.testedClips);
const activity=new Activity('../activity.json');
const profiles=existsSync('../cats.json')?JSON.parse(readFileSync('../cats.json','utf8')):
  [1,2,3,4].map(i=>({id:'cat'+i,name:'Cat '+i,description:''}));
const observations=new Observations();
const log=(...args)=>activity.add(cfg.camera,...args);
const alerts=new AlertSender('../push.json',(title,detail)=>log('system',title,detail));
function captureAlert(row,jpeg,detections){
  // Both destinations get the exact frame that confirmed the event, even
  // when the camera speaker is busy or a previous visit is in cooldown.
  const id=randomUUID();
  activity.capture(row,jpeg,detections,latest,id);
  alerts.notify(row.kind,row.time,id,jpeg,!!job?.clips);
  return id+".jpg";
}
setInterval(()=>activity.prune(),60000).unref();
log('system','Monitor started',cfg.armed?cfg.handDebug?'Cat alerts and hand debugging enabled':'Cat alerts enabled':'Monitoring off');
let catFirst,videoStalled=false;
function save() {
  if (cfg.camera) (cfg.saved??={})[cfg.camera]={zone:cfg.zone,profile:cfg.profile,level:cfg.level,
    testedClips:[...testedClips],testedLevel};
  writeFileSync(prefs+'.tmp',JSON.stringify(cfg));
  renameSync(prefs+'.tmp',prefs);
}
let sdk, connecting=false, visit=new Visit(), job, speaker, testedLevel=remembered()?.testedLevel;
const isTested=()=>cfg.profile==='animals'?testedClips.size===2:testedLevel===cfg.level;
let status='Waiting for Scrypted', audio='', frame, latest=0, cats=[], lastVisit=0;
let lastVideo=0, previewRequested=false;
let retryAt=0, failures=0, previewUntil=0;
const sequence=new CatAlerts();
function saveVisit(r,patch){
  activity.updateVisit(r.camera,r.file,structuredClone(patch))
    .catch(()=>{if(activity.album.has(r.file))activity.photoError=true;});
}
function startVisit(row,jpeg,boxes,start,t,cooldown=false){
  const camera=cfg.camera,firstSeenAt=latest-Math.round(t-start);
  // Link only visits of the same kind, even when prior writes are pending.
  activity.pending.then(()=>{
    const prior=activity.gallery(camera,Infinity).items.find(v=>v.kind===row.kind &&
      v.photo.label!=='other' && (row.kind==='cat'||v.photo.handTest));
    if(prior && Number.isFinite(prior.photo.lastSeenAt) && !prior.photo.interrupted)
      saveVisit({camera,file:prior.photo.file},{nextVisitMs:Math.max(0,firstSeenAt-prior.photo.lastSeenAt)});
  });
  const visitRecord={camera,file:captureAlert(row,jpeg,boxes),start,last:t,lastSeenAt:latest,cues:[],results:[]};
  saveVisit(visitRecord,{results:[],cooldown,handTest:row.kind==='hand'});
  job.clips.begin(visitRecord.file,t);
  return visitRecord;
}
function observeVisit(r,t){
  if(t-r.last>900)r.gap=true;
  r.last=t;
  r.lastSeenAt=latest;
}
function completeVisit(r,interrupted=false,reason){
  if(!r)return;
  const {start,last,gap,cues,results}=r;
  saveVisit(r,{durationMs:gap||interrupted?null:Math.round(last-start),
    lastSeenAt:r.lastSeenAt,spanMs:Math.round(last-start),interrupted,cues,results,reason});
}
function finishVisit(interrupted=false){
  completeVisit(record,interrupted);
  record=null;
}
let record;
let lastClear=0;
let trial=null, handResult=null;
let comparison;
function stopComparison(reason) {
  comparison?.stop(reason);
  comparison=undefined;
}
const handLossMs=500, handResetMs=800;
const handSoundBusy=()=>!!(speaker?.hand || trial?.sequence.next);
function beginHand(repeat,persistent=false) {
  audio='';
  handResult={visible:0,sightings:0};
  trial={visit:new Visit(),first:0,result:handResult,repeat,debug:persistent,sequence:persistent?new CatAlerts():new AlertSequence()};
  if (persistent) return;
  const duration=repeat?900000:120000;
  trial.until=Date.now()+duration;
  trial.timeout=setTimeout(()=>finishHand('Timed out'),duration);
  previewUntil=Math.max(previewUntil,trial.until+5000);
}
if (cfg.handDebug) {
  beginHand(true,true);
  trial.release=new HandRelease();
}
function finishHand(reason,allowRepeat=false,departure=null) {
  if (!trial) return;
  if (reason==='Timed out') log('system','Hand test expired');
  if (!trial.release && trial.visit.occupied && trial.sequence.next?.level===6)
    log('hand',trial.result.soft?'Soft follow-up cancelled':'Barks cancelled',reason);
  completeVisit(trial.record,!departure,reason);
  trial.record=null;
  trial.sequence.cancel();
  // An ordinary withdrawal cancels later barks. Let a confirmed, already
  // queued first cue finish. Stops, cat priority and outages still abort.
  const finishFirst=departure && speaker?.level==='hiss' && handResult.hissScheduledMs!=null;
  if (speaker?.hand===trial && !finishFirst) speaker.abort();
  handResult.reason=reason;
  if (cfg.handDebug || (allowRepeat && trial.repeat)) {
    trial.release=departure??new HandRelease(allowRepeat?handResetMs:2000);
    trial.departure=null;
    status='Lift your hand out of the outline';
  } else {
    clearTimeout(trial.timeout);
    trial=null;
    status='Hand test complete';
  }
  cats=cats.filter(box=>!box.hand);
}
function pauseHand(test){
  if(!test.sequence.paused)log('hand','Sounds paused','Video gap');
  test.sequence.paused=true;
  test.visit.hits=0;
  test.departure=null;
  if(test.record)test.record.gap=true;
  if(speaker?.hand===test && !speaker.signal.aborted){
    speaker.gapAbort=true;
    speaker.abort();
  }
}
function handFrame(test,hands,t,jpeg) {
  const candidates=hands.filter(box=>box.inside);
  const hint=hands[0]?.reason;
  if (test.release) {
    const seen=candidates.length>0;
    if (speaker && seen && test.release.ready) {
      status='Waiting for the speaker';
      return;
    }
    if (!test.release.update(seen,t) || speaker) {
      const ready=test.release.ready && !speaker;
      if (ready && !test.release.announced) {
        log('hand','Hand trigger ready','Rest your hand flat inside the outline with fingers spread');
        test.release.announced=true;
      }
      status=ready?(hint??'Ready for another hand test'):speaker?'Waiting for the speaker':
        seen?'Lift your hand out of the outline':'Resetting hand trigger…';
      return;
    }
    test.release=null;
    test.visit=new Visit();
    test.placements=[];
    test.result=handResult={visible:0,sightings:0};
  }
  const match=candidates.find(box=>test.placements?.some(p=>samePlacement(p,box.placement)));
  const seen=test.visit.occupied?!!match:candidates.length>0;
  if (!test.visit.occupied) {
    if (!match) test.visit.hits=0;
    test.placements=candidates.map(box=>box.placement);
  }
  if (seen) handResult.sightings++;
  if (hands.length) handResult.visible++;
  if (test.visit.occupied) {
    if (t-test.visit.last>900 || t<test.visit.last) {
      if(!test.debug)return finishHand('Video gap');
      pauseHand(test);
    }
    if (!seen) {
      // Hand pose estimates can drop out or cross the outline for a few
      // frames. Hold the sequence without advancing it on a missing frame.
      test.visit.last=t;
      if(test.sequence.paused)test.visit.hits=0;
      test.departure??=new HandRelease(handResetMs);
      test.departure.update(false,t);
      if (t-test.departure.since>=handLossMs)
        return finishHand('Hand lifted or pose changed',true,test.departure);
      status='Checking hand position…';
      return;
    }
    test.departure=null;
  }
  if (!test.visit.occupied && (!test.visit.hits||t-test.visit.last>900)) test.first=t;
  const entered=test.visit.update(seen,t);
  if(test.record && seen)observeVisit(test.record,t);
  const clip=test.sequence.cue(entered,seen,t,7,'animals',!!speaker,test.visit.hits,false);
  status=test.sequence.paused?'Reconfirming flat hand…':test.visit.occupied?'Flat hand detected':seen?'Confirming flat hand…':hint??(cfg.armed?'Watching for cats and hands':'Waiting for hand');
  const elapsed=()=>Math.round(performance.now()-test.first);
  if(entered){
    test.result.soft=cfg.softHandTones;
    const trigger=log('hand','Hand trigger confirmed','Two frames · '+elapsed()+' ms',{event:'trigger'});
    test.placements=[match.placement];
    if(test.debug)test.record=startVisit(trigger,jpeg,[match],test.first,t);
    else captureAlert(trigger,jpeg,[match]);
  }
  if(!clip || speaker)return;
  const result=test.result,owner=test.record,first=test.first;
  result[clip+'CommandMs']??=elapsed();
  cue(false,clip,when=>{
    result[clip+'ScheduledMs']??=Math.round(when-first);
    owner?.cues.push(clip);
  },test);
}
const monitoring = () => cfg.armed || Date.now() < previewUntil;
const live = () => !!frame && Date.now()-lastVideo < 2500;
// Motion starts a burst. Once Vision has a candidate, even a completely
// still subject needs fresh observations through confirmation and release.
function fullRate() {
  return !live() || !cfg.armed || !!speaker || cats.length>0 || observations.tracking || visit.occupied ||
    !!(trial && (trial.release ? !trial.release.ready : trial.visit.occupied));
}
function cameras() {
  if (!sdk) return [];
  const sm=sdk.systemManager;
  return Object.keys(sm.getSystemState()).map(id=>sm.getDeviceById(id))
    .filter(d=>d?.pluginId==='@scrypted/arlo' && d.interfaces.includes('VideoCamera'))
    .map(d=>({id:d.id,name:d.name,model:d.info?.model ?? '',speaker:d.interfaces.includes('Intercom'),
      battery:d.batteryLevel, online:d.online, motion:d.interfaces.includes('MotionSensor')}));
}
function stopStream() {
  stopComparison('Stream closed');
  if(cfg.armed && cfg.handDebug && trial?.debug && trial.visit.occupied && !trial.release)pauseHand(trial);
  else finishHand(cfg.handDebug?'Video interrupted':'Preview stopped');
  if(cfg.armed && visit.occupied && record){
    // Reconnect within the same visit, requiring two new detections.
    sequence.paused=true;
    visit.hits=0;
    record.gap=true;
    saveVisit(record,{interrupted:true,results:record.results});
  } else {
    finishVisit(true);
    sequence.cancel();
  }
  speaker?.abort();
  job?.close?.();
  job=null;
  frame=null;
  cats=[];
  latest=lastVideo=0;
  previewRequested=false;
  observations.reset();
  videoStalled=false;
}
let lastFailure='',lastHealthy=0;
const outagePath='../outage.json';
let savedOutage={};
try{savedOutage=JSON.parse(readFileSync(outagePath,'utf8'));}catch{}
const outage=new Outage(savedOutage.camera===cfg.camera?savedOutage:{});
function checkAvailability(){
  const now=Date.now();
  const event=outage.update(cfg.armed,live(),now,lastHealthy);
  if(event==='outage'){
    log('system','Monitoring unavailable','Five minutes without live video. Reconnecting automatically.');
    alerts.notify('outage',now);
  }else if(event==='recovered')log('system','Monitoring restored','Fresh video for ten seconds');
  if(savedOutage.since===outage.since && !!savedOutage.sent===outage.sent)return;
  const snapshot={camera:cfg.camera,since:outage.since,sent:outage.sent};
  try{
    writeFileSync(outagePath+'.tmp',JSON.stringify(snapshot));
    renameSync(outagePath+'.tmp',outagePath);
    savedOutage=snapshot;
  }catch{activity.storageError=true;}
}
function diagnostics(){
  const stats=job?.close?.health?.();
  return {...stats,lastFailure,retrySeconds:Math.max(0,Math.ceil((retryAt-Date.now())/1000)),
    outageSeconds:outage.since?Math.floor((Date.now()-outage.since)/1000):0};
}
function lost(current,reason='Connection failed') {
  if (job!==current) return;
  stopStream();
  lastFailure=reason;
  retryAt=Date.now()+retryDelay(reason,failures++);
  log('system','Stream interrupted',reason+' · Retrying in '+Math.round((retryAt-Date.now())/1000)+' s');
  status='Stream interrupted. Retrying automatically.';
}
async function connect() {
  if (connecting) return;
  connecting=true;
  const timeout=setTimeout(()=>process.exit(1),45000);
  try {
    const client=await connectScryptedClient({username:'petguard', password:readFileSync('../local-login','utf8'),
      baseUrl:'http://127.0.0.1:11080/',pluginId:'@scrypted/core',direct:false,local:false});
    client.onClose=()=>{
      if (sdk!==client) return;
      sdk=null;
      speaker?.abort();
      stopStream();
      log('system','Scrypted disconnected','Waiting to reconnect');
      status='Waiting for Scrypted';
    };
    sdk=client;
    log('system','Scrypted connected','Local camera bridge available');
  } catch {
    status='Waiting for Scrypted';
  } finally {
    clearTimeout(timeout);
    connecting=false;
  }
}
function cue(isTest,level=cfg.level,scheduled,test) {
  const ctrl = new AbortController();
  ctrl.hand=test;
  ctrl.level=level;
  speaker = ctrl;
  // Keep the original stages and cancellation rules. Substitute the quiet
  // level 2 double tone only for hand tests, never for a cat or speaker check.
  const soft=test?.result.soft===true;
  const output=soft?2:level;
  const label=soft?'soft double tone':typeof level==='string'?level:'level '+level;
  audio = 'Sending '+label+'…';
  const timer = setTimeout(()=>ctrl.abort(),12000);
  const target=sdk.systemManager.getDeviceById(cfg.camera);
  const source=isTest?'control':test?'hand':'cat';
  const name=soft?(level==='bark'?'Soft follow-up':'Soft double tone'):
    level==='bark'?'Three barks':level==='hiss'?'Hiss':'Chirp at level '+level;
  const cause=isTest?'Speaker check':test?'Hand trigger':'Cat trigger';
  const owner=source==='cat'?record:test?.record;
  const result={name,state:'sending'};
  owner?.results.push(result);
  function outcome(state){
    if(!owner)return;
    result.state=state;
    saveVisit(owner,{results:owner.results});
  }
  const first=test?.first??catFirst;
  const queued=when=>{
    scheduled?.(when);
    const delayMs=!isTest&&Number.isFinite(first)?Math.max(0,Math.round(when-first)):undefined;
    log('sound',name+' queued',cause+(delayMs==null?'':' · '+delayMs+' ms from first frame'),
      {source,event:level==='hiss'?(soft?'softTone':'hiss'):'queued',delayMs});
  };
  const playback=job?.close?.play ? job.close.play(output,ctrl.signal,queued) : play(sdk,target,output,ctrl.signal);
  playback.then(()=>{
    ctrl.signal.throwIfAborted();
    if (isTest || (test && !soft)) {
      if (typeof level==='string') testedClips.add(level);
      else testedLevel=level;
      save();
    }
    outcome('sent');
    audio='Sent '+label+'.';
    log('sound',name+' sent',cause,{source,event:'sent'});
    if (test && !test.debug && level==='bark' && trial===test) finishHand('Both sounds sent',true);
  }).catch(()=>{
    if(!ctrl.gapAbort)test?.sequence.cancel();
    outcome(ctrl.signal.aborted?'stopped':'failed');
    audio=ctrl.signal.aborted?'Cue stopped.':'Playback failed. Check Arlo in Scrypted.';
    log('sound',name+(ctrl.signal.aborted?' stopped':' failed'),cause,{source,event:'stopped'});
    if (!ctrl.gapAbort && test && trial===test && !test.release) finishHand('Playback stopped');
  }).finally(()=>{
    clearTimeout(timer);
    speaker=null;
  });
}
async function tick() {
  checkAvailability();
  comparison?.tick();
  if (comparison?.stopped) comparison=undefined;
  if (!sdk) return connect();
  const camera=cameras().find(d=>d.id===cfg.camera);
  if (!monitoring() || !camera) {
    if (job) {
      log('system',!camera?'Camera unavailable':'Preview ended');
      stopStream();
    }
    status=!camera?(cameras().length?'Select an Arlo camera':'No cameras connected'):'Monitoring off';
    return;
  }
  if (job) {
    if(canRenew(Date.now()-job.connectedAt,{armed:cfg.armed,integrated:job.integrated,live:live(),
      active:fullRate()||!!trial||!!comparison||!!record||!!visit.hits,recording:!!job.clips?.jobs.size})){
      log('system','Refreshing camera session','Quiet worktop after 29 minutes');
      stopStream();
      retryAt=Date.now()+1000;
      status='Refreshing camera session';
      return;
    }
    if (!job.close && Date.now()-job.start>45000) lost(job,'Stream setup timeout');
    else if (frame && !live()) {
      stopComparison('Video stalled');
      if (!videoStalled){
        if(trial?.debug && trial.visit.occupied && !trial.release)pauseHand(trial);
        const d=diagnostics();
        log('system','Video stalled',(d.issue||'Waiting for fresh frames')+
          ' · Frame age '+(d.received??'unknown')+' ms · Last analysis '+(d.analysis??'unknown')+' ms');
      }
      videoStalled=true;
      status='Waiting for fresh video';
    }
    return;
  }
  if (Date.now()<retryAt) return;
  const current=job={start:Date.now()};
  status='Opening Arlo stream…';
  try {
    const device=sdk.systemManager.getDeviceById(camera.id);
    const useCall=/^VMC4060/i.test(camera.model) && device.interfaces.includes('RTCSignalingChannel');
    if (cfg.armed && cfg.profile==='animals' && !useCall) throw Error('Waiting for integrated talk');
    const args=useCall ? null : await videoArgs(sdk,device);
    if (job!==current) return;
    current.integrated=useCall;
    const clips=current.clips=cfg.armed?new Clips(activity,cfg.camera):null;
    function videoReceived(jpeg) {
      if (!frame || videoStalled) log('system',videoStalled?'Video resumed':'Live video connected',
        cfg.armed?cfg.handDebug?'Watching for cats and hands':'Watching for cats':'Preview');
      videoStalled=false;
      lastVideo=lastHealthy=Date.now();
      current.connectedAt??=lastVideo;
      if (jpeg) {
        frame=jpeg;
        latest=lastVideo;
        previewRequested=false;
      }
      failures=0;
    }
    function idle(t,jpeg) {
      if (job!==current || !monitoring()) return;
      videoReceived(jpeg);
      observations.idle();
      if (comparison) comparison.quiet=true;
      trial?.release?.heartbeat(t);
    }
    function motion(t) {
      if (job===current) comparison?.record('Mac',t);
    }
    current.close=stream(args,(jpeg,results,t,frameTrial)=>{
      if (job!==current || !monitoring() || frameTrial!==trial) return;
      videoReceived(jpeg);
      if (comparison) comparison.quiet=false;
      cats=results.map(box=>box.hand?checkHand(box,cfg.zone):{...box,inside:onBench(box,cfg.zone)});
      // Use capture time for tracking and rate, including release delays.
      // The photo and activity journal still use wall-clock timestamps.
      observations.frame(cats,t,log);
      const hands=cats.filter(box=>box.hand);
      if (trial && !cfg.armed) return handFrame(trial,hands,t,jpeg);
      const seen=cats.some(cat=>!cat.hand && cat.inside);
      if (seen && (!visit.hits || t-visit.last>900)) catFirst=t;
      const videoGap=t-visit.last>900 || t<visit.last;
      if (sequence.next && !sequence.paused && (sequence.absent(t) || videoGap))
        log('cat','Sounds paused',videoGap?'Video gap':'Cat no longer detected in the zone');
      const previous=visit.occupied;
      const entered=visit.update(seen,t);
      // The cat owns this visit, even if a hand moves in or out of the picture.
      if (trial && (seen || visit.occupied) && (!trial.release || speaker?.hand===trial))
        finishHand('Cat in the area');
      status=seen?'Cat on bench':cats.some(box=>!box.hand)?'Cat in view':'Watching';
      if (record && seen) observeVisit(record,t);
      if (previous && !visit.occupied) {
        sequence.cancel();
        finishVisit();
        lastClear=latest;
        log('cat','Worktop clear','No cat in the zone for 5 seconds');
      }
      if (!previous && visit.occupied) {
        lastVisit=latest;
        const catVisit=log('cat','Cat visit confirmed',!cfg.armed?'Preview only':!entered?'Alert cooldown active':
          'Two frames · '+Math.max(0,Math.round(performance.now()-catFirst))+' ms',{event:'visit'});
        if(cfg.armed){
          record=startVisit(catVisit,jpeg,cats,catFirst,t,!entered);
        }
      }
      if (!seen && visit.occupied) status='Checking if the worktop is clear…';
      if (cfg.armed) {
        const level=sequence.cue(entered,seen,t,cfg.level,cfg.profile,!!speaker,visit.hits,videoGap);
        if (speaker && !speaker.hand && (videoGap || (!seen && sequence.absent(t) && speaker.level!=='hiss'))) speaker.abort();
        if (level && !speaker && camera.speaker) {
          const currentVisit=record;
          cue(false,level,()=>currentVisit?.cues.push(level));
        }
        else if (level) {
          log('sound','Cat alert skipped',speaker?'Speaker in use':'Speaker unavailable',{source:'cat'});
          sequence.cancel();
        }
        if (trial && !seen && !visit.occupied) handFrame(trial,hands,t,jpeg);
      }
    },reason=>lost(current,reason),useCall ? device : null,()=>trial,fullRate,{clips,idle,motion,wantsPreview:()=>previewRequested});
  } catch(error) { lost(current,failureKind(error)); }
}
setInterval(()=>tick().catch(()=>{status='Scrypted connection error';}),1000);

function check(p, message) { if (!p) throw Error(message); }
function change({action,id,zone,level,profile,clip,repeat,enabled}) {
  if (action==='compareMotion') {
    check(id===cfg.camera && typeof enabled==='boolean','Select the active camera.');
    if (!enabled) return stopComparison('Stopped');
    if (comparison && !comparison.stopped) return;
    const device=sdk?.systemManager.getDeviceById(id);
    check(cfg.armed && live() && job?.close?.play && device?.interfaces.includes('MotionSensor'),
      'Arm a live Arlo camera with motion events first.');
    try { comparison=new MotionTrial(device,log); }
    catch { throw Error('Could not listen for Arlo motion events.'); }
    return;
  }
  if (action==='softHandTones') {
    check(cfg.profile==='animals' && typeof enabled==='boolean','Choose a hand test sound.');
    check(!handSoundBusy(),'Wait for the current hand sounds to finish.');
    cfg.softHandTones=enabled;
    save();
    return;
  }
  if (action==='stop') {
    cfg.armed=false;
    lastHealthy=0;
    checkAvailability();
    cfg.handDebug=false;
    previewUntil=0;
    speaker?.abort();
    stopStream();
    status='Monitoring off';
    save();
    return;
  }
  if (action==='cancelHand') {
    if (cfg.handDebug) {
      cfg.handDebug=false;
      save();
    }
    return finishHand('Cancelled');
  }
  if (action==='debugHand') {
    check(cfg.armed && cfg.profile==='animals' && validZone(cfg.zone) && live() && job?.close?.play,
      'Arm the live camera with animal sounds first.');
    if (!cfg.handDebug) {
      cfg.handDebug=true;
      beginHand(true,true);
      save();
    }
    return;
  }
  check(!cfg.armed,'Stop monitoring before making changes.');
  check(!trial,'End the hand test first.');
  check(!speaker,'Wait for playback to finish.');
  if (action==='preview') {
    check(cameras().some(d=>d.id===id),'Choose an Arlo camera.');
    if (id!==cfg.camera) {
      stopStream();
      save();
      cfg.camera=id;
      const previous=remembered();
      cfg.zone=previous?.zone??[];
      cfg.level=previous?.level??1;
      cfg.profile=previous?.profile??'chirp';
      testedClips.clear();
      for (const tone of previous?.testedClips??[]) testedClips.add(tone);
      testedLevel=previous?.testedLevel;
      audio='';
      lastVisit=lastClear=0;
      visit=new Visit();
    }
    previewUntil=Date.now()+15*60*1000;
    retryAt=failures=0;
    save();
    return;
  }
  check(live() && monitoring(),'Start a live preview first.');
  if (action==='hand') {
    check(job?.close?.play && cfg.profile==='animals' && validZone(cfg.zone),'Use the animal profile with a saved outline.');
    check(!cats.length,'Keep pets clear for this test.');
    sequence.cancel();
    beginHand(repeat===true);
    return;
  }
  if (action==='zone') {
    check(validZone(zone),'Choose four bench corners in order around the edge.');
    cfg.zone=zone;
    visit=new Visit();
    lastVisit=lastClear=0;
    save();
    return;
  }
  check(cameras().some(d=>d.id===cfg.camera && d.speaker),'Intercom unavailable for this camera.');
  if (action==='profile') {
    check(profile==='chirp'||(profile==='animals'&&job?.close?.play),'Animal sounds require Pro 5 talk mode.');
    if (cfg.profile!==profile) {
      cfg.profile=profile;
      audio='';
      save();
    }
    return;
  }
  if (cfg.profile==='animals') {
    check(job?.close?.play && profile==='animals','Select animal sounds on a camera with integrated talk.');
    if (action==='test') {
      check(clip==='hiss'||clip==='bark','Select a hiss or bark.');
      testedClips.delete(clip);
      save();
      cue(true,clip);
      return;
    }
  }
  if (action==='test') {
    check(Number.isInteger(level) && level>=1 && level<=7,'Choose a level from 1 to 7.');
    cfg.level=level;
    testedLevel=undefined;
    save();
    cue(true);
    return;
  }
  check(action==='arm' && isTested() && validZone(cfg.zone) && (cfg.profile==='animals'||cfg.level===level),
        'Save the bench and test this level first.');
  stopStream();
  cfg.armed=true;
  save();
}

function recordControl(data) {
  const title={
    stop:'Monitoring stopped',preview:'Preview requested',zone:'Worktop outline saved',
    arm:'Cat alerts armed',debugHand:'Hand debugging enabled',cancelHand:'Hand detection turned off',
    softHandTones:cfg.softHandTones?'Soft hand tones enabled':'Soft hand tones disabled',
    profile:'Sound profile changed',hand:data.repeat?'Repeated hand test started':'Hand test started',
    test:'Speaker test requested'
  }[data.action];
  if (title) log('control',title,
    data.action==='profile'||data.action==='arm'?(cfg.profile==='animals'?'Hiss and three barks':'Chirps'):
    data.action==='test'?(data.clip==='hiss'?'Hiss':data.clip==='bark'?'Three barks':'Level '+cfg.level):
    data.action==='softHandTones'?'Hand tests only · Cat alerts unchanged':
    data.action==='cancelHand'&&cfg.armed?'Cat alerts remain armed':'');
}
const assets={'/':['web/index.html','text/html; charset=utf-8'],'/app.js':['web/app.js','text/javascript'],
  '/dashboard.js':['web/dashboard.js','text/javascript'],
  '/photos.js':['web/photos.js','text/javascript'],
  '/style.css':['web/style.css','text/css']};
createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; img-src 'self' blob:; media-src 'self' blob:; base-uri 'none'");
  res.setHeader('X-Content-Type-Options','nosniff');
  const end=(code,body='',type='text/plain')=>{res.writeHead(code,{'Content-Type':type});res.end(body);};
  if (req.headers.host!=='127.0.0.1:'+port || (req.headers.origin && req.headers.origin!==origin)) return end(403);
  const path=req.url;
  if (req.method==='GET' && Object.hasOwn(assets,path)) {
    const [file,type]=assets[path];
    return end(200,readFileSync(file),type);
  }
  if (req.headers.authorization!=='Bearer '+key) return end(403);
  try {
    if(req.method==='GET' && path==='/cats'){
      const photos=activity.gallery(cfg.camera,Infinity).items.filter(item=>item.kind==='cat').map(item=>item.photo);
      return end(200,JSON.stringify({camera:cfg.camera,version:activity.photoVersion,profiles,photos}),'application/json');
    }
    if (req.method==='GET' && (path==='/photos' || path.startsWith('/photos?'))) {
      const limit=Number(new URL(path,origin).searchParams.get('limit')??50);
      check(Number.isSafeInteger(limit) && limit>0,'Invalid photo count.');
      return end(200,JSON.stringify(activity.gallery(cfg.camera,limit)),'application/json');
    }
    if(req.method==='GET' && path.startsWith('/clip/')){
      const camera=cfg.camera;
      const data=await readClip(activity,camera,path.slice(6));
      return data && camera===cfg.camera?end(200,data,'video/mp4'):end(404);
    }
    if (req.method==='GET' && path.startsWith('/photo/')) {
      const camera=cfg.camera;
      const photo=await activity.photo(camera,path.slice(7));
      return photo && camera===cfg.camera?end(200,photo,'image/jpeg'):end(404);
    }
    if (req.method==='GET' && path==='/activity')
      return end(200,JSON.stringify({rows:activity.list(cfg.camera),version:activity.version,camera:cfg.camera}),'application/json');
    if (req.method==='GET' && path==='/state') {
      // Only a viewer needs the quiet scene encoded. This never requests inference.
      if (live() && Date.now()-latest>=500) previewRequested=true;
      return end(200,JSON.stringify({...cfg,cameras:cameras(),connected:!!sdk,status,live:live(),latest,
        diagnostics:diagnostics(),comparison:comparison?.state,push:alerts.state,
        activityVersion:activity.version,photoVersion:activity.photoVersion,photoError:!!activity.photoError,
        storageError:activity.storageError,fps:live()?observations.rate(performance.now()):null,
        cats:live()?cats:[],lastVisit,lastClear,nextLevel:sequence.next?.level??(trial?.sequence.paused?undefined:trial?.sequence.next?.level),canPlayClips:!!job?.close?.play,
        hand:!!trial,handSoundBusy:handSoundBusy(),repeatUntil:trial?.until&&trial.repeat?trial.until:null,handResult,preview:monitoring(),tested:isTested(),testedClips:[...testedClips],busy:!!speaker,audio}), 'application/json');
    }
    if (req.method==='GET' && path==='/frame') return live()?end(200,frame,'image/jpeg'):end(204);
    if (req.method==='POST' && path==='/change' && req.headers.origin===origin) {
      let body='';
      for await (const chunk of req) {
        body+=chunk;
        if (body.length>2048) return end(413);
      }
      const data=JSON.parse(body);
      if (['pairPush','cancelPush','removePush','testPush'].includes(data.action)) {
        check(alerts.state,'Set up a push sender on this Mac first.');
        if(data.action==='pairPush') await alerts.pair();
        if(data.action==='cancelPush') alerts.cancel();
        if(data.action==='removePush') alerts.remove(data.id);
        if(data.action==='testPush') {
          check(typeof data.id==='string' && data.id,'Select a device.');
          check(await alerts.test(data.id),'Push failed. Check this device’s notification settings.');
        }
        return end(204);
      }
      if(data.action==='tagCat'){
        check(data.id===cfg.camera,'Select the current camera.');
        check(['','unknown','other',...profiles.map(p=>p.id)].includes(data.label),'Invalid cat label.');
        await activity.updateCat(cfg.camera,data.file,{label:data.label});
        return end(204);
      }
      if (data.action==='deletePhoto') {
        check(data.id===cfg.camera,'Select the current camera.');
        check(await activity.deletePhoto(cfg.camera,data.file),'Photo unavailable.');
        void alerts.forgetPhoto(data.file).catch(()=>log('system','Push photo removal failed'));
        return end(204);
      }
      if (data.action==='clearActivity') {
        check(data.id===cfg.camera,'Select the current camera.');
        const filter=data.filter??'all';
        check(['all','cat','hand','sound','control','system'].includes(filter),'Select an activity filter.');
        await activity.clear(cfg.camera,filter);
        check(!activity.storageError,'The log was cleared in memory only. Check disk access.');
        return end(204);
      }
      change(data);
      recordControl(data);
      return end(204);
    }
    end(404);
  } catch(e) { end(400,e.message); }
}).listen(port,'127.0.0.1');
