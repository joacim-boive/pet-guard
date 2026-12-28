import test from 'node:test';
import assert from 'node:assert/strict';
import {Outage,VideoHealth,canRenew,retryDelay,failureKind} from '../health.mjs';

test('one alert across retries, restarts and a brief recovery, reset after ten healthy seconds',()=>{
  let monitor=new Outage();
  assert.equal(monitor.update(true,false,3500,1000),undefined);
  assert.equal(monitor.update(true,false,60999,0),undefined);
  monitor=new Outage(JSON.parse(JSON.stringify(monitor)));
  assert.equal(monitor.update(true,false,61000,0),'outage');
  monitor=new Outage(JSON.parse(JSON.stringify(monitor)));
  assert.equal(monitor.update(true,false,125000,0),undefined);
  monitor.update(true,true,126000);
  assert.equal(monitor.update(true,false,130000,127000),undefined);
  monitor.update(true,true,131000);
  assert.equal(monitor.update(true,true,141000),'recovered');
  assert.equal(monitor.update(true,false,201000,141000),'outage');
  assert.equal(monitor.update(false,false,301000),undefined);
  assert.equal(monitor.update(true,false,401000),undefined);
  assert.equal(monitor.update(true,false,461000),'outage');
});

test('refresh is only eligible on a quiet live integrated call after 29 minutes',()=>{
  const ready={armed:true,integrated:true,live:true,active:false,recording:false};
  assert.equal(canRenew(1739999,ready),false);
  assert.ok(canRenew(1740000,ready));
  for(const key of Object.keys(ready))
    assert.equal(canRenew(1800000,{...ready,[key]:!ready[key]}),false);
});

test('failure reasons are sanitized and backoff stays bounded',()=>{
  assert.equal(failureKind(Error('alertStreamActive sensitive')),'Camera busy');
  assert.equal(failureKind(Error('No ICE candidates were gathered')),'WebRTC negotiation failed');
  assert.equal(failureKind(Error('sensitive')),'Connection failed');
  assert.deepEqual([0,1,2,99].map(n=>retryDelay('Camera busy',n)),[8000,16000,20000,20000]);
  assert.equal(retryDelay('Video timeout',99),15000);
});

test('packet flow, decoder, browser and detector stalls have distinct signals',()=>{
  const h=new VideoHealth();
  h.received=100;
  h.stats({bytes:5,frames:1},100);
  h.stats({bytes:5,frames:1},3000);
  assert.equal(h.report(3000).issue,'Incoming video stopped');
  h.stats({bytes:10,frames:1},3050);
  assert.equal(h.report(3050).issue,'Video decoder stalled');
  h.stats({bytes:20,frames:2},3100);
  assert.equal(h.report(3100).issue,'Frame delivery delayed');
  h.received=3200;
  assert.equal(h.report(3200).issue,'');
  h.processing=3200;
  assert.equal(h.report(4400).issue,'Detector delayed');
  h.processing=undefined;
  assert.equal(h.report(7000).issue,'Browser unresponsive');
});
