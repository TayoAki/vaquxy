#!/usr/bin/env node
'use strict';
/**
 * Local preview server for the Shopify theme at the repository root.
 *
 *   node dev/preview/server.js [port] [--theme <dir>] [--catalogue <dir>] [--refresh] [--quiet]
 *
 * Every request re-reads the theme files, so edits show up on reload. This is an
 * approximation of Shopify's renderer for layout and visual work, not a replacement for a
 * real store preview (see README.md).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { App, Runtime, errorBox } = require('./lib/theme');
const { Cart, CartError } = require('./lib/cart');
const { escapeHtml } = require('./lib/liquid');
const D = require('./lib/drops');
const S = require('./lib/store');

/* ------------------------------------------------------------------------------------------
 * Command line
 * ---------------------------------------------------------------------------------------- */
function parseArgs(argv) {
  const opts = {
    port: Number(process.env.PORT) || 4173,
    themeRoot: process.env.PREVIEW_THEME_ROOT || path.resolve(__dirname, '..', '..'),
    catalogueDir: process.env.PREVIEW_CATALOGUE_DIR || null,
    refresh: false,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--theme') opts.themeRoot = path.resolve(argv[++i] || '.');
    else if (a.startsWith('--theme=')) opts.themeRoot = path.resolve(a.slice(8));
    else if (a === '--catalogue') opts.catalogueDir = path.resolve(argv[++i] || '.');
    else if (a.startsWith('--catalogue=')) opts.catalogueDir = path.resolve(a.slice(12));
    else if (a === '--port') opts.port = Number(argv[++i]);
    else if (a.startsWith('--port=')) opts.port = Number(a.slice(7));
    else if (a === '--refresh') opts.refresh = true;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (/^\d+$/.test(a)) opts.port = Number(a);
    else {
      console.error(`Unknown argument: ${a}`);
      opts.help = true;
    }
  }
  return opts;
}

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

/* ------------------------------------------------------------------------------------------
 * Request bodies
 * ---------------------------------------------------------------------------------------- */
function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** `a[b][]=1` style pairs → nested object (the way Rails/Shopify reads form fields). */
function nest(pairs) {
  const out = {};
  for (const [rawKey, value] of pairs) {
    const head = rawKey.match(/^[^[\]]+/);
    if (!head) continue;
    const keys = [head[0]];
    const re = /\[([^\]]*)\]/g;
    let m;
    while ((m = re.exec(rawKey))) keys.push(m[1]);
    let node = out;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const last = i === keys.length - 1;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') break;
      if (last) {
        if (key === '' && Array.isArray(node)) node.push(value);
        else if (key !== '') node[key] = value;
      } else {
        const wantsArray = keys[i + 1] === '';
        if (node[key] === undefined || node[key] === null || typeof node[key] !== 'object') node[key] = wantsArray ? [] : {};
        node = node[key];
      }
    }
  }
  return out;
}

function parseMultipart(buffer, boundary) {
  const pairs = [];
  const text = buffer.toString('latin1');
  for (const part of text.split(`--${boundary}`)) {
    const split = part.indexOf('\r\n\r\n');
    if (split < 0) continue;
    const head = part.slice(0, split);
    const name = head.match(/name="([^"]*)"/i);
    if (!name || /filename="/i.test(head)) continue; // uploaded files are ignored
    const body = part.slice(split + 4).replace(/\r\n$/, '');
    pairs.push([Buffer.from(name[1], 'latin1').toString('utf8'), Buffer.from(body, 'latin1').toString('utf8')]);
  }
  return pairs;
}

async function parseBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const buffer = await readBody(req);
  if (!buffer.length) return {};
  const type = String(req.headers['content-type'] || '');
  if (/json/i.test(type)) {
    try {
      const data = JSON.parse(buffer.toString('utf8'));
      return data && typeof data === 'object' ? data : {};
    } catch (e) {
      throw Object.assign(new Error(`Invalid JSON body: ${e.message}`), { status: 400 });
    }
  }
  const boundary = type.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (/multipart\/form-data/i.test(type) && boundary) return nest(parseMultipart(buffer, boundary[1] || boundary[2]));
  return nest(Array.from(new URLSearchParams(buffer.toString('utf8'))));
}

