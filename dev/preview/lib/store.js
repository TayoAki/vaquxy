'use strict';
/**
 * Mock store data for the preview server.
 *
 * - Catalogue (products, collections, collection membership) comes from the live store's
 *   public JSON endpoints, fetched with curl (it is preconfigured for the outbound proxy)
 *   and cached under dev/preview/.cache/.
 * - Everything a public endpoint cannot give us (menus, pages, blog, policies) is neutral
 *   placeholder content defined here.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CACHE_DIR = path.join(__dirname, '..', '.cache');
const STORE_ORIGIN = 'https://www.vaquxy.com';
const STORE_HOST = 'www.vaquxy.com';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function warn(msg) {
  process.stderr.write(`[preview] ${msg}\n`);
}

function curl(url, extraArgs = [], encoding = 'utf8') {
  return execFileSync(
    'curl',
    ['-sS', '--fail', '--location', '--max-time', '60', '-A', USER_AGENT, ...extraArgs, url],
    { maxBuffer: 256 * 1024 * 1024, encoding, stdio: ['ignore', 'pipe', 'pipe'] }
  );
}

// Where the catalogue JSON is read from. A fixed directory (fixtures) is never refetched.
let catalogueDir = CACHE_DIR;
let catalogueOffline = false;

function cachedJson(name, urlPath, refresh) {
  const file = path.join(catalogueDir, name);
  if (catalogueOffline) {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  if (!refresh && fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      warn(`cache file ${name} is unreadable (${e.message}); refetching`);
    }
  }
  const text = curl(STORE_ORIGIN + urlPath, ['-H', 'Accept: application/json']);
  const json = JSON.parse(text);
  fs.mkdirSync(catalogueDir, { recursive: true });
  fs.writeFileSync(file, text);
  return json;
}

/** Fetch every page of a `products.json`-style endpoint (250 per page). */
function cachedProductList(name, basePath, refresh) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const suffix = page === 1 ? '' : `.p${page}`;
    const json = cachedJson(
      `${name}${suffix}.json`,
      `${basePath}?limit=250${page > 1 ? `&page=${page}` : ''}`,
      refresh
    );
    const list = (json && json.products) || [];
    all.push(...list);
    if (list.length < 250) break;
  }
  return all;
}

function toCents(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(parseFloat(v) * 100);
  return Number.isFinite(n) ? n : null;
}

function normaliseImage(img, fallbackPosition) {
  if (!img || !img.src) return null;
  return {
    id: img.id || null,
    src: img.src,
    width: img.width || null,
    height: img.height || null,
    alt: img.alt === undefined ? null : img.alt,
    position: img.position || fallbackPosition || 1,
    product_id: img.product_id || null,
    variant_ids: img.variant_ids || [],
    created_at: img.created_at || null,
    updated_at: img.updated_at || null,
  };
}

