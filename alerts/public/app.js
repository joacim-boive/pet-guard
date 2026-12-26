const el=id=>document.getElementById(id);
const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const mac=!ios&&/Mac/.test(navigator.platform);
const android=/Android/.test(navigator.userAgent);
const label=ios?(/iPhone/.test(navigator.userAgent)?'iPhone':'iPad'):mac?'Mac':android?'Android':'Browser';
const installed=navigator.standalone||matchMedia('(display-mode: standalone)').matches;
const titles={cat:'Cat on the bench',hand:'Hand detected',test:'Test notification'};
let reg,key,subscription;
const message=value=>el('message').textContent=value;
function setup(visible){
  el('setup').hidden=!visible;
  el('options').setAttribute('aria-expanded',String(visible));
  el('options').textContent=visible?'Done':'Settings';
}
function renderSettings(){
  const linked=subscription&&localStorage.getItem('connected')===subscription.endpoint;
  const enabled=linked&&Notification.permission==='granted';
  el('options').hidden=!enabled;
  el('hero').hidden=!!enabled;
  el('lead').textContent=enabled?'Cat and hand notifications are enabled on this device. To pair again, request a new code.':'Get a notification when Pet Guard spots a cat or a spread hand on the bench.';
  el('heading').textContent=enabled?'Notifications':'Catch every visit.';
  el('inbox').hidden=!enabled&&!el('alerts').childElementCount;
  el('pairing').hidden=false;
  el('disconnect').hidden=!subscription;
  setup(!enabled);
}
async function request(action,data){
  const code=el('code').value.toUpperCase().replace(/[\s-]/g,'');
  if(!/^[A-Z2-9]{16}$/.test(code))throw Error('Enter the 16 characters shown on your Mac.');
  const result=await fetch('/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,code,...data}),signal:AbortSignal.timeout(12000)});
  const body=await result.json();
  if(!result.ok)throw Error(body.error||'Pairing failed. Try again.');
  return body;
}
function checked(publicKey){
  key=publicKey;
  el('pair').hidden=!!key;
  el('code').readOnly=!!key;
  el('enable').hidden=el('reset').hidden=!key;
}
el('options').onclick=()=>{setup(el('setup').hidden);message('');};
el('reset').onclick=()=>{checked(null);el('code').select();message('');};
el('pairing').onsubmit=async event=>{
  event.preventDefault();
  if(key||el('pair').disabled)return;
  message('Checking code…');
  el('pair').disabled=true;
  try {
    const {publicKey}=await request('check');
    checked(publicKey);
    message('Code accepted. Allow notifications on this device to finish.');
    el('enable').focus();
  }catch(e){message(e.message);}
  finally{el('pair').disabled=false;}
};
el('enable').onclick=async()=>{
  el('enable').disabled=true;
  message('Connecting…');
  try{
    // Ask in direct response to a tap, after all network requests have finished.
    const permission=await Notification.requestPermission();
    if(permission!=='granted')throw Error('Allow notifications for Pet Guard in device settings and try again.');
    const bytes=Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
    subscription=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
    await request('join',{label,subscription:subscription.toJSON()});
    localStorage.setItem('connected',subscription.endpoint);
    checked(null);
    el('code').value='';
    renderSettings();
    message('Check for this device on the Mac dashboard in a few seconds.');
    refresh();
  }catch(e){
    el('disconnect').hidden=!subscription;
    message(e.message);
  }finally{el('enable').disabled=false;}
};
el('disconnect').onclick=async()=>{
  if(!confirm('Stop alerts on this device? Your inbox will stay here.'))return;
  try{
    await subscription.unsubscribe();
    subscription=null;
    localStorage.removeItem('connected');
    checked(null);
    renderSettings();
    message('Notifications off. Remove this device from the Mac dashboard too.');
  }catch{message('Could not turn off notifications. Check your connection.');}
};
const viewer=el('viewer'),image=el('photo');
let currentPhoto,photoRequest,photoURL,expiryTimer,lastOpen;
let linkedId=new URL(location.href).searchParams.get('alert');
function clearPhoto(){
  clearTimeout(expiryTimer);
  photoRequest?.abort();
  image.hidden=true;
  image.removeAttribute('src');
  if(photoURL)URL.revokeObjectURL(photoURL);
  photoURL=null;
}
function photoStatus(text,retry=false){
  el('feedback').hidden=!text;
  el('photoStatus').textContent=text;
  el('retryPhoto').hidden=!retry;
}
async function loadPhoto({id,photo,time},signal){
  const {key,expires,proof}=photo;
  const raw=Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
  const aes=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
  // The user may tap while the Mac is still uploading this frame.
  for(const wait of [0,350,700,1400,2400,3300]){
    if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
    if(signal.aborted||Date.now()>=expires)return;
    const res=await fetch('/api/photo',{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'read',id,expires,proof}),
      signal:AbortSignal.any?AbortSignal.any([signal,AbortSignal.timeout(10000)]):signal});
    if(res.status===404&&Date.now()-time<30000)continue;
    if(res.status===410||res.status===404)return;
    if(!res.ok)throw Error('Photo could not be loaded');
    const data=new Uint8Array(await res.arrayBuffer());
    const jpeg=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),
      additionalData:new TextEncoder().encode(id)},aes,data.subarray(12));
    return new Blob([jpeg],{type:'image/jpeg'});
  }
}
async function showPhoto(row){
  clearPhoto();
  currentPhoto=row;
  photoRequest=new AbortController();
  const {signal}=photoRequest;
  const title=row.kind==='test'?'Sample photo':titles[row.kind];
  el('photoTitle').textContent=title;
  el('photoTime').dateTime=new Date(row.time).toISOString();
  el('photoTime').textContent=new Date(row.time).toLocaleString();
  image.alt=title+' · '+el('photoTime').textContent;
  photoStatus('Opening photo…');
  if(!viewer.open)viewer.showModal();
  expiryTimer=setTimeout(()=>{clearPhoto();photoStatus('This photo has expired.');},Math.max(0,row.photo.expires-Date.now()));
  try{
    const blob=await loadPhoto(row,signal);
    if(signal.aborted)return;
    if(!blob)return photoStatus('Photo unavailable. It may have been deleted or expired.',true);
    photoURL=URL.createObjectURL(blob);
    image.src=photoURL;
    await image.decode();
    if(signal.aborted)return;
    image.hidden=false;
    photoStatus('');
  }catch{
    if(!signal.aborted)photoStatus('Couldn’t open this photo. Check your connection and try again.',true);
  }
}
viewer.onclose=()=>{clearPhoto();currentPhoto=null;};
el('closePhoto').onclick=()=>viewer.close();
el('retryPhoto').onclick=()=>showPhoto(currentPhoto);
function render({rows,count,error}){
  if(error)return message(error);
  el('unread').textContent=count+' unread';
  el('markAll').disabled=!count;
  el('empty').hidden=!!rows.length;
  if(rows.length)el('inbox').hidden=false;
  const list=el('alerts');
  const current=document.activeElement?.dataset?.id;
  list.replaceChildren(...rows.map(row=>{
    const button=document.createElement('button'),title=document.createElement('strong'),when=document.createElement('time');
    button.dataset.id=row.id;
    button.className=(row.read?'read':'new')+(row.photo?' withPhoto':'');
    title.textContent=titles[row.kind];
    when.dateTime=new Date(row.time).toISOString();
    when.textContent=new Date(row.time).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
    button.append(title,when);
    button.setAttribute('aria-label',[title.textContent,when.textContent,row.photo?'View photo':row.read?'Read':'Mark as read'].join(', '));
    button.disabled=row.read&&!row.photo;
    button.onclick=()=>{
      if(!row.read)refresh(row.id);
      if(row.photo)showPhoto(row);
    };
    return button;
  }));
  if(current)Array.from(list.children).find(b=>b.dataset.id===current)?.focus({preventScroll:true});
  if(document.hidden)return;
  const selected=linkedId?rows.find(row=>row.id===linkedId):rows.find(row=>row.photo&&row.opened);
  if(linkedId&&selected){
    linkedId=null;
    history.replaceState(null,'','/');
    lastOpen=selected.opened;
    refresh(selected.id,selected.opened);
    if(selected.photo)showPhoto(selected);
  }else if(selected?.opened&&selected.opened!==lastOpen){
    lastOpen=selected.opened;
    if(currentPhoto?.id!==selected.id)showPhoto(selected);
    refresh(undefined,selected.opened);
  }
}
function refresh(mark,ack){
  if(!reg?.active)return;
  const channel=new MessageChannel();
  channel.port1.onmessage=event=>{render(event.data);channel.port1.close();};
  reg.active.postMessage({type:'inbox',mark,ack},[channel.port2]);
}
el('markAll').onclick=()=>refresh('all');
let resumeTimer;
function resume(){
  if(document.hidden)return;
  refresh();
  // iOS can resume the app before the background worker commits the tap.
  clearTimeout(resumeTimer);
  resumeTimer=setTimeout(()=>{if(!document.hidden)refresh();},750);
}
async function start(){
  message('');
  if(!installed)el('install').textContent=ios?
    'In Safari, tap Share → Add to Home Screen. Open Pet Guard from that icon to pair.':mac?
    'Install first for a Dock badge. In Safari, choose File → Add to Dock, then open Pet Guard from the Dock.':
    'For an app icon, choose Install app or Add to Home screen from your browser menu. Open the installed app to pair.';
  if(ios&&!installed)return;
  if(!('serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window))return message('This browser does not support Web Push. Open the app in Safari or Chrome on a supported device.');
  navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.type==='inbox')render(e.data);});
  const controlled=!!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(controlled)location.reload();});
  await navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'});
  reg=await navigator.serviceWorker.ready;
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('pageshow',resume);
  window.addEventListener('focus',resume);
  resume();
  subscription=await reg.pushManager.getSubscription();
  renderSettings();
  if(Notification.permission==='denied')message('Notifications are blocked. Allow them for Pet Guard in device settings.');
  setInterval(()=>{if(!document.hidden)refresh();},60000);
}
start().catch(()=>message('Unable to open Pet Guard. Check your connection and allow website storage.'));
