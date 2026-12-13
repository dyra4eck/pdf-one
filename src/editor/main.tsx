import React from 'react';
import { createRoot } from 'react-dom/client';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, rgb, degrees, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import '../styles/shared.css';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
import type {
  Pt,
  Stroke,
  TextEdit,
  AddedText,
  AddedImage,
  DetectedImage,
  PdfState,
  TextItem,
  Tool,
} from './types';
import { detectRules } from './tableRules';
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
const hex = (s: string) => {
  const n = s.replace('#', '');
  return rgb(
    parseInt(n.slice(0, 2), 16) / 255,
    parseInt(n.slice(2, 4), 16) / 255,
    parseInt(n.slice(4, 6), 16) / 255,
  );
};

function Editor() {
  const [theme, setTheme] = React.useState<'dark' | 'light'>(
    () => (localStorage.getItem('pdfone-theme') as 'dark' | 'light') || 'dark',
  );
  React.useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('pdfone-theme', theme);
  }, [theme]);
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
  async function findPageImages(page: any, n: number): Promise<DetectedImage[]> {
    try {
      const ops = await page.getOperatorList();
      const OPS = (pdfjs as any).OPS;
      let ctm = [1, 0, 0, 1, 0, 0];
      const stack: number[][] = [];
      const found: DetectedImage[] = [];
      for (let i = 0; i < ops.fnArray.length; i++) {
        const fn = ops.fnArray[i],
          a = ops.argsArray[i] || [];
        if (fn === OPS.save) {
          stack.push(ctm.slice());
          continue;
        }
        if (fn === OPS.restore) {
          ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
          continue;
        }
        if (fn === OPS.transform && a.length >= 6) {
          ctm = multiplyMatrix(ctm, a);
          continue;
        }
        if (
          fn === OPS.paintImageXObject ||
          fn === OPS.paintJpegXObject ||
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
          if (w > 2 && h > 2)
            found.push({ page: n, index: found.length, operatorIndex: i, x, y, w, h });
        }
      }
      setDetectedImages((v) => [...v.filter((im) => im.page !== n), ...found]);
      return found;
    } catch (err) {
      console.warn('Не удалось определить встроенные изображения', err);
      setDetectedImages((v) => v.filter((im) => im.page !== n));
      return [];
    }
  }
  const [pdf, setPdf] = React.useState<PdfState | null>(null),
    [pageNo, setPageNo] = React.useState(1),
    [pageCount, setPageCount] = React.useState(0),
    [busy, setBusy] = React.useState(false),
    [status, setStatus] = React.useState('Откройте PDF, чтобы начать работу.'),
    [tool, setTool] = React.useState<Tool>('select');
  const [scale, setScale] = React.useState(1.25),
    [rangeStart, setRangeStart] = React.useState(1),
    [rangeEnd, setRangeEnd] = React.useState(1),
    [color, setColor] = React.useState('#202020'),
    [highlightColor, setHighlightColor] = React.useState('#ffdc28'),
    [brushWidth, setBrushWidth] = React.useState(2),
    [markerWidth, setMarkerWidth] = React.useState(12),
    [markerOpacity, setMarkerOpacity] = React.useState(0.32),
    [fontSize, setFontSize] = React.useState(14),
    [textValue, setTextValue] = React.useState(''),
    [editing, setEditing] = React.useState<TextEdit | null>(null),
    [newTextPoint, setNewTextPoint] = React.useState<Pt | null>(null);
  const [thumbUrls, setThumbUrls] = React.useState<string[]>([]),
    [dragPage, setDragPage] = React.useState<number | null>(null);
  const [detectedImages, setDetectedImages] = React.useState<DetectedImage[]>([]),
    [selectedDetectedImage, setSelectedDetectedImage] = React.useState<number | null>(null),
    [maskedImageKeys, setMaskedImageKeys] = React.useState<string[]>([]);
  const sigCanvasRef = React.useRef<HTMLCanvasElement>(null),
    sigDrawingRef = React.useRef(false),
    sigLastRef = React.useRef<{ x: number; y: number; t: number } | null>(null);
  const [strokes, setStrokes] = React.useState<Stroke[]>([]),
    [activeStroke, setActiveStroke] = React.useState<Stroke | null>(null),
    [highlights, setHighlights] = React.useState<
      Array<{ page: number; x: number; y: number; w: number; h: number }>
    >([]),
    [addedTexts, setAddedTexts] = React.useState<AddedText[]>([]),
    [addedImages, setAddedImages] = React.useState<AddedImage[]>([]),
    [selectedImage, setSelectedImage] = React.useState<number | null>(null),
    [imageDrag, setImageDrag] = React.useState<{
      index: number;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      origW: number;
      origH: number;
      mode: 'move' | 'resize';
    } | null>(null),
    [undoStack, setUndoStack] = React.useState<
      Array<{
        strokes: Stroke[];
        highlights: any[];
        texts: AddedText[];
        images: AddedImage[];
        edits: TextEdit[];
        maskedImages: string[];
      }>
    >([]);
  const thumbOverridesRef = React.useRef<Record<number, string>>({}),
    fileRef = React.useRef<HTMLInputElement>(null),
    imageRef = React.useRef<HTMLInputElement>(null),
    mergeRef = React.useRef<HTMLInputElement>(null),
    pageCanvas = React.useRef<HTMLCanvasElement>(null),
    overlayCanvas = React.useRef<HTMLCanvasElement>(null),
    pageWrap = React.useRef<HTMLDivElement>(null),
    viewportRef = React.useRef<any>(null),
    textItemsRef = React.useRef<TextItem[]>([]),
    editInputRef = React.useRef<HTMLTextAreaElement>(null),
    currentPdfRef = React.useRef<PdfState | null>(null);
  React.useEffect(() => {
    currentPdfRef.current = pdf;
  }, [pdf]);
  React.useEffect(() => {
    let cancelled = false;
    if (!pdf) {
      setThumbUrls([]);
      return;
    }
    (async () => {
      try {
        const doc = await pdfjs.getDocument({ data: pdf.bytes.slice() }).promise;
        const urls: string[] = [];
        for (let n = 1; n <= doc.numPages; n++) {
          if (cancelled) break;
          const page = await doc.getPage(n);
          const vp = page.getViewport({ scale: 0.22 });
          const c = document.createElement('canvas');
          c.width = Math.ceil(vp.width);
          c.height = Math.ceil(vp.height);
          await page.render({ canvasContext: c.getContext('2d')!, viewport: vp }).promise;
          urls.push(c.toDataURL('image/jpeg', 0.72));
        }
        if (!cancelled) setThumbUrls(urls.map((url, i) => thumbOverridesRef.current[i] || url));
        await doc.destroy();
      } catch (e) {
        console.warn('Не удалось создать миниатюры страниц', e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf]);
  function remember() {
    setUndoStack((s) => [
      ...s.slice(-29),
      {
        strokes,
        highlights,
        texts: addedTexts,
        images: addedImages,
        edits: editsToSaveRef.current.slice(),
        maskedImages: maskedImageKeys.slice(),
      },
    ]);
  }
  function toPdf(clientX: number, clientY: number): Pt {
    const r = pageCanvas.current!.getBoundingClientRect();
    const x = (clientX - r.left) * (pageCanvas.current!.width / r.width),
      y = (clientY - r.top) * (pageCanvas.current!.height / r.height);
    const [px, py] = viewportRef.current.convertToPdfPoint(x, y);
    return { x: px, y: py };
  }
  function toScreen(x: number, y: number) {
    return viewportRef.current.convertToViewportPoint(x, y);
  }
  async function renderPage(state: PdfState, n: number) {
    const task = pdfjs.getDocument({ data: state.bytes.slice() });
    const doc = await task.promise;
    try {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale, rotation: page.rotate });
      viewportRef.current = vp;
      const c = pageCanvas.current;
      if (!c) return;
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      c.style.width = `${vp.width}px`;
      c.style.height = `${vp.height}px`;
      const images = await findPageImages(page, n);
      const removed = new Set(
        images
          .filter((im) => maskedImageKeys.includes(`${n}:${im.index}`))
          .map((im) => im.operatorIndex),
      );
      await page.render({
        canvasContext: c.getContext('2d')!,
        viewport: vp,
        operationsFilter: (index: number) => !removed.has(index),
      } as any).promise;
      const tc = await page.getTextContent();
      const styles = (tc as any).styles || {};
      textItemsRef.current = (tc.items as any[])
        .filter((x) => typeof x.str === 'string' && x.str.trim())
        .map((x) => {
          const name = String(x.fontName || '');
          const style = styles[x.fontName] || {};
          const family = /sans/i.test(String(style.fontFamily || ''))
            ? 'sans-serif'
            : /times|serif|roman|georgia|garamond/i.test(name + ' ' + (style.fontFamily || ''))
              ? 'serif'
              : 'sans-serif';
          return {
            str: x.str,
            transform: x.transform,
            width: x.width,
            height: x.height,
            fontName: name,
            fontFamily: family,
            bold: /bold|black|heavy|demi/i.test(name),
            italic: /italic|oblique/i.test(name),
          };
        });
      drawOverlay();
    } finally {
      await doc.destroy();
    }
  }
  function detectMaskRules(ed: TextEdit) {
    const base = pageCanvas.current;
    if (!base || ed.page !== pageNo || !viewportRef.current)
      return { horizontal: [] as number[], vertical: [] as number[] };
    const pad = Math.max(1.2, ed.fontSize * 0.1);
    const a = toScreen(ed.x - pad, ed.y + ed.fontSize * 1.02),
      b = toScreen(ed.x + ed.w + pad, ed.y - ed.fontSize * 0.38);
    const x0 = clamp(Math.floor(Math.min(a[0], b[0])), 0, base.width - 1),
      x1 = clamp(Math.ceil(Math.max(a[0], b[0])), 1, base.width),
      y0 = clamp(Math.floor(Math.min(a[1], b[1])), 0, base.height - 1),
      y1 = clamp(Math.ceil(Math.max(a[1], b[1])), 1, base.height);
    const w = x1 - x0,
      h = y1 - y0;
    if (w < 6 || h < 6) return { horizontal: [] as number[], vertical: [] as number[] };
    const pixels = base.getContext('2d')!.getImageData(x0, y0, w, h).data;
    return detectRules(pixels, w, h, x0, y0);
  }
  function drawOverlay() {
    const canvas = overlayCanvas.current;
    if (!canvas || !viewportRef.current) return;
    const ctx = canvas.getContext('2d')!;
    canvas.width = pageCanvas.current?.width || 0;
    canvas.height = pageCanvas.current?.height || 0;
    canvas.style.width = pageCanvas.current?.style.width || '';
    canvas.style.height = pageCanvas.current?.style.height || '';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Встроенные изображения исключаются из рендеринга PDF.js, без белой маски по bbox.
    for (const h of highlights.filter((v) => v.page === pageNo)) {
      const [x, y] = toScreen(h.x, h.y + h.h);
      const [x2, y2] = toScreen(h.x + h.w, h.y);
      ctx.fillStyle = 'rgba(255,220,40,.38)';
      ctx.fillRect(x, y, x2 - x, y2 - y);
    }
    for (const ed of editsToSaveRef.current.filter((v) => v.page === pageNo)) {
      const pad = Math.max(1.2, ed.fontSize * 0.1);
      const [mx, my] = toScreen(ed.x - pad, ed.y + ed.fontSize * 1.02);
      const [mx2, my2] = toScreen(ed.x + ed.w + pad, ed.y - ed.fontSize * 0.38);
      ctx.fillStyle = ed.backgroundColor || '#fff';
      ctx.fillRect(mx, my, mx2 - mx, my2 - my);
      const rules = detectMaskRules(ed);
      ctx.save();
      ctx.strokeStyle = '#222';
      ctx.lineWidth = Math.max(0.65, scale * 0.55);
      for (const yy of rules.horizontal) {
        ctx.beginPath();
        ctx.moveTo(mx, yy);
        ctx.lineTo(mx2, yy);
        ctx.stroke();
      }
      for (const xx of rules.vertical) {
        ctx.beginPath();
        ctx.moveTo(xx, my);
        ctx.lineTo(xx, my2);
        ctx.stroke();
      }
      ctx.restore();
      const [x, y] = toScreen(ed.x, ed.y);
      ctx.font = `${ed.italic ? 'italic ' : ''}${ed.bold ? 'bold ' : ''}${ed.fontSize * scale}px ${ed.fontFamily === 'serif' ? 'DejaVu Serif, Georgia, serif' : 'DejaVu Sans, Arial, sans-serif'}`;
      ctx.fillStyle = ed.color || '#141414';
      ctx.fillText(ed.text, x, y, Math.max(1, ed.w * scale));
    }
    const draw = (s: Stroke) => {
      if (s.page !== pageNo || s.points.length < 2) return;
      const first = toScreen(s.points[0].x, s.points[0].y);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(first[0], first[1]);
      for (const p of s.points.slice(1)) {
        const q = toScreen(p.x, p.y);
        ctx.lineTo(q[0], q[1]);
      }
      ctx.strokeStyle = s.color;
      ctx.globalAlpha = s.opacity ?? 1;
      ctx.lineWidth = s.width * scale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    };
    strokes.forEach(draw);
    if (activeStroke) draw(activeStroke);
    for (const t of addedTexts.filter((v) => v.page === pageNo)) {
      const [x, y] = toScreen(t.x, t.y);
      ctx.font = `${t.size * scale}px DejaVu Sans, Arial`;
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, x, y);
    }
    // Обновляем миниатюру текущей страницы тем же слоем предпросмотра, что виден на холсте.
    const base = pageCanvas.current;
    if (base && canvas.width && canvas.height) {
      const thumb = document.createElement('canvas');
      const ratio = Math.min(0.22 / scale, 1);
      thumb.width = Math.max(1, Math.round(base.width * ratio));
      thumb.height = Math.max(1, Math.round(base.height * ratio));
      const tc = thumb.getContext('2d');
      if (tc) {
        tc.drawImage(base, 0, 0, thumb.width, thumb.height);
        tc.drawImage(canvas, 0, 0, thumb.width, thumb.height);
        const url = thumb.toDataURL('image/jpeg', 0.78);
        thumbOverridesRef.current[pageNo - 1] = url;
        setThumbUrls((v) => {
          const next = v.slice();
          next[pageNo - 1] = url;
          return next;
        });
      }
    }
  }
  React.useEffect(() => {
    drawOverlay();
  }, [
    strokes,
    activeStroke,
    highlights,
    addedTexts,
    addedImages,
    maskedImageKeys,
    detectedImages,
    pageNo,
    scale,
  ]);
  React.useEffect(() => {
    if (pdf)
      void renderPage(pdf, pageNo).catch((e) => {
        console.error('image preview render failed', e);
        setStatus(
          'Не удалось обновить предпросмотр изображения. Попробуйте выбрать объект ещё раз.',
        );
      });
  }, [maskedImageKeys]);
  React.useEffect(() => {
    if (pdf) {
      renderPage(pdf, pageNo).catch((e) => {
        console.error(e);
        setStatus('Не удалось изменить масштаб страницы.');
      });
    }
  }, [scale]);
  async function openBytes(bytes: Uint8Array, name: string) {
    setBusy(true);
    thumbOverridesRef.current = {};
    textItemsRef.current = [];
    viewportRef.current = null;
    editsToSaveRef.current = [];
    try {
      const state = { bytes: bytes.slice(), name };
      const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
      setPdf(state);
      setPageCount(d.numPages);
      setPageNo(1);
      setRangeStart(1);
      setRangeEnd(d.numPages);
      setStrokes([]);
      setHighlights([]);
      setAddedTexts([]);
      setAddedImages([]);
      setSelectedImage(null);
      setDetectedImages([]);
      setSelectedDetectedImage(null);
      setMaskedImageKeys([]);
      setImageDrag(null);
      setUndoStack([]);
      setEditing(null);
      setNewTextPoint(null);
      setStatus(`${name} · ${d.numPages} страниц`);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      await renderPage(state, 1);
    } catch (e) {
      console.error(e);
      setStatus('Не удалось открыть PDF. Возможно, он повреждён или защищён паролем.');
    } finally {
      setBusy(false);
    }
  }
  async function loadFile(f?: File) {
    if (!f) return;
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) {
      setStatus('Выберите файл PDF.');
      return;
    }
    await openBytes(new Uint8Array(await f.arrayBuffer()), f.name);
  }
  async function loadImage(f?: File) {
    if (!f || !pdf) return;
    const kind: 'png' | 'jpg' | null =
      f.type === 'image/png' ? 'png' : f.type === 'image/jpeg' ? 'jpg' : null;
    if (!kind) {
      setStatus('Поддерживаются PNG и JPG.');
      return;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    remember();
    const fallbackPoint = viewportRef.current.convertToPdfPoint(
      pageCanvas.current!.width * 0.35,
      pageCanvas.current!.height * 0.35,
    );
    let x: number = fallbackPoint[0],
      y: number = fallbackPoint[1],
      w = 160,
      h = 100;
    if (selectedDetectedImage !== null) {
      const source = detectedImages.find(
        (im) => im.page === pageNo && im.index === selectedDetectedImage,
      );
      if (source) {
        x = source.x;
        y = source.y;
        w = source.w;
        h = source.h;
        const keys = imageKeysForTarget(source);
        setMaskedImageKeys((v) => Array.from(new Set([...v, ...keys])));
      }
    }
    const im = {
      page: pageNo,
      bytes,
      kind,
      url: URL.createObjectURL(
        new Blob([bytes], { type: kind === 'png' ? 'image/png' : 'image/jpeg' }),
      ),
      x,
      y,
      w,
      h,
    };
    setAddedImages((v) => [...v, im]);
    setSelectedDetectedImage(null);
    setSelectedImage(addedImages.length);
    setTool('select');
    setStatus('Изображение добавлено. Его можно перемещать и менять размер.');
  }
  function imageKeysForTarget(target: DetectedImage): string[] {
    const samePage = detectedImages.filter((im) => im.page === target.page);
    return samePage
      .filter((im) => {
        const ix = Math.max(
          0,
          Math.min(im.x + im.w, target.x + target.w) - Math.max(im.x, target.x),
        );
        const iy = Math.max(
          0,
          Math.min(im.y + im.h, target.y + target.h) - Math.max(im.y, target.y),
        );
        const intersection = ix * iy;
        const smaller = Math.min(im.w * im.h, target.w * target.h);
        return im.index === target.index || (smaller > 0 && intersection / smaller > 0.92);
      })
      .map((im) => `${im.page}:${im.index}`);
  }
  function deleteDetectedImage() {
    if (selectedDetectedImage === null) return;
    const target = detectedImages.find(
      (im) => im.page === pageNo && im.index === selectedDetectedImage,
    );
    if (!target) {
      setStatus(
        'Не удалось сопоставить изображение с объектом PDF. Обновите страницу документа и попробуйте снова.',
      );
      return;
    }
    const keys = imageKeysForTarget(target);
    if (!keys.length) {
      setStatus('Не удалось определить операции изображения.');
      return;
    }
    remember();
    setMaskedImageKeys((v) => Array.from(new Set([...v, ...keys])));
    setSelectedDetectedImage(null);
    setStatus(
      'Изображение и связанные с ним слои прозрачности удаляются из предпросмотра. Остальное содержимое страницы сохраняется.',
    );
  }
  function replaceDetectedImage() {
    if (selectedDetectedImage === null) return;
    imageRef.current?.click();
  }
  function startSignature(e: React.PointerEvent<HTMLCanvasElement>) {
    const c = sigCanvasRef.current;
    if (!c) return;
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    sigDrawingRef.current = true;
    const r = c.getBoundingClientRect(),
      x = ((e.clientX - r.left) * c.width) / r.width,
      y = ((e.clientY - r.top) * c.height) / r.height;
    sigLastRef.current = { x, y, t: performance.now() };
    const ctx = c.getContext('2d')!;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.fillStyle = '#1749a8';
    ctx.arc(x, y, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }
  function moveSignature(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!sigDrawingRef.current) return;
    const c = sigCanvasRef.current;
    if (!c) return;
    const r = c.getBoundingClientRect(),
      x = ((e.clientX - r.left) * c.width) / r.width,
      y = ((e.clientY - r.top) * c.height) / r.height,
      now = performance.now(),
      last = sigLastRef.current;
    if (!last) return;
    const dist = Math.hypot(x - last.x, y - last.y),
      dt = Math.max(1, now - last.t),
      speed = dist / dt;
    const width = clamp(3.3 - speed * 0.75, 1.05, 3.3);
    const ctx = c.getContext('2d')!;
    ctx.strokeStyle = '#1749a8';
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.quadraticCurveTo(last.x, last.y, (last.x + x) / 2, (last.y + y) / 2);
    ctx.stroke();
    sigLastRef.current = { x, y, t: now };
  }
  function endSignature() {
    sigDrawingRef.current = false;
    sigLastRef.current = null;
  }
  function clearSignature() {
    const c = sigCanvasRef.current;
    if (c) c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
  }
  function addSignature() {
    const c = sigCanvasRef.current;
    if (!c || !pdf) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const pixels = ctx.getImageData(0, 0, c.width, c.height),
      data = pixels.data;
    let minX = c.width,
      minY = c.height,
      maxX = -1,
      maxY = -1;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        if (data[(y * c.width + x) * 4 + 3] > 8) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
    if (maxX < minX || maxY < minY) {
      setStatus('Сначала нарисуйте подпись.');
      return;
    }
    const pad = 8;
    minX = Math.max(0, minX - pad);
    minY = Math.max(0, minY - pad);
    maxX = Math.min(c.width - 1, maxX + pad);
    maxY = Math.min(c.height - 1, maxY + pad);
    const crop = document.createElement('canvas');
    crop.width = maxX - minX + 1;
    crop.height = maxY - minY + 1;
    crop
      .getContext('2d')!
      .drawImage(c, minX, minY, crop.width, crop.height, 0, 0, crop.width, crop.height);
    const base64 = crop.toDataURL('image/png').split(',')[1];
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    remember();
    const pt = viewportRef.current.convertToPdfPoint(
      pageCanvas.current!.width * 0.35,
      pageCanvas.current!.height * 0.5,
    );
    const w = 180,
      h = w * (crop.height / crop.width);
    const im = {
      page: pageNo,
      bytes,
      kind: 'png' as const,
      url: URL.createObjectURL(new Blob([bytes], { type: 'image/png' })),
      x: pt[0],
      y: pt[1],
      w,
      h,
    };
    setAddedImages((v) => [...v, im]);
    setSelectedImage(addedImages.length);
    setTool('select');
    clearSignature();
    setStatus(
      'Подпись добавлена с прозрачным фоном и без пустых полей. Выделите её, чтобы переместить или изменить размер.',
    );
  }

  async function goPage(n: number) {
    if (!pdf || n < 1 || n > pageCount) return;
    setBusy(true);
    setSelectedDetectedImage(null);
    setPageNo(n);
    try {
      await renderPage(pdf, n);
    } finally {
      setBusy(false);
    }
  }
  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!pdf) return;
    if (tool === 'draw' || tool === 'highlight') {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const p = toPdf(e.clientX, e.clientY);
      setActiveStroke({
        page: pageNo,
        points: [p],
        color: tool === 'draw' ? color : highlightColor,
        width: tool === 'draw' ? brushWidth : markerWidth,
        opacity: tool === 'draw' ? 1 : markerOpacity,
      });
    }
  }
  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!activeStroke || !pageCanvas.current) return;
    const p = toPdf(e.clientX, e.clientY);
    setActiveStroke((s) => (s ? { ...s, points: [...s.points, p] } : null));
  }
  function onPointerUp() {
    if (!activeStroke) return;
    if (activeStroke.points.length > 1) {
      remember();
      setStrokes((v) => [...v, activeStroke]);
    }
    setActiveStroke(null);
  }
  function startImageDrag(
    e: React.PointerEvent<HTMLElement>,
    index: number,
    mode: 'move' | 'resize',
  ) {
    e.preventDefault();
    e.stopPropagation();
    const im = addedImages[index];
    if (!im) return;
    setSelectedImage(index);
    setImageDrag({
      index,
      startX: e.clientX,
      startY: e.clientY,
      origX: im.x,
      origY: im.y,
      origW: im.w,
      origH: im.h,
      mode,
    });
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  }
  function moveImageDrag(e: React.PointerEvent<HTMLDivElement>) {
    if (!imageDrag) return;
    const dx = (e.clientX - imageDrag.startX) / scale,
      dy = (e.clientY - imageDrag.startY) / scale;
    setAddedImages((v) =>
      v.map((im, i) =>
        i !== imageDrag.index
          ? im
          : imageDrag.mode === 'move'
            ? { ...im, x: imageDrag.origX + dx, y: imageDrag.origY - dy }
            : {
                ...im,
                w: Math.max(24, imageDrag.origW + dx),
                h: Math.max(24, imageDrag.origH + dy),
              },
      ),
    );
  }
  function endImageDrag() {
    setImageDrag(null);
  }
  function rotateAddedImage(index: number) {
    remember();
    setAddedImages((v) =>
      v.map((im, i) => (i === index ? { ...im, rotation: ((im.rotation || 0) + 90) % 360 } : im)),
    );
  }
  function onPageClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!pdf || tool !== 'text') return;
    const p = toPdf(e.clientX, e.clientY);
    setNewTextPoint(p);
    setStatus('Введите текст в поле слева и нажмите «Разместить текст».');
  }
  function sampleTextColor(item: TextItem): string {
    const c = pageCanvas.current;
    if (!c) return '#141414';
    try {
      const [sx, sy] = toScreen(item.transform[4], item.transform[5]);
      const x0 = clamp(Math.floor(sx), 0, c.width - 1),
        y0 = clamp(Math.floor(sy - item.height * scale * 1.4), 0, c.height - 1),
        w = clamp(Math.ceil(item.width * scale), 1, c.width - x0),
        h = clamp(Math.ceil(item.height * scale * 1.8), 1, c.height - y0);
      const data = c.getContext('2d')!.getImageData(x0, y0, w, h).data;
      const bins = new Map<string, { n: number; r: number; g: number; b: number }>();
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i],
          g = data[i + 1],
          b = data[i + 2],
          lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum < 215) {
          const key = [r >> 4, g >> 4, b >> 4].join(',');
          const v = bins.get(key) || { n: 0, r: 0, g: 0, b: 0 };
          v.n++;
          v.r += r;
          v.g += g;
          v.b += b;
          bins.set(key, v);
        }
      }
      let best: { n: number; r: number; g: number; b: number } | null = null;
      for (const v of bins.values()) if (!best || v.n > best.n) best = v;
      if (!best) return '#141414';
      return (
        '#' +
        [best.r / best.n, best.g / best.n, best.b / best.n]
          .map((v) => Math.round(v).toString(16).padStart(2, '0'))
          .join('')
      );
    } catch {
      return '#141414';
    }
  }
  function sampleBackgroundColor(item: TextItem, size: number): string {
    const c = pageCanvas.current;
    if (!c || !viewportRef.current) return '#ffffff';
    try {
      const [sx, sy] = toScreen(item.transform[4], item.transform[5]);
      const left = clamp(Math.floor(sx - 3), 0, c.width - 1),
        right = clamp(Math.ceil(sx + Math.max(item.width, size * 1.4) * scale + 3), 1, c.width);
      const top = clamp(Math.floor(sy - size * 1.15 * scale - 3), 0, c.height - 1),
        bottom = clamp(Math.ceil(sy + size * 0.35 * scale + 3), 1, c.height);
      const w = right - left,
        h = bottom - top;
      if (w < 4 || h < 4) return '#ffffff';
      const data = c.getContext('2d')!.getImageData(left, top, w, h).data;
      const samples: number[][] = [];
      const add = (x: number, y: number) => {
        const k = (y * w + x) * 4;
        samples.push([data[k], data[k + 1], data[k + 2]]);
      };
      const band = Math.max(1, Math.min(3, Math.floor(Math.min(w, h) * 0.08)));
      for (let y = 0; y < band; y++)
        for (let x = 0; x < w; x++) {
          add(x, y);
          add(x, h - 1 - y);
        }
      for (let x = 0; x < band; x++)
        for (let y = band; y < h - band; y++) {
          add(x, y);
          add(w - 1 - x, y);
        }
      const channel = (i: number) =>
        samples.map((v) => v[i]).sort((a, b) => a - b)[Math.floor(samples.length / 2)];
      return (
        '#' +
        [channel(0), channel(1), channel(2)]
          .map((v) => Math.round(v).toString(16).padStart(2, '0'))
          .join('')
      );
    } catch {
      return '#ffffff';
    }
  }
  function beginEdit(index: number, item: TextItem) {
    setTool('edit');
    const size = Math.max(8, Math.hypot(item.transform[2], item.transform[3]));
    const existing = editsToSaveRef.current.find((e) => e.page === pageNo && e.index === index);
    const box: TextEdit = existing || {
      page: pageNo,
      index,
      oldText: item.str,
      text: item.str,
      x: item.transform[4],
      y: item.transform[5],
      w: Math.max(item.width, size * 1.4),
      h: Math.max(item.height, size),
      fontSize: size,
      color: sampleTextColor(item),
      backgroundColor: sampleBackgroundColor(item, size),
      fontFamily: item.fontFamily,
      bold: item.bold,
      italic: item.italic,
    };
    setEditing({ ...box });
    setTimeout(() => editInputRef.current?.focus(), 0);
  }
  function commitEdit() {
    if (!editing) return;
    remember();
    const rules = detectMaskRules(editing);
    const horizontalRules = rules.horizontal.map(
      (y) => viewportRef.current.convertToPdfPoint(0, y)[1],
    );
    const verticalRules = rules.vertical.map((x) => viewportRef.current.convertToPdfPoint(x, 0)[0]);
    const committed = { ...editing, horizontalRules, verticalRules };
    editsToSaveRef.current = [
      ...editsToSaveRef.current.filter(
        (e) => !(e.page === editing.page && e.index === editing.index),
      ),
      committed,
    ];
    setEditing(null);
    drawOverlay();
    setStatus(
      'Изменение применено. Линии таблиц определяются только по краям области, чтобы штрихи букв не превращались в полосы. Проверьте результат после сохранения.',
    );
  }
  function handleEditKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      setEditing(null);
      setStatus('Редактирование текста отменено.');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      commitEdit();
    }
  }
  function addText() {
    if (!newTextPoint || !textValue.trim()) return;
    remember();
    setAddedTexts((v) => [
      ...v,
      {
        page: pageNo,
        text: textValue,
        x: newTextPoint.x,
        y: newTextPoint.y,
        size: fontSize,
        color,
      },
    ]);
    setTextValue('');
    setNewTextPoint(null);
    setStatus('Текст размещён. Он сразу виден на странице.');
  }
  function undo() {
    const prev = undoStack[undoStack.length - 1];
    if (!prev) return;
    setStrokes(prev.strokes);
    setHighlights(prev.highlights);
    setAddedTexts(prev.texts);
    setAddedImages(prev.images);
    setMaskedImageKeys(prev.maskedImages || []);
    editsToSaveRef.current = prev.edits;
    setEditing(null);
    setUndoStack((s) => s.slice(0, -1));
    setStatus('Последнее действие отменено.');
  }
  React.useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (pdf && !busy) void savePdf();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        undo();
        return;
      }
      if (e.key === 'Enter' && !typing) {
        if (editing) {
          e.preventDefault();
          commitEdit();
          return;
        }
        if (selectedImage !== null || selectedDetectedImage !== null) {
          setSelectedImage(null);
          setSelectedDetectedImage(null);
          setStatus('Выделение снято. Предпросмотр без рамок редактирования.');
          return;
        }
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !typing) {
        if (selectedImage !== null) {
          e.preventDefault();
          remember();
          setAddedImages((v) => v.filter((_, i) => i !== selectedImage));
          setSelectedImage(null);
          setStatus('Выбранное изображение удалено.');
          return;
        }
        if (selectedDetectedImage !== null) {
          e.preventDefault();
          const target = detectedImages.find(
            (im) => im.page === pageNo && im.index === selectedDetectedImage,
          );
          if (target) {
            remember();
            setMaskedImageKeys((v) => Array.from(new Set([...v, ...imageKeysForTarget(target)])));
            setSelectedDetectedImage(null);
            setStatus('Изображение и связанные слои прозрачности удалены из предпросмотра.');
          }
          return;
        }
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [
    pdf,
    busy,
    undoStack,
    selectedImage,
    selectedDetectedImage,
    editing,
    pageNo,
    strokes,
    highlights,
    addedTexts,
    addedImages,
    maskedImageKeys,
  ]);
  async function savePdf() {
    if (!pdf) return;
    setBusy(true);
    try {
      const d = await PDFDocument.load(pdf.bytes);
      d.registerFontkit(fontkit);
      const fontData = await (
        await fetch(chrome.runtime.getURL('fonts/DejaVuSans.ttf'))
      ).arrayBuffer();
      const font = await d.embedFont(fontData, { subset: true });
      const editFontCache = new Map<string, any>();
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
          const file = `fonts/${fileName}`;
          const data = await (await fetch(chrome.runtime.getURL(file))).arrayBuffer();
          editFontCache.set(key, await d.embedFont(data, { subset: true }));
        }
        return editFontCache.get(key);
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
      if (maskedImageKeys.length) {
        const sourceDoc = await pdfjs.getDocument({ data: pdf.bytes.slice() }).promise;
        try {
          const pagesToFlatten = Array.from(
            new Set(maskedImageKeys.map((k) => Number(k.split(':')[0]))),
          );
          for (const pg of pagesToFlatten) {
            const removed = new Set(
              detectedImages
                .filter((im) => im.page === pg && maskedImageKeys.includes(`${pg}:${im.index}`))
                .map((im) => im.operatorIndex),
            );
            if (!removed.size)
              throw new Error(`Не удалось сопоставить удаляемое изображение на странице ${pg}.`);
            const sourcePage = await sourceDoc.getPage(pg);
            const viewport = sourcePage.getViewport({ scale: 3, rotation: 0 });
            const raster = document.createElement('canvas');
            raster.width = Math.ceil(viewport.width);
            raster.height = Math.ceil(viewport.height);
            await sourcePage.render({
              canvasContext: raster.getContext('2d')!,
              viewport,
              operationsFilter: (index: number) => !removed.has(index),
            } as any).promise;
            const encoded = raster.toDataURL('image/png').split(',')[1];
            const rasterBytes = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
            const embedded = await d.embedPng(rasterBytes);
            const target = d.getPage(pg - 1);
            const size = target.getSize();
            target.drawRectangle({
              x: 0,
              y: 0,
              width: size.width,
              height: size.height,
              color: rgb(1, 1, 1),
              borderWidth: 0,
            });
            target.drawImage(embedded, { x: 0, y: 0, width: size.width, height: size.height });
            raster.width = 1;
            raster.height = 1;
          }
        } finally {
          await sourceDoc.destroy();
        }
      }
      for (const im of addedImages) {
        const p = d.getPage(im.page - 1);
        const embedded =
          im.kind === 'png' ? await d.embedPng(im.bytes) : await d.embedJpg(im.bytes);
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
      for (const ed of editsToSaveRef.current) {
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
      const out = await d.save();
      const blob = new Blob([out], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = pdf.name.replace(/\.pdf$/i, '') + '-edited.pdf';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setStatus(
        'Готово: PDF скачивается. Замена текста остаётся визуальной маской, а не изменением исходного текстового объекта.',
      );
    } catch (e) {
      console.error(e);
      setStatus('Не удалось сохранить изменения в этом PDF.');
    } finally {
      setBusy(false);
    }
  }
  const editsToSaveRef = React.useRef<TextEdit[]>([]);
  React.useEffect(() => {
    drawOverlay();
  }, [editing]);
  async function mergeFiles(files: File[] | FileList | null) {
    // Снимок списка делаем до очистки input; добавление страниц не сбрасывает текущие правки.
    const selectedFiles = files ? Array.from(files) : [];
    if (!selectedFiles.length) return;
    setBusy(true);
    setStatus('Добавляем файлы и подготавливаем страницы…');
    try {
      let d = pdf ? await PDFDocument.load(pdf.bytes) : await PDFDocument.create();
      let pdfAdded = 0,
        imageAdded = 0;
      for (const f of selectedFiles) {
        const name = f.name.toLowerCase();
        if (f.type === 'application/pdf' || name.endsWith('.pdf')) {
          const other = await PDFDocument.load(await f.arrayBuffer());
          const pages = await d.copyPages(other, other.getPageIndices());
          pages.forEach((page) => d.addPage(page));
          pdfAdded++;
        } else if (
          ['image/jpeg', 'image/jpg', 'image/png'].includes(f.type) ||
          /\.(jpe?g|png)$/i.test(name)
        ) {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const isPng = f.type === 'image/png' || name.endsWith('.png');
          const embedded = isPng ? await d.embedPng(bytes) : await d.embedJpg(bytes);
          const pageWidth = 595.28,
            pageHeight = 841.89,
            margin = 28;
          const factor = Math.min(
            (pageWidth - margin * 2) / embedded.width,
            (pageHeight - margin * 2) / embedded.height,
          );
          const width = embedded.width * factor,
            height = embedded.height * factor;
          const page = d.addPage([pageWidth, pageHeight]);
          page.drawImage(embedded, {
            x: (pageWidth - width) / 2,
            y: (pageHeight - height) / 2,
            width,
            height,
          });
          imageAdded++;
        } else
          throw new Error(`Формат файла «${f.name}» не поддерживается. Выберите PDF, JPG или PNG.`);
      }
      if (d.getPageCount() === 0) throw new Error('В выбранных файлах нет страниц.');
      const bytes = new Uint8Array(await d.save());
      // Проверяем собранный PDF до изменения состояния редактора, чтобы не оставлять белый экран.
      const check = await pdfjs.getDocument({ data: bytes.slice() }).promise;
      const count = check.numPages;
      await check.destroy();
      const nameBase =
        pdf?.name ||
        selectedFiles.find((f) => f.name.toLowerCase().endsWith('.pdf'))?.name ||
        'images.pdf';
      const state = { bytes, name: nameBase.replace(/\.pdf$/i, '') + '-combined.pdf' };
      const nextPage = pdf ? Math.min(pageNo, count) : 1;
      setPdf(state);
      setPageCount(count);
      setPageNo(nextPage);
      setRangeStart(1);
      setRangeEnd(count);
      // При добавлении к существующему PDF все его оверлеи остаются на своих страницах.
      if (!pdf) {
        thumbOverridesRef.current = {};
        setStrokes([]);
        setHighlights([]);
        setAddedTexts([]);
        setAddedImages([]);
        setSelectedImage(null);
        setDetectedImages([]);
        setSelectedDetectedImage(null);
        setMaskedImageKeys([]);
        setUndoStack([]);
        editsToSaveRef.current = [];
        setEditing(null);
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await renderPage(state, nextPage);
      setStatus(
        `Добавлено: PDF — ${pdfAdded}, изображения — ${imageAdded}. Всего страниц: ${count}.`,
      );
    } catch (e) {
      console.error('mergeFiles failed', e);
      setStatus(
        e instanceof Error
          ? `Не удалось добавить файлы: ${e.message}`
          : 'Не удалось добавить файлы. Проверьте формат и целостность документов.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function rotateBy(delta: number) {
    if (!pdf) return;
    if (
      strokes.length ||
      highlights.length ||
      addedTexts.length ||
      addedImages.length ||
      maskedImageKeys.length ||
      editsToSaveRef.current.length ||
      editing
    ) {
      setStatus(
        'Сначала скачайте изменения, затем поворачивайте страницу, чтобы не потерять правки.',
      );
      return;
    }
    setBusy(true);
    try {
      const d = await PDFDocument.load(pdf.bytes);
      const p = d.getPage(pageNo - 1);
      const angle = (((p.getRotation().angle + delta) % 360) + 360) % 360;
      p.setRotation(degrees(angle));
      const b = new Uint8Array(await d.save());
      const state = { bytes: b, name: pdf.name };
      setPdf(state);
      thumbOverridesRef.current = {};
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await renderPage(state, pageNo);
      setStatus(`Страница повёрнута на ${delta > 0 ? '90° по часовой' : '90° против часовой'}.`);
    } catch (e) {
      console.error('rotateBy failed', e);
      setStatus('Не удалось повернуть страницу. Исходный документ сохранён без изменений.');
    } finally {
      setBusy(false);
    }
  }
  async function rotate() {
    await rotateBy(90);
  }
  async function rotateAll() {
    if (!pdf) return;
    if (
      strokes.length ||
      highlights.length ||
      addedTexts.length ||
      addedImages.length ||
      maskedImageKeys.length ||
      editsToSaveRef.current.length
    ) {
      setStatus('Сначала скачайте текущий PDF с изменениями, затем поворачивайте все страницы.');
      return;
    }
    setBusy(true);
    try {
      const d = await PDFDocument.load(pdf.bytes);
      for (const p of d.getPages()) p.setRotation(degrees((p.getRotation().angle + 90) % 360));
      const b = new Uint8Array(await d.save());
      await openBytes(b, pdf.name);
      setStatus('Все страницы повёрнуты на 90°. Скачайте документ, чтобы сохранить результат.');
    } catch (e) {
      console.error(e);
      setStatus('Не удалось повернуть все страницы.');
    } finally {
      setBusy(false);
    }
  }
  async function exportPageRange(startValue = rangeStart, endValue = rangeEnd) {
    if (!pdf) return;
    if (
      strokes.length ||
      highlights.length ||
      addedTexts.length ||
      addedImages.length ||
      maskedImageKeys.length ||
      editsToSaveRef.current.length
    ) {
      setStatus(
        'Сначала скачайте текущий PDF с изменениями. Экспорт страниц берёт страницы из исходного документа.',
      );
      return;
    }
    const start = Math.min(startValue, endValue),
      end = Math.max(startValue, endValue);
    if (start < 1 || end > pageCount || start > end) {
      setStatus('Укажите корректный диапазон страниц.');
      return;
    }
    setBusy(true);
    try {
      const source = await PDFDocument.load(pdf.bytes);
      const out = await PDFDocument.create();
      const indices = Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i);
      const pages = await out.copyPages(source, indices);
      pages.forEach((p) => out.addPage(p));
      const bytes = await out.save();
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${pdf.name.replace(/\.pdf$/i, '')}-pages-${start}-${end}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setStatus(`Экспортированы страницы ${start}–${end}.`);
    } catch (e) {
      console.error(e);
      setStatus('Не удалось извлечь выбранные страницы.');
    } finally {
      setBusy(false);
    }
  }
  async function deletePage() {
    if (!pdf || pageCount <= 1) {
      setStatus('Нельзя удалить последнюю страницу.');
      return;
    }
    setBusy(true);
    try {
      const d = await PDFDocument.load(pdf.bytes);
      d.removePage(pageNo - 1);
      const b = new Uint8Array(await d.save());
      await openBytes(b, pdf.name);
      setPageNo(Math.min(pageNo, d.getPageCount()));
    } catch (e) {
      setStatus('Не удалось удалить страницу.');
    } finally {
      setBusy(false);
    }
  }
  async function reorderPages(from: number, to: number) {
    if (!pdf || from === to) return;
    if (
      strokes.length ||
      highlights.length ||
      addedTexts.length ||
      addedImages.length ||
      maskedImageKeys.length ||
      editsToSaveRef.current.length ||
      editing
    ) {
      setStatus(
        'Перед перестановкой страниц сначала скачайте PDF с изменениями. Перестановка выполняется для сохранённого документа.',
      );
      setDragPage(null);
      return;
    }
    setBusy(true);
    try {
      const source = await PDFDocument.load(pdf.bytes);
      const order = source.getPageIndices();
      const [moved] = order.splice(from - 1, 1);
      order.splice(to - 1, 0, moved);
      const out = await PDFDocument.create();
      const pages = await out.copyPages(source, order);
      pages.forEach((page) => out.addPage(page));
      const bytes = new Uint8Array(await out.save());
      await openBytes(bytes, pdf.name);
      setPageNo(to);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      await renderPage({ bytes, name: pdf.name }, to);
      setStatus(
        `Страница ${from} перемещена на место ${to}. Нажмите «Скачать PDF», чтобы сохранить новый порядок.`,
      );
    } catch (e) {
      console.error(e);
      setStatus('Не удалось изменить порядок страниц.');
    } finally {
      setBusy(false);
      setDragPage(null);
    }
  }
  async function loadFromTab() {
    const source = new URLSearchParams(location.search).get('source');
    if (!source) return;
    try {
      const u = new URL(source);
      const ok = await chrome.permissions.request({ origins: [u.origin + '/*'] });
      if (!ok) {
        setStatus('Разрешение не предоставлено. Скачайте PDF и откройте его с компьютера.');
        return;
      }
      const r = await fetch(source, { credentials: 'include' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      await openBytes(
        new Uint8Array(await r.arrayBuffer()),
        decodeURIComponent(u.pathname.split('/').pop() || 'document.pdf'),
      );
    } catch (e) {
      console.error(e);
      setStatus('Не удалось получить PDF из вкладки. Скачайте его и откройте с компьютера.');
    }
  }
  const pageTextItems = textItemsRef.current;
  return (
    <div className={`app theme-${theme}`}>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">P</span>
          <div>
            <b>PDF.ONE</b>
            <small>Редактор PDF · 2.0</small>
          </div>
        </div>
        <div className="top-actions">
          <button
            className="theme-toggle"
            onClick={() => setTheme((v) => (v === 'dark' ? 'light' : 'dark'))}
            title="Переключить тему"
          >
            <span className="theme-toggle-icon">{theme === 'dark' ? '☀' : '☾'}</span>
            <span>{theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}</span>
          </button>
          <button className="btn light" onClick={() => fileRef.current?.click()}>
            Открыть PDF
          </button>
          <button
            className="btn light"
            disabled={!pdf || !undoStack.length}
            onClick={undo}
            title="Ctrl + Z"
          >
            ↶ Отменить
          </button>
          <button className="btn primary" disabled={!pdf || busy} onClick={savePdf}>
            Скачать PDF
          </button>
        </div>
      </header>
      <input
        ref={fileRef}
        hidden
        type="file"
        accept="application/pdf,.pdf"
        onChange={(e) => loadFile(e.target.files?.[0])}
      />
      <input
        ref={imageRef}
        hidden
        type="file"
        accept="image/png,image/jpeg"
        onChange={(e) => loadImage(e.target.files?.[0])}
      />
      <input
        ref={mergeRef}
        hidden
        multiple
        type="file"
        accept="application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files || []);
          e.currentTarget.value = '';
          void mergeFiles(files);
        }}
      />
      <div className="toolbar">
        <button className="tool active">✎ Редактирование</button>
        <span className="toolbar-note">
          Выбирайте текст и изображения прямо на странице; инструменты собраны в панели свойств.
        </span>
      </div>
      <main className="main">
        <nav className="page-rail">
          <div className="rail-heading">
            <b>Страницы</b>
            <span>{pdf ? `${pageCount}` : '0'}</span>
          </div>
          <div className="thumb-list">
            {pdf &&
              Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => (
                <div
                  key={n}
                  className={`thumb-card ${pageNo === n ? 'active' : ''} ${dragPage === n ? 'dragging' : ''}`}
                  draggable={!busy}
                  onDragStart={(e) => {
                    setDragPage(n);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(n));
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = Number(e.dataTransfer.getData('text/plain')) || dragPage;
                    if (from) void reorderPages(from, n);
                  }}
                  onDragEnd={() => setDragPage(null)}
                >
                  <button className="thumb-select" onClick={() => void goPage(n)} disabled={busy}>
                    <span className="thumb-preview">
                      {thumbUrls[n - 1] ? (
                        <img src={thumbUrls[n - 1]} alt={`Страница ${n}`} />
                      ) : (
                        <span className="thumb-loading">{n}</span>
                      )}
                    </span>
                    <span className="thumb-number">Страница {n}</span>
                  </button>
                  <span className="drag-grip" title="Перетащите, чтобы изменить порядок">
                    ⠿
                  </span>
                </div>
              ))}
          </div>
          <button
            className="btn add-pdf-btn"
            disabled={busy}
            onClick={() => mergeRef.current?.click()}
          >
            <span className="add-pdf-plus">＋</span>
            <span>Добавить PDF / JPG / PNG</span>
          </button>
          <p className="rail-hint">Перетащите миниатюру, чтобы изменить порядок страниц.</p>
        </nav>
        <aside className="panel">
          <h3>Редактирование</h3>
          <div className="quick-tools">
            <button
              className={tool === 'select' ? 'quick-tool active' : 'quick-tool'}
              onClick={() => setTool('select')}
            >
              ↖ Выбор
            </button>
            <button
              className={tool === 'edit' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('edit')}
            >
              T Изменить текст
            </button>
            <button
              className={tool === 'text' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('text')}
            >
              ＋ Новый текст
            </button>
            <button
              className={tool === 'image' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => {
                setTool('image');
                imageRef.current?.click();
              }}
            >
              ▧ Добавить изображение
            </button>
            <button
              className={tool === 'draw' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('draw')}
            >
              ✎ Рисовать
            </button>
            <button
              className={tool === 'highlight' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('highlight')}
            >
              ▨ Маркер
            </button>
            <button
              className={tool === 'signature' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => {
                setTool('signature');
                setStatus('Нарисуйте подпись в области слева, затем добавьте её в документ.');
              }}
            >
              ✍ Подпись
            </button>
          </div>
          <div className="separator" />
          <h3>Свойства выбранного инструмента</h3>
          {tool === 'signature' && (
            <div className="tool-properties signature-box">
              <div className="property-title">
                Нарисуйте подпись <span>Имитация ручки</span>
              </div>
              <p className="hint">
                Линия автоматически сглаживается, а толщина слегка меняется в зависимости от
                скорости движения.
              </p>
              <canvas
                ref={sigCanvasRef}
                className="signature-canvas"
                width={520}
                height={180}
                onPointerDown={startSignature}
                onPointerMove={moveSignature}
                onPointerUp={endSignature}
                onPointerCancel={endSignature}
              />
              <div className="signature-actions">
                <button className="btn light" onClick={clearSignature}>
                  Очистить
                </button>
                <button className="btn primary" onClick={addSignature} disabled={!pdf}>
                  Добавить в PDF
                </button>
              </div>
              <small>
                Подпись добавится с прозрачным фоном; после добавления её можно перемещать и
                масштабировать.
              </small>
            </div>
          )}
          {tool === 'text' && (
            <>
              <label>Текст</label>
              <textarea
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                placeholder="Введите текст…"
              />
              <label>Размер</label>
              <input
                type="number"
                min="6"
                max="96"
                value={fontSize}
                onChange={(e) => setFontSize(clamp(Number(e.target.value) || 12, 6, 96))}
              />
              <label>Цвет</label>
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
              <button
                className="btn primary full"
                disabled={!newTextPoint || !textValue.trim()}
                onClick={addText}
              >
                Разместить текст
              </button>
              {newTextPoint && <small>Место выбрано на странице.</small>}
            </>
          )}
          {tool === 'draw' && (
            <div className="tool-properties">
              <div className="property-title">
                Кисть <span>Рисование</span>
              </div>
              <label>Цвет линии</label>
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
              <div className="range-head">
                <label>Толщина</label>
                <output>{brushWidth} pt</output>
              </div>
              <input
                className="range-control"
                type="range"
                min="0.5"
                max="18"
                step="0.5"
                value={brushWidth}
                onChange={(e) => setBrushWidth(Number(e.target.value))}
              />
              <div
                className="stroke-preview"
                style={{ height: Math.max(2, brushWidth * 1.2), background: color }}
              />
              <p className="hint">Свободное рисование с плавными линиями.</p>
            </div>
          )}
          {tool === 'edit' && (
            <>
              <p className="hint">
                Нажмите непосредственно на строку текста в документе. Фон маски подбирается
                автоматически по соседним пикселям. Лучше всего работает на однотонном фоне; на
                фото, градиентах и сложных таблицах результат нужно проверить после сохранения.
              </p>
              {editing && (
                <>
                  <label>Изменить текст</label>
                  <textarea
                    ref={editInputRef}
                    value={editing.text}
                    onChange={(e) => setEditing((v) => (v ? { ...v, text: e.target.value } : v))}
                    onKeyDown={handleEditKeyDown}
                  />
                  <label>Размер шрифта</label>
                  <input
                    type="number"
                    min="6"
                    max="72"
                    value={Math.round(editing.fontSize)}
                    onChange={(e) =>
                      setEditing((v) =>
                        v ? { ...v, fontSize: clamp(Number(e.target.value) || 8, 6, 72) } : v,
                      )
                    }
                  />
                  <label>Цвет текста</label>
                  <input
                    type="color"
                    value={editing.color || '#141414'}
                    onChange={(e) => setEditing((v) => (v ? { ...v, color: e.target.value } : v))}
                  />
                  <label>Семейство шрифта</label>
                  <select
                    value={editing.fontFamily || 'sans-serif'}
                    onChange={(e) =>
                      setEditing((v) =>
                        v ? { ...v, fontFamily: e.target.value as 'serif' | 'sans-serif' } : v,
                      )
                    }
                  >
                    <option value="serif">С засечками</option>
                    <option value="sans-serif">Без засечек</option>
                  </select>
                  <div className="edit-style-toggles">
                    <label>
                      <input
                        type="checkbox"
                        checked={editing.bold}
                        onChange={(e) =>
                          setEditing((v) => (v ? { ...v, bold: e.target.checked } : v))
                        }
                      />{' '}
                      Жирный
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={editing.italic}
                        onChange={(e) =>
                          setEditing((v) => (v ? { ...v, italic: e.target.checked } : v))
                        }
                      />{' '}
                      Курсив
                    </label>
                  </div>
                  <button className="btn primary full" onClick={commitEdit}>
                    Применить изменение
                  </button>
                  <button
                    className="btn light full"
                    onClick={() => {
                      setEditing(null);
                      setStatus('Редактирование текста отменено.');
                    }}
                  >
                    Отмена
                  </button>
                  <p className="shortcut-hint">
                    Enter — применить · Shift + Enter — новая строка · Esc — отменить
                  </p>
                </>
              )}
            </>
          )}
          {selectedImage !== null && (
            <div className="tool-properties">
              <div className="property-title">
                Выбранное изображение <span>Объект на странице</span>
              </div>
              <p className="hint">
                Нажмите Enter, чтобы скрыть рамку и увидеть результат. Для повторного редактирования
                нажмите на изображение.
              </p>
              <button className="btn light full" onClick={() => rotateAddedImage(selectedImage)}>
                ↻ Повернуть на 90°
              </button>
              <button
                className="btn light full"
                onClick={() => {
                  remember();
                  setAddedImages((v) => v.filter((_, i) => i !== selectedImage));
                  setSelectedImage(null);
                  setStatus('Изображение удалено.');
                }}
              >
                Удалить изображение
              </button>
              <button className="btn light full" onClick={() => setSelectedImage(null)}>
                Снять выделение
              </button>
            </div>
          )}
          {selectedDetectedImage !== null && (
            <div className="tool-properties">
              <div className="property-title">
                Встроенное изображение <span>Найдено автоматически</span>
              </div>
              <p className="hint">
                Изображение обнаружено внутри PDF. При удалении редактор перерисует страницу без
                выбранного изображения. Затронутая страница сохраняется как качественное
                изображение, чтобы восстановить содержимое под ним.
              </p>
              <button className="btn light full" onClick={replaceDetectedImage}>
                Заменить изображение
              </button>
              <button className="btn light full" onClick={deleteDetectedImage}>
                Удалить изображение
              </button>
              <button className="btn light full" onClick={() => setSelectedDetectedImage(null)}>
                Снять выделение
              </button>
            </div>
          )}
          {tool === 'image' && (
            <p className="hint">
              Выберите изображение на странице, чтобы переместить его. Потяните за синий угол, чтобы
              изменить размер. Кнопка × удаляет изображение.
            </p>
          )}
          {tool === 'highlight' && (
            <div className="tool-properties">
              <div className="property-title">
                Маркер <span>Выделение</span>
              </div>
              <label>Цвет маркера</label>
              <input
                type="color"
                value={highlightColor}
                onChange={(e) => setHighlightColor(e.target.value)}
              />
              <div className="range-head">
                <label>Толщина</label>
                <output>{markerWidth} pt</output>
              </div>
              <input
                className="range-control"
                type="range"
                min="4"
                max="32"
                step="1"
                value={markerWidth}
                onChange={(e) => setMarkerWidth(Number(e.target.value))}
              />
              <div className="range-head">
                <label>Прозрачность</label>
                <output>{Math.round(markerOpacity * 100)}%</output>
              </div>
              <input
                className="range-control"
                type="range"
                min="0.12"
                max="0.75"
                step="0.03"
                value={markerOpacity}
                onChange={(e) => setMarkerOpacity(Number(e.target.value))}
              />
              <div
                className="marker-preview"
                style={{
                  height: Math.max(5, markerWidth * 0.9),
                  background: highlightColor,
                  opacity: markerOpacity,
                }}
              />
              <p className="hint">Проводите маркером по тексту, как обычным выделителем.</p>
            </div>
          )}
          <div className="separator" />
          <h3>Страницы</h3>
          <div className="page-control">
            <button
              className="btn light"
              disabled={!pdf || pageNo <= 1}
              onClick={() => goPage(pageNo - 1)}
            >
              ←
            </button>
            <span>{pdf ? `${pageNo} / ${pageCount}` : '—'}</span>
            <button
              className="btn light"
              disabled={!pdf || pageNo >= pageCount}
              onClick={() => goPage(pageNo + 1)}
            >
              →
            </button>
          </div>
          <button className="btn light full" disabled={!pdf} onClick={rotate}>
            ↻ Повернуть страницу
          </button>
          <button className="btn light full" disabled={!pdf || pageCount <= 1} onClick={deletePage}>
            Удалить страницу
          </button>
          <button className="btn light full" disabled={!pdf || busy} onClick={rotateAll}>
            ↻ Повернуть все страницы
          </button>
          <div className="separator" />
          <h3>Страницы и экспорт</h3>
          <p className="hint">Сохранить отдельную страницу или диапазон в новый PDF.</p>
          <div className="range-fields">
            <label>С</label>
            <input
              type="number"
              min="1"
              max={pageCount || 1}
              value={rangeStart}
              disabled={!pdf}
              onChange={(e) => setRangeStart(clamp(Number(e.target.value) || 1, 1, pageCount || 1))}
            />
            <label>По</label>
            <input
              type="number"
              min="1"
              max={pageCount || 1}
              value={rangeEnd}
              disabled={!pdf}
              onChange={(e) => setRangeEnd(clamp(Number(e.target.value) || 1, 1, pageCount || 1))}
            />
          </div>
          <button
            className="btn light full"
            disabled={!pdf || busy}
            onClick={() => void exportPageRange()}
          >
            Экспортировать диапазон
          </button>
          <button
            className="btn light full"
            disabled={!pdf || busy}
            onClick={() => void exportPageRange(pageNo, pageNo)}
          >
            Сохранить текущую страницу
          </button>
          <div className="separator" />
          <h3>Документ</h3>
          <button
            className="btn light full"
            disabled={!pdf}
            onClick={() => mergeRef.current?.click()}
          >
            Объединить с PDF
          </button>
          <div className="zoom">
            <label>Масштаб: {Math.round(scale * 100)}%</label>
            <input
              type="range"
              min="0.65"
              max="2.2"
              step="0.05"
              value={scale}
              onChange={(e) => setScale(Number(e.target.value))}
              disabled={!pdf}
            />
          </div>
          <p className="privacy">
            Обработка выполняется в браузере. Файл не отправляется на сервер.
          </p>
        </aside>
        <section className="stage">
          <div className="stage-head">
            <span>{pdf ? pdf.name : 'Рабочая область'}</span>
            <span className="stage-head-actions">
              <span>{busy ? 'Обработка…' : status}</span>
              <button
                className="page-rotate-arrow"
                disabled={!pdf || busy}
                title="Повернуть против часовой стрелки"
                onClick={() => void rotateBy(-90)}
              >
                ↶
              </button>
              <button
                className="page-rotate-arrow"
                disabled={!pdf || busy}
                title="Повернуть по часовой стрелке"
                onClick={() => void rotateBy(90)}
              >
                ↷
              </button>
            </span>
          </div>
          {!pdf ? (
            <div className="empty">
              <div className="empty-icon">PDF</div>
              <h1>Работать с PDF проще</h1>
              <p>Откройте документ с компьютера или из текущей вкладки.</p>
              <button className="btn primary" onClick={() => fileRef.current?.click()}>
                Выбрать PDF-файл
              </button>
              {new URLSearchParams(location.search).has('source') && (
                <button className="btn light" onClick={loadFromTab}>
                  Загрузить PDF из вкладки
                </button>
              )}
            </div>
          ) : (
            <div className="page-scroll">
              <div className="page-wrap" ref={pageWrap}>
                <canvas ref={pageCanvas} className="pdf-page" />
                <canvas
                  ref={overlayCanvas}
                  className="overlay"
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerUp}
                  onClick={onPageClick}
                />
                {detectedImages
                  .filter((im) => im.page === pageNo)
                  .map((im) => {
                    const [x, y] = toScreen(im.x, im.y + im.h),
                      [x2, y2] = toScreen(im.x + im.w, im.y);
                    return (
                      <button
                        key={`det-${im.index}`}
                        className={`detected-image-hit ${selectedDetectedImage === im.index ? 'selected' : ''}`}
                        style={{ left: x, top: y, width: x2 - x, height: y2 - y }}
                        title="Выбрать встроенное изображение"
                        onClick={() => {
                          setSelectedDetectedImage(im.index);
                          setSelectedImage(null);
                          setTool('select');
                          setStatus(
                            'Встроенное изображение выделено. В панели свойств доступны действия.',
                          );
                        }}
                      />
                    );
                  })}
                <div className="text-layer">
                  {pageTextItems.map((item, i) => {
                    const [x, y] = toScreen(item.transform[4], item.transform[5]);
                    const fs = Math.max(7, Math.hypot(item.transform[2], item.transform[3]));
                    return (
                      <span
                        key={`${i}-${pageNo}`}
                        className="text-hit"
                        style={{
                          left: x,
                          top: y - fs * scale,
                          width: Math.max(item.width * scale, fs * 1.5),
                          height: fs * 1.35 * scale,
                          fontSize: fs * scale,
                        }}
                        onClick={() => beginEdit(i, item)}
                      >
                        {item.str}
                      </span>
                    );
                  })}
                </div>
                {addedImages.map((im, i) =>
                  im.page === pageNo
                    ? (() => {
                        const [x, y] = toScreen(im.x, im.y + im.h);
                        return (
                          <div
                            key={`${pageNo}-${i}`}
                            className={`image-frame ${selectedImage === i ? 'selected' : ''}`}
                            style={{
                              left: x,
                              top: y,
                              width: im.w * scale,
                              height: im.h * scale,
                              transform: `rotate(${im.rotation || 0}deg)`,
                            }}
                            onPointerDown={(e) => startImageDrag(e, i, 'move')}
                            onPointerMove={moveImageDrag}
                            onPointerUp={endImageDrag}
                            onPointerCancel={endImageDrag}
                          >
                            <img className="placed-image" src={im.url} />
                            {selectedImage === i && (
                              <>
                                <span className="image-size">Перетащите для перемещения</span>
                                <button
                                  className="image-rotate"
                                  title="Повернуть изображение"
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    rotateAddedImage(i);
                                  }}
                                >
                                  ↻
                                </button>
                                <button
                                  className="image-delete"
                                  title="Удалить изображение"
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    remember();
                                    setAddedImages((v) => v.filter((_, j) => j !== i));
                                    setSelectedImage(null);
                                  }}
                                >
                                  ×
                                </button>
                                <span
                                  className="resize-handle"
                                  onPointerDown={(e) => startImageDrag(e, i, 'resize')}
                                />
                              </>
                            )}
                          </div>
                        );
                      })()
                    : null,
                )}
                {editing &&
                  editing.page === pageNo &&
                  (() => {
                    const [x, y] = toScreen(editing.x, editing.y);
                    return (
                      <textarea
                        className="inline-editor"
                        style={{
                          left: x,
                          top: y - editing.fontSize * scale,
                          width: Math.max(editing.w * scale, 100),
                          height: Math.max(editing.h * scale * 1.5, 30),
                          fontSize: editing.fontSize * scale,
                          color: editing.color,
                          fontFamily:
                            editing.fontFamily === 'serif'
                              ? 'DejaVu Serif, Georgia, serif'
                              : 'DejaVu Sans, Arial, sans-serif',
                          fontWeight: editing.bold ? 700 : 400,
                          fontStyle: editing.italic ? 'italic' : 'normal',
                        }}
                        ref={editInputRef}
                        value={editing.text}
                        onChange={(e) =>
                          setEditing((v) => (v ? { ...v, text: e.target.value } : v))
                        }
                        onKeyDown={handleEditKeyDown}
                        onBlur={() => {}}
                      />
                    );
                  })()}
              </div>
            </div>
          )}
        </section>
      </main>
      <footer className="status">
        {status}{' '}
        <span style={{ float: 'right' }}>
          Enter — применить / снять рамку · Esc — отмена · Delete — удалить объект · Ctrl+Z —
          отменить · Ctrl+S — сохранить
        </span>
      </footer>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Editor />);
