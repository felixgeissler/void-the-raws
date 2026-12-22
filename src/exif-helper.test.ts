import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExifDateTime } from 'exiftool-vendored';
import { isUnreadable } from './exif-helper';

const shotAt = ExifDateTime.fromEXIF('2026:06:01 01:30:00');
assert(shotAt);

test('an unrated photo with a capture date is readable', () => {
  assert.equal(isUnreadable({ DateTimeOriginal: shotAt, errors: [] }), false);
});

test('a photo without a capture date or with errors is unreadable', () => {
  assert.equal(isUnreadable({ errors: [] }), true);
  assert.equal(isUnreadable({ DateTimeOriginal: '0000:00:00 00:00:00' }), true);
  assert.equal(
    isUnreadable({ DateTimeOriginal: shotAt, errors: ['File format error'] }),
    true
  );
});
