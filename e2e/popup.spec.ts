import { test, expect, chromium, BrowserContext } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import os from 'os';
import http from 'http';
import type { AddressInfo } from 'net';

const EXTENSION_PATH = path.resolve(process.cwd(), 'dist');

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>zh</title>
<style>button { box-shadow: 0 2px 0 rgb(255, 0, 0) !important; }</style></head>
<body style="font-size:48px;line-height:2;letter-spacing:5px;padding:80px">
<p id="zh">你好世界</p>
<p id="away" style="margin-top:200px">english only no han here</p>
</body></html>`;

let context: BrowserContext;
let tmpDataDir: string;
let server: http.Server;
let baseUrl: string;

test.beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE_HTML);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-popup-'));
  context = await chromium.launchPersistentContext(tmpDataDir, {
    headless: process.env.E2E_HEADED !== '1',
    channel: 'chromium',
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
    ],
  });

  let [background] = context.serviceWorkers();
  if (!background) {
    background = await context.waitForEvent('serviceworker');
  }
});

test.afterAll(async () => {
  await context.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

test('hovering Chinese text shows the definition popup', async () => {
  const page = await context.newPage();
  await page.goto(baseUrl);

  const zh = page.locator('#zh');
  await expect(zh).toBeVisible();
  const box = (await zh.boundingBox())!;

  // Move over the first character; a second nudge guarantees a mousemove
  // with movement so the content script's caret detection fires.
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.move(box.x + 12, box.y + box.height / 2);

  const popup = page.locator('#chinese-hover-popup');
  await expect(popup).toBeVisible({ timeout: 15000 });
  await expect(popup.locator('.popup-word')).toHaveText(/你/);
  // Mandarin + Cantonese sections both render
  await expect(popup.locator('.definition-section')).toHaveCount(2);

  await page.close();
});

test('opening Used in lists words that contain the one on screen', async () => {
  const page = await context.newPage();
  await page.goto(baseUrl);

  const box = (await page.locator('#zh').boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.move(box.x + 12, box.y + box.height / 2);

  const popup = page.locator('#chinese-hover-popup');
  await popup.getByRole('button', { name: 'Used in' }).click({ timeout: 15000 });
  const chip = popup.locator('.popup-containing button').first();
  await expect(chip.locator('.popup-etymology-component-def')).toHaveText(/\S/);

  await page.close();
});

test("the page's styles do not reach the popup", async () => {
  const page = await context.newPage();
  await page.goto(baseUrl);

  const box = (await page.locator('#zh').boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.move(box.x + 12, box.y + box.height / 2);

  const study = page.locator('#chinese-hover-popup .popup-study');
  await expect(study).toBeVisible({ timeout: 15000 });
  await expect(study).toHaveCSS('box-shadow', 'none');
  await expect(study).toHaveCSS('letter-spacing', 'normal');

  await page.close();
});

test('moving the mouse away hides the popup', async () => {
  const page = await context.newPage();
  await page.goto(baseUrl);

  const box = (await page.locator('#zh').boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.move(box.x + 12, box.y + box.height / 2);
  await expect(page.locator('#chinese-hover-popup')).toBeVisible({ timeout: 15000 });

  // Let any in-flight lookup settle: the lookup is an async message
  // round-trip, so a still-pending response could otherwise re-create the
  // popup right after we dismiss it (a race only reachable at machine speed,
  // not human hover speed).
  await page.waitForTimeout(1000);

  // Move onto the non-Chinese paragraph. (A bare corner is not enough:
  // caretRangeFromPoint snaps to the nearest text, so the cursor must be
  // over real non-Han text to clear detection.) Popup node is removed.
  const away = (await page.locator('#away').boundingBox())!;
  await page.mouse.move(away.x + 10, away.y + away.height / 2);
  await page.mouse.move(away.x + 14, away.y + away.height / 2);
  await expect(page.locator('#chinese-hover-popup')).toHaveCount(0, { timeout: 15000 });

  await page.close();
});

test('the popup fits a window narrower than its usual width', async () => {
  const page = await context.newPage();
  await page.setViewportSize({ width: 340, height: 700 });
  await page.goto(baseUrl);

  const box = (await page.locator('#zh').boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.move(box.x + 12, box.y + box.height / 2);
  const popup = page.locator('#chinese-hover-popup');
  await expect(popup).toBeVisible({ timeout: 15000 });

  const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
  const popupBox = (await popup.boundingBox())!;
  expect(popupBox.x).toBeGreaterThanOrEqual(0);
  expect(popupBox.x + popupBox.width).toBeLessThanOrEqual(viewportWidth);

  await page.close();
});
