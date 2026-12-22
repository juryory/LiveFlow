import {test} from 'node:test';
import assert from 'node:assert/strict';
import {byScore,tc50,markerList} from './pick-utils.mjs';
test('export uses corrected boundaries, including time zero',()=>{
 const text=markerList([{k:'0-1',title:'观点',start:1,end:5}],{'0-1':{a:0,b:4.5}});
 assert.match(text,/观点\n00:00:00:00 → 00:00:04:25/);
});
test('50fps timecode rounds to nearest frame with carry',()=>{
 assert.equal(tc50(3600+23*60+4+.08),'01:23:04:04');
 assert.equal(tc50(3600+24*60+22+.8),'01:24:22:40');
 assert.equal(tc50(59.999),'00:01:00:00');
 assert.equal(tc50(3458.72),'00:57:38:36');
});
test('real scores precede unscored topics, grade only breaks ties',()=>{
 const rows=[{grade:'A'},{score:0},{score:86},{grade:'S'},{score:89}];
 assert.deepEqual(rows.sort(byScore).map(x=>x.score??x.grade),[89,86,0,'S','A']);
});
