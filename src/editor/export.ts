import { mask } from './typography.js';
import {
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  PDFDocument,
  degrees,
  rgb,
  type PDFFont,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { renderFiltered } from './images.js';
import type { AddedImage, AddedText, Stroke, TextEdit } from './types';

type ExportOptions = {
  fontOptions?: { standardFontDataUrl: string; useSystemFonts: boolean };
  bytes: Uint8Array;
  maskedImageKeys: string[];
  highlights: Array<{ page: number; x: number; y: number; w: number; h: number }>;
  addedTexts: AddedText[];
  strokes: Stroke[];
  addedImages: AddedImage[];
  edits: TextEdit[];
  pdfjs: Pick<typeof import('pdfjs-dist'), 'getDocument' | 'OPS'>;
  createCanvas: () => HTMLCanvasElement;
  loadFont: (name: string) => Promise<ArrayBuffer>;
};
const hex = (s: string) => {
  const n = s.replace('#', '');
  return rgb(
    parseInt(n.slice(0, 2), 16) / 255,
    parseInt(n.slice(2, 4), 16) / 255,
    parseInt(n.slice(4, 6), 16) / 255,
  );
};

export async function exportPdf({
  bytes,
  fontOptions,
  maskedImageKeys,
  highlights,
  addedTexts,
  strokes,
  addedImages,
  edits,
  pdfjs,
  createCanvas,
  loadFont,
}: ExportOptions) {
  const d = await PDFDocument.load(bytes);
  d.registerFontkit(fontkit);
  const editFontCache = new Map<string, PDFFont>();
  async function fontForEdit(ed: TextEdit | AddedText) {
    const family = ed.fontFamily === 'serif' ? 'DejaVuSerif' : 'DejaVuSans';
    const style = ed.bold ? (ed.italic ? 'BoldItalic' : 'Bold') : ed.italic ? 'Italic' : '';
    const key = family + style;
    const fileName =
      ed.fontFamily === 'serif'
        ? (
            {
              '': 'DejaVuSerif.ttf',
              Bold: 'DejaVuSerif-Bold.ttf',
              Italic: 'DejaVuSerif-Italic.ttf',
              BoldItalic: 'DejaVuSerif-BoldItalic.ttf',
            } as Record<string, string>
          )[style]
        : (
            {
              '': 'DejaVuSans.ttf',
              Bold: 'DejaVuSans-Bold.ttf',
              Italic: 'DejaVuSans-Oblique.ttf',
              BoldItalic: 'DejaVuSans-BoldOblique.ttf',
            } as Record<string, string>
          )[style];
    if (!editFontCache.has(key)) {
      const data = await loadFont(fileName);
      editFontCache.set(key, await d.embedFont(data, { subset: true }));
    }
    return editFontCache.get(key)!;
  }

  // Draw the filtered page first so the opaque raster cannot hide new annotations.
  if (maskedImageKeys.length) {
    const sourceDoc = await pdfjs.getDocument({ ...fontOptions, data: bytes.slice() }).promise;
    try {
      for (const pg of new Set(maskedImageKeys.map((key) => Number(key.split(':')[0])))) {
        const page = await sourceDoc.getPage(pg);
        const viewport = page.getViewport({ scale: 3, rotation: 0 });
        const raster = createCanvas();
        raster.width = Math.ceil(viewport.width);
        raster.height = Math.ceil(viewport.height);
        try {
          await renderFiltered(page, raster, viewport, maskedImageKeys, pdfjs.OPS);
          const background = await d.embedPng(raster.toDataURL('image/png'));
          const [x, y, right, top] = page.view;
          d.getPage(pg - 1).drawImage(background, { x, y, width: right - x, height: top - y });
        } finally {
          raster.width = raster.height = 1;
        }
      }
    } finally {
      await sourceDoc.destroy();
    }
  }
  for (const h of highlights) {
    const p = d.getPage(h.page - 1);
    p.drawRectangle({
      x: h.x,
      y: h.y,
      width: h.w,
      height: h.h,
      color: rgb(1, 0.86, 0.18),
      opacity: 0.32,
      borderWidth: 0,
    });
  }
  async function write(row: TextEdit | AddedText) {
    const p = d.getPage(row.page - 1);
    const font = await fontForEdit(row);
    const size = 'size' in row ? row.size : row.fontSize;
    for (const [index, line] of row.text.split('\n').entries()) {
      if (!line) continue;
      const width = font.widthOfTextAtSize(line, size);
      const ratio = 'w' in row && width > row.w ? row.w / width : 1;
      p.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(ratio, 0, 0, 1, row.x, row.y - index * size * 1.2),
      );
      p.drawText(line, { x: 0, y: 0, font, size, color: hex(row.color) });
      if (row.underline)
        p.drawRectangle({
          x: 0,
          y: -size * 0.1 - Math.max(0.5, size * 0.055),
          width,
          height: Math.max(0.5, size * 0.055),
          color: hex(row.color),
        });
      p.pushOperators(popGraphicsState());
    }
  }
  for (const t of addedTexts) await write(t);
  for (const s of strokes) {
    if (s.points.length < 2) continue;
    const p = d.getPage(s.page - 1);
    for (let i = 1; i < s.points.length; i++)
      p.drawLine({
        start: s.points[i - 1],
        end: s.points[i],
        thickness: s.width,
        color: hex(s.color),
        opacity: s.opacity ?? 1,
      });
  }
  for (const im of addedImages) {
    const p = d.getPage(im.page - 1);
    const embedded = im.kind === 'png' ? await d.embedPng(im.bytes) : await d.embedJpg(im.bytes);
    const angle = -(im.rotation || 0);
    const rad = (angle * Math.PI) / 180;
    p.drawImage(embedded, {
      x: im.x + (im.w - im.w * Math.cos(rad) + im.h * Math.sin(rad)) / 2,
      y: im.y + (im.h - im.w * Math.sin(rad) - im.h * Math.cos(rad)) / 2,
      width: im.w,
      height: im.h,
      rotate: degrees(angle),
    });
  }
  // Keep the original bounds even when the replacement font size changes.
  for (const ed of edits) {
    const p = d.getPage(ed.page - 1);
    const { x: maskX, y: maskY, width: maskW, height: maskH } = mask(ed);
    p.drawRectangle({
      x: maskX,
      y: maskY,
      width: maskW,
      height: maskH,
      color: hex(ed.backgroundColor || '#ffffff'),
      borderWidth: 0,
    });
    for (const y of ed.horizontalRules || [])
      p.drawLine({
        start: { x: maskX, y },
        end: { x: maskX + maskW, y },
        thickness: 0.65,
        color: rgb(0.12, 0.12, 0.12),
      });
    for (const x of ed.verticalRules || [])
      p.drawLine({
        start: { x, y: maskY },
        end: { x, y: maskY + maskH },
        thickness: 0.65,
        color: rgb(0.12, 0.12, 0.12),
      });
    if (ed.text.trim()) await write(ed);
  }
  return d.save();
}
