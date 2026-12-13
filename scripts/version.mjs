import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const { version } = read('package.json');
const lock = read('package-lock.json');
const path = 'public/manifest.json';
const manifest = read(path);
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
assert.ok(version.split('.').every(n => Number(n) <= 65535) && version !== '0.0.0');
assert.equal(lock.version, version, 'package-lock.json version mismatch');
assert.equal(lock.packages[''].version, version, 'lock root version mismatch');

if (process.argv[2] === '--sync') {
  manifest.version = version;
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
}
assert.equal(manifest.version, version, 'Run npm run sync:version');
if (process.argv[2] === '--release') {
  assert.equal(process.argv[3], 'v' + version, 'Release tag mismatch');
  const sections = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m).slice(1);
  const notes = sections.filter(section => section.startsWith(version + '\n'));
  assert.equal(notes.length, 1, 'Expected one changelog section for ' + version);
  const body = notes[0].slice(version.length).trim();
  assert.ok(body, 'Empty release notes');
  console.log(body);
}
