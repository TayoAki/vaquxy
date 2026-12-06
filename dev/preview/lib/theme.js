'use strict';
/**
 * Theme rendering: reads the theme files from disk on every request (no caching), builds
 * the Liquid global objects for the requested URL and renders JSON templates, section
 * groups, static sections and layouts the way Shopify's Online Store 2.0 renderer does.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createEngine, preprocess, MissingPartial, escapeHtml, str } = require('./liquid');
const D = require('./drops');
const S = require('./store');

const SECTION_TAGS = new Set(['div', 'section', 'header', 'footer', 'aside', 'article', 'main', 'nav', 'span']);
const IGNORED_SETTING_KEYS = new Set(['sections', 'blocks', 'content_for_index', 'checkout_logo_image']);

/* ------------------------------------------------------------------------------------------
 * App: everything that lives for the lifetime of the server
 * ---------------------------------------------------------------------------------------- */
class App {
  constructor({ themeRoot, previewDir, store }) {
    this.themeRoot = path.resolve(themeRoot);
    this.previewDir = previewDir;
    this.store = store;
    this.parsingFile = null;
    this.renderingFile = null;
    this.warned = new Set();
    this.warnings = [];
    this.missingLogged = new Set();
    this.carts = new Map();
    this.shopImages = new Map();
    this.engine = createEngine(this);
  }

  warnOnce(key, message) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.warnings.push(message);
    S.warn(message);
  }

  resolve(rel) {
    const abs = path.resolve(this.themeRoot, rel);
    if (abs !== this.themeRoot && !abs.startsWith(this.themeRoot + path.sep)) return null;
    return abs;
  }
  themeFileExists(rel) {
    const abs = this.resolve(rel);
    try {
      return !!abs && fs.statSync(abs).isFile();
    } catch (e) {
      return false;
    }
  }
  /** @returns {string|null} file contents, or null when the file does not exist */
  readThemeFile(rel) {
    const abs = this.resolve(rel);
    if (!abs) return null;
    try {
      return fs.readFileSync(abs, 'utf8');
    } catch (e) {
      return null;
    }
  }
  /** @returns {{data?:any, missing?:boolean, error?:Error}} */
  readJson(rel) {
    const text = this.readThemeFile(rel);
    if (text === null) return { missing: true };
    try {
      // Shopify writes a /* ... */ banner at the top of generated JSON files.
      return { data: JSON.parse(text.replace(/^﻿?\s*\/\*[\s\S]*?\*\/\s*/, '')) };
    } catch (e) {
      return { error: new Error(`Invalid JSON in ${rel}: ${e.message}`) };
    }
  }

  parse(source, rel) {
    const pre = preprocess(source);
    const previous = this.parsingFile;
    this.parsingFile = rel;
    try {
      return { templates: this.engine.parse(pre.source, rel), schema: pre.schema, schemaError: pre.schemaError };
    } finally {
      this.parsingFile = previous;
    }
  }

  loadSnippet(name) {
    if (typeof name !== 'string' || !name) throw new MissingPartial(null);
    const rel = `snippets/${name.replace(/\.liquid$/, '')}.liquid`;
    const source = this.readThemeFile(rel);
    if (source === null) throw new MissingPartial(rel);
    this.missingLogged.delete(rel);
    return this.parse(source, rel).templates;
  }

  /** HTML comment for a missing theme file; logs one line until the file shows up. */
  missingFile(rel, rt) {
    if (!rel) return '<!-- preview: app block / non-snippet render target not rendered -->';
    if (!this.missingLogged.has(rel)) {
      this.missingLogged.add(rel);
      S.warn(`missing ${rel}${rt && rt.currentFile ? ` (referenced from ${rt.currentFile})` : ''}`);
    }
    return `<!-- preview: missing ${rel} -->`;
  }

  shopFileUrl(filename) {
    return `${S.STORE_ORIGIN}/cdn/shop/files/${String(filename).split('/').map(encodeURIComponent).join('/')}`;
  }

  /** Image record for a `shopify://shop_images/<file>` setting value. */
  shopImage(filename) {
    if (!this.shopImages.has(filename)) {
      const url = this.shopFileUrl(filename);
      const size = S.probeImageSize(filename, url) || { width: 2000, height: 1333 };
      this.shopImages.set(filename, { id: null, src: url, width: size.width, height: size.height, alt: '', position: null, variant_ids: [] });
    }
    return this.shopImages.get(filename);
  }

  overrides() {
    const file = path.join(this.previewDir, 'overrides.json');
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') this.warnOnce(`overrides:${e.message}`, `overrides.json ignored: ${e.message}`);
      return {};
    }
  }
}

/* ------------------------------------------------------------------------------------------
 * Search helpers
 * ---------------------------------------------------------------------------------------- */
