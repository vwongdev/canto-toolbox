import { test, expect, chromium, BrowserContext } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import os from 'os';
import http from 'http';
import type { AddressInfo } from 'net';

const EXTENSION_PATH = path.resolve(process.cwd(), 'dist');

let context: BrowserContext;
let tmpDataDir: string;
let server: http.Server;
let baseUrl: string;
let extensionId: string;

test.beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><p id="site">distraction</p></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-gate-'));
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
  extensionId = background.url().split('/')[2]!;
});

test.afterAll(async () => {
  await context.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

test('a listed site is covered by a review until the session is finished', async () => {
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/src/settings/settings.html`);
  await setup.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.sync.clear();
    await chrome.storage.local.set({ 'word:你好': { count: 5, firstSeen: 1, lastSeen: 2 } });
    await chrome.storage.sync.set({ settings: { distractionSites: ['127.0.0.1'] } });
  });
  await setup.close();

  const page = await context.newPage();
  await page.goto(baseUrl);

  const gate = page.locator('iframe[src*="flashcards.html?gate=1"]');
  await expect(gate).toBeVisible({ timeout: 15000 });
  await expect(gate).toHaveCSS('opacity', '1');

  const review = page.frameLocator('iframe[src*="flashcards.html?gate=1"]');
  await expect(review.locator('#card-front')).toContainText('你好', { timeout: 15000 });
  await expect(review.locator('.stats-link').first()).toBeHidden();

  await review.locator('#show-answer-btn').click();
  // Playwright's input actions wait on the frame the unlock removes, so the
  // rating key is dispatched inside the frame. The unlock can still remove it
  // before the call returns, which is the outcome checked below.
  await review.locator('body').evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
  }).catch((error: Error) => {
    if (!error.message.includes('Frame was detached')) throw error;
  });

  await expect(gate).toHaveCount(0);
  await expect(page.locator('#site')).toBeVisible();

  await page.close();
});

test('a listed site with nothing to review opens without the cover ever showing', async () => {
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/src/settings/settings.html`);
  await setup.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.sync.clear();
    await chrome.storage.sync.set({ settings: { distractionSites: ['127.0.0.1'] } });
  });
  await setup.close();

  const page = await context.newPage();
  await page.addInitScript(() => {
    const seen = { covered: false, shown: false };
    Object.assign(window, { gateSeen: seen });
    new MutationObserver(() => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[src*="gate=1"]');
      if (!frame) return;
      seen.covered = true;
      if (frame.style.getPropertyValue('opacity') !== '0') seen.shown = true;
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.goto(baseUrl);

  const seen = () => page.evaluate(() => (window as unknown as { gateSeen: { covered: boolean; shown: boolean } }).gateSeen);
  await expect.poll(async () => (await seen()).covered, { timeout: 15000 }).toBe(true);
  await expect(page.locator('iframe[src*="gate=1"]')).toHaveCount(0, { timeout: 15000 });
  expect((await seen()).shown).toBe(false);

  await page.close();
});
