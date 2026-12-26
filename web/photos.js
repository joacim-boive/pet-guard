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
    if (!file || !confirm('Permanently delete this alert photo from Pet Guard? The activity entry will remain.')) return;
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
  dialog.onclose=()=>{
    selected=null;
    original.removeAttribute('src');
    el('savePhoto').removeAttribute('href');
    if(url) URL.revokeObjectURL(url);
    url=null;
  };
  async function open(photo,kind) {
    selected=photo.file;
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
    label.append('View photo',date);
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
    const available=new Set(rows.map(row=>row.photo?.file));
    for (const file of thumbs.keys()) if (!available.has(file)) thumbs.delete(file);
    if(selected && !available.has(selected)) dialog.close();
  }
  return {preview,sync};
}