function normaliseProduct(raw) {
  const images = (raw.images || []).map((im, i) => normaliseImage(im, i + 1)).filter(Boolean);
  const imageById = new Map(images.map((im) => [im.id, im]));
  const variants = (raw.variants || []).map((v, i) => {
    let featured = null;
    if (v.featured_image) featured = imageById.get(v.featured_image.id) || normaliseImage(v.featured_image, 1);
    return {
      id: v.id,
      product_id: raw.id,
      title: v.title,
      option1: v.option1 === undefined ? null : v.option1,
      option2: v.option2 === undefined ? null : v.option2,
      option3: v.option3 === undefined ? null : v.option3,
      sku: v.sku || '',
      requires_shipping: v.requires_shipping !== false,
      taxable: !!v.taxable,
      featured_image: featured,
      available: !!v.available,
      price: toCents(v.price) || 0,
      compare_at_price: toCents(v.compare_at_price),
      grams: v.grams || 0,
      position: v.position || i + 1,
      created_at: v.created_at || null,
      updated_at: v.updated_at || null,
    };
  });
  return {
    id: raw.id,
    title: raw.title || '',
    handle: raw.handle,
    body_html: raw.body_html || '',
    published_at: raw.published_at || null,
    created_at: raw.created_at || null,
    updated_at: raw.updated_at || null,
    vendor: raw.vendor || '',
    product_type: raw.product_type || '',
    tags: Array.isArray(raw.tags)
      ? raw.tags
      : String(raw.tags || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
    variants,
    images,
    options: (raw.options || []).map((o, i) => ({
      name: o.name,
      position: o.position || i + 1,
      values: o.values || [],
    })),
    collectionHandles: [],
  };
}

/**
 * Load the catalogue. Never throws: with no cache and no network the store is simply empty
 * (every page still renders, product/collection URLs 404).
 */
function loadCatalogue({ refresh = false, dir = null } = {}) {
  catalogueDir = dir ? path.resolve(dir) : CACHE_DIR;
  catalogueOffline = !!dir;
  let rawProducts = [];
  let rawCollections = [];
  try {
    rawProducts = cachedProductList('products', '/products.json', refresh);
  } catch (e) {
    warn(`could not load products.json (${firstLine(e)}); the catalogue will be empty`);
  }
  try {
    rawCollections = (cachedJson('collections.json', '/collections.json?limit=250', refresh) || {}).collections || [];
  } catch (e) {
    warn(`could not load collections.json (${firstLine(e)}); there will be no collections`);
  }

  const products = rawProducts.map(normaliseProduct);
  const byHandle = new Map(products.map((p) => [p.handle, p]));
  const byId = new Map(products.map((p) => [String(p.id), p]));
  const variantsById = new Map();
  for (const p of products) for (const v of p.variants) variantsById.set(String(v.id), { product: p, variant: v });

  const collections = [];
  for (const c of rawCollections) {
    let members = [];
    try {
      members = cachedProductList(`collection-${c.handle}`, `/collections/${c.handle}/products.json`, refresh);
    } catch (e) {
      warn(`could not load products of collection "${c.handle}" (${firstLine(e)})`);
    }
    const handles = [];
    for (const m of members) {
      // A product can be in a collection without being in the first page of /products.json.
      if (!byHandle.has(m.handle)) {
        const p = normaliseProduct(m);
        products.push(p);
        byHandle.set(p.handle, p);
        byId.set(String(p.id), p);
        for (const v of p.variants) variantsById.set(String(v.id), { product: p, variant: v });
      }
      handles.push(m.handle);
      byHandle.get(m.handle).collectionHandles.push(c.handle);
    }
    collections.push({
      id: c.id,
      title: c.title || '',
      handle: c.handle,
      description: c.description || '',
      published_at: c.published_at || null,
      updated_at: c.updated_at || null,
      image: c.image ? normaliseImage({ ...c.image, src: c.image.src }, 1) : null,
      productHandles: handles,
      defaultSort: 'manual',
    });
  }

  return {
    products,
    productsByHandle: byHandle,
    productsById: byId,
    variantsById,
    collections,
    collectionsByHandle: new Map(collections.map((c) => [c.handle, c])),
  };
}

function firstLine(e) {
  const s = (e && (e.stderr ? String(e.stderr) : e.message)) || String(e);
  return s.trim().split('\n')[0];
}

/* ------------------------------------------------------------------------------------------
 * Image dimension probing for `shopify://shop_images/<file>` settings.
 * Public JSON does not expose file dimensions, so the first bytes of the file are fetched
 * once and the size is read from the image header. Results are cached on disk. When probing
 * is disabled or fails the caller falls back to 2000x1333.
 * ---------------------------------------------------------------------------------------- */

const META_FILE = path.join(CACHE_DIR, 'image-meta.json');
let imageMeta = null;
const probeFailed = new Set();

function readImageSize(buf) {
  if (!buf || buf.length < 24) return null;
  // PNG
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf.toString('latin1', 0, 3) === 'GIF') {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // WebP
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP' && buf.length >= 30) {
    const kind = buf.toString('latin1', 12, 16);
    if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2;
    while (p + 9 < buf.length) {
      if (buf[p] !== 0xff) {
        p++;
        continue;
      }
      const marker = buf[p + 1];
      if (marker === 0xff) {
        p++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: buf.readUInt16BE(p + 7), height: buf.readUInt16BE(p + 5) };
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        p += 2;
        continue;
      }
      p += 2 + buf.readUInt16BE(p + 2);
    }
  }
  return null;
}

