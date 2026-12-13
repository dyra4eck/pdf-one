import { test, expect, chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, rgb } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

async function inputPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([320, 240]);
  const area = { x: 100, y: 60, width: 120, height: 80 };
  page.drawRectangle({ ...area, color: rgb(0, 0, 1) });
  const image = createCanvas(16, 16);
  const ctx = image.getContext('2d');
  ctx.fillStyle = 'red';
  ctx.fillRect(0, 0, 16, 16);
  page.drawImage(await doc.embedPng(image.toBuffer('image/png')), area);
  return Buffer.from(await doc.save());
}

async function openEditor(context) {
  // The extension does not register a service worker. Get its ID from Chromium.
  const popup = context.pages()[0];
  await popup.goto('chrome://extensions/');
  const item = popup.locator('extensions-item').filter({ hasText: 'PDF.ONE' });
  await expect(item).toHaveCount(1);
  const id = await item.getAttribute('id');
  expect(id).toMatch(/^[a-p]{32}$/);
  const origin = 'chrome-extension://' + id;
  await popup.goto(origin + '/popup.html');
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  await expect(popup.locator('.brand small')).toHaveText('Версия ' + version);
  const opened = context.waitForEvent('page');
  await popup.getByRole('button', { name: 'Открыть PDF с компьютера' }).click();
  const editor = await opened;
  await expect(editor).toHaveURL(origin + '/editor.html');
  await expect(editor.locator('.brand small')).toHaveText('Редактор PDF · ' + version);
  return editor;
}

async function checkDownload(path) {
  const doc = await getDocument({ data: new Uint8Array(await readFile(path)) }).promise;
  try {
    expect(doc.numPages).toBe(1);
    const page = await doc.getPage(1);
    const canvas = createCanvas(320, 240);
    await page.render({ canvas, viewport: page.getViewport({ scale: 1 }) }).promise;
    const ctx = canvas.getContext('2d');
    expect([...ctx.getImageData(160, 140, 1, 1).data]).toEqual([0, 0, 255, 255]);
    const text = await page.getTextContent();
    expect(text.items.map((item) => item.str).join('')).toContain('Проверка 123');
    const ink = ctx.getImageData(0, 0, 320, 90).data;
    expect(ink.some((v, i) => i % 4 === 0 && v < 150)).toBe(true);
  } finally {
    await doc.destroy();
  }
}

test('popup → open PDF → hide image → undo → edit → verify downloaded PDF', async ({}, info) => {
  const dist = resolve('dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 960 },
    acceptDownloads: true,
    args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist],
  });
  const errors = [];
  context.on('weberror', (event) => errors.push(event.error().message));
  try {
    const editor = await openEditor(context);
    const button = (name) => editor.getByRole('button', { name });
    const chooser = editor.waitForEvent('filechooser');
    await button('Открыть PDF').click();
    await (
      await chooser
    ).setFiles({
      name: 'sample.pdf',
      mimeType: 'application/pdf',
      buffer: await inputPdf(),
    });
    const preview = editor.locator('canvas.pdf-page');
    const center = () =>
      preview.evaluate((canvas) => [
        ...canvas.getContext('2d').getImageData(canvas.width / 2, (canvas.height * 140) / 240, 1, 1)
          .data,
      ]);
    const red = [255, 0, 0, 255];
    const blue = [0, 0, 255, 255];
    await expect.poll(center).toEqual(red);
    const hide = async () => {
      await editor.getByTitle('Выбрать встроенное изображение').click();
      await button('Удалить изображение').click();
      await expect.poll(center).toEqual(blue);
    };
    await hide();
    await button(/Отменить/).click();
    await expect.poll(center).toEqual(red);
    await hide();
    await button(/Новый текст/).click();
    await editor.getByPlaceholder('Введите текст…').fill('Проверка 123');
    await editor.locator('canvas.overlay').click({ position: { x: 40, y: 60 } });
    await button('Разместить текст').click();
    await expect(editor.locator('footer.status')).toContainText('Текст размещён');

    const pending = editor.waitForEvent('download');
    await button('Скачать PDF').click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe('sample-edited.pdf');
    const path = info.outputPath('result.pdf');
    await download.saveAs(path);
    await checkDownload(path);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

async function withEditor(buffer, check) {
  const dist = resolve('dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 960 },
    args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist],
  });
  const errors = [];
  context.on('weberror', (e) => errors.push(e.error().message));
  try {
    const editor = await openEditor(context);
    await editor
      .locator('input[accept="application/pdf,.pdf"]')
      .setInputFiles({ name: 'test.pdf', mimeType: 'application/pdf', buffer });
    await expect(editor.locator('canvas.pdf-page')).toBeVisible();
    await expect(editor.getByRole('button', { name: 'Скачать PDF' })).toBeEnabled();
    await check(editor);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}

async function saved(editor, check) {
  const pending = editor.waitForEvent('download');
  await editor.keyboard.press('Control+s');
  const download = await pending;
  const doc = await getDocument({
    standardFontDataUrl: resolve('dist/standard_fonts') + '/',
    data: new Uint8Array(await readFile(await download.path())),
  }).promise;
  try {
    await check(doc);
  } finally {
    await doc.destroy();
  }
}

