import type { PDFPageProxy, OPS } from 'pdfjs-dist';
import type { DetectedImage } from './types';

function multiplyMatrix(m: number[], n: number[]) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export async function findPageImages(page: PDFPageProxy, OPS: typeof import('pdfjs-dist').OPS) {
  const n = page.pageNumber;
  const ops = await page.getOperatorList();

  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const found: DetectedImage[] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] === OPS.paintFormXObjectBegin || ops.fnArray[i] === OPS.beginGroup) {
      stack.push(ctm.slice());
      const args = ops.argsArray[i]?.[0];
      const matrix = ops.fnArray[i] === OPS.beginGroup ? args?.matrix : args;
      if (matrix?.length === 6) ctm = multiplyMatrix(ctm, matrix);
      continue;
    }
    const fn = ops.fnArray[i],
      a = ops.argsArray[i] || [];
    if (fn === OPS.save) {
      stack.push(ctm.slice());
      continue;
    }
    if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd || fn === OPS.endGroup) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      continue;
    }
    if (fn === OPS.transform && a.length >= 6) {
      ctm = multiplyMatrix(ctm, a);
      continue;
    }
    if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintInlineImageXObject
    ) {
      const [aa, bb, cc, dd, ee, ff] = ctm;
      const xs = [ee, ee + aa, ee + cc, ee + aa + cc],
        ys = [ff, ff + bb, ff + dd, ff + bb + dd];
      const x = Math.min(...xs),
        y = Math.min(...ys),
        w = Math.max(...xs) - x,
        h = Math.max(...ys) - y;
      if (w > 0 && h > 0)
        found.push({ page: n, index: found.length, operatorIndex: i, x, y, w, h });
    }
  }

  return found;
}

export function imageKey(image: DetectedImage) {
  return `${image.page}:${image.index}`;
}

// Use the operator list of the document being rendered, never a stale UI cache.
export async function renderFiltered(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  viewport: ReturnType<PDFPageProxy['getViewport']>,
  keys: string[],
  ops: typeof OPS,
) {
  const images = await findPageImages(page, ops);
  const selected = new Set(keys.filter((key) => key.startsWith(page.pageNumber + ':')));
  const removed = new Set(
    images.filter((im) => selected.has(imageKey(im))).map((im) => im.operatorIndex),
  );
  if (removed.size !== selected.size)
    throw new Error('Не удалось сопоставить изображение на странице ' + page.pageNumber);
  const skipped = new Set<number>();
  await page.render({
    canvas,
    viewport,
    operationsFilter: removed.size
      ? (index) => {
          if (!removed.has(index)) return true;
          skipped.add(index);
          return false;
        }
      : undefined,
  }).promise;
  if (skipped.size !== removed.size) throw new Error('PDF.js не применил фильтр изображений');
  return images.filter((im) => !selected.has(imageKey(im)));
}
