const test = require('node:test');
const assert = require('node:assert/strict');
const {normalizeProgressItems} = require('./progress-items');

test('batch progress only exposes bounded index, filename label and registered state', () => {
  const raw = Array.from({length: 205}, (_, index) => ({index: index + 1, label: `  document-${index}.md  `,
    status: ['queued', 'running', 'completed', 'failed'][index % 4], providerResponse: 'never expose', apiKey: 'never expose'}));
  const normalized = normalizeProgressItems(raw);
  assert.equal(normalized.length, 200);
  assert.deepEqual(normalized[0], {index: 1, label: 'document-0.md', status: 'queued'});
  assert.equal(JSON.stringify(normalized).includes('never expose'), false);
  assert.equal(normalizeProgressItems([{index: 1, label: 'a'.repeat(500), status: 'running'}])[0].label.length, 200);
  assert.equal(raw[0].label, '  document-0.md  ', 'normalization cannot modify producer-owned metadata');
});

test('invalid and duplicate batch entries cannot create unsafe counts or duplicate UI keys', () => {
  assert.deepEqual(normalizeProgressItems(null), []);
  assert.deepEqual(normalizeProgressItems({}), []);
  assert.deepEqual(normalizeProgressItems([null, {}, {index: Infinity, label: 'a', status: 'running'},
    {index: -1, label: 'a', status: 'queued'}, {index: 1.5, label: 'a', status: 'completed'},
    {index: 1, label: '', status: 'failed'}, {index: 1, label: 'a', status: '__proto__'},
    {index: 1, label: 'a', status: 'running'}, {index: 1, label: 'b', status: 'failed'}]),
  [{index: 1, label: 'a', status: 'running'}]);
});
