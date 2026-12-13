import type { TextItem, TextEdit, AddedText } from './types';
import type { PDFPageProxy } from 'pdfjs-dist';

export const defaultStyle = {
  fontFamily: 'sans-serif' as TextEdit['fontFamily'],
  bold: false,
  italic: false,
  underline: false,
};
export type Style = typeof defaultStyle;
export function fontCss(style: Partial<Style>, size: number) {
  return `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${size}px "${style.fontFamily === 'serif' ? 'PDF Serif' : 'PDF Sans'}"`;
}

export function mask(ed: TextEdit) {
  const h = ed.h,
    pad = Math.min(0.35, ed.w * 0.03);
  return { x: ed.x - pad, y: ed.y - h * 0.24, width: ed.w + 2 * pad, height: h * 1.12 };
}

type Glyph = { unicode: string; originalCharCode: number };

// Some subset fonts map both Cyrillic cases to the same lowercase Unicode.
// Recover case only when the font exhibits two matching 32-letter CID ranges.
export function recoverCase(items: TextItem[], glyphs: Glyph[]) {
  const letters = items
    .map((t) => t.str)
    .join('')
    .replace(/[^А-Яа-я]/g, '');
  if (!letters || letters !== glyphs.map((g) => g.unicode).join('')) return;
  const bases = new Map<number, Set<string>>();
  for (const { unicode, originalCharCode } of glyphs) {
    if (!/^[А-Я]$/.test(unicode)) continue;
    const base = originalCharCode - unicode.charCodeAt(0);
    if (!bases.has(base)) bases.set(base, new Set());
    bases.get(base)!.add(unicode);
  }
  if (bases.size !== 1) return;
  const [base, anchors] = [...bases][0];
  if (anchors.size < 3) return;
  const upper = new Set<string>(),
    lower = new Set<string>();
  for (const g of glyphs) {
    const code = g.originalCharCode - base;
    if (
      code < 1040 ||
      code > 1103 ||
      String.fromCharCode(code).toLowerCase() !== g.unicode.toLowerCase()
    )
      return;
    (code < 1072 ? upper : lower).add(g.unicode);
  }
  if ([...upper].filter((c) => lower.has(c)).length < 3) return;
  let index = 0;
  for (const item of items)
    item.str = item.str.replace(/[А-Яа-я]/g, () =>
      String.fromCharCode(glyphs[index++].originalCharCode - base),
    );
}

export async function pageText(page: PDFPageProxy, ops: typeof import('pdfjs-dist').OPS) {
  const content = await page.getTextContent();
  const result: TextItem[] = [];
  for (const raw of content.items) {
    if (!('str' in raw) || !raw.str.trim() || !raw.width) continue;
    const font = page.commonObjs.has(raw.fontName) ? page.commonObjs.get(raw.fontName) : null;
    const style = content.styles[raw.fontName];
    const name = [font?.name, font?.fallbackName, style?.fontFamily].join(' ');
    const height = Math.hypot(raw.transform[2], raw.transform[3]) || raw.height;
    const item: TextItem = {
      ...raw,
      height,
      fontFamily:
        /times|cambria|georgia|roman|garamond|dejavuserif/i.test(name) ||
        (!/sans|arial|helvetica/i.test(name) && /serif/i.test(name))
          ? 'serif'
          : 'sans-serif',
      bold: !!(
        font?.bold ||
        font?.black ||
        Number(font?.cssFontInfo?.fontWeight) >= 600 ||
        /bold|black|heavy|demi/i.test(name)
      ),
      italic: !!font?.italic || /italic|oblique/i.test(name),
    };
    // Some producers split a single word into multiple PDF text runs.
    const prev = result.at(-1);
    if (
      prev &&
      !item.transform[1] &&
      !prev.transform[1] &&
      prev.fontName === item.fontName &&
      Math.abs(prev.height - height) < 0.1 &&
      Math.abs(prev.transform[5] - item.transform[5]) < 0.2
    ) {
      const gap = item.transform[4] - prev.transform[4] - prev.width;
      if (gap >= -0.08 * height && gap < 0.12 * height) {
        prev.str += item.str;
        prev.width += gap + item.width;
        continue;
      }
    }
    result.push(item);
  }
  if (result.some((t) => /[а-я][А-Я][а-я]/.test(t.str))) {
    const list = await page.getOperatorList();
    const streams = new Map<string, Glyph[]>();
    let fontName = '';
    for (let i = 0; i < list.fnArray.length; i++) {
      const fn = list.fnArray[i];
      if (fn === ops.setFont) fontName = list.argsArray[i][0];
      if (fn !== ops.showText) continue;
      if (!streams.has(fontName)) streams.set(fontName, []);
      for (const g of list.argsArray[i][0])
        if (typeof g === 'object' && g && /^[А-Яа-я]$/.test(g.unicode))
          streams.get(fontName)!.push(g);
    }
    for (const [name, glyphs] of streams)
      recoverCase(
        result.filter((t) => t.fontName === name),
        glyphs,
      );
  }
  return result;
}

export function paintText(ctx: CanvasRenderingContext2D, row: TextEdit | AddedText) {
  const edit = 'fontSize' in row;
  const size = edit ? row.fontSize : row.size;
  ctx.save();
  ctx.translate(row.x, row.y);
  ctx.scale(1, -1);
  ctx.font = fontCss(row, size);
  ctx.fillStyle = row.color;
  const lines = row.text.split('\n');
  lines.forEach((line, i) => {
    const y = i * size * 1.2;
    const width = ctx.measureText(line).width;
    const ratio = edit && width > row.w ? row.w / width : 1;
    ctx.save();
    ctx.translate(0, y);
    ctx.scale(ratio, 1);
    ctx.fillText(line, 0, 0);
    if (row.underline) ctx.fillRect(0, size * 0.1, width, Math.max(0.5, size * 0.055));
    ctx.restore();
  });
  ctx.restore();
}
