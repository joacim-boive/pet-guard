import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {writeFile,readFile,rename,unlink,mkdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';

const RETENTION=48*60*60*1000;
const photoName=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.jpg$/;

// Each photo has its own small metadata file. Log rotation and clearing
// have no ownership of the image files or the gallery.
export class Activity {
  rows=[];
  album=new Map();
  version=randomUUID();
  photoVersion=randomUUID();
  storageError=false;
  pending=Promise.resolve();
  timer=null;
  constructor(path) {
    this.path=path;
    this.photos=join(dirname(path),'alert-photos');
    try {
      const rows=JSON.parse(readFileSync(path,'utf8'));
      this.rows=rows.filter(row=>Number.isFinite(row?.time)&&typeof row.title==='string');
    } catch (error) {
      if(error.code!=='ENOENT') this.storageError=true;
    }
    this.loadAlbum();
    this.prune();
  }
  loadAlbum() {
    // Load only metadata, never the JPEGs. Import the original cat photos
    // before rolling off any old activity entries.
    let files;
    try { files=new Set(readdirSync(this.photos)); }
    catch (e) { if(e.code!=='ENOENT') this.photoError=true; return; }
    for (const file of files) {
      if (!photoName.test(file) || !files.has(file+'.json')) continue;
      try {
        const item=JSON.parse(readFileSync(join(this.photos,file+'.json'),'utf8'));
        if(item.photo?.file===file && Number.isFinite(item.photo.time) && Array.isArray(item.photo.boxes))
          this.album.set(file,item);
      } catch { this.photoError=true; }
    }
    for (const row of this.rows) {
      const file=row.photo?.file;
      if (!file) continue;
      if(this.album.has(file)){
        row.photo=this.album.get(file).photo;
        continue;
      }
      if (!photoName.test(file) || !files.has(file)) { delete row.photo;continue; }
      const item={camera:row.camera,kind:row.kind,photo:row.photo};
      this.album.set(file,item);
      try { writeFileSync(join(this.photos,file+'.json'),JSON.stringify(item),{mode:0o600}); }
      catch { this.photoError=true; }
    }
  }
  changed() {
    this.version=randomUUID();
    this.timer??=setTimeout(()=>this.flush(),120);
  }
  prune(now=Date.now()) {
    if (!this.rows.length || this.rows[0].time>now-RETENTION) return;
    this.rows=this.rows.filter(row=>row.time>now-RETENTION);
    this.changed();
  }
  add(camera,kind,title,detail='',{source,event,delayMs}={}) {
    const time=Date.now();
    const row={time,camera,kind,title,detail,source,event,delayMs};
    this.rows.push(row);
    this.prune(time);
    this.changed();
    return row;
  }
  capture(row,jpeg,detections,time,id=randomUUID()) {
    const hand=row?.kind==='hand' && row.event==='trigger';
    const cat=row?.kind==='cat' && row.event==='visit';
    if ((!hand && !cat) || row.photo || !this.rows.includes(row)) return;
    const boxes=detections.filter(box=>!!box.hand===hand && box.inside)
      .map(({x,y,w,h,confidence})=>({x,y,w,h,confidence}));
    const file=id+'.jpg';
    if (!boxes.length || !photoName.test(file)) return;
    this.pending=this.pending.then(async()=>{
      if (row.photo) return;
      const photo={file,time,boxes};
      const item={camera:row.camera,kind:row.kind,photo};
      const dest=join(this.photos,file);
      try {
        await mkdir(this.photos,{recursive:true,mode:0o700});
        await writeFile(dest+'.json',JSON.stringify(item),{flag:'wx',mode:0o600});
        await writeFile(dest+'.tmp',jpeg,{flag:'wx',mode:0o600});
        await rename(dest+'.tmp',dest);
        this.album.set(file,item);
        this.photoVersion=randomUUID();
        row.photo=photo;
      } catch {
        row.photoFailed=true;
        this.photoError=true;
        await unlink(dest+'.tmp').catch(()=>{});
        await unlink(dest+'.json').catch(()=>{});
      }
      this.changed();
    });
    return this.pending;
  }
  updateCat(camera,file,patch){
    return this.updateVisit(camera,file,patch,'cat');
  }
  updateVisit(camera,file,patch,kind){
    const task=this.pending.then(async()=>{
      const item=this.album.get(file);
      if(!item||item.camera!==camera||(kind && item.kind!==kind))throw Error('Select a saved visit photo.');
      const photo={...item.photo,...patch};
      const dest=join(this.photos,file+'.json');
      await writeFile(dest+'.tmp',JSON.stringify({...item,photo}),{mode:0o600});
      await rename(dest+'.tmp',dest);
      Object.assign(item.photo,patch);
      this.photoVersion=randomUUID();
      this.changed();
    });
    this.pending=task.catch(()=>{});
    return task;
  }
  gallery(camera,limit=50) {
    const items=Array.from(this.album.values()).filter(item=>item.camera===camera)
      .sort((a,b)=>b.photo.time-a.photo.time);
    return {camera,version:this.photoVersion,total:items.length,items:items.slice(0,limit)};
  }
  async photo(camera,file) {
    const item=this.album.get(file);
    if (!photoName.test(file) || !item || item.camera!==camera) return null;
    try {
      const jpeg=await readFile(join(this.photos,file));
      return this.album.get(file)===item?jpeg:null;
    } catch { return null; }
  }
  deletePhoto(camera,file) {
    const task=this.pending.then(()=>this.removePhoto(camera,file));
    this.pending=task.catch(()=>{});
    return task.then(async removed=>{
      if(removed)await this.flush();
      return removed;
    });
  }
  async removePhoto(camera,file) {
    const item=this.album.get(file);
    if (!photoName.test(file) || !item || item.camera!==camera) return false;
    const dest=join(this.photos,file);
    // Only the explicit, camera-scoped delete action unlinks an original.
    for(const path of [dest+'.mp4',dest,dest+'.json']) {
      try { await unlink(path); }
      catch (error) { if (error.code!=='ENOENT') throw Error('Could not delete the photo. Check disk access.'); }
    }
    this.album.delete(file);
    for(const row of this.rows) if(row.photo?.file===file) delete row.photo;
    this.photoVersion=randomUUID();
    this.changed();
    return true;
  }
  list(camera) {
    this.prune();
    return this.rows.filter(row=>row.camera===camera).reverse();
  }
  // Matches the dashboard filters: a row belongs to its kind and its source.
  clear(camera,filter='all') {
    this.rows=this.rows.filter(row=>row.camera!==camera ||
      (filter!=='all' && row.kind!==filter && row.source!==filter));
    this.changed();
    return this.flush();
  }
  flush() {
    clearTimeout(this.timer);
    this.timer=null;
    this.pending=this.pending.then(async()=>{
      const tmp=this.path+'.tmp';
      try {
        await writeFile(tmp,JSON.stringify(this.rows),{mode:0o600});
        await rename(tmp,this.path);
        this.storageError=false;
      } catch {
        this.storageError=true;
        await unlink(tmp).catch(()=>{});
      }
    });
    return this.pending;
  }
}

// Show transitions, never a row per frame. A brief tracking miss should not
// flood the log. This smoothing is for display only, never for the alarm.
export class Observations {
  tracks={};
  frames=[];
  reset() { this.tracks={}; this.frames=[]; }
  get tracking() { return Object.values(this.tracks).some(track=>track.position!=='absent'); }
  idle() { this.frames.length=0; }
  rate(now) {
    if (!this.frames.length) return 0;
    const frames=this.frames.filter(t=>now-t<5000);
    if (frames.length<2) return null;
    return Math.round((frames.length-1)*1000/Math.max(1,now-frames[0]));
  }
  frame(boxes,now,log) {
    this.frames.push(now);
    while (this.frames.length>200 || now-this.frames[0]>=5000) this.frames.shift();
    for (const kind of ['hand','cat']) {
      const candidates=boxes.filter(b=>!!b.hand===(kind==='hand'));
      const match=candidates.find(b=>b.inside)??candidates[0];
      const track=this.tracks[kind]??={position:'absent',changed:now};
      const position=!match?'absent':match.inside?'inside':'outside';
      if (position===track.position) { track.next=null; continue; }
      if (track.next!==position) {track.next=position;track.changed=now;}
      if (position!=='inside' && now-track.changed<(position==='absent'?400:120)) continue;
      const name=kind==='cat'?'Cat':'Hand';
      const title=position==='inside'?name+' in the zone':position==='outside'?name+' in view':name+' no longer visible';
      const prefix=match?.reason?match.reason+' · ':match?.confidence<.60?'Below the trigger threshold · ':position==='outside'?'Outside the trigger area · ':'';
      const detail=match?prefix+Math.round(match.confidence*100)+'% confidence':'';
      log(kind,title,detail,{event:'sighting'});
      track.position=position;
      track.next=null;
    }
  }
}
