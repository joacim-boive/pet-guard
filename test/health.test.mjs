import test from 'node:test';
import assert from 'node:assert/strict';
import {Outage,VideoHealth,canRenew,retryDelay,failureKind} from '../health.mjs';

test('one alert at five minutes across retries and restarts, reset after ten healthy seconds',()=>{
  let monitor=new Outage();
  assert.equal(monitor.update(true,false,3500,1000),undefined);
  assert.equal(monitor.update(true,false,61000,0),undefined);
  assert.equal(monitor.update(true,false,300999,0),undefined);
  monitor=new Outage(JSON.parse(JSON.stringify(monitor)));
  assert.equal(monitor.update(true,false,301000,0),'outage');
  monitor=new Outage(JSON.parse(JSON.stringify(monitor)));
  assert.equal(monitor.update(true,false,650000,0),undefined);
  monitor.update(true,true,651000);
  assert.equal(monitor.update(true,false,655000,652000),undefined);
  monitor.update(true,true,656000);
  assert.equal(monitor.update(true,true,666000),'recovered');
  assert.equal(monitor.update(true,false,966000,666000),'outage');
});

test('short outages do not add up, even if a fresh frame falls between checks',()=>{
  const monitor=new Outage();
  assert.equal(monitor.update(true,false,290000,1000),undefined);
  assert.equal(monitor.update(true,true,291000),undefined);
  assert.equal(monitor.update(true,false,590000,291000),undefined);
  assert.equal(monitor.update(true,false,591000,590500),undefined);
  assert.equal(monitor.update(true,false,890499,590500),undefined);
  assert.equal(monitor.update(true,false,890500,590500),'outage');
});

test('disarming clears the timer and starting without video gets the full five minutes',()=>{
  const monitor=new Outage();
  assert.equal(monitor.update(true,false,1000),undefined);
  assert.equal(monitor.update(false,false,301000),undefined);
  assert.equal(monitor.update(true,false,401000),undefined);
  assert.equal(monitor.update(true,false,700999),undefined);
  assert.equal(monitor.update(true,false,701000),'outage');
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
