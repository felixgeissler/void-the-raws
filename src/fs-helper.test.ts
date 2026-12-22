import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getRawsWithoutEdits } from './fs-helper';

test('keeps RAWs with an export, regardless of case', () => {
  const raws = ['A.arw', 'B.ARW', 'c.ARW', 'my pic.ARW', 'ARW1.ARW'];
  const edits = ['A.jpg', 'B.JPG', 'C.jpg', 'my pic.jpg', 'ARW1.jpg'];
  assert.deepEqual(getRawsWithoutEdits(raws, edits), []);
});

test('returns only RAWs without an export', () => {
  assert.deepEqual(
    getRawsWithoutEdits(['A1.ARW', 'A10.ARW', 'my pic.ARW'], ['A1.jpg']),
    ['A10.ARW', 'my pic.ARW']
  );
});

test('ignores the date prefix of exports only when asked to', () => {
  const raws = ['A.ARW', 'B.ARW'];
  const edits = ['20210814-A.JPG'];
  assert.deepEqual(getRawsWithoutEdits(raws, edits, true), ['B.ARW']);
  assert.deepEqual(getRawsWithoutEdits(raws, edits), raws);
});
