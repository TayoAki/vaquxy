#!/usr/bin/env node
'use strict';
/**
 * Screenshot a page of the local theme preview with Playwright (Chromium).
 *
 *   node dev/preview/screenshot.js <url-path> <out.png> [width=1440] [height=900] [full|viewport] [options]
 *
 * Options (all optional):
 *   --add=<variant id>[:qty]   put a variant in the cart first (repeatable)
 *   --click=<css selector>     click an element before the capture (repeatable, in order)
 *   --selector=<css selector>  capture only this element
 *   --wait=<ms>                extra wait before the capture
 *   --scale=<n>                device pixel ratio (default 1)
 *   --mobile / --desktop       force touch + mobile viewport emulation on/off (default: on below 600px wide)
 *   --animations               leave CSS animations running (default: frozen, for stable captures)
 *
 * The preview server is used at $PREVIEW_URL (default http://localhost:4173). When nothing is
 * listening there, a temporary server is started for the duration of the capture.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

function usage(code) {
  console.error('Usage: node dev/preview/screenshot.js <url-path> <out.png> [width=1440] [height=900] [full|viewport] [--add=<variant>[:qty]] [--click=<selector>] [--selector=<selector>] [--wait=<ms>] [--scale=<n>] [--mobile|--desktop] [--animations]');
  process.exit(code);
}

function parseArgs(argv) {
  const positional = [];
  const opts = { add: [], click: [], wait: 0, scale: 1, animations: false };
  for (const a of argv) {
    if (a === '--help' || a === '-h') usage(0);
    else if (a.startsWith('--add=')) opts.add.push(a.slice(6));
    else if (a.startsWith('--click=')) opts.click.push(a.slice(8));
    else if (a.startsWith('--selector=')) opts.selector = a.slice(11);
    else if (a.startsWith('--wait=')) opts.wait = Number(a.slice(7)) || 0;
    else if (a.startsWith('--scale=')) opts.scale = Number(a.slice(8)) || 1;
    else if (a === '--mobile') opts.mobile = true;
    else if (a === '--desktop') opts.mobile = false;
    else if (a === '--animations') opts.animations = true;
    else if (a.startsWith('--')) {
      console.error(`Unknown option: ${a}`);
      usage(1);
    } else positional.push(a);
  }
  if (positional.length < 2) usage(1);
  opts.target = positional[0];
  opts.out = path.resolve(positional[1]);
  opts.width = parseInt(positional[2], 10) || 1440;
  opts.height = parseInt(positional[3], 10) || 900;
  opts.mode = positional[4] || 'full';
  if (opts.mode !== 'full' && opts.mode !== 'viewport') {
    console.error(`The fifth argument must be "full" or "viewport" (got "${opts.mode}")`);
    usage(1);
  }
  if (opts.mobile === undefined) opts.mobile = opts.width < 600;
  return opts;
}

function isListening(base) {
  return new Promise((resolve) => {
    const req = http.get(new URL('/favicon.ico', base), (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(3000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let base = process.env.PREVIEW_URL || 'http://localhost:4173';
  let ownServer = null;
  const absolute = /^https?:\/\//i.test(opts.target);

  if (!absolute && !(await isListening(base))) {
    if (process.env.PREVIEW_URL) throw new Error(`Nothing is listening at ${base}`);
    const { createServer } = require('./server');
    ownServer = createServer({ port: 0, themeRoot: process.env.PREVIEW_THEME_ROOT || path.resolve(__dirname, '..', '..'), refresh: false, quiet: true });
    await new Promise((resolve, reject) => ownServer.once('error', reject).listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${ownServer.address().port}`;
  }
  const url = absolute ? opts.target : new URL(opts.target.startsWith('/') ? opts.target : `/${opts.target}`, base).href;

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: opts.width, height: opts.height },
      deviceScaleFactor: opts.scale,
      isMobile: opts.mobile,
      hasTouch: opts.mobile,
    });
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      // "Failed to load resource" is already reported, with its URL, by the response listener.
      if (/^Failed to load resource/.test(msg.text())) return;
      problems.push(`console error: ${msg.text()}`);
    });
    page.on('requestfailed', (req) => {
      const failure = req.failure();
      if (failure && !/ERR_ABORTED/.test(failure.errorText)) problems.push(`request failed: ${req.url()} (${failure.errorText})`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400 && res.url() !== url) problems.push(`HTTP ${res.status()}: ${res.url()}`);
    });

    for (const spec of opts.add) {
      const [id, qty] = spec.split(':');
      const res = await context.request.post(new URL('/cart/add.js', url).href, { data: { id: Number(id) || id, quantity: Number(qty) || 1 } });
      if (!res.ok()) console.error(`--add=${spec}: ${res.status()} ${await res.text()}`);
    }

    const response = await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.evaluate(() => document.fonts.ready);

    if (opts.mode === 'full' && !opts.selector) {
      // Scroll through the page once so lazy images load and scroll-triggered content appears.
      await page.evaluate(async () => {
        const pause = (ms) => new Promise((r) => setTimeout(r, ms));
        const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
        for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 200; y += step, i++) {
          window.scrollTo(0, y);
          await pause(60);
        }
        window.scrollTo(0, document.documentElement.scrollHeight);
        await pause(100);
        window.scrollTo(0, 0);
      });
    }
    for (const selector of opts.click) {
      await page.click(selector, { timeout: 10000 });
      await page.waitForTimeout(400);
    }
    // Wait for images that are now loading (bounded: a dead image URL must not block the capture).
    await page
      .evaluate(
        () =>
          Promise.race([
            Promise.all(
              Array.from(document.images)
                .filter((img) => img.currentSrc && !img.complete)
                .map(
                  (img) =>
                    new Promise((resolve) => {
                      img.addEventListener('load', resolve, { once: true });
                      img.addEventListener('error', resolve, { once: true });
                    })
                )
            ),
            new Promise((resolve) => setTimeout(resolve, 15000)),
          ])
      )
      .catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150 + opts.wait);

    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    const shot = { path: opts.out, animations: opts.animations ? 'allow' : 'disabled' };
    if (opts.selector) await page.locator(opts.selector).first().screenshot(shot);
    else await page.screenshot({ ...shot, fullPage: opts.mode === 'full' });

    const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, vw: window.innerWidth }));
    const broken = await page.evaluate(() =>
      Array.from(document.images)
        .filter((img) => img.currentSrc && img.complete && img.naturalWidth === 0)
        .map((img) => img.currentSrc)
    );
    console.log(`saved ${opts.out} (${opts.mode}, viewport ${opts.width}x${opts.height}, page ${size.w}x${size.h}, HTTP ${response ? response.status() : '?'})`);
    if (size.w > size.vw) console.error(`note: the page is wider than the viewport (${size.w}px > ${size.vw}px): horizontal overflow`);
    for (const src of Array.from(new Set(broken))) console.error(`broken image: ${src}`);
    for (const p of Array.from(new Set(problems))) console.error(p);
  } finally {
    await browser.close();
    if (ownServer) ownServer.close();
  }
}

main().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});
