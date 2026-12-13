import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, degrees } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf } from '../artifacts/tests/export.js';
import { renderFiltered, imageKey } from '../artifacts/tests/images.js';

function png(color) {
  const canvas = createCanvas(12, 12);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 12, 12);
  return canvas.toBuffer('image/png');
}

async function fixture() {
  const doc = await PDFDocument.create();
  const red = await doc.embedPng(png('red'));
  const blue = await doc.embedPng(png('blue'));
  const first = doc.addPage([160, 100]);
  first.drawImage(blue, { x: 5, y: 5, width: 60, height: 60 });
  first.drawImage(red, { x: 15, y: 15, width: 40, height: 40 });
  const second = doc.addPage([100, 80]);
  second.setRotation(degrees(90));
  second.drawImage(red, { x: 0, y: 0, width: 100, height: 80 });
  return doc.save();
}

async function inspect(bytes, check) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  try {
    assert.equal(doc.numPages, 2);
    await check(doc);
  } finally {
    await doc.destroy();
  }
}

async function render(page, keys) {
  const viewport = page.getViewport({ scale: 1 });
  const canvas = createCanvas(viewport.width, viewport.height);
  const ctx = canvas.getContext('2d');
  let images;
  if (keys) images = await renderFiltered(page, canvas, viewport, keys, pdfjs.OPS);
  else await page.render({ canvas, viewport }).promise;
  return { images, pixel: (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3) };
}

async function save(changes) {
  return exportPdf({
    bytes: await fixture(),
    maskedImageKeys: [],
    pdfjs,
    createCanvas: () => createCanvas(1, 1),
    loadFont: (name) => readFile('public/fonts/' + name),
    highlights: [],
    strokes: [],
    addedTexts: [],
    addedImages: [],
    edits: [],
    ...changes,
  });
}

test('preview removes only the selected object and undo restores it', async () => {
  await inspect(await fixture(), async (doc) => {
    const page = await doc.getPage(1);
    const before = await render(page, []);
    assert.deepEqual(before.pixel(30, 70), [255, 0, 0]);
    assert.deepEqual(before.images.map(imageKey), ['1:0', '1:1']);
    const after = await render(page, [imageKey(before.images[1])]);
    assert.deepEqual(after.images.map(imageKey), ['1:0']);
    assert.deepEqual(after.pixel(30, 70), [0, 0, 255]);
    assert.deepEqual((await render(page, [])).pixel(30, 70), [255, 0, 0]);
  });
});

test('reopened PDF preserves the background, highlight, stroke, Cyrillic and untouched page', async () => {
  const bytes = await save({
    maskedImageKeys: ['1:1'],
    highlights: [{ page: 1, x: 80, y: 10, w: 40, h: 15 }],
    strokes: [
      {
        page: 1,
        points: [
          { x: 10, y: 45 },
          { x: 55, y: 45 },
        ],
        width: 5,
        color: '#00ff00',
      },
    ],
    addedTexts: [{ page: 1, x: 10, y: 75, size: 16, color: '#000000', text: 'Привет' }],
  });
  await inspect(bytes, async (doc) => {
    const page = await doc.getPage(1);
    const { pixel } = await render(page);
    assert.deepEqual(pixel(30, 70), [0, 0, 255]);
    assert.deepEqual(pixel(30, 55), [0, 255, 0]);
    const [r, g, b] = pixel(90, 80);
    assert.ok(r > g && g > b && b < 210, 'yellow highlight is visible');
    assert.ok((await page.getTextContent()).items.some((item) => item.str === 'Привет'));
    assert.ok(
      Array.from({ length: 60 }, (_, x) => pixel(10 + x, 18)[0]).some((v) => v < 80),
      'text is visible',
    );
    const second = await doc.getPage(2);
    assert.equal(second.rotate, 90);
    assert.deepEqual((await render(second)).pixel(40, 50), [255, 0, 0]);
  });
});

test('removing images from multiple pages also works on a rotated page', async () => {
  await inspect(await save({ maskedImageKeys: ['1:0', '1:1', '2:0'] }), async (doc) => {
    assert.deepEqual((await render(await doc.getPage(1))).pixel(30, 70), [255, 255, 255]);
    const second = await doc.getPage(2);
    assert.equal(second.rotate, 90);
    assert.deepEqual((await render(second)).pixel(40, 50), [255, 255, 255]);
  });
});

test('unmatched selection aborts export instead of silently retaining an image', async () => {
  await assert.rejects(save({ maskedImageKeys: ['1:1', '1:9'] }), /сопоставить изображение/);
});

test('replacement image is drawn above the filtered background', async () => {
  const bytes = await save({
    maskedImageKeys: ['1:1'],
    addedImages: [
      { page: 1, x: 15, y: 15, w: 20, h: 20, kind: 'png', bytes: png('lime'), url: '' },
    ],
  });
  await inspect(bytes, async (doc) => {
    const { pixel } = await render(await doc.getPage(1));
    assert.deepEqual(pixel(25, 75), [0, 255, 0]);
    assert.deepEqual(pixel(45, 55), [0, 0, 255]);
  });
});

test('image inside a scaled Form XObject has page coordinates and can be filtered', async () => {
  const parent = await PDFDocument.create();
  const [form] = await parent.embedPdf(await fixture(), [0]);
  parent.addPage([320, 240]).drawPage(form, { x: 40, y: 20, xScale: 1.5, yScale: 1.5 });
  const doc = await pdfjs.getDocument({ data: await parent.save() }).promise;
  try {
    const page = await doc.getPage(1);
    const before = await render(page, []);
    const image = before.images[1];
    assert.deepEqual([image.x, image.y, image.w, image.h], [62.5, 42.5, 60, 60]);
    assert.deepEqual(before.pixel(90, 170), [255, 0, 0]);
    assert.deepEqual((await render(page, [imageKey(image)])).pixel(90, 170), [0, 0, 255]);
  } finally {
    await doc.destroy();
  }
});

test('clockwise rotation of an asymmetric PNG preserves its centre in the saved PDF', async () => {
  const canvas = createCanvas(40, 20);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'red';
  ctx.fillRect(0, 0, 20, 20);
  ctx.fillStyle = 'blue';
  ctx.fillRect(20, 0, 20, 20);
  const bytes = await save({
    addedImages: [
      {
        page: 1,
        x: 80,
        y: 40,
        w: 40,
        h: 20,
        kind: 'png',
        bytes: canvas.toBuffer('image/png'),
        url: '',
        rotation: 90,
      },
    ],
  });
  await inspect(bytes, async (doc) => {
    const { pixel } = await render(await doc.getPage(1));
    assert.deepEqual(pixel(100, 40), [255, 0, 0]);
    assert.deepEqual(pixel(100, 60), [0, 0, 255]);
    assert.deepEqual(pixel(85, 50), [255, 255, 255]);
  });
});
