import {test} from 'node:test';
import assert from 'node:assert/strict';
import {byScore,tc50} from './pick-utils.mjs';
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
