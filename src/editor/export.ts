import { PDFDocument, degrees, rgb, type PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { renderFiltered } from './images.js';
import type { AddedImage, AddedText, Stroke, TextEdit } from './types';

type ExportOptions = {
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
  const fontData = await loadFont('DejaVuSans.ttf');
  const font = await d.embedFont(fontData, { subset: true });
  const editFontCache = new Map<string, PDFFont>();
  async function fontForEdit(ed: TextEdit) {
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
    const sourceDoc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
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
  for (const t of addedTexts) {
    const p = d.getPage(t.page - 1);
    p.drawText(t.text, { x: t.x, y: t.y, size: t.size, font, color: hex(t.color) });
  }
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
    p.drawImage(embedded, {
      x: im.x,
      y: im.y,
      width: im.w,
      height: im.h,
      rotate: degrees(im.rotation || 0),
    });
  }
  // Text replacement: expand the white mask beyond the original glyph bounds to prevent letter fragments from showing through.
  // This is a visual replacement layer; it does not rewrite the PDF's original text object.
  for (const ed of edits) {
    const p = d.getPage(ed.page - 1);
    const pad = Math.max(1.2, ed.fontSize * 0.1);
    const maskX = ed.x - pad,
      maskY = ed.y - ed.fontSize * 0.38,
      maskW = ed.w + pad * 2,
      maskH = ed.fontSize * 1.4;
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
    if (ed.text.trim()) {
      const editFont = await fontForEdit(ed);
      const measured = editFont.widthOfTextAtSize(ed.text, ed.fontSize);
      const fittedSize = measured > ed.w ? ed.fontSize * (ed.w / measured) : ed.fontSize;
      p.drawText(ed.text, {
        x: ed.x,
        y: ed.y,
        size: fittedSize,
        font: editFont,
        color: hex(ed.color || '#141414'),
      });
    }
  }
  return d.save();
}
