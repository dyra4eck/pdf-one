import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const read = (path) => readFileSync(path, 'utf8');
const manifest = JSON.parse(read('dist/manifest.json'));
const { version } = JSON.parse(read('package.json'));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, version);
assert.equal(manifest.action.default_popup, 'popup.html');

for (const name of ['popup.html', 'editor.html']) {
  const html = read(join('dist', name));
  const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(
    assets.some((file) => file.endsWith('.js')),
    name,
  );
  for (const asset of assets) {
    assert.match(asset, /^\.\/assets\/[\w.-]+$/);
    assert.ok(readFileSync(join('dist', asset)).length, asset);
  }
}
assert.ok(
  readdirSync('dist/assets').some((file) => /^pdf\.worker.*\.mjs$/.test(file)),
  'PDF worker',
);
for (const font of ['DejaVuSans', 'DejaVuSerif']) {
  const italic = font === 'DejaVuSans' ? 'Oblique' : 'Italic';
  for (const suffix of ['', '-Bold', '-' + italic, '-Bold' + italic]) {
    const file = 'fonts/' + font + suffix + '.ttf';
    assert.ok(readFileSync(join('public', file)).equals(readFileSync(join('dist', file))), file);
  }
}
assert.ok(read('dist/fonts/DEJAVU-FONT-LICENSE.txt').trim());
for (const name of readdirSync('node_modules/pdfjs-dist/standard_fonts')) {
  const relative = join('standard_fonts', name);
  assert.ok(
    readFileSync(join('node_modules/pdfjs-dist', relative)).equals(
      readFileSync(join('dist', relative)),
    ),
    relative,
  );
}
console.log('PDF.ONE ' + version + ' dist OK');
