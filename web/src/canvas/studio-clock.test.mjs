import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeClock} from './studio-clock.mjs';
import {exportSrt} from './subtitles.mjs';
import {toolEdit} from './subtitle-tools.mjs';
const lines=[10,11,12,13].map((a,i)=>({a,b:a+1,i}));
const cues=lines.map(({a,b,i})=>({start:a*1000,end:b*1000,text:'原话'+i}));
test('at a splice the previous end and next start point to opposite sides of the gap',()=>{
 const clock=makeClock(10,14,lines,l=>l.i===1||l.i===2);
 assert.equal(clock.duration,2000);
 assert.equal(clock.source(1000,true),11000);
 assert.equal(clock.source(1000),13000);
 assert.equal(clock.project(11500),1000);
 assert.deepEqual(clock.store(clock.display(cues),cues),cues);
 assert.deepEqual(clock.words({3:[[13,14,'原话']]}),[{text:'原话',start:1000,end:2000}]);
});
test('subtitle edits and splits survive video restoration without deleting source material',()=>{
 const clock=makeClock(10,14,lines,l=>l.i===1);
 const split=toolEdit(clock.display(cues),1,'c',.5,1500).rows;
 split[0].text='改字';
 const stored=clock.store(split,cues);
 assert.equal(stored[1].text,'原话1');
 assert.equal(clock.display(stored).length,4);
 assert.equal(makeClock(10,14,lines,()=>false).display(stored).length,5);
 assert.match(exportSrt(clock.display(stored)),/00:00:01,000 --> 00:00:01,500/);
 assert.equal(cues[0].text,'原话0');
});
