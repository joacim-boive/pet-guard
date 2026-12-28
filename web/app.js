import {dashboard} from './dashboard.js';
const el = id => document.getElementById(id);
const updateDashboard=dashboard(request,change);
if (location.hash) {
  const [credential,visit]=location.hash.slice(1).split('&visit=');
  if(credential)sessionStorage.setItem('key',credential);
  if(visit && /^[a-f0-9-]{36}\.\d{13}$/.test(visit))sessionStorage.setItem('visit',visit);
  else sessionStorage.removeItem('visit');
  history.replaceState(null,'','/');
}
const remote=location.port==='9717' && location.protocol==='https:';
let key=sessionStorage.getItem('key');
el('homeLogin').onsubmit=async event=>{
  event.preventDefault();
  const code=el('homeDigits').value.replace(/\s/g,'');
  const status=el('loginStatus');
  if(!/^\d{8}$/.test(code)){status.textContent='Enter eight digits.';return;}
  const button=el('homeLogin').querySelector('button');
  button.disabled=true;
  try{
    const response=await fetch('/session',{method:'POST',headers:{'X-Dashboard-Code':code},signal:AbortSignal.timeout(8000)});
    if(response.ok) location.replace('/');
    else status.textContent='Check the latest code in Pet Guard Alerts and try again.';
  }catch{status.textContent='Check your Wi-Fi and try again.';}
  finally{button.disabled=false;}
};
let state, draft, bitmap, stamp, list, saving=false, refreshVersion=0, handPending='';
const handState=document.createElement('small');
handState.setAttribute('role','status');
handState.id='handState';
el('trial').after(handState);
const canvas=el('view'), ctx=canvas.getContext('2d');
const level=()=>Number(el('level').value);
const time=ms=>new Date(ms).toLocaleTimeString();
function error(message='') {
  el('error').hidden=!message;
  el('error').textContent=message;
}
async function request(path, data) {
  const options={headers:key?{Authorization:'Bearer '+key}:{},signal:AbortSignal.timeout(data?.action?.endsWith('Push')?25000:5000)};
  if (data) Object.assign(options,{method:'POST',body:JSON.stringify(data)});
  const res=await fetch(path,options);
  if (res.status===403) {
    if(remote)el('homeLogin').hidden=false;
    else el('locked').hidden=false;
    el('panel').hidden=true;
    throw Error('Open the launcher to sign in.');
  }
  if(remote && path==='/state' && res.ok){
    sessionStorage.removeItem('key');
    key=null;
  }
  if (!res.ok) throw Error(await res.text());
  return res;
}
function draw() {
  if (!bitmap) return;
  const {width:w,height:h}=bitmap;
  canvas.width=w; canvas.height=h;
  ctx.drawImage(bitmap,0,0);
  const corners=draft||state.zone;
  ctx.lineWidth=3;
  ctx.strokeStyle='#ff8051';
  ctx.beginPath();
  corners.forEach(([x,y])=>ctx.lineTo(x*w,y*h));
  if (corners.length===4) {
    ctx.closePath();
    ctx.fillStyle='rgba(255,111,55,.15)';
    ctx.fill();
  }
  ctx.stroke();
  for (const [x,y] of corners) {
    ctx.beginPath();
    ctx.arc(x*w,y*h,6,0,Math.PI*2);
    ctx.fillStyle='#fff';
    ctx.fill(); ctx.stroke();
  }
  for(const c of state.cats) {
    const color=c.inside?'#91ffb6':'#fff';
    ctx.fillStyle=ctx.strokeStyle=color;
    ctx.strokeRect(c.x*w,c.y*h,c.w*w,c.h*h);
    ctx.beginPath();
    const [xDot,yDot]=c.palm??[c.x+c.w/2,c.y+c.h];
    ctx.arc(xDot*w,yDot*h,6,0,Math.PI*2);
    ctx.fill();
    const label=(c.hand?'Hand ':'Cat ')+Math.round(c.confidence*100)+'%';
    const size=Math.max(18,Math.ceil(10*w/Math.max(1,canvas.clientWidth)));
    ctx.font='bold '+size+'px sans-serif';
    const width=ctx.measureText(label).width+16;
    const x=Math.min(w-width,Math.max(0,c.x*w-1));
    const y=Math.min(h-size-11,Math.max(size*4,c.y*h-size-10));
    ctx.fillStyle='#10231eed';
    ctx.fillRect(x,y,width,size+10);
    ctx.fillStyle=color;
    ctx.fillText(label,x+8,y+size+2);
  }
}
let pushVersion;
const pushStatus=message=>el('pushStatus').textContent=message;
el('pushOptions').onclick=()=>{
  const panel=el('pushPanel');
  panel.hidden=!panel.hidden;
  el('pushOptions').setAttribute('aria-expanded',String(!panel.hidden));
};
async function updatePush(action,id){
  if(saving)return;
  saving=true;
  pushStatus('Working…');
  try{
    await request('/change',{action,id});
    pushVersion=null;
    await refresh();
    if(action==='testPush')pushStatus('Test sent. Tap the notification to see the sample cat photo.');
  }catch(e){pushStatus(e.message);}
  finally{saving=false;}
}
el('pairPush').onclick=()=>updatePush('pairPush');
el('cancelPush').onclick=()=>updatePush('cancelPush');
el('copyCode').onclick=async()=>{
  try{await navigator.clipboard.writeText(state.push.pending.code);pushStatus('Code copied.');}
  catch{pushStatus('Select and copy the code above.');}
};
function renderPush(push){
  el('pushOptions').hidden=!push;
  if(!push){el('pushPanel').hidden=true;pushVersion=null;return;}
  const version=JSON.stringify(push);
  if(version===pushVersion)return;
  pushVersion=version;
  el('openAlerts').href=el('openAlerts').textContent=push.origin;
  el('pairPush').hidden=!!push.pending;
  el('pushPending').hidden=!push.pending;
  el('pairCode').textContent=push.pending?.code.match(/.{4}/g).join(' ')||'';
  el('pairExpiry').textContent=push.pending?'Expires at '+time(push.pending.expires):'';
  el('pushDevices').replaceChildren(...push.devices.map(({id,label,added})=>{
    const row=document.createElement('div'),name=document.createElement('span');
    row.className='row';
    name.textContent=label+' · '+new Date(added).toLocaleString();
    const test=document.createElement('button'),remove=document.createElement('button');
    test.textContent='Send test';
    test.title='Send a sample cat photo without using the camera';
    test.onclick=()=>updatePush('testPush',id);
    remove.textContent='Remove';
    remove.onclick=()=>{if(confirm('Stop notifications to this '+label+'?'))updatePush('removePush',id);};
    row.append(name,test,remove);
    return row;
  }));
  pushStatus(push.message);
}
function render() {
  const s=state;
  if (!s) return;
  renderPush(s.push);
  const names=JSON.stringify(s.cameras.map(({id,name,model})=>[id,name,model]));
  if (names!==list) {
    list=names;
    el('camera').replaceChildren(...s.cameras.map(c=>new Option([c.name,c.model].filter(Boolean).join(' · '),c.id)));
    el('camera').value=s.cameras.find(c=>c.id===s.camera)?.id ||
      s.cameras.find(c=>/4060|pro 5/i.test(c.model+' '+c.name))?.id || s.cameras[0]?.id || '';
  }
  const pick=s.cameras.find(c=>c.id===el('camera').value);
  const current=pick && pick.id===s.camera;
  const active=current && s.live && !!bitmap;
  updateDashboard(s,pick,active,draft);
  const ready=active && !s.armed && !saving && !s.busy && !s.hand;
  const mode=s.armed?(s.handDebug?'Cats + hands':'Armed')+(s.live?'':' · No video'):s.hand?'Hand test':s.preview?'Silent preview':'Disarmed';
  el('mode').textContent=mode;
  el('mode').classList.toggle('on',s.armed&&s.live);
  el('setup').hidden=!!pick;
  el('controls').hidden=!pick&&!s.armed;
  el('camera').disabled=s.hand||s.armed||s.busy||!!draft;
  el('preview').disabled=s.hand||s.armed||s.busy||!!draft||saving;
  el('preview').textContent=current&&s.preview?'Extend preview':'Preview camera';
  const battery=Number.isFinite(pick?.battery)?'Battery '+pick.battery+'%. ':'';
  el('cameraHint').textContent=battery+(s.armed?'Monitoring stays on when you close this tab.':!pick?.speaker?'Scrypted has no intercom for this camera. Try the Pro 5.':
    'Use continuous power. Silent preview lasts 15 minutes.');
  const m=s.comparison;
  el('motionOptions').hidden=!m&&!(s.armed&&pick?.motion&&s.canPlayClips);
  el('compareMotion').textContent=m?'Stop comparison':'Compare motion for 15 minutes';
  el('compareMotion').disabled=saving||(!m&&!active);
  el('motionReadout').hidden=!m;
  if(m) {
    const phase=m.first?'Waiting for '+(m.first==='Mac'?'Arlo':'the Mac'):
      m.raised?'Waiting for Arlo to clear':m.ready?'Ready for movement':'Waiting for quiet video';
    el('motionStatus').textContent='Motion comparison · '+phase+' · Until '+time(m.until);
    el('motionStats').textContent=(m.last?m.last+' · ':'')+'Mac first '+m.macFirst+' · Arlo first '+m.arloFirst+
      ' · Ties '+m.tied+' · Mac only '+m.macOnly+' · Arlo only '+m.arloOnly;
  }
  canvas.hidden=!active;
  el('blank').hidden=!!active;
  el('message').textContent=!s.connected?'Connecting to Scrypted':!pick?'Waiting for Arlo':current&&s.preview?s.status:'Ready for preview';
  el('hint').textContent=!pick?'Connected cameras will appear automatically.':
    pick.online===false&&!active?'Scrypted reports the camera offline. Check power and the Arlo connection.':
    current&&s.preview?'Looking for fresh frames…':'Select the Pro 5 and start a live preview.';
  const health=s.diagnostics??{};
  const ms=value=>value==null?'—':value+' ms';
  el('videoStats').textContent=[
    'Last incoming data '+ms(health.network),'Last decoded frame '+ms(health.decode),
    'Last delivered frame '+ms(health.received),'Last analysis '+ms(health.analysis),
    'Late results '+(health.dropped??'—'),'Packets lost '+(health.loss??'—'),'Jitter '+ms(health.jitter)
  ].join(' · ');
  el('videoReason').textContent=[health.issue,health.retrySeconds?'Retry in '+health.retrySeconds+' s':'',
    health.outageSeconds&&!s.live?'Offline for '+health.outageSeconds+' s':'',
    health.lastFailure?'Last interruption · '+health.lastFailure:''].filter(Boolean).join(' · ');
  el('status').textContent=s.handDebug&&s.status==='Ready for another hand test'?'Hand trigger ready · Cat alerts on':s.status;
  el('last').textContent=s.cats.length?s.cats.map(box=>
    (box.hand?'Hand':'Cat')+' '+Math.round(box.confidence*100)+'% · '+
    (box.reason??(box.inside?(box.hand?'Flat hand in zone':'In zone'):box.confidence<.60?'Low confidence':'Outside zone'))).join(' / '):
    s.lastClear>s.lastVisit?'Clear since '+time(s.lastClear):s.lastVisit?'Last cat visit '+time(s.lastVisit):
    s.live?'No active detections':'Waiting for video';
  el('edit').disabled=!ready;
  el('edit').hidden=!!draft;
  el('edit').textContent=s.zone.length?'Redraw outline':'Draw outline';
  canvas.classList.toggle('edit',!!draft);
  el('editing').hidden=!draft;
  el('undo').disabled=!draft?.length;
  el('save').disabled=!ready||draft?.length!==4;
  el('zoneHint').textContent=draft?(draft.length===4?'Check the outline and save.':'Click corner '+(draft.length+1)+' of 4, going around the edge of the worktop.'):
    s.zone.length?'The dot under each cat marks where it stands. Green means it is in the zone.':'Mark the four corners of the worktop in the live view. Leave the floor and chairs outside.';
  el('value').textContent=level()+' / 7';
  el('level').disabled=s.armed||s.busy;
  const animals=s.profile==='animals';
  el('trial').hidden=!s.hand&&(!animals||(!ready&&!s.armed)||!s.zone.length||!s.canPlayClips||!!draft);
  el('softHandTones').hidden=!s.handDebug;
  el('softHandTones').setAttribute('aria-checked',String(!!s.softHandTones));
  el('softHandTones').disabled=saving||!!s.handSoundBusy;
  el('softHandTones').title=s.handSoundBusy?'Wait for this hand test to finish':
    'Quiet double tones for hand tests only. Cat alerts keep the hiss and barks.';
  el('softHint').hidden=el('trial').hidden||!s.handDebug;
  const handLabel=s.handDebug?'End hand debugging':s.armed?'Enable hand debugging':s.hand?'End hand test':'Test with hand';
  if(el('hand').textContent!==handLabel)el('hand').textContent=handLabel;
  const feedback=handPending||(s.armed&&animals?'Hand debugging '+(s.handDebug?'on':'off')+' · Cat alerts armed':'');
  if(handState.textContent!==feedback)handState.textContent=feedback;
  handState.hidden=!feedback;
  el('hand').disabled=saving||(!s.hand&&!active);
  el('repeat').hidden=s.hand||s.armed;
  const timing=s.handResult;
  el('timing').textContent=[
    s.handDebug?'Spread all five fingers inside the outline. Sounds repeat every 4 seconds until you lift your hand. Review the recording and summary in Photos.':'',
    s.repeatUntil?'Hand mode until '+time(s.repeatUntil)+'. Lift your hand for about a second between attempts.':'',
    s.hand&&!s.handDebug?'Rest your hand palm down inside the outline. Spread all five fingers and hold still for 6 seconds for both sounds.':'',
    timing?.reason,
    timing?.hissCommandMs && 'Trigger '+timing.hissCommandMs+' ms',
    timing?.hissScheduledMs && (timing.soft?'Soft double tone':'Hiss')+' queued for '+timing.hissScheduledMs+' ms',
    timing?.barkScheduledMs && (timing.soft?'Soft follow-up':'Barks')+' queued for '+timing.barkScheduledMs+' ms',
    timing?.hissCommandMs && 'From first detected frame on Mac, excluding camera and speaker delay.'
  ].filter(Boolean).join(' · ');
  el('profile').value=s.profile;
  el('profile').disabled=!ready||!!draft||!s.canPlayClips;
  el('tones').hidden=animals;
  el('animals').hidden=!animals;
  for (const clip of ['hiss','bark']) {
    el(clip).disabled=!ready||!!draft||!s.canPlayClips;
    el(clip).textContent=(s.testedClips.includes(clip)?'✓ ':'')+'Test '+(clip==='bark'?'barks':clip);
  }
  el('response').textContent=animals
    ? 'A hiss and three barks alternate every 4 seconds while the cat stays on the bench.'
    : level()>5?'Start at 5 and increase one level every 8 seconds while the cat stays on the bench.':'One double chirp every 8 seconds while the cat stays on the bench.';
  el('test').disabled=!ready||!pick?.speaker||!!draft;
  el('audio').textContent=s.audio && (animals||s.level===level())?s.audio:s.armed?'':'Test with pets out of the room.';
  el('arm').disabled=!ready||!pick?.speaker||!s.zone.length||!s.tested||(!animals&&level()!==s.level)||!!draft;
  el('arm').hidden=s.armed;
  el('stop').hidden=!s.preview&&!s.busy;
  el('help').textContent=s.handDebug?'Ending hand debugging keeps cat alerts on. Stop monitoring turns both off.':s.armed?'Sounds repeat while the cat stays in the zone. Five clear seconds end the visit. New sound sequences have a 30-second cooldown.':animals?'Test both sounds and save the outline before arming.':'Choose a camera, save the outline and test the speaker to arm.';
  draw();
}
// Consume the visit only after dashboard authentication, including a code login.
function openAlertVideo(visit){
  const [id,time]=visit.split('.');
  const dialog=el('alertVideo'),player=el('alertPlayer'),status=el('videoProgress'),retry=el('retryVideo');
  const deadline=Math.min(Date.now()+90000,Number(time)+90000);
  let timer,url;
  el('videoTitle').textContent='Alert video · '+new Date(Number(time)).toLocaleTimeString();
  dialog.showModal();
  dialog.onclose=()=>{
    clearTimeout(timer);
    player.pause();
    player.removeAttribute('src');
    player.load();
    if(url)URL.revokeObjectURL(url);
  };
  async function load(){
    retry.hidden=true;
    status.textContent='Opening video…';
    try{
      const response=await fetch('/clip/'+id+'.jpg',{headers:key?{Authorization:'Bearer '+key}:{},signal:AbortSignal.timeout(30000)});
      if(!dialog.open)return;
      if(response.status===404 && Date.now()<deadline){
        status.textContent='Recording or processing… The video will appear here when ready.';
        timer=setTimeout(load,2500);
        return;
      }
      if(!response.ok){
        status.textContent=response.status===404?'Video unavailable. It may have been deleted or no recording was saved.':'Reopen this alert to sign in again.';
        retry.hidden=false;
        return;
      }
      const blob=await response.blob();
      if(!dialog.open)return;
      player.src=url=URL.createObjectURL(blob);
      player.hidden=false;
      status.textContent='';
      try{await player.play();}catch{status.textContent='Tap play to watch.';}
    }catch{
      status.textContent='Could not load the video. Check your home connection.';
      retry.hidden=false;
    }
  }
  retry.onclick=load;
  load();
}
async function refresh() {
  const version=++refreshVersion;
  const next=await (await request('/state')).json();
  if(version!==refreshVersion)return;
  if (!state || next.armed || next.camera!==state.camera) el('level').value=next.level;
  if (!next.live || state?.camera!==next.camera) {
    bitmap?.close(); bitmap=null; stamp=null;
  }
  state=next;
  const visit=sessionStorage.getItem('visit');
  if(visit){
    sessionStorage.removeItem('visit');
    openAlertVideo(visit);
  }
  el('panel').hidden=false;
  if (next.live && stamp!==next.latest) {
    const response=await request('/frame');
    if (response.status===200) {
      const newer=await createImageBitmap(await response.blob());
      if(version!==refreshVersion){newer.close();return;}
      bitmap?.close(); bitmap=newer; stamp=next.latest;
    }
  }
  render();
}
async function change(action,data={}) {
  if (saving) return;
  saving=true;
  ++refreshVersion;
  if(action==='cancelHand'||action==='debugHand'){
    handPending=action==='cancelHand'?'Stopping hand detection…':'Enabling hand debugging…';
    render();
  }
  error();
  try {
    await request('/change',{action,...data});
    draft=null;
    await refresh();
  } catch(e) { error(e.message); }
  finally { saving=false; handPending=''; render(); }
}
el('camera').onchange=el('level').oninput=render;
el('preview').onclick=()=>change('preview',{id:el('camera').value});
el('compareMotion').onclick=()=>change('compareMotion',{id:state.camera,enabled:!state.comparison});
el('edit').onclick=()=>{draft=[];render();el('screen').scrollIntoView({block:'nearest'});};
el('cancel').onclick=()=>{draft=null;error();render();};
el('undo').onclick=()=>{draft.pop();render();};
el('save').onclick=()=>change('zone',{zone:draft});
canvas.onclick=e=>{
  if (!draft || draft.length===4) return;
  const r=canvas.getBoundingClientRect();
  draft.push([(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height]);
  render();
};
el('test').onclick=()=>{
  if (confirm('Pets away from the speaker? Send a short chirp through this camera at level '+level()+'?')) change('test',{level:level()});
};
el('profile').onchange=()=>change('profile',{profile:el('profile').value});
el('softHandTones').onclick=()=>change('softHandTones',{enabled:!state.softHandTones});
el('hand').onclick=()=>{
  if(state.hand) change('cancelHand');
  else if(state.armed) {
    if(confirm('Enable hand debugging until switched off, including after login? A spread hand triggers repeating sounds, a photo notification and a local recording with camera audio when available. Cat alerts stay on.')) change('debugHand');
  }
  else if(confirm(state.softHandTones?'Enable one hand test with soft double tones for up to two minutes?':
    'Pets clear? Enable one hand-triggered hiss and conditional barks for up to two minutes?'))change('hand');
};
el('repeat').onclick=()=>{
  if(confirm('Pets clear? Enable hand-triggered sounds for 15 minutes? Lift your hand out of the outline for about a second between attempts.')) change('hand',{repeat:true});
};
for (const clip of ['hiss','bark']) el(clip).onclick=()=>{
  if (confirm('Pets away from the speaker? Play '+(clip==='bark'?'three barks':'one hiss')+' through this camera?')) change('test',{profile:'animals',clip});
};
el('arm').onclick=()=>{
  if (confirm('Did you hear the selected sounds at a comfortable volume from the correct camera? Start automatic alerts, including after login?')) change('arm',{level:level(),profile:state.profile});
};
el('stop').onclick=()=>change('stop');
async function poll() {
  try {
    if (!saving) await refresh();
    if (el('error').textContent==='Connection lost. Retrying…') error();
  } catch {
    el('mode').textContent='Offline';
    el('panel').hidden=true;
    if(!el('homeLogin').hidden){el('mode').textContent='Sign in';return;}
    if (el('locked').hidden) error('Connection lost. Retrying…');
  }
  setTimeout(poll,document.hidden?3000:state?.preview?180:1300);
}
if (key||remote) poll();
else el('locked').hidden=false;