function searchWords(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
function matchScore(terms, title, extra) {
  const titleWords = searchWords(title);
  const extraWords = searchWords(extra);
  let score = 0;
  for (const term of terms) {
    if (titleWords.some((w) => w.startsWith(term))) score += 2;
    else if (extraWords.some((w) => w.startsWith(term))) score += 1;
    else return 0;
  }
  return score;
}

function errorBox(err, file) {
  const message = (err && err.message) || String(err);
  const context = err && typeof err.context === 'string' ? `\n${err.context}` : '';
  return (
    '<pre class="preview-liquid-error" style="all:initial;display:block;box-sizing:border-box;margin:8px;padding:12px 16px;' +
    'background:#fff0f0;color:#b00020;border:2px solid #b00020;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;' +
    'white-space:pre-wrap;word-break:break-word;text-align:left;position:relative;z-index:2147483000">' +
    escapeHtml(`Liquid error in ${file}\n${message}${context}`) +
    '</pre>'
  );
}

function numericId(text) {
  const hex = crypto.createHash('md5').update(text).digest('hex').slice(0, 10);
  return String(10000000000000 + (parseInt(hex, 16) % 89999999999999));
}

/* ------------------------------------------------------------------------------------------
 * Runtime: one per request
 * ---------------------------------------------------------------------------------------- */
class Runtime {
  /**
   * @param app {App}
   * @param req {{path:string, search?:string, origin:string, host:string, cart:object}}
   */
  constructor(app, req) {
    this.app = app;
    this.shopData = S.SHOP;
    const search = req.search || '';
    const params = new URLSearchParams(search);
    const query = {};
    for (const [k, v] of params) query[k] = v;
    let decoded = req.path;
    try {
      decoded = decodeURIComponent(req.path);
    } catch (e) {
      /* keep the raw path */
    }
    this.request = {
      rawPath: req.path,
      path: decoded.length > 1 ? decoded.replace(/\/+$/, '') : decoded,
      search,
      params,
      query,
      origin: req.origin,
      host: req.host,
    };
    this.cart = req.cart;
    this.imageMeta = new Map();
    this.currentFile = null;
    this.currentSectionId = null;
    this.layoutOverride = undefined;
    this._products = new Map();
    this._collections = new Map();
    this._memo = {};
    this.overrides = app.overrides();
    this.page = this.route();
  }

  /* ---- catalogue access ---------------------------------------------------------------- */
  productDrop(p) {
    if (!this._products.has(p.handle)) this._products.set(p.handle, new D.ProductDrop(p, this));
    return this._products.get(p.handle);
  }
  product(handle) {
    const p = this.app.store.productsByHandle.get(String(handle).replace(/^shopify:\/\/products\//, ''));
    return p ? this.productDrop(p) : null;
  }
  collectionRecord(handle) {
    const store = this.app.store;
    if (store.collectionsByHandle.has(handle)) return store.collectionsByHandle.get(handle);
    if (handle === 'all') {
      if (!store.allCollection) {
        store.allCollection = {
          id: 1,
          title: 'Products',
          handle: 'all',
          description: '',
          published_at: null,
          image: null,
          productHandles: store.products.map((p) => p.handle),
          defaultSort: 'title-ascending',
        };
      }
      return store.allCollection;
    }
    return null;
  }
  collection(handle) {
    handle = String(handle).replace(/^shopify:\/\/collections\//, '');
    if (!this._collections.has(handle)) {
      const record = this.collectionRecord(handle);
      const view = record && this.page && this.page.collectionHandle === handle ? this.page.collectionView : null;
      this._collections.set(handle, record ? new D.CollectionDrop(record, this, view) : null);
    }
    return this._collections.get(handle);
  }
  selectedVariantFor(p) {
    if (!this.page || this.page.productHandle !== p.handle) return null;
    return this.request.query.variant || null;
  }
  shopFileUrl(name) {
    return this.app.shopFileUrl(name);
  }
  imageFromSetting(value) {
    if (!value || typeof value !== 'string') return null;
    const m = value.match(/^shopify:\/\/shop_images\/(.+)$/);
    if (m) return new D.ImageDrop(this.app.shopImage(m[1]));
    if (/^(https?:)?\/\//.test(value)) return new D.ImageDrop({ src: value, width: 2000, height: 1333, alt: '' });
    return new D.ImageDrop(this.app.shopImage(value));
  }

  /* ---- content objects ----------------------------------------------------------------- */
  pageObject(handle) {
    const h = String(handle).replace(/^shopify:\/\/pages\//, '');
    const p = S.PAGES.find((x) => x.handle === h);
    if (!p) return null;
    return {
      object_type: 'page',
      id: p.id,
      title: p.title,
      handle: p.handle,
      url: p.url,
      content: p.content,
      author: p.author,
      published_at: p.published_at,
      template_suffix: p.template_suffix || '',
      metafields: D.NIL_LOOKUP,
    };
  }
  articleObject(blog, a) {
    return {
      object_type: 'article',
      id: a.id,
      title: a.title,
      handle: a.handle,
      url: a.url,
      content: a.content,
      excerpt: a.excerpt,
      excerpt_or_content: a.excerpt || a.content,
      author: a.author,
      user: { first_name: 'Store', last_name: 'admin', name: a.author, bio: null, email: null, homepage: null, image: null, account_owner: true },
      image: null,
      published_at: a.published_at,
      created_at: a.created_at,
      updated_at: a.updated_at,
      tags: a.tags,
      comments: [],
      comments_count: 0,
      'comments_enabled?': false,
      'moderated?': false,
      comment_post_url: `${a.url}/comments`,
      template_suffix: '',
      metafields: D.NIL_LOOKUP,
    };
  }
  blogObject(handle, tag) {
    const h = String(handle).replace(/^shopify:\/\/blogs\//, '');
    const b = S.BLOGS.find((x) => x.handle === h);
    if (!b) return null;
    let articles = b.articles.map((a) => this.articleObject(b, a));
    const allTags = D.uniq(b.articles.flatMap((a) => a.tags)).sort();
    if (tag) articles = articles.filter((a) => a.tags.some((t) => D.handleize(t) === D.handleize(tag)));
    return {
      object_type: 'blog',
      id: b.id,
      title: b.title,
      handle: b.handle,
      url: b.url,
      articles,
      articles_count: articles.length,
      all_tags: allTags,
      tags: D.uniq(articles.flatMap((a) => a.tags)).sort(),
      'comments_enabled?': false,
      'moderated?': false,
      next_article: null,
      previous_article: null,
      template_suffix: '',
      metafields: D.NIL_LOOKUP,
    };
  }
  articleByHandle(full) {
    const [blogHandle, slug] = String(full).replace(/^shopify:\/\/articles\//, '').split('/');
    const b = S.BLOGS.find((x) => x.handle === blogHandle);
    const a = b && b.articles.find((x) => x.slug === slug);
    return a ? this.articleObject(b, a) : null;
  }

  resolveUrl(value) {
    return String(value).replace(/^shopify:\/\//, '/');
  }

  linkObject(def) {
    const url = this.resolveUrl(def.url || '#');
    const here = this.request.path;
    const pathOnly = url.split(/[?#]/)[0].replace(/(.)\/+$/, '$1');
    const current = pathOnly === here;
    const active = current || (pathOnly !== '/' && pathOnly.startsWith('/') && here.startsWith(`${pathOnly}/`));
    const links = (def.links || []).map((l) => this.linkObject(l));
    let type = 'http_link';
    let object = null;
    let m;
    if (pathOnly === '/') type = 'frontpage_link';
    else if (pathOnly === '/collections/all') type = 'catalog_link';
    else if (pathOnly === '/collections') type = 'collections_link';
    else if ((m = pathOnly.match(/^\/collections\/([^/]+)$/))) {
      type = 'collection_link';
      object = this.collection(m[1]);
    } else if ((m = pathOnly.match(/^\/products\/([^/]+)$/))) {
      type = 'product_link';
      object = this.product(m[1]);
    } else if ((m = pathOnly.match(/^\/pages\/([^/]+)$/))) {
      type = 'page_link';
      object = this.pageObject(m[1]);
    } else if ((m = pathOnly.match(/^\/blogs\/([^/]+)$/))) {
      type = 'blog_link';
      object = this.blogObject(m[1]);
    } else if (pathOnly.startsWith('/policies/')) type = 'policy_link';
    else if (pathOnly === '/search') type = 'search_link';
    const levels = links.length ? 1 + Math.max(...links.map((l) => l.levels)) : 0;
    return {
      title: def.title,
      url,
      handle: D.handleize(def.title),
      type,
      object,
      active,
      current,
      child_active: links.some((l) => l.active || l.child_active),
      child_current: links.some((l) => l.current || l.child_current),
      links,
      levels,
    };
  }
  linklist(handle) {
    const menus = { ...S.MENUS, ...(this.overrides.linklists || {}) };
    const def = menus[handle];
    if (!def) return null;
    const links = (def.links || []).map((l) => this.linkObject(l));
    return {
      handle,
      title: def.title || handle,
      links,
      levels: links.length ? 1 + Math.max(...links.map((l) => l.levels)) : 0,
    };
  }

  /* ---- translations -------------------------------------------------------------------- */
  locale() {
    if (this._memo.locale === undefined) {
      const res = this.app.readJson('locales/en.default.json');
      if (res.missing) this.app.warnOnce('locale-missing', 'locales/en.default.json does not exist yet: every translation is reported as missing');
      if (res.error) this.app.warnOnce(`locale:${res.error.message}`, res.error.message);
      else if (!res.missing) this.app.warned.delete('locale-missing');
      this._memo.locale = res.data || {};
    }
    return this._memo.locale;
  }
  translate(key, params = {}) {
    let node = this.locale();
    for (const part of key.split('.')) node = node && typeof node === 'object' ? node[part] : undefined;
    if (node && typeof node === 'object' && params.count !== undefined) {
      const count = Number(D.primitive(params.count));
      node = count === 1 && node.one !== undefined ? node.one : node.other !== undefined ? node.other : node.one;
    }
    if (typeof node !== 'string') {
      if (params.default !== undefined) return str(params.default);
      this.app.warnOnce(`t:${key}`, `translation missing: en.${key}${this.currentFile ? ` (used in ${this.currentFile})` : ''}`);
      return `translation missing: en.${key}`;
    }
    const html = /_html$/.test(key) || /\.html$/.test(key);
    const out = node.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (all, name) => (name in params ? str(params[name]) : ''));
    // The result (text and interpolated values) is HTML-escaped unless the key ends in _html,
    // in which case nothing is escaped: themes pass markup such as `time_tag` output into
    // `_html` translations.
    return html ? out : escapeHtml(out);
  }

  /* ---- urls ---------------------------------------------------------------------------- */
  pageUrl(page) {
    const params = new URLSearchParams(this.request.search);
    for (const k of ['page', 'sections', 'section_id', 'sections_url']) params.delete(k);
    params.append('page', String(page));
    return `${this.request.rawPath}?${params.toString()}`;
  }
  currentTags() {
    return (this.page && this.page.tags) || [];
  }
  tagBaseUrl() {
    const page = this.page || {};
    if (page.blogHandle) return `/blogs/${page.blogHandle}/tagged`;
    return `/collections/${page.collectionHandle || 'all'}`;
  }

  /* ---- routing ------------------------------------------------------------------------- */
  route() {
    const p = this.request.path;
    const q = this.request.query;
    const store = this.app.store;
    const shop = this.shopData;
    const notFound = () => ({ template: '404', pageType: '404', title: '404 Not Found', status: 404 });
    let m;

    if (p === '/') return { template: 'index', pageType: 'index', title: shop.name, description: shop.description };

    if ((m = p.match(/^\/collections\/([^/]+)\/products\/([^/]+)$/)) || (m = p.match(/^\/products\/([^/]+)$/))) {
      const handle = m[2] || m[1];
      const prod = store.productsByHandle.get(handle);
      if (!prod) return notFound();
      const page = { template: 'product', pageType: 'product', title: prod.title, productHandle: handle, handle };
      if (m[2]) page.collectionHandle = m[1];
      page.description = D.stripHtml(prod.body_html).replace(/\s+/g, ' ').trim().slice(0, 320) || null;
      return page;
    }

    if (p === '/collections') return { template: 'list-collections', pageType: 'list-collections', title: 'Collections' };

    if ((m = p.match(/^\/collections\/([^/]+)(?:\/([^/]+))?$/))) {
      const record = this.collectionRecord(m[1]);
      if (!record) return notFound();
      const sortBy = D.SORT_OPTIONS.some((o) => o.value === q.sort_by) ? q.sort_by : '';
      const tags = m[2] ? m[2].split('+').filter(Boolean) : [];
      return {
        template: 'collection',
        pageType: 'collection',
        title: record.title,
        description: D.stripHtml(record.description).trim() || null,
        collectionHandle: record.handle,
        collectionView: { sortBy, tags, filters: this.buildFilters(record) },
        tags,
        handle: record.handle,
      };
    }

    if (p === '/cart') return { template: 'cart', pageType: 'cart', title: 'Your Shopping Cart' };
    if (p === '/search') return { template: 'search', pageType: 'search', title: 'Search', isSearch: true };

    if ((m = p.match(/^\/pages\/([^/]+)$/))) {
      const page = this.pageObject(m[1]);
      if (!page) return notFound();
      let suffix = '';
      for (const candidate of [page.handle, page.template_suffix]) {
        if (candidate && this.templateExists(`page.${candidate}`)) {
          suffix = candidate;
          break;
        }
      }
      return { template: 'page', suffix, pageType: 'page', title: page.title, pageObject: page, handle: page.handle };
    }

    if ((m = p.match(/^\/policies\/([^/]+)$/))) {
      const policy = S.POLICIES.find((x) => x.handle === m[1]);
      if (!policy) return notFound();
      return {
        template: 'page',
        pageType: 'policy',
        title: policy.title,
        handle: policy.handle,
        pageObject: {
          object_type: 'page',
          id: policy.id,
          title: policy.title,
          handle: policy.handle,
          url: policy.url,
          content: policy.body,
          author: '',
          published_at: null,
          template_suffix: '',
          metafields: D.NIL_LOOKUP,
        },
      };
    }

    if ((m = p.match(/^\/blogs\/([^/]+)(?:\/tagged\/([^/]+))?$/))) {
      const blog = this.blogObject(m[1], m[2]);
      if (!blog) return notFound();
      return { template: 'blog', pageType: 'blog', title: blog.title, blogHandle: blog.handle, blogObject: blog, tags: m[2] ? [m[2]] : [], handle: blog.handle };
    }
    if ((m = p.match(/^\/blogs\/([^/]+)\/([^/]+)$/))) {
      const blog = this.blogObject(m[1]);
      const article = this.articleByHandle(`${m[1]}/${m[2]}`);
      if (!blog || !article) return notFound();
      return {
        template: 'article',
        pageType: 'article',
        title: article.title,
        description: article.excerpt,
        blogHandle: blog.handle,
        blogObject: blog,
        articleObject: article,
        handle: article.handle,
      };
    }

    if (p === '/account/login') return { template: 'customers/login', pageType: 'customers/login', title: 'Account' };
    if (p === '/account/register') return { template: 'customers/register', pageType: 'customers/register', title: 'Create Account' };
    if (p === '/account') return { template: 'customers/account', pageType: 'customers/account', title: 'Account', customer: true };
    if (p === '/account/addresses') return { template: 'customers/addresses', pageType: 'customers/addresses', title: 'Addresses', customer: true };
    if (/^\/account\/orders\/[^/]+$/.test(p)) return { template: 'customers/order', pageType: 'customers/order', title: 'Order #1001', customer: true, order: true };
    if (/^\/account\/activate(\/.*)?$/.test(p)) return { template: 'customers/activate_account', pageType: 'customers/activate_account', title: 'Activate Account' };
    if (/^\/account\/reset(\/.*)?$/.test(p)) return { template: 'customers/reset_password', pageType: 'customers/reset_password', title: 'Reset Account Password' };
    if (p === '/password') return { template: 'password', pageType: 'password', title: shop.name, layout: 'password' };
    if (/^\/gift_cards\/[^/]+(\/[^/]+)?$/.test(p)) return { template: 'gift_card', pageType: 'gift_card', title: "Here's your gift card!", giftCard: true };

    if (p === '/recommendations/products') {
      const prod = store.productsById.get(String(q.product_id || ''));
      const page = { template: 'product', pageType: 'product', title: prod ? prod.title : shop.name, recommendations: true };
      if (prod) {
        page.productHandle = prod.handle;
        page.handle = prod.handle;
      }
      return page;
    }
    if (p === '/search/suggest') return { template: 'search', pageType: 'search', title: 'Search', predictive: true };

    return notFound();
  }

  templateExists(name) {
    return this.app.themeFileExists(`templates/${name}.json`) || this.app.themeFileExists(`templates/${name}.liquid`);
  }

  /* ---- storefront filtering (opt-in emulation) ----------------------------------------- */
  buildFilters(record) {
    const enabled = this.request.query.preview_filters === '1' || this.overrides.filters === true;
    if (!enabled) return null;
    const store = this.app.store;
    const all = record.productHandles.map((h) => store.productsByHandle.get(h)).filter(Boolean);
    const params = this.request.params;
    const base = this.request.rawPath;
    const urlWith = (mutate) => {
      const next = new URLSearchParams(this.request.search);
      for (const k of ['page', 'sections', 'section_id']) next.delete(k);
      mutate(next);
      const qs = next.toString();
      return qs ? `${base}?${qs}` : base;
    };
    const removeValue = (next, name, value) => {
      const kept = next.getAll(name).filter((v) => v !== value);
      next.delete(name);
      kept.forEach((v) => next.append(name, v));
    };
    const tests = [];
    const list = [];

    const listFilter = (label, paramName, valuesOf, presentation = 'text') => {
      const active = params.getAll(paramName);
      const counts = new Map();
      for (const p of all) for (const v of new Set(valuesOf(p))) counts.set(v, (counts.get(v) || 0) + 1);
      if (!counts.size) return;
      const values = Array.from(counts.keys()).map((v) => ({
        label: v === '1' && paramName.endsWith('availability') ? 'In stock' : v === '0' && paramName.endsWith('availability') ? 'Out of stock' : v,
        value: v,
        count: counts.get(v),
        active: active.includes(v),
        param_name: paramName,
        swatch: null,
        url_to_add: urlWith((n) => n.append(paramName, v)),
        url_to_remove: urlWith((n) => removeValue(n, paramName, v)),
      }));
      if (active.length) tests.push((p) => valuesOf(p).some((v) => active.includes(v)));
      list.push({
        label,
        param_name: paramName,
        type: 'list',
        presentation,
        operator: 'OR',
        values,
        active_values: values.filter((v) => v.active),
        inactive_values: values.filter((v) => !v.active),
        url_to_remove: urlWith((n) => n.delete(paramName)),
        min_value: null,
        max_value: null,
        range_max: null,
        'false_value': null,
        'true_value': null,
      });
    };

    listFilter('Availability', 'filter.v.availability', (p) => D.uniq(p.variants.map((v) => (v.available ? '1' : '0'))));

    const prices = all.flatMap((p) => p.variants.map((v) => v.price));
    if (prices.length) {
      const gte = params.get('filter.v.price.gte');
      const lte = params.get('filter.v.price.lte');
      const min = gte !== null && gte !== '' ? Math.round(parseFloat(gte) * 100) : null;
      const max = lte !== null && lte !== '' ? Math.round(parseFloat(lte) * 100) : null;
      if (min !== null || max !== null) {
        tests.push((p) => p.variants.some((v) => (min === null || v.price >= min) && (max === null || v.price <= max)));
      }
      list.push({
        label: 'Price',
        param_name: 'filter.v.price',
        type: 'price_range',
        presentation: 'text',
        operator: 'AND',
        values: [],
        active_values: [],
        inactive_values: [],
        min_value: { value: min, param_name: 'filter.v.price.gte', label: 'Min', active: min !== null, count: 0, url_to_add: base, url_to_remove: base },
        max_value: { value: max, param_name: 'filter.v.price.lte', label: 'Max', active: max !== null, count: 0, url_to_add: base, url_to_remove: base },
        range_max: Math.max(...prices),
        url_to_remove: urlWith((n) => {
          n.delete('filter.v.price.gte');
          n.delete('filter.v.price.lte');
        }),
      });
    }

    const optionNames = D.uniq(all.flatMap((p) => p.options.map((o) => o.name.toLowerCase()))).filter((n) => n === 'size' || n === 'color');
    for (const name of optionNames) {
      listFilter(name[0].toUpperCase() + name.slice(1), `filter.v.option.${name}`, (p) => {
        const opt = p.options.find((o) => o.name.toLowerCase() === name);
        return opt ? opt.values : [];
      }, name === 'color' ? 'swatch' : 'text');
    }

    return { list, test: (p) => tests.every((t) => t(p)) };
  }

  /* ---- settings ------------------------------------------------------------------------ */
  resolveSetting(def, raw) {
    if (raw === undefined) raw = def.default;
    const blank = raw === undefined || raw === null || raw === '';
    switch (def.type) {
      case 'color':
        return blank ? null : D.ColorDrop.from(raw) || raw;
      case 'image_picker':
        return blank ? null : this.imageFromSetting(raw);
      case 'collection':
        return blank ? null : this.collection(raw);
      case 'product':
        return blank ? null : this.product(raw);
      case 'page':
        return blank ? null : this.pageObject(raw);
      case 'blog':
        return blank ? null : this.blogObject(raw);
      case 'article':
        return blank ? null : this.articleByHandle(raw);
      case 'collection_list':
        return (Array.isArray(raw) ? raw : []).map((h) => this.collection(h)).filter(Boolean);
      case 'product_list':
        return (Array.isArray(raw) ? raw : []).map((h) => this.product(h)).filter(Boolean);
      case 'link_list':
        return blank ? null : this.linklist(raw);
      case 'url':
        return blank ? null : this.resolveUrl(raw);
      case 'checkbox':
        return raw === true || raw === 'true';
      case 'richtext':
      case 'inline_richtext':
      case 'html':
        return blank ? (raw === '' ? '' : null) : String(raw).replace(/(href|src)=(["'])shopify:\/\//g, '$1=$2/');
      case 'liquid':
        if (blank) return raw === '' ? '' : null;
        try {
          return this.app.engine.parseAndRenderSync(String(raw), {}, { globals: this._memo.globals || {} });
        } catch (e) {
          return errorBox(e, `"liquid" setting ${def.id}`);
        }
      case 'font_picker': {
        if (blank) return null;
        const m = String(raw).match(/^(.*)_([ni])(\d)$/);
        const family = (m ? m[1] : String(raw)).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        return { family, fallback_families: 'sans-serif', style: m && m[2] === 'i' ? 'italic' : 'normal', weight: m ? Number(m[3]) * 100 : 400, 'system?': false, baseline_ratio: 0, variants: [] };
      }
      default:
        return raw === undefined ? null : raw;
    }
  }
  resolveSettings(defs, values, where) {
    const out = {};
    const known = new Set();
    for (const def of defs || []) {
      if (!def || !def.id) continue;
      known.add(def.id);
      out[def.id] = this.resolveSetting(def, values ? values[def.id] : undefined);
    }
    for (const [k, v] of Object.entries(values || {})) {
      if (known.has(k) || IGNORED_SETTING_KEYS.has(k)) continue;
      out[k] = v;
      this.app.warnOnce(`setting:${where}:${k}`, `setting "${k}" in ${where} is not defined in the schema (Shopify would ignore or reject it)`);
    }
    return out;
  }
  settingsData() {
    if (this._memo.settingsData === undefined) {
      const res = this.app.readJson('config/settings_data.json');
      if (res.error) this.app.warnOnce(`settings_data:${res.error.message}`, res.error.message);
      const data = res.data || {};
      let current = data.current || {};
      if (typeof current === 'string') current = (data.presets && data.presets[current]) || {};
      this._memo.settingsData = current;
    }
    return this._memo.settingsData;
  }
  globalSettings() {
    if (!this._memo.settings) {
      const schemaRes = this.app.readJson('config/settings_schema.json');
      if (schemaRes.error) this.app.warnOnce(`settings_schema:${schemaRes.error.message}`, schemaRes.error.message);
      const defs = (Array.isArray(schemaRes.data) ? schemaRes.data : []).flatMap((group) => group.settings || []);
      let values = { ...this.settingsData() };
      if (this.overrides.settings && typeof this.overrides.settings === 'object') values = { ...values, ...this.overrides.settings };
      const inline = this.request.query.preview_settings;
      if (inline) {
        try {
          values = { ...values, ...JSON.parse(inline) };
        } catch (e) {
          this.app.warnOnce(`preview_settings:${inline}`, `?preview_settings ignored (not valid JSON): ${e.message}`);
        }
      }
      this._memo.settings = this.resolveSettings(defs, values, 'config/settings_data.json');
    }
    return this._memo.settings;
  }

  /* ---- global objects ------------------------------------------------------------------ */
  cartObject() {
    const json = this.cart.toJSON();
    const store = this.app.store;
    const items = json.items.map((item, i) => {
      const hit = store.variantsById.get(String(item.variant_id));
      const product = this.productDrop(hit.product);
      const variant = product.variants.find((v) => v.id === item.variant_id);
      return {
        ...item,
        product,
        variant,
        image: (variant && variant.featured_image) || product.featured_image,
        url_to_remove: `/cart/change?line=${i + 1}&quantity=0`,
        discount_allocations: [],
        unit_price: null,
        unit_price_measurement: null,
        selling_plan_allocation: null,
        fulfillment_service: 'manual',
        message: '',
        item_components: [],
        tax_lines: [],
        quantity_rule: { min: 1, max: null, increment: 1 },
      };
    });
    const cart = {
      item_count: json.item_count,
      total_price: json.total_price,
      original_total_price: json.original_total_price,
      items_subtotal_price: json.items_subtotal_price,
      total_discount: 0,
      total_weight: json.total_weight,
      checkout_charge_amount: json.total_price,
      items,
      note: json.note,
      attributes: json.attributes,
      currency: { iso_code: 'USD', symbol: '$', name: 'United States Dollar' },
      cart_level_discount_applications: [],
      discount_applications: [],
      discounts: [],
      discount_codes: [],
      requires_shipping: json.requires_shipping,
      taxes_included: false,
      duties_included: false,
      'empty?': items.length === 0,
    };
    Object.defineProperty(cart, 'toJSON', { value: () => json, enumerable: false });
    return cart;
  }

  shopObject() {
    const shop = this.shopData;
    const policies = S.POLICIES.map((p) => new D.StringDrop(p.body, { id: p.id, title: p.title, handle: p.handle, url: p.url, body: p.body }));
    const byKey = {};
    S.POLICIES.forEach((p, i) => {
      byKey[p.key] = policies[i];
    });
    const store = this.app.store;
    return {
      id: shop.id,
      name: shop.name,
      email: shop.email,
      description: shop.description,
      url: this.request.origin,
      secure_url: this.request.origin,
      domain: shop.domain,
      permanent_domain: shop.permanent_domain,
      phone: null,
      address: { company: shop.name, address1: '', address2: '', city: '', province: '', province_code: '', zip: '', country: 'United States', country_code: 'US', summary: '' },
      money_format: shop.money_format,
      money_with_currency_format: shop.money_with_currency_format,
      currency: shop.currency,
      enabled_currencies: [{ iso_code: 'USD', symbol: '$', name: 'United States Dollar' }],
      enabled_payment_types: shop.enabled_payment_types,
      enabled_locales: [{ iso_code: 'en', name: 'English', endonym_name: 'English', primary: true, root_url: '/' }],
      published_locales: [{ iso_code: 'en', name: 'English', endonym_name: 'English', primary: true, root_url: '/' }],
      locale: 'en',
      policies,
      privacy_policy: byKey.privacy_policy,
      refund_policy: byKey.refund_policy,
      shipping_policy: byKey.shipping_policy,
      terms_of_service: byKey.terms_of_service,
      subscription_policy: null,
      customer_accounts_enabled: true,
      customer_accounts_optional: true,
      checkout: { guest_login: false },
      accepts_gift_cards: true,
      taxes_included: false,
      products_count: store.products.length,
      collections_count: store.collections.length,
      types: D.uniq(store.products.map((p) => p.product_type).filter(Boolean)).sort(),
      vendors: D.uniq(store.products.map((p) => p.vendor).filter(Boolean)).sort(),
      password_message: 'This store is opening soon. (Placeholder message from the local preview.)',
      brand: null,
      metafields: D.NIL_LOOKUP,
      metaobjects: D.NIL_LOOKUP,
    };
  }

  searchProducts(terms, limit) {
    const words = searchWords(terms);
    if (!words.length) return [];
    const scored = [];
    for (const p of this.app.store.products) {
      const score = matchScore(words, p.title, `${p.vendor} ${p.product_type} ${p.tags.join(' ')} ${p.handle}`);
      if (score > 0) scored.push([score, p]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    return scored.slice(0, limit || scored.length).map(([, p]) => p);
  }
  searchObject() {
    const q = this.request.query;
    const terms = q.q === undefined ? '' : String(q.q);
    const performed = terms.trim() !== '';
    const types = String(q.type || 'product,page,article').split(',');
    const sortBy = q.sort_by || 'relevance';
    let results = [];
    if (performed) {
      if (types.includes('product')) {
        let prods = this.searchProducts(terms);
        if (sortBy === 'price-ascending' || sortBy === 'price-descending') prods = D.sortProducts(prods, sortBy);
        results = results.concat(prods.map((p) => this.productDrop(p)));
      }
      const words = searchWords(terms);
      if (types.includes('page')) {
        results = results.concat(S.PAGES.filter((p) => matchScore(words, p.title, '') > 0).map((p) => this.pageObject(p.handle)));
      }
      if (types.includes('article')) {
        for (const b of S.BLOGS) {
          results = results.concat(b.articles.filter((a) => matchScore(words, a.title, a.tags.join(' ')) > 0).map((a) => this.articleObject(b, a)));
        }
      }
    }
    return {
      performed,
      terms,
      results,
      results_count: results.length,
      types,
      filters: [],
      sort_by: sortBy,
      default_sort_by: 'relevance',
      sort_options: [
        { name: 'Relevance', value: 'relevance' },
        { name: 'Price, low to high', value: 'price-ascending' },
        { name: 'Price, high to low', value: 'price-descending' },
      ],
    };
  }
  predictiveSearchObject() {
    const params = this.request.params;
    const terms = String(params.get('q') || '');
    const performed = terms.trim() !== '';
    const types = String(params.get('resources[type]') || 'product,collection,page,article,query').split(',');
    const limit = Math.max(1, Math.min(10, parseInt(params.get('resources[limit]'), 10) || 10));
    const words = searchWords(terms);
    const has = (t) => performed && types.includes(t);
    // resources[options][unavailable_products]: show | hide | last (Shopify's default is "last").
    const unavailable = params.get('resources[options][unavailable_products]') || 'last';
    let found = has('product') ? this.searchProducts(terms) : [];
    const inStock = (p) => p.variants.some((v) => v.available);
    if (unavailable === 'hide') found = found.filter(inStock);
    else if (unavailable === 'last') found = found.filter(inStock).concat(found.filter((p) => !inStock(p)));
    const products = found.slice(0, limit).map((p) => this.productDrop(p));
    const collections = has('collection')
      ? this.app.store.collections.filter((c) => matchScore(words, c.title, c.handle) > 0).slice(0, limit).map((c) => this.collection(c.handle))
      : [];
    const pages = has('page') ? S.PAGES.filter((p) => matchScore(words, p.title, '') > 0).slice(0, limit).map((p) => this.pageObject(p.handle)) : [];
    const articles = [];
    if (has('article')) {
      for (const b of S.BLOGS) for (const a of b.articles) if (matchScore(words, a.title, '') > 0) articles.push(this.articleObject(b, a));
    }
    const queries = [];
    if (has('query')) {
      const seen = new Set();
      const last = words[words.length - 1];
      for (const p of this.app.store.products) {
        for (const w of searchWords(p.title)) {
          if (w.length > 2 && w.startsWith(last) && !seen.has(w) && seen.size < limit) {
            seen.add(w);
            const text = [...words.slice(0, -1), w].join(' ');
            queries.push({
              text,
              styled_text: `<mark>${escapeHtml(text.slice(0, text.length - (w.length - last.length)))}</mark><span>${escapeHtml(w.slice(last.length))}</span>`,
              url: `/search?q=${encodeURIComponent(text)}`,
            });
          }
        }
      }
    }
    return { performed, terms, types, resources: { products, collections, pages, articles, queries } };
  }
  recommendationsObject() {
    const empty = { performed: false, 'performed?': false, products: [], products_count: 0, intent: this.request.query.intent || 'related' };
    if (!this.page.recommendations || !this.page.productHandle) return empty;
    const store = this.app.store;
    const prod = store.productsByHandle.get(this.page.productHandle);
    const limit = Math.max(1, Math.min(10, parseInt(this.request.query.limit, 10) || 10));
    const seen = new Set([prod.handle]);
    const out = [];
    const push = (handles) => {
      for (const h of handles) {
        if (out.length >= limit) return;
        if (seen.has(h) || !store.productsByHandle.has(h)) continue;
        seen.add(h);
        out.push(this.productDrop(store.productsByHandle.get(h)));
      }
    };
    for (const ch of prod.collectionHandles) {
      const c = store.collectionsByHandle.get(ch);
      if (c) push(c.productHandles);
    }
    if (!out.length) push(store.products.map((p) => p.handle));
    return { performed: true, 'performed?': true, products: out, products_count: out.length, intent: this.request.query.intent || 'related' };
  }

  sampleCustomer() {
    const store = this.app.store;
    const address = {
      id: 5001,
      first_name: 'Sample',
      last_name: 'Customer',
      name: 'Sample Customer',
      company: '',
      address1: '123 Sample Street',
      address2: '',
      street: '123 Sample Street',
      city: 'Sample City',
      province: 'New York',
      province_code: 'NY',
      country: { name: 'United States', iso_code: 'US' },
      country_code: 'US',
      zip: '10001',
      phone: '',
      url: '/account/addresses/5001',
      summary: 'Sample Customer, 123 Sample Street, Sample City, New York, United States',
    };
    const first = store.products.find((p) => p.variants.some((v) => v.available)) || store.products[0];
    const lineItems = [];
    if (first) {
      const product = this.productDrop(first);
      const variant = product.first_available_variant || product.variants[0];
      lineItems.push({
        id: 6001,
        key: `${variant.id}:sample`,
        title: product.has_only_default_variant ? product.title : `${product.title} - ${variant.title}`,
        product,
        variant,
        variant_id: variant.id,
        product_id: product.id,
        quantity: 1,
        price: variant.price,
        original_price: variant.price,
        final_price: variant.price,
        line_price: variant.price,
        original_line_price: variant.price,
        final_line_price: variant.price,
        image: variant.featured_image || product.featured_image,
        url: variant.url,
        sku: variant.sku,
        vendor: product.vendor,
        options_with_values: first.options.map((o) => ({ name: o.name, value: variant[`option${o.position}`] })),
        properties: {},
        discount_allocations: [],
        line_level_discount_allocations: [],
        fulfillment: null,
        successfully_fulfilled_quantity: 0,
        unit_price: null,
        selling_plan_allocation: null,
        requires_shipping: true,
        gift_card: false,
      });
    }
    const subtotal = lineItems.reduce((n, l) => n + l.final_line_price, 0);
    const order = {
      id: 4001,
      name: '#1001',
      order_number: 1001,
      created_at: '2026-11-20T15:30:00-05:00',
      customer_url: '/account/orders/sample-order',
      order_status_url: '/account/orders/sample-order',
      email: 'customer@example.com',
      phone: null,
      note: null,
      cancelled: false,
      cancelled_at: null,
      cancel_reason: null,
      cancel_reason_label: null,
      financial_status: 'paid',
      financial_status_label: 'Paid',
      fulfillment_status: 'unfulfilled',
      fulfillment_status_label: 'Unfulfilled',
      line_items: lineItems,
      subtotal_line_items: lineItems,
      item_count: lineItems.length,
      line_items_subtotal_price: subtotal,
      subtotal_price: subtotal,
      total_price: subtotal,
      total_net_amount: subtotal,
      total_discounts: 0,
      total_refunded_amount: 0,
      total_duties: null,
      shipping_price: 0,
      tax_price: 0,
      tax_lines: [],
      discount_applications: [],
      cart_level_discount_applications: [],
      shipping_methods: [{ title: 'Standard', handle: 'standard', price: 0, original_price: 0, tax_lines: [], discount_allocations: [] }],
      shipping_address: address,
      billing_address: address,
      transactions: [],
      tags: [],
      attributes: {},
      pickup_in_store: false,
      metafields: D.NIL_LOOKUP,
    };
    return {
      id: 3001,
      first_name: 'Sample',
      last_name: 'Customer',
      name: 'Sample Customer',
      email: 'customer@example.com',
      phone: null,
      accepts_marketing: false,
      has_account: true,
      'b2b?': false,
      tax_exempt: false,
      tags: [],
      orders: [order],
      orders_count: 1,
      last_order: order,
      total_spent: subtotal,
      addresses: [address],
      addresses_count: 1,
      default_address: address,
      new_address: { id: null, first_name: '', last_name: '', company: '', address1: '', address2: '', city: '', province: '', country: '', zip: '', phone: '' },
      payment_methods: [],
      store_credit_account: null,
      metafields: D.NIL_LOOKUP,
    };
  }

  contentForHeader() {
    const shopify = {
      shop: this.shopData.permanent_domain,
      locale: 'en',
      currency: { active: 'USD', rate: '1.0' },
      country: 'US',
      theme: { name: 'Vaquxy (local preview)', id: 0, role: 'development' },
      routes: { root: '/' },
    };
    return (
      '<!-- content_for_header: emitted by dev/preview (Shopify injects its own scripts, analytics and app embeds here) -->\n' +
      `<script>window.Shopify = Object.assign(window.Shopify || {}, ${JSON.stringify(shopify)});</script>`
    );
  }

  globals() {
    if (this._memo.globals) return this._memo.globals;
    const page = this.page;
    const self = this;
    const store = this.app.store;
    const req = this.request;
    const [directory, name] = page.template.includes('/') ? page.template.split('/') : [null, page.template];
    const templateString = page.template + (page.suffix ? `.${page.suffix}` : '');
    const customer = page.customer ? this.sampleCustomer() : null;
    const currentPage = Math.max(1, parseInt(req.query.page, 10) || 1);

    const g = {
      __rt: this,
      shop: this.shopObject(),
      routes: {
        root_url: '/',
        account_url: '/account',
        account_login_url: '/account/login',
        account_logout_url: '/account/logout',
        account_recover_url: '/account/recover',
        account_register_url: '/account/register',
        account_addresses_url: '/account/addresses',
        collections_url: '/collections',
        all_products_collection_url: '/collections/all',
        search_url: '/search',
        predictive_search_url: '/search/suggest',
        cart_url: '/cart',
        cart_add_url: '/cart/add',
        cart_change_url: '/cart/change',
        cart_clear_url: '/cart/clear',
        cart_update_url: '/cart/update',
        product_recommendations_url: '/recommendations/products',
        storefront_login_url: '/customer_authentication/login',
      },
      request: {
        design_mode: false,
        visual_preview_mode: false,
        host: req.host,
        origin: req.origin,
        path: req.path,
        page_type: page.pageType,
        locale: { iso_code: 'en', name: 'English', endonym_name: 'English', primary: true, root_url: '/' },
      },
      template: new D.StringDrop(templateString, { name, suffix: page.suffix || null, directory }),
      localization: {
        country: S.COUNTRIES[0],
        available_countries: S.COUNTRIES,
        language: { iso_code: 'en', name: 'English', endonym_name: 'English', primary: true, root_url: '/' },
        available_languages: [{ iso_code: 'en', name: 'English', endonym_name: 'English', primary: true, root_url: '/' }],
        market: { id: 1, handle: 'us', metafields: D.NIL_LOOKUP },
      },
      collections: new D.LookupDrop(
        (handle) => self.collection(handle),
        () => store.collections.map((c) => self.collection(c.handle))
      ),
      all_products: new D.LookupDrop(
        (handle) => self.product(handle),
        () => store.products.map((p) => self.productDrop(p))
      ),
      linklists: new D.LookupDrop(
        (handle) => self.linklist(handle),
        () => Object.keys({ ...S.MENUS, ...(self.overrides.linklists || {}) }).map((h) => self.linklist(h))
      ),
      pages: new D.LookupDrop(
        (handle) => self.pageObject(handle),
        () => S.PAGES.map((p) => self.pageObject(p.handle))
      ),
      blogs: new D.LookupDrop(
        (handle) => self.blogObject(handle),
        () => S.BLOGS.map((b) => self.blogObject(b.handle))
      ),
      articles: new D.LookupDrop((handle) => self.articleByHandle(handle)),
      images: new D.LookupDrop((file) => self.imageFromSetting(`shopify://shop_images/${file}`)),
      metaobjects: D.NIL_LOOKUP,
      customer,
      page_title: page.title,
      page_description: page.description || null,
      canonical_url: `${req.origin}${req.rawPath}`,
      page_image: null,
      current_page: currentPage,
      current_tags: page.tags && page.tags.length ? page.tags : null,
      handle: page.handle || null,
      content_for_header: this.contentForHeader(),
      powered_by_link: '<a target="_blank" rel="nofollow" href="https://www.shopify.com?utm_campaign=poweredby&amp;utm_medium=shopify&amp;utm_source=onlinestore">Powered by Shopify</a>',
      theme: { id: 0, name: 'Vaquxy (local preview)', role: 'development' },
      additional_checkout_buttons: false,
      content_for_additional_checkout_buttons: '',
      all_country_option_tags: S.COUNTRIES.map((c) => `<option value="${c.name}" data-provinces="[]">${c.name}</option>`).join('\n'),
      country_option_tags: S.COUNTRIES.map((c) => `<option value="${c.name}" data-provinces="[]">${c.name}</option>`).join('\n'),
    };
    this._memo.globals = g; // set early: settings of type "liquid" render against the globals
    g.cart = this.cartObject();
    g.settings = this.globalSettings();

    if (page.productHandle) {
      g.product = this.product(page.productHandle);
      g.page_image = g.product.featured_image;
    }
    if (page.collectionHandle) {
      g.collection = this.collection(page.collectionHandle);
      if (!page.productHandle) g.page_image = g.collection ? g.collection.image : null;
    }
    if (page.pageObject) g.page = page.pageObject;
    if (page.blogObject) g.blog = page.blogObject;
    if (page.articleObject) g.article = page.articleObject;
    if (page.order) g.order = customer.orders[0];
    if (page.giftCard) {
      g.gift_card = {
        balance: 2500,
        initial_value: 5000,
        code: 'SAMPLEGIFTCARD01',
        currency: 'USD',
        customer: null,
        enabled: true,
        expired: false,
        expires_on: null,
        last_four_characters: 'RD01',
        message: null,
        send_on: null,
        product: null,
        properties: {},
        qr_identifier: 'shopify-giftcard-v1-SAMPLE',
        pass_url: null,
        recipient: null,
        template_suffix: '',
        url: req.rawPath,
      };
    }
    g.search = this.searchObject();
    if (page.isSearch && g.search.performed) {
      g.page_title = `Search: ${g.search.results_count} result${g.search.results_count === 1 ? '' : 's'} found for "${g.search.terms}"`;
    }
    g.predictive_search = this.predictiveSearchObject();
    g.recommendations = this.recommendationsObject();
    return g;
  }

  /* ---- sections ------------------------------------------------------------------------ */
  buildSection({ id, schema, data, isStatic, location, index, rel }) {
    let source = data;
    if (!source && isStatic) {
      const def = schema.default || {};
      source = { settings: def.settings || {}, blocks: def.blocks || [] };
    }
    source = source || {};
    const settings = this.resolveSettings(schema.settings, source.settings || {}, `${rel} (${id})`);
    const blockDefs = new Map((schema.blocks || []).map((b) => [b.type, b]));
    let entries = [];
    if (Array.isArray(source.blocks)) {
      entries = source.blocks.map((b, i) => [`${id}-${i}`, b]);
    } else if (source.blocks && typeof source.blocks === 'object') {
      const order = Array.isArray(source.block_order) ? source.block_order : Object.keys(source.blocks);
      entries = order.filter((key) => source.blocks[key]).map((key) => [key, source.blocks[key]]);
    }
    const blocks = [];
    for (const [key, b] of entries) {
      if (!b || b.disabled) continue;
      const def = blockDefs.get(b.type);
      if (!def && b.type !== '@app' && !String(b.type).startsWith('shopify://apps/')) {
        this.app.warnOnce(`block:${rel}:${b.type}`, `block type "${b.type}" used in ${id} is not declared in the schema of ${rel}`);
      }
      blocks.push({
        id: key,
        type: b.type,
        settings: this.resolveSettings(def ? def.settings : [], b.settings || {}, `${rel} (${id}, block ${key})`),
        shopify_attributes: '',
      });
    }
    if (typeof schema.max_blocks === 'number' && blocks.length > schema.max_blocks) {
      this.app.warnOnce(`max_blocks:${id}`, `${id} has ${blocks.length} blocks but ${rel} allows max_blocks ${schema.max_blocks}`);
      blocks.length = schema.max_blocks;
    }
    return { id, settings, blocks, index: index === undefined ? null : index + 1, index0: index === undefined ? null : index, location: location || null };
  }

  /**
   * @param desc {{id:string, type:string, data?:object, group?:string, isStatic?:boolean, location?:string, index?:number}}
   * @returns {string} the section wrapped like Shopify wraps it
   */
  renderSection(desc) {
    const rel = `sections/${desc.type}.liquid`;
    const source = this.app.readThemeFile(rel);
    if (source === null) return this.app.missingFile(rel, this);
    this.app.missingLogged.delete(rel);

    let schema = {};
    let html;
    const previousFile = this.currentFile;
    const previousSection = this.currentSectionId;
    this.currentFile = rel;
    this.currentSectionId = desc.id;
    this.app.renderingFile = rel;
    try {
      const parsed = this.app.parse(source, rel);
      if (parsed.schemaError) throw new Error(`Invalid JSON in {% schema %}: ${parsed.schemaError.message}`);
      schema = parsed.schema || {};
      const section = this.buildSection({ ...desc, schema, rel });
      html = this.app.engine.renderSync(parsed.templates, {}, { globals: { ...this.globals(), section } });
    } catch (e) {
      S.warn(`Liquid error in ${rel}: ${String((e && e.message) || e).split('\n')[0]}`);
      html = errorBox(e, rel);
    } finally {
      this.currentFile = previousFile;
      this.currentSectionId = previousSection;
      this.app.renderingFile = previousFile;
    }
    const tag = SECTION_TAGS.has(schema.tag) ? schema.tag : 'div';
    const classes = ['shopify-section'];
    if (desc.group) classes.push(`shopify-section-group-${desc.group}`);
    if (schema.class) classes.push(schema.class);
    return `<${tag} id="shopify-section-${escapeHtml(desc.id)}" class="${escapeHtml(classes.join(' '))}">${html}</${tag}>`;
  }

  renderStaticSection(name) {
    const stored = this.settingsData().sections;
    const data = stored && stored[name] ? stored[name] : null;
    return this.renderSection({ id: name, type: name, data, isStatic: true, location: 'static' });
  }

  sectionGroup(name) {
    const rel = `sections/${name}.json`;
    const res = this.app.readJson(rel);
    if (res.missing) return { missing: rel };
    if (res.error) return { error: res.error, rel };
    const json = res.data || {};
    const sections = json.sections || {};
    const order = Array.isArray(json.order) ? json.order : Object.keys(sections);
    const list = [];
    order.forEach((key) => {
      const entry = sections[key];
      if (!entry || entry.disabled) return;
      list.push({
        id: `sections--${name}__${key}`,
        key,
        type: entry.type,
        data: entry,
        group: name,
        location: json.type || 'custom',
        index: list.length,
      });
    });
    return { list, rel };
  }
  renderSectionGroup(name) {
    const group = this.sectionGroup(name);
    if (group.missing) return this.app.missingFile(group.missing, this);
    if (group.error) {
      S.warn(group.error.message);
      return errorBox(group.error, group.rel);
    }
    return group.list.map((desc) => this.renderSection(desc)).join('');
  }

  /* ---- templates ----------------------------------------------------------------------- */
  templateFile() {
    const page = this.page;
    const names = [];
    const view = this.request.query.view;
    if (view && /^[\w-]+$/.test(view)) names.push(`${page.template}.${view}`);
    if (page.suffix) names.push(`${page.template}.${page.suffix}`);
    names.push(page.template);
    for (const n of names) {
      for (const ext of ['json', 'liquid']) {
        const rel = `templates/${n}.${ext}`;
        if (this.app.themeFileExists(rel)) {
          const suffix = n.length > page.template.length ? n.slice(page.template.length + 1) : '';
          return { rel, ext, suffix };
        }
      }
    }
    return { rel: `templates/${page.template}.json`, ext: null, suffix: '' };
  }

  /** Sections of the current JSON template, in order. */
  templateSections() {
    if (this._memo.templateSections) return this._memo.templateSections;
    const file = this.templateFile();
    const result = { file, list: [], json: null };
    if (file.ext === 'json') {
      const res = this.app.readJson(file.rel);
      if (res.error) result.error = res.error;
      else {
        const json = res.data || {};
        result.json = json;
        const sections = json.sections || {};
        const order = Array.isArray(json.order) ? json.order : Object.keys(sections);
        const tid = numericId(file.rel);
        order.forEach((key) => {
          const entry = sections[key];
          if (!entry || entry.disabled) return;
          result.list.push({ id: `template--${tid}__${key}`, key, type: entry.type, data: entry, location: 'template', index: result.list.length });
        });
      }
    }
    this._memo.templateSections = result;
    return result;
  }

  renderTemplateContent() {
    const tpl = this.templateSections();
    const file = tpl.file;
    if (file.suffix && !this.page.suffix) this.page.suffix = file.suffix;
    if (file.ext === null) return { html: this.app.missingFile(file.rel, this) };
    if (file.ext === 'json') {
      if (tpl.error) {
        S.warn(tpl.error.message);
        return { html: errorBox(tpl.error, file.rel) };
      }
      let html = tpl.list.map((desc) => this.renderSection(desc)).join('');
      const wrapper = tpl.json && typeof tpl.json.wrapper === 'string' ? tpl.json.wrapper.match(/^(\w+)(?:#([\w-]+))?((?:\.[\w-]+)*)/) : null;
      if (wrapper) {
        const cls = wrapper[3] ? ` class="${wrapper[3].slice(1).replace(/\./g, ' ')}"` : '';
        html = `<${wrapper[1]}${wrapper[2] ? ` id="${wrapper[2]}"` : ''}${cls}>${html}</${wrapper[1]}>`;
      }
      return { html, layout: tpl.json ? tpl.json.layout : undefined };
    }
    // .liquid template
    const source = this.app.readThemeFile(file.rel);
    const previous = this.currentFile;
    this.currentFile = file.rel;
    this.app.renderingFile = file.rel;
    try {
      const parsed = this.app.parse(source, file.rel);
      return { html: this.app.engine.renderSync(parsed.templates, {}, { globals: this.globals() }) };
    } catch (e) {
      S.warn(`Liquid error in ${file.rel}: ${String((e && e.message) || e).split('\n')[0]}`);
      return { html: errorBox(e, file.rel) };
    } finally {
      this.currentFile = previous;
      this.app.renderingFile = previous;
    }
  }

  renderLayout(name, content) {
    const rel = `layout/${name}.liquid`;
    const source = this.app.readThemeFile(rel);
    if (source === null) {
      return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(this.page.title)}</title></head><body>${this.app.missingFile(rel, this)}\n${content}</body></html>`;
    }
    const previous = this.currentFile;
    this.currentFile = rel;
    this.app.renderingFile = rel;
    try {
      const parsed = this.app.parse(source, rel);
      return this.app.engine.renderSync(parsed.templates, { content_for_layout: content }, { globals: this.globals() });
    } catch (e) {
      S.warn(`Liquid error in ${rel}: ${String((e && e.message) || e).split('\n')[0]}`);
      return `<!doctype html><html><head><meta charset="utf-8"><title>Liquid error</title></head><body>${errorBox(e, rel)}\n${content}</body></html>`;
    } finally {
      this.currentFile = previous;
      this.app.renderingFile = previous;
    }
  }

  /** Full HTML document for the current URL. */
  renderPage() {
    const page = this.page;
    this.globals();
    const content = this.renderTemplateContent();
    let layout = 'theme';
    if (page.layout) layout = page.layout;
    if (content.layout !== undefined) layout = content.layout;
    if (this.layoutOverride !== undefined) layout = this.layoutOverride;
    // The template suffix is only known once the template file is resolved.
    const g = this.globals();
    if (page.suffix && g.template.suffix !== page.suffix) {
      const [directory, name] = page.template.includes('/') ? page.template.split('/') : [null, page.template];
      g.template = new D.StringDrop(`${page.template}.${page.suffix}`, { name, suffix: page.suffix, directory });
    }
    const html = layout === false || layout === 'none' ? content.html : this.renderLayout(layout, content.html);
    return { status: page.status || 200, html };
  }

  /**
   * Section Rendering API lookup: an id of a section of the current template, of a section
   * group, or the file name of a section (rendered statically).
   * @returns {string|null}
   */
  renderSectionById(id) {
    id = String(id);
    let m;
    if ((m = id.match(/^sections--(.+?)__(.+)$/))) {
      const group = this.sectionGroup(m[1]);
      const desc = group.list && group.list.find((d) => d.key === m[2]);
      return desc ? this.renderSection(desc) : null;
    }
    if (id.startsWith('template--')) {
      const key = id.slice(id.indexOf('__') + 2);
      const desc = this.templateSections().list.find((d) => d.id === id) || this.templateSections().list.find((d) => d.key === key);
      return desc ? this.renderSection(desc) : null;
    }
    if (/^[\w-]+$/.test(id) && this.app.themeFileExists(`sections/${id}.liquid`)) return this.renderStaticSection(id);
    return null;
  }
}

module.exports = { App, Runtime, errorBox };
