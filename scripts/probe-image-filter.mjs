// Diagnostic only. Run on Linux with the optional PDF.js canvas dependency.
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

const pdf = await PDFDocument.create();
const image = createCanvas(8, 8);
const brush = image.getContext('2d');
brush.fillStyle = 'red';
brush.fillRect(0, 0, 8, 8);
pdf.addPage([40, 40]).drawImage(await pdf.embedPng(image.toBuffer('image/png')), {
  x: 0, y: 0, width: 40, height: 40,
});
const doc = await getDocument({ data: await pdf.save() }).promise;
try {
  const page = await doc.getPage(1);
  const index = (await page.getOperatorList()).fnArray.indexOf(OPS.paintImageXObject);
  assert.ok(index >= 0, 'Image operator missing from test fixture');
  let calls = 0;
  const canvasContext = createCanvas(40, 40).getContext('2d');
  await page.render({
    canvasContext,
    viewport: page.getViewport({ scale: 1 }),
    operationsFilter: i => {
      calls++;
      return i !== index;
    },
  }).promise;
  const rgba = [...canvasContext.getImageData(20, 20, 1, 1).data];
  console.log({ index, calls, rgba });
  // Only the known PDF.js failure gets a distinct status for CI.
  if (calls === 0 && rgba.join(',') === '255,0,0,255') {
    console.error('PDF.js ignored operationsFilter and retained the red image');
    process.exitCode = 2;
  } else {
    assert.ok(calls > 0, 'Expected PDF.js to call operationsFilter');
    assert.deepEqual(rgba, [255, 255, 255, 255], 'Expected white background after image removal');
  }
} finally {
  await doc.destroy();
}
