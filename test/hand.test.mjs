import test from 'node:test';
import assert from 'node:assert/strict';
import {checkHand,samePlacement} from '../guard.mjs';
import {handFixture} from './hand-fixture.mjs';

const zone=[[.1,.1],[.9,.1],[.9,.9],[.1,.9]];
const check=(options,area=zone)=>checkHand(handFixture(options),area);

test('flat, splayed hands in both orientations qualify at different rotations and scales',()=>{
  for (const mirror of [false,true]) for (const scale of [1,.35]) {
    for (const angle of [0,.9,Math.PI/2,Math.PI,4.7]) {
      const result=check({scale,angle,mirror},mirror?zone.toReversed():zone);
      assert.ok(result.inside,result.reason);
      assert.ok(!('pose' in result));
    }
  }
});

test('rejects fists, a single curled finger, fingers together, a tucked thumb and a closed gap',()=>{
  for (const shape of ['fist','curled','together']) {
    for (const mirror of [true,false]) assert.equal(check({shape,mirror}).inside,false,shape);
  }
  for (const [index,target] of [[4,5],[12,8],[16,12],[20,16]]) {
    const hand=handFixture();
    hand.pose[index]=hand.pose[target];
    assert.equal(checkHand(hand,zone).inside,false);
  }
});

test('requires a reliable complete pose with wrist and fingertips inside the counter',()=>{
  const hand=handFixture();
  for (const bad of [{pose:undefined},{pose:hand.pose.slice(1)},{aspect:0},{confidence:.5}])
    assert.equal(checkHand({...hand,...bad},zone).inside,false);
  for (const i of [0,4,8,12,16,20]) {
    for (const point of [[],[.5,.5,.1],[.5,NaN,.8],[.95,.5,.98]]) {
      const changed=handFixture();
      changed.pose[i]=point;
      assert.equal(checkHand(changed,zone).inside,false);
    }
  }
  assert.equal(check({y:.28}).inside,false);
  assert.equal(check({y:.85}).inside,false);
  assert.equal(check({},[]).inside,false);
});

test('compensates for a receding counter and rejects an upright hand at the same spot',()=>{
  const bench=[[.41,.4],[.59,.4],[.86,.95],[.14,.95]];
  const hand=handFixture({y:.72,scale:.76});
  const horizon=.4-.55/3;
  const span=.72-horizon;
  for (const point of hand.pose) {
    const ratio=1/(1-(point[1]-.72)/.8);
    point[0]=.5+(point[0]-.5)*ratio;
    point[1]=horizon+span*ratio;
  }
  assert.equal(checkHand(hand,bench).inside,true);
  assert.equal(check({y:.72,scale:.76},bench).inside,false);
});

test('two similar placements match while a moving hand or a different hand does not',()=>{
  const a=check({}).placement;
  assert.ok(samePlacement(a,check({x:.505,y:.503,angle:.01}).placement));
  assert.equal(samePlacement(a,check({x:.62}).placement),false);
  assert.equal(samePlacement(a,check({angle:1.6}).placement),false);
});
