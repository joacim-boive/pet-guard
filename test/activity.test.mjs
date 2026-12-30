import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,statSync,rmSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Activity,Observations} from '../activity.mjs';

const box={hand:false,inside:true,x:.2,y:.1,w:.4,h:.5,confidence:.85};
const jpeg=Buffer.from([255,216,1,2,3,255,217]);
function photoStore(t) {
  const root=mkdtempSync(join(tmpdir(),'pg-photo-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return new Activity(join(root,'activity.json'));
}
test('one original per visit, camera-scoped and kept through log expiry, clearing and restart',async t=>{
  const store=photoStore(t);
  const row=store.add('1','cat','Visit','',{event:'visit'});
  const other=store.add('2','cat','Visit','',{event:'visit'});
  await Promise.all([
    store.capture(row,jpeg,[box,{...box,hand:true},{...box,inside:false}],row.time),
    store.capture(row,Buffer.from('later frame'),[box],row.time+4000),
    store.capture(other,jpeg,[box],other.time)
  ]);
  await store.flush();
  assert.equal(row.photo.time,row.time);
  assert.equal(row.photo.boxes.length,1);
  assert.equal(statSync(store.photos).mode&0o777,0o700);
  assert.equal(statSync(join(store.photos,row.photo.file)).mode&0o777,0o600);
  const restarted=new Activity(store.path);
  assert.deepEqual(await restarted.photo('1',row.photo.file),jpeg);
  assert.equal(await restarted.photo('2',row.photo.file),null);
  assert.equal(await restarted.photo('1','../activity.json'),null);
  assert.equal(await restarted.deletePhoto('2',row.photo.file),false);
  assert.equal(await restarted.deletePhoto('1','../activity.json'),false);
  await restarted.clear('1');
  assert.deepEqual(restarted.list('1'),[]);
  assert.deepEqual(await restarted.photo('1',row.photo.file),jpeg);
  restarted.prune(Date.now()+48*3600000+1);
  await restarted.flush();
  const archive=new Activity(store.path);
  assert.deepEqual(archive.list('2'),[]);
  assert.equal(archive.gallery('1').total,1);
  assert.equal(archive.gallery('2').items[0].photo.file,other.photo.file);
  assert.deepEqual(await archive.photo('2',other.photo.file),jpeg);
  assert.equal(await archive.deletePhoto('1',row.photo.file),true);
  assert.equal(await archive.photo('1',row.photo.file),null);
  assert.equal(new Activity(store.path).gallery('1').total,0);
  assert.deepEqual(readdirSync(store.photos).sort(),[other.photo.file,other.photo.file+'.json']);
});
test('only matching detections save photos, and clearing during capture preserves the hand alert',async t=>{
  const store=photoStore(t);
  const hand=store.add('1','hand','Hand','',{event:'trigger'});
  const cat=store.add('1','cat','Visit','',{event:'visit'});
  await store.capture(hand,jpeg,[box],hand.time);
  await store.capture(cat,jpeg,[{...box,hand:true}],cat.time);
  assert.ok(!hand.photo && !cat.photo);
  const saving=store.capture(hand,jpeg,[box,{...box,hand:true,x:.6},{...box,hand:true,inside:false}],hand.time);
  await Promise.resolve();
  await store.clear('1');
  await saving;
  await store.flush();
  const next=new Activity(store.path);
  assert.deepEqual(next.list('1'),[]);
  const {items,total}=next.gallery('1');
  assert.equal(total,1);
  assert.equal(items[0].kind,'hand');
  assert.equal(items[0].photo.time,hand.time);
  assert.equal(items[0].photo.boxes.length,1);
  assert.equal(items[0].photo.boxes[0].x,.6);
  assert.deepEqual(await next.photo('1',items[0].photo.file),jpeg);
});
test('more than 500 log events preserve photos and deleting a photo retains its event',async t=>{
  const store=photoStore(t);
  const row=store.add('1','cat','Visit','',{event:'visit'});
  await store.capture(row,jpeg,[box],row.time);
  await store.flush();
  writeFileSync(join(store.photos,'other.jpg'),jpeg);
  for(let i=0;i<500;i++) store.add('1','hand','Hand');
  await store.flush();
  const file=row.photo.file;
  assert.equal(store.list('1').length,501);
  assert.deepEqual(await store.photo('1',file),jpeg);
  assert.equal(await store.deletePhoto('1',file),true);
  const next=new Activity(store.path);
  assert.equal(next.list('1').at(-1).event,'visit');
  assert.equal(next.list('1').at(-1).photo,undefined);
  assert.deepEqual(readdirSync(store.photos),['other.jpg']);
});
test('an original photo from the old journal is imported before log pruning',async t=>{
  const store=photoStore(t);
  const row=store.add('1','cat','Visit','',{event:'visit'});
  await store.capture(row,jpeg,[box],row.time);
  row.time-=50*3600000;
  await store.flush();
  rmSync(join(store.photos,row.photo.file+'.json'));
  const upgraded=new Activity(store.path);
  assert.equal(upgraded.list('1').length,0);
  await upgraded.flush();
  assert.deepEqual(await new Activity(store.path).photo('1',row.photo.file),jpeg);
});

test('local history is private, bounded, scoped, survives restart and can be cleared',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pg-log-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'log.json');
  const store=new Activity(file);
  for(let i=0;i<510;i++) store.add('1','hand','Hand '+i,'',{token:'private',image:'private'});
  store.add('2','cat','Cat event');
  const rows=store.list('1');
  assert.equal(rows.length,510);
  assert.equal(rows[0].title,'Hand 509');
  await store.flush();
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.ok(!readFileSync(file,'utf8').includes('private'));
  const next=new Activity(file);
  assert.equal(next.list('1').length,510);
  await next.clear('1');
  assert.deepEqual(new Activity(file).list('1'),[]);
  assert.equal(next.list('2').length,1);
  const created=next.list('2')[0].time;
  next.prune(created+48*3600000-1);
  assert.equal(next.list('2').length,1);
  next.prune(created+48*3600000);
  await next.flush();
  assert.equal(new Activity(file).list('2').length,0);
});
test('one activity entry per transition and no exit inferred from a disconnect',()=>{
  const observations=new Observations(), entries=[];
  const cat={hand:false,inside:true,confidence:.85},hand={hand:true,inside:false,confidence:.93};
  function observe(now,...boxes) { observations.frame(boxes,now,(kind,title)=>entries.push([kind,title])); }
  for(let t=0;t<=1000;t+=100) observe(t,cat,hand);
  assert.equal(observations.rate(1000),10);
  observe(1100,hand);
  observe(1200,cat,{...hand,inside:true});
  observe(1300,cat);
  observe(1700,cat);
  observations.reset();
  observe(3000);
  assert.deepEqual(entries,[['cat','Cat in the zone'],['hand','Hand in view'],
    ['hand','Hand in the zone'],['hand','Hand no longer visible']]);
});
test('cat labels and timing survive concurrent writes and deletions stay final',async t=>{
  const store=photoStore(t);
  const row=store.add('1','cat','Visit','',{event:'visit'});
  await store.capture(row,jpeg,[box],row.time);
  const file=row.photo.file;
  await assert.rejects(store.updateCat('2',file,{label:'cat2'}));
  await Promise.all([store.updateCat('1',file,{label:'cat1'}),store.updateCat('1',file,{durationMs:5123})]);
  await store.flush();
  const saved=new Activity(store.path).gallery('1').items[0].photo;
  assert.equal(saved.label,'cat1');
  assert.equal(saved.durationMs,5123);
  await store.deletePhoto('1',file);
  await assert.rejects(store.updateCat('1',file,{label:'cat2'}));
  assert.equal(new Activity(store.path).gallery('1').total,0);
});

test('clearing a filtered view removes only the entries shown in it',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pg-filter-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'log.json');
  const store=new Activity(file);
  store.add('1','cat','Cat in the zone');
  store.add('1','sound','Hiss sent','',{source:'cat'});
  store.add('1','sound','Speaker check sent');
  store.add('1','hand','Hand in view');
  store.add('1','system','Live video connected');
  store.add('2','cat','Other camera');
  const titles=camera=>store.list(camera).map(row=>row.title).reverse();
  // The Cats view also shows the sounds a cat set off.
  await store.clear('1','cat');
  assert.deepEqual(titles('1'),['Speaker check sent','Hand in view','Live video connected']);
  await store.clear('1','sound');
  assert.deepEqual(titles('1'),['Hand in view','Live video connected']);
  assert.deepEqual(new Activity(file).list('1').length,2);
  await store.clear('1','all');
  assert.deepEqual(titles('1'),[]);
  assert.deepEqual(titles('2'),['Other camera']);
});
