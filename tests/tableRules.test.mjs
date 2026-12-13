import test from 'node:test';
import assert from 'node:assert/strict';
import { detectRules } from '../artifacts/tests/tableRules.js';

function scan(black) {
  const pixels = new Uint8ClampedArray(40 * 20 * 4).fill(255);
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 40; x++) {
      const offset = (y * 40 + x) * 4;
      if (black(x, y)) pixels.fill(0, offset, offset + 3);
    }
  }
  return detectRules(pixels, 40, 20, 100, 200);
}

test('central strokes must not become table borders', () => {
  assert.deepEqual(scan((x, y) => x === 20 || y === 10), { horizontal: [], vertical: [] });
});

test('group adjacent border pixels and return absolute coordinates', () => {
  assert.deepEqual(scan((x, y) => x < 3 || x === 39 || y < 2 || y === 19), {
    horizontal: [201, 219],
    vertical: [101, 139],
  });
});

test('ignore short fragments near the edges', () => {
  assert.deepEqual(scan((x, y) => y === 0 && x < 30), { horizontal: [], vertical: [] });
});