/** @returns {{width:number,height:number}|null} */
function probeImageSize(key, httpsUrl) {
  if (process.env.PREVIEW_NO_PROBE || catalogueOffline) return null;
  if (!imageMeta) {
    try {
      imageMeta = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
    } catch (e) {
      imageMeta = {};
    }
  }
  if (imageMeta[key]) return imageMeta[key];
  if (probeFailed.has(key)) return null;
  try {
    const buf = curl(httpsUrl, ['--max-time', '20', '-r', '0-393215', '-H', 'Accept: image/jpeg,image/png,image/*'], 'buffer');
    const size = readImageSize(buf);
    if (size && size.width > 0 && size.height > 0) {
      imageMeta[key] = size;
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(META_FILE, JSON.stringify(imageMeta, null, 1));
      return size;
    }
    warn(`could not read the dimensions of ${key}; using 2000x1333`);
  } catch (e) {
    warn(`could not fetch ${key} to read its dimensions (${firstLine(e)}); using 2000x1333`);
  }
  probeFailed.add(key);
  return null;
}

/* ------------------------------------------------------------------------------------------
 * Placeholder content (not from the store)
 * ---------------------------------------------------------------------------------------- */

const PLACEHOLDER_NOTE =
  'This is placeholder text supplied by the local preview server. The real content is managed in the Shopify admin.';

function policyBody(title) {
  return (
    `<p>${PLACEHOLDER_NOTE}</p>` +
    `<h2>Overview</h2><p>This section of the ${title.toLowerCase()} would describe the general terms that apply. ` +
    'It is here so that headings, paragraphs and lists in rich text can be checked against the theme styles.</p>' +
    '<h2>Details</h2><ul><li>First placeholder point.</li><li>Second placeholder point.</li><li>Third placeholder point.</li></ul>' +
    '<p>Questions about this policy can be sent through the contact page.</p>'
  );
}

const POLICIES = [
  { key: 'privacy_policy', handle: 'privacy-policy', title: 'Privacy Policy' },
  { key: 'shipping_policy', handle: 'shipping-policy', title: 'Shipping Policy' },
  { key: 'terms_of_service', handle: 'terms-of-service', title: 'Terms of Service' },
  { key: 'refund_policy', handle: 'refund-policy', title: 'Refund Policy' },
].map((p, i) => ({ ...p, id: 9000 + i, url: `/policies/${p.handle}`, body: policyBody(p.title) }));

const PAGES = [
  {
    id: 8001,
    handle: 'contact',
    title: 'Contact',
    template_suffix: 'contact',
    content: '<p>Use the form below to send a message. This paragraph is placeholder page content from the local preview.</p>',
  },
  {
    id: 8002,
    handle: 'sample-page',
    title: 'Sample page',
    template_suffix: '',
    content:
      `<p>${PLACEHOLDER_NOTE}</p>` +
      '<h2>A second-level heading</h2>' +
      '<p>This paragraph exists to show how body copy wraps across several lines. It has no particular meaning and can be replaced with any page created in the admin. A <a href="/collections/all">link to the catalogue</a> is included to check link styling.</p>' +
      '<h3>A third-level heading</h3>' +
      '<ul><li>An unordered list item</li><li>Another list item</li><li>A third list item</li></ul>' +
      '<p>A closing paragraph with <strong>bold</strong> and <em>italic</em> text.</p>' +
      '<table><thead><tr><th>Column A</th><th>Column B</th></tr></thead><tbody><tr><td>Row 1</td><td>Value</td></tr><tr><td>Row 2</td><td>Value</td></tr></tbody></table>',
  },
].map((p) => ({ ...p, url: `/pages/${p.handle}`, author: 'Store admin', published_at: '2026-06-01T09:00:00-04:00' }));

