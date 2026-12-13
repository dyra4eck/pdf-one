import { Icon } from './Icon';
import { useTheme } from '../theme';
import { defaultStyle, fontCss, mask, pageText, paintText, type Style } from './typography';
import React from 'react';
import { createRoot } from 'react-dom/client';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, degrees } from 'pdf-lib';
import { imageKey, renderFiltered } from './images';
import { exportPdf } from './export';
import '../styles/shared.css';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const fontOptions = {
  standardFontDataUrl: chrome.runtime.getURL('standard_fonts/'),
  useSystemFonts: false,
};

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
function Editor() {
  const { mode, theme, changeMode } = useTheme();
  const [format, setFormat] = React.useState<Style>(defaultStyle);
  const [rendered, setRendered] = React.useState<{
    state: PdfState;
    n: number;
    scale: number;
  } | null>(null);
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
    [textIndex, setTextIndex] = React.useState<number | null>(null),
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
        pdf: PdfState | null;
        pageNo: number;
        pageCount: number;
        strokes: Stroke[];
        highlights: any[];
        texts: AddedText[];
        images: AddedImage[];
        edits: TextEdit[];
        maskedImages: string[];
      }>
    >([]);
  const [redoStack, setRedoStack] = React.useState<typeof undoStack>([]);
  const newInputRef = React.useRef<HTMLTextAreaElement>(null),
    fileRef = React.useRef<HTMLInputElement>(null),
    imageRef = React.useRef<HTMLInputElement>(null),
    mergeRef = React.useRef<HTMLInputElement>(null),
    pageCanvas = React.useRef<HTMLCanvasElement>(null),
    overlayCanvas = React.useRef<HTMLCanvasElement>(null),
    pageWrap = React.useRef<HTMLDivElement>(null),
    viewportRef = React.useRef<any>(null),
    textItemsRef = React.useRef<TextItem[]>([]),
    editInputRef = React.useRef<HTMLTextAreaElement>(null),
    editsToSaveRef = React.useRef<TextEdit[]>([]);
  function snapshot() {
    return {
      pdf,
      pageNo,
      pageCount,
      strokes,
      highlights,
      texts: addedTexts,
      images: addedImages,
      edits: editsToSaveRef.current,
      maskedImages: maskedImageKeys,
    };
  }
  function remember() {
    setRedoStack([]);
    setUndoStack((s) => [...s.slice(-29), snapshot()]);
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
  const renderSequence = React.useRef(0);
  async function renderPage(state: PdfState, n: number, keys = maskedImageKeys) {
    const sequence = ++renderSequence.current;
    const task = pdfjs.getDocument({ ...fontOptions, data: state.bytes.slice() });
    const doc = await task.promise;
    try {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale, rotation: page.rotate });
      if (sequence !== renderSequence.current) return;
      // Concurrent renders must never share the visible canvas.
      const buffer = document.createElement('canvas');
      buffer.width = Math.ceil(vp.width);
      buffer.height = Math.ceil(vp.height);
      const images = await renderFiltered(page, buffer, vp, keys, pdfjs.OPS);
      const items = await pageText(page, pdfjs.OPS);
      await Promise.all(
        ['PDF Serif', 'PDF Sans'].flatMap((family) =>
          ['', 'bold ', 'italic ', 'bold italic '].map((style) =>
            document.fonts.load(style + '14px "' + family + '"'),
          ),
        ),
      );
      const c = pageCanvas.current;
      if (!c || sequence !== renderSequence.current) return;
      viewportRef.current = vp;
      c.width = buffer.width;
      c.height = buffer.height;
      c.style.width = `${vp.width}px`;
      c.style.height = `${vp.height}px`;
      c.getContext('2d')!.drawImage(buffer, 0, 0);
      buffer.width = buffer.height = 1;
      setDetectedImages((v) => [...v.filter((im) => im.page !== n), ...images]);
      textItemsRef.current = items;
      setRendered({ state, n, scale });
    } finally {
      await doc.destroy();
    }
  }
  function detectMaskRules(ed: TextEdit) {
    const base = pageCanvas.current;
    if (!base || ed.page !== pageNo || !viewportRef.current)
      return { horizontal: [] as number[], vertical: [] as number[] };
    const box = mask(ed);
    const a = toScreen(box.x, box.y + box.height),
      b = toScreen(box.x + box.width, box.y);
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
  function paint(ctx: CanvasRenderingContext2D, vp: any, n: number, live = false) {
    ctx.save();
    const [a, b, c, d, e, f] = vp.transform;
    ctx.setTransform(a, b, c, d, e, f);
    for (const h of highlights.filter((v) => v.page === n)) {
      ctx.fillStyle = 'rgba(255,220,40,.38)';
      ctx.fillRect(h.x, h.y, h.w, h.h);
    }
    addedTexts.forEach((t, i) => {
      if (t.page === n && (!live || i !== textIndex)) paintText(ctx, t);
    });
    function draw(s: Stroke) {
      if (s.page !== n || s.points.length < 2) return;
      ctx.save();
      ctx.beginPath();
      s.points.forEach((pt, i) => (i ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)));
      ctx.strokeStyle = s.color;
      ctx.globalAlpha = s.opacity ?? 1;
      ctx.lineWidth = s.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }
    strokes.forEach(draw);
    if (live && activeStroke) draw(activeStroke);
    for (const ed of editsToSaveRef.current.filter((v) => v.page === n)) {
      const { x, y, width, height } = mask(ed);
      ctx.fillStyle = ed.backgroundColor || '#fff';
      ctx.fillRect(x, y, width, height);
      ctx.fillStyle = '#222';
      for (const yy of ed.horizontalRules || []) ctx.fillRect(x, yy - 0.325, width, 0.65);
      for (const xx of ed.verticalRules || []) ctx.fillRect(xx - 0.325, y, 0.65, height);
      paintText(ctx, ed);
    }
    ctx.restore();
  }
  const ready =
    !!pdf && rendered?.state === pdf && rendered.n === pageNo && rendered.scale === scale;
  const rotation = viewportRef.current?.rotation || 0;
  function drawOverlay() {
    const canvas = overlayCanvas.current,
      base = pageCanvas.current;
    if (!ready || !base || !canvas) return;
    canvas.width = base.width;
    canvas.height = base.height;
    canvas.style.width = base.style.width;
    canvas.style.height = base.style.height;
    paint(canvas.getContext('2d')!, viewportRef.current, pageNo, true);
  }
  React.useEffect(drawOverlay, [
    textIndex,
    rendered,
    strokes,
    activeStroke,
    highlights,
    addedTexts,
    editing,
    undoStack,
  ]);
  React.useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    setBusy(true);
    renderPage(pdf, pageNo)
      .catch((err) => {
        if (!cancelled) {
          console.error(err);
          setStatus('Не удалось показать страницу.');
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
      renderSequence.current++;
    };
  }, [pdf, pageNo, scale, maskedImageKeys]);
  // Object identity changes only for the pages whose annotations were edited.
  const thumbnails = React.useRef(new Map<number, { items: unknown[]; url: string }>());
  React.useEffect(() => {
    thumbnails.current.clear();
  }, [pdf]);
  React.useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const task = pdfjs.getDocument({ ...fontOptions, data: pdf.bytes.slice() });
      try {
        const doc = await task.promise;
        const urls: string[] = [];
        for (let n = 1; n <= doc.numPages && !cancelled; n++) {
          const items: unknown[] = [
            ...strokes,
            ...highlights,
            ...addedTexts,
            ...addedImages,
            ...editsToSaveRef.current,
          ].filter((row) => row.page === n);
          items.push(...maskedImageKeys.filter((key) => key.startsWith(n + ':')));
          const cached = thumbnails.current.get(n);
          if (
            cached &&
            cached.items.length === items.length &&
            items.every((v, i) => v === cached.items[i])
          ) {
            urls.push(cached.url);
            continue;
          }
          const page = await doc.getPage(n);
          const vp = page.getViewport({ scale: 0.22 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(vp.width);
          canvas.height = Math.ceil(vp.height);
          if (maskedImageKeys.some((k) => k.startsWith(n + ':')))
            await renderFiltered(page, canvas, vp, maskedImageKeys, pdfjs.OPS);
          else await page.render({ canvas, viewport: vp }).promise;
          const ctx = canvas.getContext('2d')!;
          paint(ctx, vp, n);
          for (const im of addedImages.filter((im) => im.page === n)) {
            const img = new Image();
            img.src = im.url;
            await img.decode();
            const [x, y] = vp.convertToViewportPoint(im.x + im.w / 2, im.y + im.h / 2);
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(((vp.rotation + (im.rotation || 0)) * Math.PI) / 180);
            ctx.drawImage(
              img,
              (-im.w * vp.scale) / 2,
              (-im.h * vp.scale) / 2,
              im.w * vp.scale,
              im.h * vp.scale,
            );
            ctx.restore();
          }
          if (cancelled) break;
          const url = canvas.toDataURL('image/jpeg', 0.84);
          thumbnails.current.set(n, { items, url });
          urls.push(url);
        }
        if (!cancelled) setThumbUrls(urls);
      } catch (e) {
        if (!cancelled) console.warn(e);
      } finally {
        await task.destroy();
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pdf, maskedImageKeys, addedImages, addedTexts, strokes, highlights, undoStack]);
  async function openBytes(bytes: Uint8Array, name: string) {
    setBusy(true);

    try {
      const state = { bytes: bytes.slice(), name };
      const d = await pdfjs.getDocument({ ...fontOptions, data: bytes.slice() }).promise;
      const count = d.numPages;
      await d.destroy();
      setThumbUrls([]);
      textItemsRef.current = [];
      editsToSaveRef.current = [];
      setTextValue('');
      setTool('select');
      setPdf(state);
      setPageCount(count);
      setPageNo(1);
      setRangeStart(1);
      setRangeEnd(count);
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
      setRedoStack([]);
      setEditing(null);
      setNewTextPoint(null);
      setTextIndex(null);
      setStatus(`${name} · ${count} страниц`);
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
    const bitmap = await createImageBitmap(f).catch(() => null);
    if (!bitmap) {
      setStatus('Не удалось прочитать изображение.');
      return;
    }
    const vp = viewportRef.current;
    const [left, bottom, right, top] = vp.viewBox;
    const factor = Math.min(
      ((right - left) * 0.5) / bitmap.width,
      ((top - bottom) * 0.5) / bitmap.height,
    );
    let w = bitmap.width * factor,
      h = bitmap.height * factor,
      x = (left + right - w) / 2,
      y = (bottom + top - h) / 2;
    bitmap.close();
    remember();
    if (selectedDetectedImage !== null) {
      const source = detectedImages.find(
        (im) => im.page === pageNo && im.index === selectedDetectedImage,
      );
      if (source) {
        x = source.x;
        y = source.y;
        w = source.w;
        h = source.h;
        const key = imageKey(source);
        setMaskedImageKeys((v) => Array.from(new Set([...v, key])));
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
  async function detachImage() {
    const target = detectedImages.find(
      (im) => im.page === pageNo && im.index === selectedDetectedImage,
    );
    if (!pdf || !target) return;
    const task = pdfjs.getDocument({ ...fontOptions, data: pdf.bytes.slice() });
    setBusy(true);
    try {
      const page = await (await task.promise).getPage(pageNo);
      const ops = await page.getOperatorList();
      const canvas = document.createElement('canvas');
      const scale = Math.min(3, 4096 / Math.max(target.w, target.h));
      const vp = page.getViewport({ scale, rotation: 0 });
      const [x, y] = vp.convertToViewportPoint(target.x, target.y + target.h);
      canvas.width = Math.ceil(target.w * scale);
      canvas.height = Math.ceil(target.h * scale);
      const keep = new Set<number>([
        pdfjs.OPS.save,
        pdfjs.OPS.restore,
        pdfjs.OPS.transform,
        pdfjs.OPS.dependency,
        pdfjs.OPS.paintFormXObjectBegin,
        pdfjs.OPS.paintFormXObjectEnd,
        pdfjs.OPS.beginGroup,
        pdfjs.OPS.endGroup,
      ]);
      await page.render({
        canvas,
        viewport: vp,
        transform: [1, 0, 0, 1, -x, -y],
        background: 'rgba(0,0,0,0)',
        operationsFilter: (i) => i === target.operatorIndex || keep.has(ops.fnArray[i]),
      }).promise;
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels.some((v, i) => i % 4 === 3 && v > 0)) throw Error('Empty image');
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(Error('PNG')))),
      );
      await loadImage(new File([blob], 'image.png', { type: 'image/png' }));
    } catch (err) {
      console.error(err);
      setStatus('Не удалось выделить объект отдельно. Можно заменить его файлом.');
    } finally {
      await task.destroy();
      setBusy(false);
    }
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
    const key = imageKey(target);
    remember();
    setMaskedImageKeys((v) => Array.from(new Set([...v, key])));
    setSelectedDetectedImage(null);
    setStatus(
      'Выбранное изображение скрыто. При экспорте страница будет перекрыта растровой копией.',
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
    if (editing) commitEdit();
    if (newTextPoint && textValue.trim()) addText();
    setNewTextPoint(null);
    setTextIndex(null);
    setSelectedImage(null);
    setSelectedDetectedImage(null);
    setPageNo(n);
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
  const dragRecorded = React.useRef(false);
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
    setSelectedDetectedImage(null);
    dragRecorded.current = false;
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
    if (!dragRecorded.current) {
      remember();
      dragRecorded.current = true;
    }
    const start = toPdf(imageDrag.startX, imageDrag.startY),
      end = toPdf(e.clientX, e.clientY);
    const dx = end.x - start.x,
      dy = start.y - end.y;
    setAddedImages((v) =>
      v.map((im, i) => {
        if (i !== imageDrag.index) return im;
        const { origX, origY, origW, origH } = imageDrag;
        if (imageDrag.mode === 'move') return { ...im, x: origX + dx, y: origY - dy };
        const angle = ((im.rotation || 0) * Math.PI) / 180;
        const cos = Math.cos(angle),
          sin = Math.sin(angle);
        const dw = Math.max(4 - origW, cos * dx + sin * dy),
          dh = Math.max(4 - origH, -sin * dx + cos * dy);
        return {
          ...im,
          w: origW + dw,
          h: origH + dh,
          x: origX + (cos * dw - sin * dh - dw) / 2,
          y: origY - (sin * dw + cos * dh + dh) / 2,
        };
      }),
    );
  }
  function endImageDrag() {
    setImageDrag(null);
  }
  function rotateAddedImage(index: number, delta = 90) {
    remember();
    setAddedImages((v) =>
      v.map((im, i) =>
        i === index ? { ...im, rotation: ((im.rotation || 0) + delta + 360) % 360 } : im,
      ),
    );
  }
  function onPageClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!pdf || tool !== 'text') return;
    const p = toPdf(e.clientX, e.clientY);
    setNewTextPoint(p);
    requestAnimationFrame(() => newInputRef.current?.focus());
    setStatus('Введите текст на странице. Enter — разместить, Esc — отменить.');
  }
  function sampleTextColor(item: TextItem): string {
    const c = pageCanvas.current;
    if (!c) return '#141414';
    try {
      const [x, y] = item.transform.slice(4);
      const a = toScreen(x, y + item.height * 0.86),
        b = toScreen(x + item.width, y - item.height * 0.22);
      const sx = Math.min(a[0], b[0]),
        sy = Math.min(a[1], b[1]);
      const sw = Math.abs(a[0] - b[0]),
        sh = Math.abs(a[1] - b[1]);
      const x0 = clamp(Math.floor(sx), 0, c.width - 1),
        y0 = clamp(Math.floor(sy), 0, c.height - 1),
        w = clamp(Math.ceil(sw), 1, c.width - x0),
        h = clamp(Math.ceil(sh), 1, c.height - y0);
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
  function sampleBackgroundColor(item: TextItem): string {
    const c = pageCanvas.current;
    if (!c || !viewportRef.current) return '#ffffff';
    try {
      const [x, y] = item.transform.slice(4);
      const a = toScreen(x, y + item.height * 0.86),
        b = toScreen(x + item.width, y - item.height * 0.22);
      const sx = Math.min(a[0], b[0]),
        sy = Math.min(a[1], b[1]);
      const sw = Math.abs(a[0] - b[0]),
        sh = Math.abs(a[1] - b[1]);
      const left = clamp(Math.floor(sx - 3), 0, c.width - 1),
        right = clamp(Math.ceil(sx + sw + 3), 1, c.width);
      const top = clamp(Math.floor(sy - 2), 0, c.height - 1),
        bottom = clamp(Math.ceil(sy + sh + 2), 1, c.height);
      const w = right - left,
        h = bottom - top;
      if (w < 4 || h < 4) return '#ffffff';
      const data = c.getContext('2d')!.getImageData(left, top, w, h).data;
      const bins = new Map<number, number>();
      let best = 0xffffff,
        max = 0;
      for (let i = 0; i < data.length; i += 4) {
        const value = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        const count = (bins.get(value) || 0) + 1;
        bins.set(value, count);
        if (count > max) {
          best = value;
          max = count;
        }
      }
      return '#' + best.toString(16).padStart(6, '0');
    } catch {
      return '#ffffff';
    }
  }
  const initialEdit = React.useRef<TextEdit | null>(null);
  function beginEdit(index: number, item: TextItem) {
    if (editing && editing.index !== index) commitEdit();
    setTool('edit');
    setSelectedImage(null);
    setSelectedDetectedImage(null);
    const size = item.height;
    const existing = editsToSaveRef.current.find((e) => e.page === pageNo && e.index === index);
    const box: TextEdit = existing || {
      page: pageNo,
      index,
      oldText: item.str,
      text: item.str,
      x: item.transform[4],
      y: item.transform[5],
      w: item.width,
      h: item.height,
      fontSize: size,
      color: sampleTextColor(item),
      backgroundColor: sampleBackgroundColor(item),
      fontFamily: item.fontFamily,
      bold: item.bold,
      italic: item.italic,
    };
    initialEdit.current = box;
    setEditing({ ...box });
    setTimeout(() => editInputRef.current?.focus(), 0);
  }
  function commitEdit() {
    if (!editing) return;
    if (JSON.stringify(editing) === JSON.stringify(initialEdit.current)) {
      setEditing(null);
      return;
    }
    remember();
    const rules = detectMaskRules(editing);
    const swapped = rotation % 180 !== 0;
    const horizontalRules = swapped
      ? rules.vertical.map((x) => viewportRef.current.convertToPdfPoint(x, 0)[1])
      : rules.horizontal.map((y) => viewportRef.current.convertToPdfPoint(0, y)[1]);
    const verticalRules = swapped
      ? rules.horizontal.map((y) => viewportRef.current.convertToPdfPoint(0, y)[0])
      : rules.vertical.map((x) => viewportRef.current.convertToPdfPoint(x, 0)[0]);
    const committed = { ...editing, horizontalRules, verticalRules };
    editsToSaveRef.current = [
      ...editsToSaveRef.current.filter(
        (e) => !(e.page === editing.page && e.index === editing.index),
      ),
      committed,
    ];
    setEditing(null);
    drawOverlay();
    setStatus('Текст изменён. Ctrl+Z — отменить.');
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
  function nextTexts() {
    if (!newTextPoint || !textValue.trim()) return addedTexts;
    const row = {
      ...format,
      ...newTextPoint,
      page: pageNo,
      size: fontSize,
      color,
      text: textValue,
    };
    return textIndex === null
      ? [...addedTexts, row]
      : addedTexts.map((t, i) => (i === textIndex ? row : t));
  }
  function editAddedText(t: AddedText, index: number) {
    if (editing) commitEdit();
    setTool('text');
    setTextIndex(index);
    setNewTextPoint({ x: t.x, y: t.y });
    setTextValue(t.text);
    setColor(t.color);
    setFontSize(t.size);
    setFormat({
      fontFamily: t.fontFamily || 'sans-serif',
      bold: !!t.bold,
      italic: !!t.italic,
      underline: !!t.underline,
    });
    requestAnimationFrame(() => newInputRef.current?.focus());
  }
  function addText() {
    if (!newTextPoint || !textValue.trim()) return;
    remember();
    setAddedTexts(nextTexts());
    setTextValue('');
    setNewTextPoint(null);
    setTextIndex(null);
    setStatus('Текст размещён. Для правки нажмите «Выбор» и выберите надпись.');
  }
  function undo() {
    restore(false);
  }
  function restore(redo: boolean) {
    const source = redo ? redoStack : undoStack;
    const prev = source.at(-1);
    if (!prev) return;
    (redo ? setUndoStack : setRedoStack)((s) => [...s, snapshot()]);
    (redo ? setRedoStack : setUndoStack)(source.slice(0, -1));
    if (prev.pdf !== pdf) {
      setPdf(prev.pdf);
      setPageCount(prev.pageCount);
      setRangeEnd(prev.pageCount);
    }
    setPageNo(prev.pageNo);
    setStrokes(prev.strokes);
    setHighlights(prev.highlights);
    setAddedTexts(prev.texts);
    setAddedImages(prev.images);
    setMaskedImageKeys(prev.maskedImages);
    editsToSaveRef.current = prev.edits;
    setSelectedImage(null);
    setSelectedDetectedImage(null);
    setEditing(null);
    setNewTextPoint(null);
    setTextIndex(null);
    setStatus(redo ? 'Действие повторено.' : 'Действие отменено.');
  }
  function applyStyle(patch: Partial<Style>) {
    if (editing) setEditing({ ...editing, ...patch });
    else setFormat({ ...format, ...patch });
  }
  React.useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
      const cmd = e.ctrlKey || e.metaKey;
      const code = e.code;
      if (cmd && ['KeyB', 'KeyI', 'KeyU'].includes(code) && (editing || tool === 'text')) {
        e.preventDefault();
        const k = code === 'KeyB' ? 'bold' : code === 'KeyI' ? 'italic' : 'underline';
        applyStyle({ [k]: !(editing || format)[k] });
        return;
      }
      if (cmd && code === 'KeyS') {
        e.preventDefault();
        if (!busy && pdf) void savePdf();
        return;
      }
      if (cmd && code === 'KeyO') {
        e.preventDefault();
        fileRef.current?.click();
        return;
      }
      if (e.key === 'Escape') {
        setTextValue('');
        setEditing(null);
        setNewTextPoint(null);
        setTextIndex(null);
        setSelectedImage(null);
        setSelectedDetectedImage(null);
        setTool('select');
        return;
      }
      if (typing || busy) return;
      if (cmd && (code === 'KeyZ' || code === 'KeyY')) {
        e.preventDefault();
        restore(code === 'KeyY' || e.shiftKey);
        return;
      }
      if (cmd && ['Equal', 'Minus', 'Digit0'].includes(code)) {
        e.preventDefault();
        setScale((v) =>
          code === 'Digit0' ? 1 : clamp(v + (code === 'Equal' ? 0.1 : -0.1), 0.65, 2.2),
        );
        return;
      }
      if (!cmd && ['PageUp', 'PageDown'].includes(code)) {
        e.preventDefault();
        void goPage(pageNo + (code === 'PageUp' ? -1 : 1));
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
            setMaskedImageKeys((v) => Array.from(new Set([...v, imageKey(target)])));
            setSelectedDetectedImage(null);
            setStatus('Выбранное изображение скрыто в предпросмотре.');
          }
          return;
        }
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  });
  async function savePdf() {
    if (!pdf) return;
    setBusy(true);
    try {
      if (editing) commitEdit();
      if (newTextPoint && textValue.trim()) addText();
      const out = await exportPdf({
        bytes: pdf.bytes,
        maskedImageKeys,
        highlights,
        addedTexts: nextTexts(),
        strokes,
        addedImages,
        edits: editsToSaveRef.current,
        pdfjs,
        fontOptions,
        createCanvas: () => document.createElement('canvas'),
        loadFont: async (name) =>
          (await fetch(chrome.runtime.getURL('fonts/' + name))).arrayBuffer(),
      });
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
      const check = await pdfjs.getDocument({ ...fontOptions, data: bytes.slice() }).promise;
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
      if (pdf) remember();
      setPageNo(nextPage);
      setRangeStart(1);
      setRangeEnd(count);
      // При добавлении к существующему PDF все его оверлеи остаются на своих страницах.
      if (!pdf) {
        setThumbUrls([]);
        setStrokes([]);
        setHighlights([]);
        setAddedTexts([]);
        setAddedImages([]);
        setSelectedImage(null);
        setDetectedImages([]);
        setSelectedDetectedImage(null);
        setMaskedImageKeys([]);
        setUndoStack([]);
        setRedoStack([]);
        editsToSaveRef.current = [];
        setEditing(null);
      }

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

  async function rotateBy(delta: number, all = false) {
    if (!pdf || busy) return;
    setBusy(true);
    try {
      const d = await PDFDocument.load(pdf.bytes);
      for (const p of all ? d.getPages() : [d.getPage(pageNo - 1)])
        p.setRotation(degrees((p.getRotation().angle + delta + 360) % 360));
      const bytes = await d.save();
      remember();
      setPdf({ bytes, name: pdf.name });
      setStatus(
        all ? 'Все страницы повёрнуты.' : 'Страница повёрнута. Правки сохранены в редакторе.',
      );
    } catch (err) {
      console.error(err);
      setStatus('Не удалось повернуть документ.');
    } finally {
      setBusy(false);
    }
  }
  const rotate = () => rotateBy(90);
  const rotateAll = () => rotateBy(90, true);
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
  const pageTextItems = ready ? textItemsRef.current : [];
  const style = editing || format;
  const formatBar = (
    <div className="font-bar">
      <label>
        Шрифт
        <select
          aria-label="Шрифт"
          value={style.fontFamily}
          onChange={(e) => applyStyle({ fontFamily: e.target.value as Style['fontFamily'] })}
        >
          <option value="sans-serif">DejaVu Sans</option>
          <option value="serif">DejaVu Serif</option>
        </select>
      </label>
      <div>
        {(['bold', 'italic', 'underline'] as const).map((key, i) => (
          <button
            key={key}
            className={'btn light ' + key}
            aria-pressed={!!style[key]}
            title={['Жирный (Ctrl+B)', 'Курсив (Ctrl+I)', 'Подчёркнутый (Ctrl+U)'][i]}
            onClick={() => applyStyle({ [key]: !style[key] })}
          >
            {['Ж', 'К', 'Ч'][i]}
          </button>
        ))}
      </div>
    </div>
  );
  function inlineBounds(ed: TextEdit) {
    const pos = place(ed.x, ed.y, ed.fontSize * scale * 0.94);
    const ctx = overlayCanvas.current!.getContext('2d')!;
    ctx.save();
    ctx.font = fontCss(ed, ed.fontSize * scale);
    const width = Math.max(
      ed.w * scale,
      ...ed.text.split('\n').map((line) => ctx.measureText(line).width),
    );
    ctx.restore();
    return {
      ...pos,
      width: width + 2,
      transform: pos.transform + ' scaleX(' + Math.min(1, (ed.w * scale) / width) + ')',
    };
  }
  function place(x: number, y: number, offset: number) {
    const [left, top] = toScreen(x, y);
    return {
      left,
      top,
      transformOrigin: '0 0',
      transform: 'rotate(' + rotation + 'deg) translateY(-' + offset + 'px)',
    };
  }

  return (
    <div className={`app theme-${theme}`}>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">P</span>
          <div>
            <b>PDF.ONE</b>
            <small>Редактор PDF · {chrome.runtime.getManifest().version}</small>
          </div>
        </div>
        <div className="top-actions">
          <select
            className="appearance"
            aria-label="Тема"
            value={mode}
            onChange={(e) => changeMode(e.target.value as typeof mode)}
          >
            <option value="auto">Тема браузера</option>
            <option value="light">Светлая</option>
            <option value="dark">Тёмная</option>
          </select>
          <button className="btn light" onClick={() => fileRef.current?.click()}>
            Открыть PDF
          </button>
          <button
            className="btn light"
            disabled={!pdf || !undoStack.length}
            onClick={undo}
            title="Ctrl + Z"
          >
            Отменить
          </button>
          <button
            className="btn light"
            title="Ctrl+Y"
            disabled={!redoStack.length || busy}
            onClick={() => restore(true)}
          >
            Повторить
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
        onChange={(e) => {
          void loadFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={imageRef}
        hidden
        type="file"
        accept="image/png,image/jpeg"
        onChange={(e) => {
          void loadImage(e.target.files?.[0]);
          e.target.value = '';
        }}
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
        <b>
          {
            {
              select: 'Выбор',
              text: 'Новый текст',
              edit: 'Правка текста',
              draw: 'Кисть',
              highlight: 'Маркер',
              image: 'Изображение',
              signature: 'Подпись',
            }[tool]
          }
        </b>
        <span className="toolbar-note">
          {tool === 'text'
            ? 'Нажмите на страницу и начните ввод. Enter — разместить, Shift+Enter — новая строка.'
            : tool === 'edit'
              ? 'Нажмите на текст. Enter — применить, Esc — отменить.'
              : 'Выберите инструмент слева. Для работы с изображением нажмите на него в режиме «Выбор».'}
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
          <div
            className="quick-tools"
            onClickCapture={() => {
              if (editing) commitEdit();
              if (newTextPoint && textValue.trim()) addText();
              setNewTextPoint(null);
              setTextIndex(null);
              setSelectedImage(null);
              setSelectedDetectedImage(null);
            }}
          >
            <button
              className={tool === 'select' ? 'quick-tool active' : 'quick-tool'}
              onClick={() => setTool('select')}
            >
              <Icon name="select" />
              Выбор
            </button>
            <button
              className={tool === 'edit' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('edit')}
            >
              <Icon name="edit" />
              Изменить текст
            </button>
            <button
              className={tool === 'text' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('text')}
            >
              <Icon name="text" />
              Новый текст
            </button>
            <button
              className={tool === 'image' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => {
                setTool('select');
                imageRef.current?.click();
              }}
            >
              <Icon name="image" />
              Добавить изображение
            </button>
            <button
              className={tool === 'draw' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('draw')}
            >
              <Icon name="draw" />
              Рисовать
            </button>
            <button
              className={tool === 'highlight' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => setTool('highlight')}
            >
              <Icon name="highlight" />
              Маркер
            </button>
            <button
              className={tool === 'signature' ? 'quick-tool active' : 'quick-tool'}
              disabled={!pdf}
              onClick={() => {
                setTool('signature');
                setStatus('Нарисуйте подпись в области слева, затем добавьте её в документ.');
              }}
            >
              <Icon name="signature" />
              Подпись
            </button>
          </div>
          <div className="separator" />
          {tool === 'select' && ready && (
            <div className="image-list">
              <h3>
                Изображения на странице · {detectedImages.filter((i) => i.page === pageNo).length}
              </h3>
              {detectedImages
                .filter((i) => i.page === pageNo)
                .map((im, i) => (
                  <button
                    key={im.index}
                    className="btn light full"
                    aria-pressed={selectedDetectedImage === im.index}
                    onClick={() => {
                      setSelectedImage(null);
                      setSelectedDetectedImage(im.index);
                    }}
                  >
                    Изображение {i + 1} · {Math.round(im.w)} × {Math.round(im.h)}
                  </button>
                ))}
            </div>
          )}
          {tool !== 'select' && <h3>Свойства инструмента</h3>}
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
              {formatBar}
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
                  {formatBar}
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
              <button
                className="btn light full"
                onClick={() => rotateAddedImage(selectedImage, -90)}
              >
                Влево на 90°
              </button>
              <button
                className="btn light full"
                onClick={() => rotateAddedImage(selectedImage, 180)}
              >
                Развернуть на 180°
              </button>
              <button className="btn light full" onClick={() => rotateAddedImage(selectedImage)}>
                Вправо на 90°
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
              <button className="btn primary full" disabled={busy} onClick={detachImage}>
                Переместить или повернуть
              </button>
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
            Повернуть страницу
          </button>
          <button className="btn light full" disabled={!pdf || pageCount <= 1} onClick={deletePage}>
            Удалить страницу
          </button>
          <button className="btn light full" disabled={!pdf || busy} onClick={rotateAll}>
            Повернуть все страницы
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
                <Icon name="left" />
              </button>
              <button
                className="page-rotate-arrow"
                disabled={!pdf || busy}
                title="Повернуть по часовой стрелке"
                onClick={() => void rotateBy(90)}
              >
                <Icon name="right" />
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
                {ready &&
                  tool === 'select' &&
                  detectedImages
                    .filter((im) => im.page === pageNo)
                    .map((im) => {
                      const [x, y] = toScreen(im.x, im.y + im.h),
                        [x2, y2] = toScreen(im.x + im.w, im.y);
                      return (
                        <button
                          key={`det-${im.index}`}
                          className={`detected-image-hit ${selectedDetectedImage === im.index ? 'selected' : ''}`}
                          style={{
                            left: Math.min(x, x2),
                            top: Math.min(y, y2),
                            width: Math.abs(x2 - x),
                            height: Math.abs(y2 - y),
                          }}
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
                    return (
                      <span
                        key={`${i}-${pageNo}`}
                        className={
                          tool === 'edit' || tool === 'select' ? 'text-hit' : 'text-hit passive'
                        }
                        style={{
                          ...place(
                            item.transform[4],
                            item.transform[5],
                            item.height * scale * 0.86,
                          ),
                          width: item.width * scale,
                          height: item.height * scale * 1.1,
                          fontSize: item.height * scale,
                        }}
                        onClick={() => beginEdit(i, item)}
                      >
                        {item.str}
                      </span>
                    );
                  })}
                </div>
                {ready &&
                  addedImages.map((im, i) =>
                    im.page === pageNo
                      ? (() => {
                          const [x, y] = toScreen(im.x + im.w / 2, im.y + im.h / 2);
                          return (
                            <div
                              key={`${pageNo}-${i}`}
                              className={`image-frame ${selectedImage === i ? 'selected' : ''}`}
                              style={{
                                left: x - (im.w * scale) / 2,
                                top: y - (im.h * scale) / 2,
                                pointerEvents: tool === 'select' ? 'auto' : 'none',
                                width: im.w * scale,
                                height: im.h * scale,
                                transform: `rotate(${rotation + (im.rotation || 0)}deg)`,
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
                                    <Icon name="right" />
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
                {ready &&
                  (tool === 'select' || tool === 'edit') &&
                  addedTexts.map(
                    (t, index) =>
                      t.page === pageNo && (
                        <button
                          key={index}
                          type="button"
                          className="added-text-hit"
                          title="Изменить добавленный текст"
                          onClick={() => editAddedText(t, index)}
                          style={{
                            ...place(t.x, t.y, t.size * scale * 0.94),
                            font: fontCss(t, t.size * scale),
                          }}
                        >
                          {t.text}
                        </button>
                      ),
                  )}
                {ready && tool === 'text' && newTextPoint && (
                  <textarea
                    ref={newInputRef}
                    className="inline-editor new-text"
                    aria-label="Новый текст на странице"
                    value={textValue}
                    onChange={(e) => setTextValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        addText();
                      }
                    }}
                    style={{
                      ...place(newTextPoint.x, newTextPoint.y, fontSize * scale * 0.94),
                      font: fontCss(format, fontSize * scale),
                      color,
                      textDecoration: format.underline ? 'underline' : 'none',
                      width: Math.max(
                        110,
                        ...textValue
                          .split('\n')
                          .map((l) => l.length * fontSize * scale * 0.85 + 15),
                      ),
                      height: (textValue.split('\n').length * 1.2 + 0.15) * fontSize * scale,
                    }}
                  />
                )}
                {ready &&
                  editing &&
                  editing.page === pageNo &&
                  (() => {
                    return (
                      <textarea
                        className="inline-editor"
                        style={{
                          ...inlineBounds(editing),
                          height:
                            editing.fontSize *
                            scale *
                            (1.2 * editing.text.split('\n').length + 0.1),
                          font: fontCss(editing, editing.fontSize * scale),
                          color: editing.color,
                          background: editing.backgroundColor,
                          textDecoration: editing.underline ? 'underline' : 'none',
                        }}
                        ref={editInputRef}
                        value={editing.text}
                        onChange={(e) =>
                          setEditing((v) => (v ? { ...v, text: e.target.value } : v))
                        }
                        onKeyDown={handleEditKeyDown}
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
          Enter — применить / снять рамку · Esc — отмена · Delete — удалить объект · Ctrl+Z / Y —
          отменить / повторить · Ctrl+S — сохранить
        </span>
      </footer>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Editor />);
