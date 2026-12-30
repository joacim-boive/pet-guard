import {createPhotos} from './photos.js';
const el=id=>document.getElementById(id);
const paths={
  hand:'M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-12 5l-4-6a1.6 1.6 0 0 1 2.4-2L7 14z',
  cat:'M3 4l5 3a14 14 0 0 1 8 0l5-3v10c0 9-18 9-18 0zM8 12v1m8-1v1m-5 3h2',
  sound:'M3 9h4l5-4v14l-5-4H3zM16 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12',
  system:'M3 12h4l3-8 4 16 3-8h4',
  control:'M4 3l6 17 2-7 7-2zM15 15l5 5'
};
function icon(kind) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',paths[kind]??paths.system);
  svg.append(path);
  return svg;
}
function make(tag,text,className) {
  const element=document.createElement(tag);
  if(text) element.textContent=text;
  if(className) element.className=className;
  return element;
}
const pad=n=>String(n).padStart(2,'0');
function time(d) {return [d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join(':');}
function eventItem(row,photos) {
  const li=make('li','',row.kind);
  const mark=make('span','','glyph');
  mark.append(icon(row.kind));
  const content=make('div','','description');
  const top=make('div','','entryTop');
  const date=new Date(row.time);
  const stamp=make('time',time(date)+'.'+String(date.getMilliseconds()).padStart(3,'0'));
  stamp.dateTime=date.toISOString();
  stamp.title=date.toLocaleString();
  if (date.toDateString()!==new Date().toDateString())
    stamp.prepend(date.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})+' ');
  top.append(make('strong',row.title),stamp);
  content.append(top);
  if (row.detail) content.append(make('p',row.detail));
  if (row.photo) content.append(photos.preview(row.photo,row.kind));
  if (row.photoFailed) content.append(make('p','Could not save this photo. Check disk access.'));
  li.append(mark,content);
  return li;
}
function metric(id,value,unit='') {
  const item=el(id);
  const text=value==null?'—':String(value);
  if(item.textContent===text+(value!=null?unit:''))return;
  item.textContent=text;
  if(unit && value!=null) item.append(make('small',unit));
}
export function dashboard(request,change) {
  let version,camera,armed,rows=[],paused=false,filter='all',limit=50,fetching=false;
  let gallery=[],total=0,photoVersion,loading=false,generation=0;
  const photos=createPhotos(request,async file=>{
    const id=camera;
    await request('/change',{action:'deletePhoto',id,file});
    if (camera!==id) return;
    generation++;
    for (const row of rows) if(row.photo?.file===file) delete row.photo;
    gallery=gallery.filter(item=>item.photo.file!==file);
    total=Math.max(0,total-1);
    version=photoVersion=null;
    renderRows();
  });
  async function loadPhotos() {
    if (loading || !camera) return;
    loading=true;
    const token=generation;
    try {
      const data=await (await request('/photos?limit='+limit)).json();
      if (camera!==data.camera || token!==generation) return;
      photoVersion=data.version;
      total=data.total;
      gallery=data.items.map(({kind,photo})=>({kind,photo,time:photo.time,
        title:kind==='hand'?'Hand alert':'Cat alert'}));
      if (filter==='photos') renderRows();
    } catch {
      el('empty').textContent='Photos unavailable. Retrying…';
    } finally { loading=false; }
  }
  const panel=el('settings');
  function settings(open) {
    panel.hidden=!open;
    el('options').setAttribute('aria-expanded',String(open));
  }
  el('options').onclick=()=>{
    settings(panel.hidden);
    if(!panel.hidden) panel.scrollIntoView({block:'nearest'});
  };
  const shown=()=>rows.filter(row=>filter==='all'||row.kind===filter||row.source===filter);
  function renderRows(reset=false) {
    const album=filter==='photos';
    photos.sync(album?gallery:rows);
    const matches=album?gallery:shown();
    const list=el('events');
    const before=list.scrollHeight,scroll=list.scrollTop;
    el('entries').replaceChildren(...matches.slice(0,limit).map(row=>eventItem(row,photos)));
    el('empty').hidden=matches.length>0;
    el('empty').textContent=album?(photoVersion?'Your next cat or hand alert photo will appear here.':'Loading photos…'):rows.length?'No matching events yet.':'New activity will appear here.';
    el('more').hidden=(album?total:matches.length)<=limit;
    el('more').textContent=album?'Show older photos':'Show older events';
    el('clear').hidden=el('export').hidden=album;
    if(reset) list.scrollTop=0;
    else if(scroll>12) list.scrollTop=scroll+list.scrollHeight-before;
    el('clear').disabled=!matches.length;
    el('export').disabled=!rows.length;
    const clearLabel=filter==='all'?'Clear activity log':'Clear '+viewName()+' entries';
    el('clear').title=clearLabel;
    el('clear').setAttribute('aria-label',clearLabel);
    metric('catCount',rows.filter(row=>row.event==='visit').length);
    metric('handCount',rows.filter(row=>row.event==='trigger').length);
    const last=rows.find(row=>['hiss','softTone'].includes(row.event)&&Number.isFinite(row.delayMs));
    metric('delay',last?.delayMs,'ms');
  }
  const filters=[...el('filters').children,el('photos')];
  const viewName=()=>filters.find(b=>b.dataset.kind===filter).textContent.trim();
  for(const button of filters) {
    button.setAttribute('aria-pressed',String(button.dataset.kind===filter));
    button.onclick=()=>{
      filter=button===el('photos')&&filter==='photos'?'all':button.dataset.kind;
      for(const b of filters) b.setAttribute('aria-pressed',String(filter===b.dataset.kind));
      limit=50;
      renderRows(true);
      if (filter==='photos') loadPhotos();
    };
  }
  el('more').onclick=async()=>{
    const position=el('events').scrollTop;
    limit+=50;
    if (filter==='photos') await loadPhotos();
    renderRows();
    el('events').scrollTop=position;
  };
  function pause(on) {
    paused=on;
    el('resume').hidden=!paused;
    const label=paused?'Resume activity list':'Pause activity list';
    el('freeze').title=label;
    el('freeze').setAttribute('aria-label',label);
    el('freeze').querySelector('path').setAttribute('d',paused?'M6 4v16l13-8z':'M8 5v14m8-14v14');
    if(!paused) version=null;
  }
  el('freeze').onclick=()=>pause(!paused);
  el('resume').onclick=()=>pause(false);
  el('clear').onclick=async()=>{
    const view=filter;
    const what=view==='all'?'this camera’s whole activity log':'the entries under “'+viewName()+'” for this camera';
    if(!confirm('Clear '+what+'? All saved photos will stay in Photos. Monitoring will continue.'))return;
    pause(false);
    await change('clearActivity',{id:camera,filter:view});
  };
  el('export').onclick=()=>{
    const data=rows.map(({time,camera:_,photo,...row})=>({time:new Date(time).toISOString(),...row,
      photoTime:photo?new Date(photo.time).toISOString():undefined}));
    const file=new Blob([JSON.stringify({camera:el('cameraName').textContent,events:data},null,2)],{type:'application/json'});
    const a=make('a');
    a.href=URL.createObjectURL(file);
    a.download='pet-guard-'+new Date().toISOString().replaceAll(':','-')+'.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  return (s,pick,active,editing)=>{
    if (armed!==s.armed) { armed=s.armed; settings(!armed); }
    el('options').disabled=!!editing;
    el('hud').hidden=!active||!!editing;
    el('cameraName').textContent=pick?.name||'Camera';
    el('battery').textContent=Number.isFinite(pick?.battery)?pick.battery+'% battery':'';
    el('clock').textContent=s.latest?time(new Date(s.latest)):'';
    metric('fps',s.fps,'fps');
    if(s.camera!==camera) {
      generation++;
      camera=s.camera; rows=[];gallery=[];total=0;photoVersion=null;limit=50;pause(false);renderRows(true);
    }
    photos.update(s);
    el('retention').textContent=s.photoError?'Photo storage error · Check disk access':
      s.storageError?'Log in memory only · Check disk access':
      filter==='photos'?'On this Mac · Kept until you delete them':'Activity · 48 hours on this Mac';
    if (filter==='photos' && !paused && (s.photoVersion!==photoVersion || gallery.length<Math.min(limit,total))) loadPhotos();
    if (fetching||paused||s.activityVersion===version) return;
    fetching=true;
    const token=generation;
    request('/activity').then(r=>r.json()).then(data=>{
      if(camera!==data.camera||paused||token!==generation)return;
      rows=data.rows;
      version=data.version;
      renderRows();
    }).catch(()=>{
      el('retention').textContent='Log unavailable · Retrying';
    }).finally(()=>{fetching=false;});
  };
}
