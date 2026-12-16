import test from 'node:test';
import assert from 'node:assert/strict';
import {sequence,trim} from './sequence.mjs';
test('split, ripple and extend preserve source coordinates',()=>{
 const s=sequence(15,60,[[30,32],[31,33]],[22]);
 assert.deepEqual(s.pieces,[[15,22],[22,30],[33,60]]);
 assert.deepEqual(trim(s.pieces,25,'q'),[22,25]);
 assert.deepEqual(trim(s.pieces,25,'w'),[25,30]);
 assert.deepEqual(trim(s.pieces,22,'delete'),[22,30]);
 assert.deepEqual(sequence(0,75,[[30,33],[22,30]],[22]).spans,[[0,22],[33,75]]);
});
test('keep last segment and reject duplicate cuts',()=>{
 assert.equal(trim([[1,5]],2,'delete'),null);
 assert.equal(trim([[1,5]],1,'split'),null);
 assert.equal(trim([[1,5]],2,'split'),2);
});
import {pick,rippleEdge} from './sequence.mjs';
test('track selection includes clicked piece in both directions',()=>{
 const list=[[0,3],[3,5],[6,9]];
 assert.deepEqual(pick(list,1,'a'),[3,6]);
 assert.deepEqual(pick(list,1,'back'),[0,3]);
 assert.deepEqual(pick(list,2,'v',[0],true),[0,6]);
});
test('ripple trim can reverse into available source without snapping',()=>{
 const e=rippleEdge({},[2,7],1,-1.234,2,7);
 assert.deepEqual(e.gaps,[[5.766,7]]);
 assert.deepEqual(rippleEdge(e,[2,5.766],1,2,2,7).gaps,[]);
 assert.deepEqual(rippleEdge({},[2,7],0,1,2,7).gaps,[[2,3]]);
});
import {sourceRanges,edgeTarget} from './sequence.mjs';
test('recover just the final syllable from an omitted ASR interval',()=>{
 for(const initial of [{},{12:true}]){
  const base=sourceRanges(initial,[{i:12,a:5,b:7}]);
  assert.equal(base[12],false);
  const tail=rippleEdge(base,[0,5],1,.3,0,7);
  assert.deepEqual(sequence(0,10,tail.gaps).spans,[[0,5.3],[7,10]]);
  const head=rippleEdge(tail,[7,10],0,-.2,5.3,10);
  assert.deepEqual(sequence(0,10,head.gaps).spans,[[0,5.3],[6.8,10]]);
  assert.deepEqual(base.gaps,[[5,7]]);
  assert.equal(edgeTarget([0,5],1,3,0,7),7);
  assert.equal(edgeTarget([7,10],0,-5,5.3,10),5.3);
 }
});