/* ------------------------------------------------------------------------------------------
 * Server
 * ---------------------------------------------------------------------------------------- */
function createServer(opts) {
  const store = S.loadCatalogue({ refresh: opts.refresh, dir: opts.catalogueDir || null });
  const app = new App({ themeRoot: opts.themeRoot, previewDir: opts.previewDir || __dirname, store });

  function send(res, status, body, headers = {}) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Length': buf.length, ...headers });
    res.end(res.req && res.req.method === 'HEAD' ? undefined : buf);
  }
  const sendHtml = (res, status, html) => send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8' });
  const sendJson = (res, status, data) => send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' });
  const redirect = (res, location) => send(res, 303, `Redirecting to ${location}`, { Location: location, 'Content-Type': 'text/plain; charset=utf-8' });

  /** One cart per browser, keyed by a cookie; forgotten when the server stops. */
  function cartFor(req, res) {
    const cookie = String(req.headers.cookie || '').match(/(?:^|;\s*)preview_cart=([a-f0-9]{16,64})/);
    let token = cookie ? cookie[1] : null;
    if (!token || !app.carts.has(token)) {
      token = token || crypto.randomBytes(16).toString('hex');
      app.carts.set(token, new Cart(store));
      if (app.carts.size > 500) app.carts.delete(app.carts.keys().next().value);
      res.setHeader('Set-Cookie', `preview_cart=${token}; Path=/; SameSite=Lax`);
    }
    return app.carts.get(token);
  }

  function runtimeFor(req, cart, target) {
    const host = req.headers.host || `localhost:${opts.port}`;
    const url = new URL(target, `http://${host}`);
    return new Runtime(app, { path: url.pathname, search: url.search, origin: `http://${host}`, host, cart });
  }

  function refererPath(req) {
    const ref = req.headers.referer;
    if (!ref) return null;
    try {
      const u = new URL(ref);
      return u.pathname + u.search;
    } catch (e) {
      return null;
    }
  }

  function sectionList(value) {
    const list = Array.isArray(value) ? value : String(value || '').split(',');
    return list.map((s) => String(s).trim()).filter(Boolean);
  }
  function renderSections(rt, ids) {
    const out = {};
    for (const id of ids) out[id] = rt.renderSectionById(id);
    return out;
  }
  /** Bundled section rendering for the Cart API (`sections` + `sections_url`). */
  function bundledSections(req, cart, body) {
    const ids = sectionList(body.sections);
    if (!ids.length) return null;
    let target = typeof body.sections_url === 'string' && body.sections_url.startsWith('/') ? body.sections_url : refererPath(req) || '/';
    if (target.startsWith('//')) target = '/';
    return renderSections(runtimeFor(req, cart, target), ids);
  }

  function serveAsset(res, name) {
    let decoded;
    try {
      decoded = decodeURIComponent(name);
    } catch (e) {
      decoded = name;
    }
    const rel = `assets/${decoded}`;
    const abs = app.resolve(rel);
    const assetsDir = path.join(app.themeRoot, 'assets') + path.sep;
    if (!abs || !abs.startsWith(assetsDir)) return send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
    const type = MIME[path.extname(decoded).toLowerCase()] || 'application/octet-stream';
    try {
      if (fs.statSync(abs).isFile()) return send(res, 200, fs.readFileSync(abs), { 'Content-Type': type });
    } catch (e) {
      /* fall through to the .liquid variant */
    }
    const liquidSource = app.readThemeFile(`${rel}.liquid`);
    if (liquidSource !== null) {
      try {
        const rt = new Runtime(app, { path: '/', search: '', origin: '', host: '', cart: new Cart(store) });
        const parsed = app.parse(liquidSource, `${rel}.liquid`);
        const body = app.engine.renderSync(parsed.templates, {}, { globals: { __rt: rt, settings: rt.globalSettings(), shop: rt.shopObject() } });
        return send(res, 200, body, { 'Content-Type': type });
      } catch (e) {
        S.warn(`Liquid error in ${rel}.liquid: ${e.message.split('\n')[0]}`);
        return send(res, 500, `/* Liquid error in ${rel}.liquid: ${e.message} */`, { 'Content-Type': type });
      }
    }
    app.warnOnce(`asset-404:${rel}`, `requested asset does not exist: ${rel}`);
    return send(res, 404, `Not found: ${rel}`, { 'Content-Type': 'text/plain; charset=utf-8' });
  }

  function suggestJson(rt) {
    const ps = rt.predictiveSearchObject();
    const money = (cents) => (cents / 100).toFixed(2);
    const products = ps.resources.products.map((drop) => {
      const p = store.productsByHandle.get(drop.handle);
      const stats = D.priceStats(p);
      const img = p.images[0] || null;
      return {
        available: stats.available,
        body: p.body_html,
        compare_at_price_max: money(stats.compare_at_price_max || 0),
        compare_at_price_min: money(stats.compare_at_price_min || 0),
        handle: p.handle,
        id: p.id,
        image: img ? D.httpsUrl(img.src) : null,
        price: money(stats.price),
        price_max: money(stats.price_max),
        price_min: money(stats.price_min),
        tags: p.tags,
        title: p.title,
        type: p.product_type,
        url: `/products/${p.handle}`,
        variants: [],
        vendor: p.vendor,
        featured_image: img
          ? { alt: img.alt || p.title, aspect_ratio: img.width && img.height ? img.width / img.height : null, height: img.height, url: D.httpsUrl(img.src), width: img.width }
          : { alt: null, aspect_ratio: null, height: null, url: null, width: null },
      };
    });
    return {
      resources: {
        results: {
          products,
          collections: ps.resources.collections.map((c) => ({ handle: c.handle, id: c.id, title: c.title, url: c.url, body: c.description, published_at: c.published_at })),
          pages: ps.resources.pages.map((p) => ({ handle: p.handle, id: p.id, title: p.title, url: p.url, body: p.content, published_at: p.published_at })),
          articles: ps.resources.articles.map((a) => ({ handle: a.handle, id: a.id, title: a.title, url: a.url, body: a.content, published_at: a.published_at })),
          queries: ps.resources.queries,
        },
      },
    };
  }

  function statusPage() {
    const link = (href, label) => `<li><a href="${escapeHtml(href)}">${escapeHtml(label || href)}</a></li>`;
    const pages = ['/', '/collections', '/collections/all', '/cart', '/search?q=tee', '/pages/contact', '/pages/sample-page', '/blogs/news', '/policies/refund-policy',
      '/account/login', '/account/register', '/account', '/account/addresses', '/account/orders/sample-order', '/password', '/gift_cards/1/sample', '/this-page-does-not-exist'];
    const first = S.BLOGS[0] && S.BLOGS[0].articles[0];
    if (first) pages.splice(10, 0, first.url);
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Theme preview</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:32px;max-width:1100px}h1{font-size:20px}h2{font-size:15px;margin-top:28px}ul{columns:3;padding-left:18px}pre{background:#f4f4f4;padding:12px;white-space:pre-wrap}</style></head><body>
<h1>Theme preview</h1>
<p>Theme: <code>${escapeHtml(app.themeRoot)}</code><br>Catalogue: ${store.products.length} products, ${store.collections.length} collections (cached in <code>dev/preview/.cache</code>).</p>
<h2>Pages</h2><ul>${pages.map((p) => link(p)).join('')}</ul>
<h2>Collections</h2><ul>${store.collections.map((c) => link(`/collections/${c.handle}`, `${c.title} (${c.productHandles.length})`)).join('')}</ul>
<h2>Products</h2><ul>${store.products.map((p) => link(`/products/${p.handle}`, p.title)).join('')}</ul>
<h2>Warnings since the server started (${app.warnings.length})</h2><pre>${escapeHtml(app.warnings.join('\n') || 'none')}</pre>
</body></html>`;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const query = url.searchParams;
    let m;

    if (method !== 'GET' && method !== 'POST') return send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD, POST' });

    /* ---- static ---- */
    if (method === 'GET' && (m = pathname.match(/^\/assets\/(.+)$/))) return serveAsset(res, m[1]);
    if (method === 'GET' && pathname === '/favicon.ico') return send(res, 204, '');
    if (method === 'GET' && pathname === '/__preview') return sendHtml(res, 200, statusPage());

    const cart = cartFor(req, res);
    const wantsJson =
      /\.js(on)?$/.test(pathname) ||
      /json/i.test(String(req.headers.accept || '')) ||
      /json/i.test(String(req.headers['content-type'] || '')) ||
      String(req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest';
    const bare = pathname.replace(/\.js(on)?$/, '').replace(/(.)\/+$/, '$1');

    /* ---- product / collection JSON ---- */
    if (method === 'GET' && (m = pathname.match(/^\/(?:collections\/[^/]+\/)?products\/([^/]+)\.(js|json)$/))) {
      const product = store.productsByHandle.get(decodeURIComponent(m[1]));
      if (!product) return sendJson(res, 404, { status: 404, message: 'Not Found', description: 'Not Found' });
      return sendJson(res, 200, m[2] === 'js' ? D.productJson(product, { ajax: true }) : { product: D.productJson(product) });
    }
    if (method === 'GET' && (m = pathname.match(/^\/collections\/([^/]+)\/products\.json$/))) {
      const rt = runtimeFor(req, cart, '/');
      const record = rt.collectionRecord(decodeURIComponent(m[1]));
      if (!record) return sendJson(res, 404, { status: 404, message: 'Not Found' });
      const products = record.productHandles.map((h) => store.productsByHandle.get(h)).filter(Boolean);
      return sendJson(res, 200, { products: products.map((p) => D.productJson(p)) });
    }

    /* ---- cart API ---- */
    if (bare === '/cart' && method === 'GET' && /\.js(on)?$/.test(pathname)) return sendJson(res, 200, cart.toJSON());
    if ((m = bare.match(/^\/cart\/(add|change|update|clear)$/))) {
      const action = m[1];
      const body = { ...Object.fromEntries(query), ...(await parseBody(req)) };
      const ajax = wantsJson;
      try {
        let payload;
        if (action === 'add') {
          if (body.items !== undefined) {
            const items = Array.isArray(body.items) ? body.items : Object.values(body.items || {});
            const snapshot = cart.lines.map((l) => ({ ...l }));
            try {
              payload = { items: items.map((item) => cart.add(item || {})) };
            } catch (e) {
              cart.lines = snapshot; // all or nothing
              throw e;
            }
          } else {
            payload = cart.add(body);
          }
        } else if (action === 'change') payload = cart.change(body);
        else if (action === 'update') payload = cart.update(body);
        else payload = cart.clear();
        if (!ajax) return redirect(res, action === 'add' || !refererPath(req) ? '/cart' : refererPath(req));
        const sections = bundledSections(req, cart, body);
        if (sections) payload = { ...payload, sections };
        return sendJson(res, 200, payload);
      } catch (e) {
        if (!(e instanceof CartError)) throw e;
        if (!ajax) return redirect(res, '/cart');
        return sendJson(res, e.status, e.toJSON());
      }
    }
    if (pathname === '/cart' && method === 'POST') {
      const body = await parseBody(req);
      try {
        if (body.updates !== undefined || body.note !== undefined || body.attributes !== undefined) cart.update(body);
      } catch (e) {
        if (!(e instanceof CartError)) throw e;
      }
      return redirect(res, refererPath(req) || '/');
    }
    if (pathname === '/checkout' || pathname.startsWith('/checkouts/')) {
      return sendHtml(
        res,
        200,
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Checkout (not available in the preview)</title></head>' +
          '<body style="font:16px/1.5 system-ui,sans-serif;margin:48px"><h1>Checkout is not part of the local preview</h1>' +
          '<p>Shopify hosts the checkout; the theme does not render it.</p><p><a href="/cart">Back to the cart</a></p></body></html>'
      );
    }

    /* ---- forms that Shopify answers with a redirect ---- */
    if (method === 'POST') {
      const body = await parseBody(req);
      const back = refererPath(req) || '/';
      const withFlag = (target, flag, hash) => {
        const u = new URL(target, 'http://localhost');
        u.searchParams.set(flag, 'true');
        return `${u.pathname}${u.search}${hash}`;
      };
      if (pathname === '/localization') {
        const to = typeof body.return_to === 'string' && body.return_to.startsWith('/') && !body.return_to.startsWith('//') ? body.return_to : back;
        return redirect(res, to);
      }
      if (pathname === '/contact') {
        return redirect(res, withFlag(back, body.form_type === 'customer' ? 'customer_posted' : 'contact_posted', '#contact_form'));
      }
      if (pathname === '/account/login' || pathname === '/account') return redirect(res, '/account');
      if (pathname === '/password') return redirect(res, '/');
      return redirect(res, back);
    }
    if (pathname === '/account/logout') return redirect(res, '/');

    /* ---- predictive search / recommendations ---- */
    if (bare === '/search/suggest') {
      const rt = runtimeFor(req, cart, `/search/suggest${url.search}`);
      const sectionId = query.get('section_id');
      if (sectionId && !/\.json$/.test(pathname)) {
        const html = rt.renderSectionById(sectionId);
        if (html === null) return send(res, 404, `Section not found: ${sectionId}`, { 'Content-Type': 'text/plain; charset=utf-8' });
        return sendHtml(res, 200, html);
      }
      return sendJson(res, 200, suggestJson(rt));
    }
    if (bare === '/recommendations/products') {
      const rt = runtimeFor(req, cart, `/recommendations/products${url.search}`);
      const sectionId = query.get('section_id');
      if (sectionId && !/\.json$/.test(pathname)) {
        const html = rt.renderSectionById(sectionId);
        if (html === null) return send(res, 404, `Section not found: ${sectionId}`, { 'Content-Type': 'text/plain; charset=utf-8' });
        return sendHtml(res, 200, html);
      }
      const rec = rt.recommendationsObject();
      return sendJson(res, 200, { intent: rec.intent, products: rec.products.map((p) => D.productJson(store.productsByHandle.get(p.handle), { ajax: true })) });
    }

    /* ---- pages ---- */
    const rt = runtimeFor(req, cart, pathname + url.search);
    if (query.has('sections')) return sendJson(res, 200, renderSections(rt, sectionList(query.get('sections'))));
    if (query.has('section_id')) {
      const html = rt.renderSectionById(query.get('section_id'));
      if (html === null) return send(res, 404, `Section not found: ${query.get('section_id')}`, { 'Content-Type': 'text/plain; charset=utf-8' });
      return sendHtml(res, 200, html);
    }
    const page = rt.renderPage();
    return sendHtml(res, page.status, page.html);
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    res.req = req;
    handle(req, res)
      .catch((err) => {
        const status = err && err.status ? err.status : 500;
        if (status === 500) console.error(`[preview] ${req.method} ${req.url} failed:\n${(err && err.stack) || err}`);
        if (res.headersSent) return res.end();
        const body = `<!doctype html><html><head><meta charset="utf-8"><title>Preview error</title></head><body>${errorBox(err, `the preview server (${req.method} ${req.url})`)}</body></html>`;
        const buf = Buffer.from(body, 'utf8');
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
        res.end(buf);
      })
      .finally(() => {
        if (!opts.quiet && !req.url.startsWith('/assets/')) console.log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
      });
  });
  server.app = app;
  return server;
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    console.log('Usage: node dev/preview/server.js [port] [--theme <dir>] [--catalogue <dir>] [--refresh] [--quiet]\n' +
      '  port         port to listen on (default 4173, or $PORT)\n' +
      '  --theme      theme folder to render (default: the repository root)\n' +
      '  --catalogue  folder with products.json / collections.json to use instead of the store catalogue\n' +
      '  --refresh    download the store catalogue again instead of using dev/preview/.cache\n' +
      '  --quiet      do not log requests');
    process.exit(opts.help ? 0 : 1);
  }
  const server = createServer(opts);
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${opts.port} is already in use. Pass another port: node dev/preview/server.js 4174` : err.message);
    process.exit(1);
  });
  server.listen(opts.port, () => {
    const store = server.app.store;
    console.log(`Theme preview: http://localhost:${server.address().port}/  (index of pages: /__preview)`);
    console.log(`Theme: ${server.app.themeRoot}`);
    console.log(`Catalogue: ${store.products.length} products, ${store.collections.length} collections`);
  });
}

module.exports = { createServer, parseArgs };
