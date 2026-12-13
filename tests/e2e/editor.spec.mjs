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
