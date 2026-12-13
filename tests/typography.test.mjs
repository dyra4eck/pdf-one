import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverCase } from '../artifacts/tests/typography.js';

const sample = 'АБВгде где';
function glyphs(text) {
  return [...text.replaceAll(' ', '')].map((letter, i) => ({
    unicode: sample.replaceAll(' ', '')[i],
    originalCharCode: letter.charCodeAt(0) - 900,
  }));
}

test('disambiguate duplicated Cyrillic mappings using matching glyph ranges', () => {
  const rows = [{ str: 'АБВгде' }, { str: 'где' }];
  recoverCase(rows, glyphs('АБВГДЕ где'));
  assert.deepEqual(
    rows.map((t) => t.str),
    ['АБВГДЕ', 'где'],
  );
});

test('preserve case on normal text, mismatched streams and ambiguous mappings', () => {
  for (const chars of [glyphs(sample), glyphs('АБВГДЕ где').slice(1), glyphs('АБВГДЖ где')]) {
    const rows = [{ str: sample }];
    recoverCase(rows, chars);
    assert.equal(rows[0].str, sample);
  }
});