const ARTICLE_BODY =
  `<p>${PLACEHOLDER_NOTE}</p>` +
  '<p>This is the second paragraph of a sample article. It is long enough to show how article text flows on the page, how line height and measure feel, and where images or pull quotes would sit.</p>' +
  '<h2>A section heading</h2>' +
  '<p>Further placeholder copy follows the heading. Nothing here describes a real product, event or person.</p>' +
  '<blockquote><p>A placeholder block quote.</p></blockquote>' +
  '<p>The final paragraph closes the sample article.</p>';

const BLOGS = [
  {
    id: 7001,
    handle: 'news',
    title: 'News',
    url: '/blogs/news',
    articles: [
      { slug: 'sample-article-one', title: 'Sample article one', date: '2026-11-18T10:00:00-05:00', tags: ['Updates'] },
      { slug: 'sample-article-two', title: 'Sample article two', date: '2026-10-07T10:00:00-04:00', tags: ['Updates', 'Guides'] },
      { slug: 'sample-article-three', title: 'Sample article three', date: '2026-09-02T10:00:00-04:00', tags: ['Guides'] },
    ].map((a, i) => ({
      id: 7100 + i,
      slug: a.slug,
      handle: `news/${a.slug}`,
      title: a.title,
      url: `/blogs/news/${a.slug}`,
      author: 'Store admin',
      content: ARTICLE_BODY,
      excerpt: 'A short placeholder excerpt for this sample article.',
      published_at: a.date,
      created_at: a.date,
      updated_at: a.date,
      tags: a.tags,
      image: null,
    })),
  },
];

const MENUS = {
  'main-menu': {
    title: 'Main menu',
    links: [
      { title: 'Home', url: '/' },
      { title: '2FOR100', url: '/collections/2-for-100' },
      { title: 'Hoodies', url: '/collections/hoodies' },
      { title: 'Sweatsuits', url: '/collections/sweatsuits' },
      { title: 'Ready To Wear', url: '/collections/back2school' },
      { title: 'Pants', url: '/collections/bottoms-1' },
      { title: 'Accessories', url: '/collections/accesories' },
    ],
  },
  footer: {
    title: 'Footer menu',
    links: [
      { title: 'Search', url: '/search' },
      { title: 'Contact', url: '/pages/contact' },
    ],
  },
};

const COUNTRIES = [
  { iso_code: 'US', name: 'United States', unit_system: 'imperial', currency: { iso_code: 'USD', symbol: '$', name: 'United States Dollar' } },
  { iso_code: 'CA', name: 'Canada', unit_system: 'metric', currency: { iso_code: 'CAD', symbol: '$', name: 'Canadian Dollar' } },
  { iso_code: 'GB', name: 'United Kingdom', unit_system: 'metric', currency: { iso_code: 'GBP', symbol: '£', name: 'British Pound' } },
  { iso_code: 'AU', name: 'Australia', unit_system: 'metric', currency: { iso_code: 'AUD', symbol: '$', name: 'Australian Dollar' } },
];

const SHOP = {
  id: 72401616985,
  name: 'Vaquxy',
  email: 'vaquxyhelp@gmail.com',
  description: 'Shop now and elevate your style with our exclusive streetwear collection. Limited stock available.',
  domain: STORE_HOST,
  permanent_domain: 'vaquxy.myshopify.com',
  money_format: '${{amount}}',
  money_with_currency_format: '${{amount}} USD',
  currency: 'USD',
  enabled_payment_types: ['visa', 'master', 'american_express', 'discover', 'paypal', 'shopify_pay', 'apple_pay', 'google_pay'],
};

module.exports = {
  CACHE_DIR,
  STORE_ORIGIN,
  STORE_HOST,
  loadCatalogue,
  probeImageSize,
  readImageSize,
  warn,
  POLICIES,
  PAGES,
  BLOGS,
  MENUS,
  COUNTRIES,
  SHOP,
};