test('follow browser theme, type on canvas, rotate edited pages and undo', async () => {
  await withEditor(await inputPdf(), async (e) => {
    const button = (name) => e.getByRole('button', { name });
    for (const colorScheme of ['dark', 'light']) {
      await e.emulateMedia({ colorScheme });
      await expect(e.locator('html')).toHaveAttribute('data-theme', colorScheme);
    }
    await button('Новый текст').click();
    await e.locator('canvas.overlay').click({ position: { x: 40, y: 65 } });
    const input = e.locator('.new-text');
    await expect(input).toBeFocused();
    await input.fill('Пример');
    await input.press('Control+b');
    await input.press('Control+i');
    await input.press('Control+u');
    await expect(input).toHaveCSS('font-weight', '700');
    await input.press('Enter');
    await button('Выбор').click();
    await e.getByTitle('Изменить добавленный текст').click();
    await expect(input).toHaveValue('Пример');
    await input.fill('Пример 2');
    await input.press('Enter');
    await button('Повернуть страницу').click();
    const canvas = e.locator('canvas.pdf-page');
    await expect(canvas).toHaveAttribute('width', '300');
    await e.keyboard.press('Control+z');
    await expect(canvas).toHaveAttribute('width', '400');
    await e.keyboard.press('Control+Shift+z');
    await expect(canvas).toHaveAttribute('width', '300');
    await button('Повернуть все страницы').click();
    await expect(canvas).toHaveAttribute('width', '400');
    await saved(e, async (doc) => {
      const page = await doc.getPage(1);
      expect(page.rotate).toBe(180);
      expect((await page.getTextContent()).items.map((i) => i.str)).toContain('Пример 2');
    });
  });
});

test('edit a bold digit without obscuring neighbouring cells', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([320, 240]);
  const font = await doc.embedFont('Times-Bold');
  for (let i = 0; i < 3; i++) {
    page.drawRectangle({
      x: 100 + i * 16,
      y: 95,
      width: 16,
      height: 20,
      borderWidth: 1,
      borderColor: rgb(0, 0, 0),
    });
    page.drawText(String(i + 1), { font, size: 12, x: 105 + i * 16, y: 101 });
  }
  await withEditor(Buffer.from(await doc.save()), async (e) => {
    await e.getByRole('button', { name: 'Изменить текст' }).click();
    await e.locator('.text-hit').filter({ hasText: /^2$/ }).click();
    const input = e.locator('.inline-editor');
    await expect(input).toHaveCSS('font-weight', '700');
    expect((await input.boundingBox()).width).toBeLessThan(20);
    await input.fill('7');
    await input.press('Enter');
    await saved(e, async (pdf) => {
      const p = await pdf.getPage(1);
      const canvas = createCanvas(640, 480);
      await p.render({ canvas, viewport: p.getViewport({ scale: 2 }) }).promise;
      const ctx = canvas.getContext('2d');
      for (const x of [116, 132])
        expect(ctx.getImageData(x * 2, 270, 1, 1).data[0]).toBeLessThan(50);
      expect(ctx.getImageData(243, 279, 1, 1).data[0]).toBeGreaterThan(230);
      expect((await p.getTextContent()).items.some((i) => i.str === '7')).toBeTruthy();
    });
  });
});

test('turn embedded and imported images, append a page and keep distinct thumbnails', async () => {
  await withEditor(await inputPdf(), async (e) => {
    const button = (name) => e.getByRole('button', { name });
    await button(/Изображение 1 ·/).click();
    await button('Переместить или повернуть').click();
    await button('Вправо на 90°').click();
    await expect(e.locator('.image-frame')).toHaveCSS('transform', 'matrix(0, 1, -1, 0, 0, 0)');
    const image = createCanvas(20, 10);
    const ctx = image.getContext('2d');
    ctx.fillStyle = 'lime';
    ctx.fillRect(0, 0, 20, 10);
    const file = { name: 'green.png', mimeType: 'image/png', buffer: image.toBuffer('image/png') };
    await e.locator('input[accept="image/png,image/jpeg"]').setInputFiles(file);
    await button('Развернуть на 180°').click();
    await expect(e.locator('.image-frame.selected')).toHaveCSS(
      'transform',
      'matrix(-1, 0, 0, -1, 0, 0)',
    );
    await e.locator('input[multiple]').setInputFiles(file);
    await expect(e.locator('.thumb-preview img')).toHaveCount(2);
    await e.locator('.thumb-select').last().click();
    await expect(e.locator('canvas.pdf-page')).toHaveAttribute('width', '745');
    const urls = await e
      .locator('.thumb-preview img')
      .evaluateAll((imgs) => imgs.map((img) => img.src));
    expect(urls[0]).not.toBe(urls[1]);
    await saved(e, async (doc) => expect(doc.numPages).toBe(2));
  });
});
