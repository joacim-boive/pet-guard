import test from 'node:test';
import assert from 'node:assert/strict';
import {MotionTrial} from '../motion.mjs';

function setup(motionDetected=false) {
  let t=0,callback,removed=0;
  const device={motionDetected,listen(options,cb){
    assert.deepEqual(options,{event:'MotionSensor',watch:true});
    callback=cb;
    return {removeListener:()=>removed++};
  }};
  const rows=[];
  const trial=new MotionTrial(device,(kind,title,detail,data)=>rows.push({kind,title,detail,...data}),()=>t);
  trial.quiet=true;
  return {trial,rows,removed:()=>removed,at:time=>{t=time;trial.tick();},
    mac:()=>trial.record('Mac',t),arlo:value=>callback(device,{eventTime:1234},value)};
}

test('pairs either arrival order by local arrival time, never by the camera clock',()=>{
  const {trial,rows,mac,arlo,at}=setup();
  mac();
  at(137);
  arlo(true);
  assert.equal(trial.state.last,'Mac first by 137 ms');
  assert.equal(trial.state.macFirst,1);
  arlo(true);
  at(10000);
  trial.quiet=true;
  assert.equal(trial.ready,false);
  mac();
  assert.equal(trial.pending,null);
  arlo(false);
  trial.quiet=true;
  at(20000);
  arlo(true);
  at(20112);
  mac();
  assert.equal(trial.state.last,'Arlo first by 112 ms');
  assert.equal(trial.state.arloFirst,1);
  assert.deepEqual(rows.filter(r=>r.event==='motionPair').map(r=>r.delayMs),[137,112]);
  assert.equal(rows.filter(r=>r.event==='motionArlo').length,2);
  assert.ok(rows.every(r=>r.kind==='system'));
});

test('excludes an already active sensor and tracks unmatched and late signals',()=>{
  const {trial,mac,arlo,at}=setup(true);
  assert.equal(trial.ready,false);
  mac();
  arlo(false);
  trial.quiet=true;
  at(100);
  mac();
  at(200);
  mac();
  at(5101);
  assert.equal(trial.state.macOnly,1);
  arlo(true);
  assert.equal(trial.state.arloFirst,0);
  assert.equal(trial.state.macFirst,0);
  arlo(false);
  trial.quiet=true;
  at(15000);
  arlo(true);
  at(20001);
  assert.equal(trial.state.arloOnly,1);
  assert.equal(trial.state.arloFirst,0);
});

test('expiry and manual stop unsubscribe once and ignore old callbacks',()=>{
  for(const manual of [true,false]){
    const {trial,rows,mac,arlo,at,removed}=setup();
    if(manual) trial.stop('Stopped');
    else at(900000);
    const count=rows.length;
    arlo(true);
    mac();
    trial.stop('Stream closed');
    assert.equal(rows.length,count);
    assert.equal(rows.at(-1).event,'motionEnd');
    assert.equal(removed(),1);
  }
});
