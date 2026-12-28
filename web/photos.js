const el=id=>document.getElementById(id);
const pad=value=>String(value).padStart(2,'0');
function stamp(ms,full=false) {
  const d=new Date(ms);
  const day=d.toLocaleDateString('en-GB',{day:'numeric',month:full?'long':'short',year:full?'numeric':undefined});
  return day+' · '+[d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join(':');
}
function filename(ms,kind) {
  const d=new Date(ms);
  return kind+'-alert-'+[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')+'_'+
    [d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join('-')+'.jpg';
}

// Centre the preview on the detections that triggered this alert. Only the small in-memory canvas
// is cropped. The viewer and download use the original full JPEG.
function thumbnail(image,boxes) {
  const canvas=document.createElement('canvas');
  canvas.width=240;
  canvas.height=150;
  const left=Math.min(...boxes.map(b=>b.x)),right=Math.max(...boxes.map(b=>b.x+b.w));
  const top=Math.min(...boxes.map(b=>b.y)),bottom=Math.max(...boxes.map(b=>b.y+b.h));
  const scale=Math.min(1,Math.max(.24,(right-left)*1.35,(bottom-top)*1.35));
  const w=image.width*scale,h=image.height*scale;
  const x=Math.min(image.width-w,Math.max(0,image.width*(left+right)/2-w/2));
  const y=Math.min(image.height-h,Math.max(0,image.height*(top+bottom)/2-h/2));
  const ratio=Math.min(canvas.width/w,canvas.height/h);
  canvas.getContext('2d').drawImage(image,x,y,w,h,(canvas.width-w*ratio)/2,(canvas.height-h*ratio)/2,w*ratio,h*ratio);
  return canvas;
}

export function createPhotos(request,remove) {
  const dialog=el('photoViewer'), original=el('photoOriginal'), boxes=el('photoBoxes');
  const thumbs=new Map();
  let selected=null,url;
  const fetchPhoto=async file=>(await request('/photo/'+encodeURIComponent(file))).blob();
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries) {
      if(!entry.isIntersecting) continue;
      const button=entry.target;
      observer.unobserve(button);
      if(button.isConnected) button.loadPreview();
    }
  },{root:el('events'),rootMargin:'100px'});
  function showBoxes(on) {
    boxes.toggleAttribute('hidden',!on);
    el('photoOutline').setAttribute('aria-pressed',String(on));
    el('photoOutline').textContent=on?'Hide outline':'Show outline';
  }
  el('photoOutline').onclick=()=>showBoxes(boxes.hasAttribute('hidden'));
  el('closePhoto').onclick=()=>dialog.close();
  el('deletePhoto').onclick=async()=>{
    const file=selected;
    if (!file || !confirm('Permanently delete this alert photo and any linked visit video from Pet Guard? The activity entry will remain.')) return;
    el('deletePhoto').disabled=true;
    try {
      await remove(file);
      if(selected===file) dialog.close();
    } catch {
      if (selected===file) {
        el('photoMessage').textContent='Could not delete the photo. Check the connection and try again.';
        el('photoMessage').hidden=false;
      }
    } finally { el('deletePhoto').disabled=false; }
  };
  const player=el('visitClip'),watch=el('loadClip'),clipStatus=el('clipStatus');
  function resetClip(){
    player.pause();
    if(player.src) URL.revokeObjectURL(player.src);
    player.removeAttribute('src');
    player.load();
    player.hidden=true;
    el('visitReview').hidden=true;
  }
  watch.onclick=async()=>{
    const file=selected;
    watch.disabled=true;
    try {
      const blob=await (await request('/clip/'+encodeURIComponent(file))).blob();
      if(selected!==file)return;
      player.src=URL.createObjectURL(blob);
      player.hidden=false;
      watch.hidden=true;
      player.scrollIntoView({block:'nearest'});
      await player.play();
    } catch {
      if(selected===file)clipStatus.textContent='Unable to start video. Try the playback controls or reopen this visit.';
    } finally { watch.disabled=false; }
  };
  function renderVisit(photo){
    if(!photo.results)return;
    el('visitReview').hidden=false;
    const seconds=ms=>(ms/1000).toFixed(1)+' s';
    const counts=new Map();
    for(const result of photo.results){
      const label=result.name+' '+result.state;
      counts.set(label,(counts.get(label)||0)+1);
    }
    const sounds=[...counts].map(([label,n])=>n===1?label:label+' × '+n).join(' · ') ||
      (photo.cooldown?'Sound cooldown active':'No sound sent');
    const span=Number.isFinite(photo.spanMs)?'First to last detection '+seconds(photo.spanMs)+
      (photo.durationMs==null?' (tracking gaps)':''):'Awaiting final timing';
    const next=photo.handTest?[photo.reason,photo.nextVisitMs!=null?'Next hand test after '+seconds(photo.nextVisitMs):''].filter(Boolean).join(' · '):photo.interrupted?'Monitoring interrupted':photo.nextVisitMs!=null?
      'Next cat visit after '+seconds(photo.nextVisitMs)+' (identity unconfirmed)':
      photo.spanMs!=null?'No later visit recorded yet':'';
    el('visitDetails').textContent=[sounds,span,next,'Sent means playback finished on the Mac. Speaker output is unverified.'].filter(Boolean).join('\n');
    const clip=photo.clip;
    watch.hidden=!clip?.seconds || !player.hidden;
    clipStatus.textContent=clip?.seconds?clip.seconds+' s · '+(clip.audio?'Camera audio track':clip.silent?'Video only · Camera audio was silent':'Video only')+
      (clip.partial?' · Interrupted':''):clip?.failed?'Recording unavailable':'Recording or processing…';
  }
  dialog.onclose=()=>{
    resetClip();
    selected=null;
    original.removeAttribute('src');
    el('savePhoto').removeAttribute('href');
    if(url) URL.revokeObjectURL(url);
    url=null;
  };
  async function open(photo,kind) {
    if(url) URL.revokeObjectURL(url);
    resetClip();
    selected=photo.file;
    tags.hidden=true;
    el('photoTitle').textContent=(kind==='hand'?'Hand':'Cat')+' alert · '+el('cameraName').textContent;
    original.alt='Worktop at the moment of the '+kind+' alert';
    el('photoTime').textContent=stamp(photo.time,true)+' · Local time';
    el('photoMessage').textContent='Loading photo…';
    el('photoMessage').hidden=false;
    el('photoStage').hidden=el('photoTools').hidden=true;
    dialog.showModal();
    try {
      const blob=await fetchPhoto(photo.file);
      if(!dialog.open || selected!==photo.file) return;
      url=URL.createObjectURL(blob);
      original.src=url;
      await original.decode();
      if(!dialog.open || selected!==photo.file) return;
      boxes.replaceChildren(...photo.boxes.map(box=>{
        const rect=document.createElementNS(boxes.namespaceURI,'rect');
        for(const [key,value] of Object.entries({x:box.x,y:box.y,width:box.w,height:box.h}))
          rect.setAttribute(key,String(value));
        return rect;
      }));
      showBoxes(true);
      if(kind==='cat') renderTags();
      else renderVisit(photo);
      el('savePhoto').href=url;
      el('savePhoto').download=filename(photo.time,kind);
      el('photoMessage').hidden=true;
      el('photoStage').hidden=el('photoTools').hidden=false;
    } catch {
      if(selected===photo.file) el('photoMessage').textContent='Photo unavailable. It may have been deleted.';
    }
  }
  function preview(photo,kind) {
    const button=document.createElement('button');
    button.className='photoPreview';
    button.setAttribute('aria-label','View '+kind+' alert photo, '+stamp(photo.time,true));
    const frame=document.createElement('span'),label=document.createElement('span');
    const date=document.createElement('small');
    date.textContent=stamp(photo.time);
    label.append(photo.handTest?'Review hand test':names.get(photo.label)||(photo.results?'Review visit':'View photo'),date);
    frame.setAttribute('aria-hidden','true');
    button.append(frame,label);
    button.onclick=()=>open(photo,kind);
    button.loadPreview=async()=>{
      try {
        if(!thumbs.has(photo.file)){
          const promise=fetchPhoto(photo.file).then(blob=>createImageBitmap(blob)).then(image=>{
            try { return thumbnail(image,photo.boxes); } finally { image.close(); }
          });
          thumbs.set(photo.file,promise);
        }
        const canvas=await thumbs.get(photo.file);
        if(button.isConnected) frame.replaceChildren(canvas);
      } catch {
        thumbs.delete(photo.file);
        frame.textContent='Unavailable';
      }
    };
    observer.observe(button);
    return button;
  }
  function sync(rows) {
    observer.disconnect();
    const hand=selected && rows.find(row=>row.photo?.file===selected && row.kind==='hand');
    if(hand)renderVisit(hand.photo);
    const available=new Set(rows.map(row=>row.photo?.file));
    for (const file of thumbs.keys()) if (!available.has(file)) thumbs.delete(file);
    if(selected && !available.has(selected) && !album.has(selected)) dialog.close();
  }
  const tags=el('catTags'),profiles=el('profiles'),review=el('reviewCats');
  let album=new Map(),names=new Map(),version,camera,loading=false,retry=0;
  function node(tag,text){
    const n=document.createElement(tag);
    n.textContent=text;
    return n;
  }
  function renderTags(){
    const photo=album.get(selected);
    if(!photo) return;
    renderVisit(photo);
    tags.hidden=false;
    const status=node('strong',names.get(photo.label)||'Who was it?');
    status.setAttribute('role','status');
    tags.replaceChildren(status);
    for(const [label,name] of [...names,['','Clear']]){
      if(!label&&!photo.label) continue;
      const button=node('button',name);
      button.setAttribute('aria-pressed',String(label===photo.label));
      button.onclick=async()=>{
        for(const b of tags.querySelectorAll('button')) b.disabled=true;
        try{
          await request('/change',{action:'tagCat',id:camera,file:photo.file,label});
          if(selected===photo.file){
            photo.label=label;
            renderTags();
          }
        }catch{
          status.textContent='Could not save. Try again.';
          for(const b of tags.querySelectorAll('button')) b.disabled=false;
        }
      };
      tags.append(button);
    }
  }
  function renderCats(data){
    album=new Map(data.photos.map(p=>[p.file,p]));
    names=new Map([...data.profiles.map(p=>[p.id,p.name]),['unknown','Unknown'],['other','Not a cat']]);
    if(selected && !tags.hidden && !album.has(selected)) dialog.close();
    if(selected && !el('photoTools').hidden) renderTags();
    const pending=data.photos.filter(p=>!p.label);
    el('reviewCount').textContent=pending.length?pending.length+' to review':'All caught up';
    review.hidden=!pending.length;
    review.onclick=()=>open(pending[0],'cat');
    const cards=data.profiles.map(p=>({...p,visits:data.photos.filter(v=>v.label===p.id)}))
      .sort((a,b)=>b.visits.length-a.visits.length);
    const total=cards.reduce((sum,c)=>sum+c.visits.length,0);
    el('catSummary').textContent=total+' confirmed · '+data.photos.filter(p=>p.label==='unknown').length+
      ' unknown · '+data.photos.filter(p=>p.label==='other').length+' marked as not a cat';
    profiles.replaceChildren();
    const week=7*86400000,now=Date.now();
    for(const {name,description,visits} of cards){
      const card=node('article',''),count=visits.length;
      card.append(node('h3',name),node('small',description),node('strong',count+(count===1?' visit':' visits')));
      if(count){
        const hours=Array(24).fill(0);
        let gap=0,recent=0,prior=0;
        visits.forEach(({time},i)=>{
          hours[new Date(time).getHours()]++;
          if(i) gap=Math.max(gap,visits[i-1].time-time);
          if(now-time<week) recent++;
          else if(now-time<2*week) prior++;
        });
        card.append(node('p',recent+' in 7 days · '+prior+' previous week'));
        if(Math.max(...hours)>1) card.append(node('p','Peak hour '+pad(hours.indexOf(Math.max(...hours)))+':00'));
        if(count>1) card.append(node('p','Longest gap '+(gap/3600000).toFixed(1)+' h'));
        const timed=visits.filter(v=>Number.isFinite(v.durationMs));
        if(timed.length) card.append(node('p','Mean time seen '+(timed.reduce((n,v)=>n+v.durationMs,0)/timed.length/1000).toFixed(1)+' s'));
        const hiss=visits.filter(v=>v.cues?.includes('hiss'));
        if(hiss.length) card.append(node('p','Barks queued after '+hiss.filter(v=>v.cues.includes('bark')).length+' of '+hiss.length+' hisses'));
        const last=node('button','Latest · '+stamp(visits[0].time));
        last.onclick=()=>open(visits[0],'cat');
        card.append(last);
      }else card.append(node('p','Tag a photo to start.'));
      profiles.append(card);
    }
  }
  async function update(s){
    if(camera!==s.camera){
      camera=s.camera;
      version=null;
      album.clear();
      profiles.replaceChildren();
      review.hidden=true;
      if(dialog.open) dialog.close();
    }
    if(!camera||loading||version===s.photoVersion||Date.now()<retry) return;
    loading=true;
    try{
      const data=await (await request('/cats')).json();
      if(data.camera!==camera) return;
      renderCats(data);
      version=data.version;
    }catch{
      retry=Date.now()+5000;
      el('catSummary').textContent='Could not load profiles. Retrying…';
    }finally{loading=false;}
  }
  return {preview,sync,update};
}
