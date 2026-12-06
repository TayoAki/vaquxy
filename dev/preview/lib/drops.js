'use strict';
/**
 * Liquid object model ("drops") that mirrors the Shopify storefront objects the theme reads.
 * Drops are created per request (they depend on ?variant=, ?sort_by=, the current path...)
 * around the immutable catalogue data in lib/store.js.
 */
const { Drop } = require('liquidjs');

/* ------------------------------------------------------------------------------------------
 * Numbers: Ruby Liquid distinguishes integers from floats (5 / 2 == 2, 5 / 2.0 == 2.5 and a
 * float prints as "2.0"). JavaScript does not, so floats are carried in this wrapper.
 * ---------------------------------------------------------------------------------------- */
class LFloat extends Drop {
  constructor(n) {
    super();
    this.n = Number(n);
  }
  valueOf() {
    return this.n;
  }
  toString() {
    return formatFloat(this.n);
  }
  toJSON() {
    return this.n;
  }
  // liquidjs "Comparable"
  equals(o) {
    const v = primitive(o);
    return typeof v === 'number' && v === this.n;
  }
  gt(o) {
    return compare('>', this.n, o);
  }
  geq(o) {
    return compare('>=', this.n, o);
  }
  lt(o) {
    return compare('<', this.n, o);
  }
  leq(o) {
    return compare('<=', this.n, o);
  }
}

function formatFloat(n) {
  if (!Number.isFinite(n)) return n > 0 ? 'Infinity' : n < 0 ? '-Infinity' : 'NaN';
  if (Number.isInteger(n)) return Math.abs(n) < 1e16 ? `${n}.0` : String(n);
  return String(n);
}

/** Unwrap drops that stand for a primitive (floats, colours, option values...). */
function primitive(v) {
  if (v instanceof Drop && typeof v.valueOf === 'function') return v.valueOf();
  return v;
}

function rubyInspect(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  return String(v);
}
function rubyClass(v) {
  if (typeof v === 'string') return 'String';
  if (typeof v === 'number') return Number.isInteger(v) ? 'Integer' : 'Float';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return 'Array';
  return 'Object';
}

/**
 * Ordering comparison with Ruby Liquid semantics: nil never compares (false), numbers with
 * numbers, strings with strings, and a string against a number is an error on Shopify.
 */
function compare(op, l, r) {
  l = primitive(l);
  r = primitive(r);
  if (l === null || l === undefined || r === null || r === undefined) return false;
  const tl = typeof l;
  const tr = typeof r;
  if ((tl === 'number' && tr === 'number') || (tl === 'string' && tr === 'string')) {
    switch (op) {
      case '>':
        return l > r;
      case '>=':
        return l >= r;
      case '<':
        return l < r;
      default:
        return l <= r;
    }
  }
  if ((tl === 'number' && tr === 'string') || (tl === 'string' && tr === 'number')) {
    throw new Error(`comparison of ${rubyClass(l)} with ${rubyInspect(r)} failed`);
  }
  return false;
}

/* ------------------------------------------------------------------------------------------
 * Small helpers
 * ---------------------------------------------------------------------------------------- */

function handleize(input) {
  return String(input === null || input === undefined ? '' : input)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’‘"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function protoRelative(url) {
  if (!url) return url;
  return String(url).replace(/^https?:\/\//i, '//');
}
function httpsUrl(url) {
  if (!url) return url;
  return String(url).replace(/^(https?:)?\/\//i, 'https://');
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, '')
    .replace(/<[^>]*>/g, '');
}

/** An object that answers nil to every lookup at any depth (metafields and friends). */
class NilLookup extends Drop {
  liquidMethodMissing() {
    return this;
  }
  valueOf() {
    return null;
  }
  toJSON() {
    return null;
  }
}
const NIL_LOOKUP = new NilLookup();

/** A drop that prints as a string but still has properties (template, policies...). */
class StringDrop extends Drop {
  constructor(str, props) {
    super();
    this._str = String(str);
    Object.assign(this, props);
  }
  valueOf() {
    return this._str;
  }
  toString() {
    return this._str;
  }
  toJSON() {
    return this._str;
  }
}

/** Lookup by key only (e.g. product.options_by_name). */
class KeyedDrop extends Drop {
  constructor(find) {
    super();
    this._find = find;
  }
  liquidMethodMissing(key) {
    if (key === null || key === undefined || typeof key === 'object') return null;
    const found = this._find(String(key));
    return found === undefined ? null : found;
  }
}

/** `collections`, `all_products`, `linklists`, `pages`, `blogs`...: lookup by handle + iteration. */
class LookupDrop extends KeyedDrop {
  constructor(find, list) {
    super(find);
    this._list = list || (() => []);
  }
  get size() {
    return this._list().length;
  }
  get first() {
    return this._list()[0] || null;
  }
  get last() {
    const l = this._list();
    return l[l.length - 1] || null;
  }
  [Symbol.iterator]() {
    return this._list()[Symbol.iterator]();
  }
}

/* ------------------------------------------------------------------------------------------
 * color
 * ---------------------------------------------------------------------------------------- */
function parseColor(input) {
  if (input instanceof ColorDrop) return { r: input.red, g: input.green, b: input.blue, a: input._a };
  const s = String(input || '').trim();
  let m = s.match(/^#([0-9a-f]{3,8})$/i);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.replace(/./g, '$&$&');
    if (h.length !== 6 && h.length !== 8) return null;
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i);
  if (m) {
    let a = 1;
    if (m[4]) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a };
  }
  m = s.match(/^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:[\s,/]+([\d.]+%?))?\s*\)$/i);
  if (m) {
    let a = 1;
    if (m[4]) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    const [r, g, b] = hslToRgb(+m[1], +m[2], +m[3]);
    return { r, g, b, a };
  }
  return null;
}
function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s * 100, l * 100];
}
function hslToRgb(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  s /= 100;
  l /= 100;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}
function toHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

class ColorDrop extends Drop {
  constructor(source, rgba) {
    super();
    this._src = String(source);
    this.red = rgba.r;
    this.green = rgba.g;
    this.blue = rgba.b;
    this._a = rgba.a === undefined ? 1 : rgba.a;
  }
  static from(value) {
    if (value instanceof ColorDrop) return value;
    const rgba = parseColor(value);
    return rgba ? new ColorDrop(String(value).trim(), rgba) : null;
  }
  get alpha() {
    return new LFloat(this._a);
  }
  get hue() {
    return Math.round(rgbToHsl(this.red, this.green, this.blue)[0]);
  }
  get saturation() {
    return Math.round(rgbToHsl(this.red, this.green, this.blue)[1]);
  }
  get lightness() {
    return Math.round(rgbToHsl(this.red, this.green, this.blue)[2]);
  }
  get rgb() {
    return `${this.red} ${this.green} ${this.blue}`;
  }
  get rgba() {
    return `${this.red} ${this.green} ${this.blue} / ${formatFloat(this._a)}`;
  }
  get color_space() {
    return 'srgb';
  }
  valueOf() {
    return this._src;
  }
  toString() {
    return this._src;
  }
  toJSON() {
    return this._src;
  }
}

/* ------------------------------------------------------------------------------------------
 * image (also used for product media of type "image")
 * ---------------------------------------------------------------------------------------- */
class ImageDrop extends Drop {
  /** @param img {{src,width,height,alt,id,position,product_id,variant_ids}} */
  constructor(img, altFallback) {
    super();
    this._i = img;
    this._altFallback = altFallback === undefined ? null : altFallback;
  }
  get src() {
    return protoRelative(this._i.src);
  }
  get width() {
    return this._i.width || null;
  }
  get height() {
    return this._i.height || null;
  }
  get aspect_ratio() {
    return this._i.width && this._i.height ? new LFloat(this._i.width / this._i.height) : null;
  }
  get alt() {
    return this._i.alt === null || this._i.alt === undefined ? this._altFallback : this._i.alt;
  }
  get id() {
    return this._i.id || null;
  }
  get position() {
    return this._i.position || null;
  }
  get product_id() {
    return this._i.product_id || null;
  }
  get media_type() {
    return 'image';
  }
  get preview_image() {
    return this;
  }
  get variants() {
    return [];
  }
  get presentation() {
    return { focal_point: '50.0% 50.0%' };
  }
  valueOf() {
    return this.src;
  }
  toString() {
    return this.src;
  }
  toJSON() {
    return this.src;
  }
}
Object.defineProperty(ImageDrop.prototype, 'attached_to_variant?', {
  get() {
    return !!(this._i.variant_ids && this._i.variant_ids.length);
  },
});

/* ------------------------------------------------------------------------------------------
 * JSON shapes shared by the AJAX API and the `json` filter
 * ---------------------------------------------------------------------------------------- */
function priceStats(p) {
  const prices = p.variants.map((v) => v.price);
  const compares = p.variants.map((v) => v.compare_at_price).filter((c) => c !== null && c !== undefined && c > 0);
  const price_min = prices.length ? Math.min(...prices) : 0;
  const price_max = prices.length ? Math.max(...prices) : 0;
  const compare_at_price_min = compares.length ? Math.min(...compares) : 0;
  const compare_at_price_max = compares.length ? Math.max(...compares) : 0;
  return {
    price: price_min,
    price_min,
    price_max,
    price_varies: price_min !== price_max,
    compare_at_price: compares.length ? compare_at_price_min : null,
    compare_at_price_min,
    compare_at_price_max,
    compare_at_price_varies: compares.length > 0 && compare_at_price_min !== compare_at_price_max,
    available: p.variants.some((v) => v.available),
  };
}

function imageJson(img, p) {
  if (!img) return null;
  return {
    id: img.id,
    product_id: p.id,
    position: img.position,
    created_at: img.created_at,
    updated_at: img.updated_at,
    alt: img.alt === undefined ? null : img.alt,
    width: img.width,
    height: img.height,
    src: httpsUrl(img.src),
    variant_ids: img.variant_ids || [],
  };
}

function mediaJson(img) {
  const ratio = img.width && img.height ? Math.round((img.width / img.height) * 1000) / 1000 : null;
  return {
    alt: img.alt === undefined ? null : img.alt,
    id: img.id,
    position: img.position,
    preview_image: { aspect_ratio: ratio, height: img.height, width: img.width, src: httpsUrl(img.src) },
    aspect_ratio: ratio,
    height: img.height,
    media_type: 'image',
    src: httpsUrl(img.src),
    width: img.width,
  };
}

function variantJson(v, p) {
  const multi = !(p.variants.length === 1 && v.title === 'Default Title');
  const out = {
    id: v.id,
    title: v.title,
    option1: v.option1,
    option2: v.option2,
    option3: v.option3,
    sku: v.sku || '',
    requires_shipping: v.requires_shipping,
    taxable: v.taxable,
    featured_image: imageJson(v.featured_image, p),
    available: v.available,
    name: multi ? `${p.title} - ${v.title}` : p.title,
    public_title: multi ? v.title : null,
    options: [v.option1, v.option2, v.option3].filter((o) => o !== null && o !== undefined),
    price: v.price,
    weight: v.grams || 0,
    compare_at_price: v.compare_at_price,
    inventory_management: 'shopify',
    barcode: '',
    requires_selling_plan: false,
    selling_plan_allocations: [],
  };
  if (v.featured_image) out.featured_media = mediaJson(v.featured_image);
  return out;
}

/**
 * Shopify's product JSON. `ajax: true` is the shape of /products/<handle>.js (options as
 * objects); the `json` Liquid filter prints options as an array of names plus `content`.
 */
function productJson(p, { ajax = false } = {}) {
  const s = priceStats(p);
  const out = {
    id: p.id,
    title: p.title,
    handle: p.handle,
    description: p.body_html,
    published_at: p.published_at,
    created_at: p.created_at,
    vendor: p.vendor,
    type: p.product_type,
    tags: p.tags,
    price: s.price,
    price_min: s.price_min,
    price_max: s.price_max,
    available: s.available,
    price_varies: s.price_varies,
    compare_at_price: s.compare_at_price,
    compare_at_price_min: s.compare_at_price_min,
    compare_at_price_max: s.compare_at_price_max,
    compare_at_price_varies: s.compare_at_price_varies,
    variants: p.variants.map((v) => variantJson(v, p)),
    images: p.images.map((im) => protoRelative(im.src)),
    featured_image: p.images.length ? protoRelative(p.images[0].src) : null,
    options: ajax ? p.options.map((o) => ({ name: o.name, position: o.position, values: o.values })) : p.options.map((o) => o.name),
    url: `/products/${p.handle}`,
    media: p.images.map(mediaJson),
    requires_selling_plan: false,
    selling_plan_groups: [],
  };
  if (!ajax) out.content = p.body_html;
  return out;
}

/* ------------------------------------------------------------------------------------------
 * product / variant / option value
 * ---------------------------------------------------------------------------------------- */
class ProductOptionValueDrop extends Drop {
  constructor(product, position, name) {
    super();
    this._p = product;
    this._pos = position;
    this.name = name;
  }
  get id() {
    return `${this._p.id}-${this._pos}-${handleize(this.name)}`;
  }
  _matches(v, requireOthers) {
    if (v._v[`option${this._pos}`] !== this.name) return false;
    if (!requireOthers) return true;
    const sel = this._p.selected_or_first_available_variant;
    if (!sel) return true;
    for (let i = 1; i <= 3; i++) {
      if (i !== this._pos && v._v[`option${i}`] !== sel._v[`option${i}`]) return false;
    }
    return true;
  }
  get selected() {
    const sel = this._p.selected_or_first_available_variant;
    return !!sel && sel._v[`option${this._pos}`] === this.name;
  }
  get variant() {
    return this._p.variants.find((v) => this._matches(v, true)) || null;
  }
  get available() {
    return this._p.variants.some((v) => this._matches(v, true) && v.available);
  }
  get swatch() {
    return null;
  }
  get product_url() {
    return null;
  }
  valueOf() {
    return this.name;
  }
  toString() {
    return this.name;
  }
  toJSON() {
    return this.name;
  }
}

class VariantDrop extends Drop {
  constructor(v, productDrop) {
    super();
    this._v = v;
    this._p = productDrop;
  }
  get id() {
    return this._v.id;
  }
  get title() {
    return this._v.title;
  }
  get price() {
    return this._v.price;
  }
  get compare_at_price() {
    return this._v.compare_at_price;
  }
  get available() {
    return this._v.available;
  }
  get option1() {
    return this._v.option1;
  }
  get option2() {
    return this._v.option2;
  }
  get option3() {
    return this._v.option3;
  }
  get options() {
    return [this._v.option1, this._v.option2, this._v.option3].filter((o) => o !== null && o !== undefined);
  }
  get sku() {
    return this._v.sku || '';
  }
  get barcode() {
    return '';
  }
  get featured_image() {
    return this._v.featured_image ? this._p._image(this._v.featured_image) : null;
  }
  get image() {
    return this.featured_image;
  }
  get featured_media() {
    return this.featured_image;
  }
  get url() {
    return `${this._p.url}?variant=${this._v.id}`;
  }
  get selected() {
    return this._p.selected_variant === this;
  }
  get matched() {
    return true;
  }
  get product() {
    return this._p;
  }
  get inventory_quantity() {
    return this._v.available ? 10 : 0;
  }
  get inventory_management() {
    return 'shopify';
  }
  get inventory_policy() {
    return 'deny';
  }
  get incoming() {
    return false;
  }
  get next_incoming_date() {
    return null;
  }
  get requires_shipping() {
    return this._v.requires_shipping;
  }
  get taxable() {
    return this._v.taxable;
  }
  get weight() {
    return this._v.grams || 0;
  }
  get weight_unit() {
    return 'lb';
  }
  get weight_in_unit() {
    return new LFloat((this._v.grams || 0) / 453.59237);
  }
  get unit_price() {
    return null;
  }
  get unit_price_measurement() {
    return null;
  }
  get requires_selling_plan() {
    return false;
  }
  get selling_plan_allocations() {
    return [];
  }
  get selected_selling_plan_allocation() {
    return null;
  }
  get store_availabilities() {
    return [];
  }
  get quantity_rule() {
    return { min: 1, max: null, increment: 1 };
  }
  get quantity_price_breaks() {
    return [];
  }
  get metafields() {
    return NIL_LOOKUP;
  }
  toJSON() {
    return variantJson(this._v, this._p._p);
  }
}

class ProductDrop extends Drop {
  constructor(p, rt) {
    super();
    this._p = p;
    this._rt = rt;
    this._stats = priceStats(p);
    this._images = new Map();
    this._memo = {};
  }
  _image(img) {
    if (!this._images.has(img)) this._images.set(img, new ImageDrop(img, this._p.title));
    return this._images.get(img);
  }
  get id() {
    return this._p.id;
  }
  get title() {
    return this._p.title;
  }
  get handle() {
    return this._p.handle;
  }
  get url() {
    return `/products/${this._p.handle}`;
  }
  get description() {
    return this._p.body_html;
  }
  get content() {
    return this._p.body_html;
  }
  get vendor() {
    return this._p.vendor;
  }
  get type() {
    return this._p.product_type;
  }
  get tags() {
    return this._p.tags;
  }
  get price() {
    return this._stats.price;
  }
  get price_min() {
    return this._stats.price_min;
  }
  get price_max() {
    return this._stats.price_max;
  }
  get price_varies() {
    return this._stats.price_varies;
  }
  get compare_at_price() {
    return this._stats.compare_at_price;
  }
  get compare_at_price_min() {
    return this._stats.compare_at_price_min;
  }
  get compare_at_price_max() {
    return this._stats.compare_at_price_max;
  }
  get compare_at_price_varies() {
    return this._stats.compare_at_price_varies;
  }
  get available() {
    return this._stats.available;
  }
  get images() {
    return (this._memo.images = this._memo.images || this._p.images.map((im) => this._image(im)));
  }
  get featured_image() {
    return this.images[0] || null;
  }
  get media() {
    return this.images;
  }
  get featured_media() {
    return this.images[0] || null;
  }
  get options() {
    return this._p.options.map((o) => o.name);
  }
  get options_with_values() {
    if (!this._memo.owv) {
      const self = this;
      this._memo.owv = this._p.options.map((o) => ({
        name: o.name,
        position: o.position,
        values: o.values.map((val) => new ProductOptionValueDrop(self, o.position, val)),
        get selected_value() {
          const sel = self.selected_or_first_available_variant;
          return sel ? sel._v[`option${o.position}`] : null;
        },
      }));
    }
    return this._memo.owv;
  }
  get options_by_name() {
    const owv = this.options_with_values;
    return new KeyedDrop((name) => owv.find((o) => o.name === name) || owv.find((o) => o.name.toLowerCase() === name.toLowerCase()));
  }
  get variants() {
    return (this._memo.variants = this._memo.variants || this._p.variants.map((v) => new VariantDrop(v, this)));
  }
  get variants_count() {
    return this._p.variants.length;
  }
  get selected_variant() {
    const id = this._rt && this._rt.selectedVariantFor(this._p);
    if (!id) return null;
    return this.variants.find((v) => String(v.id) === String(id)) || null;
  }
  get first_available_variant() {
    return this.variants.find((v) => v.available) || null;
  }
  get selected_or_first_available_variant() {
    return this.selected_variant || this.first_available_variant || this.variants[0] || null;
  }
  get has_only_default_variant() {
    const p = this._p;
    return p.variants.length === 1 && p.options.length === 1 && p.options[0].name === 'Title' && p.variants[0].title === 'Default Title';
  }
  get collections() {
    return this._p.collectionHandles.map((h) => this._rt.collection(h)).filter(Boolean);
  }
  get published_at() {
    return this._p.published_at;
  }
  get created_at() {
    return this._p.created_at;
  }
  get updated_at() {
    return this._p.updated_at;
  }
  get template_suffix() {
    return '';
  }
  get requires_selling_plan() {
    return false;
  }
  get selling_plan_groups() {
    return [];
  }
  get selected_selling_plan() {
    return null;
  }
  get selected_selling_plan_allocation() {
    return null;
  }
  get selected_or_first_available_selling_plan_allocation() {
    return null;
  }
  get metafields() {
    return NIL_LOOKUP;
  }
  get category() {
    return null;
  }
  get object_type() {
    return 'product';
  }
  toJSON() {
    return productJson(this._p);
  }
}
for (const key of ['gift_card?', 'quantity_price_breaks_configured?']) {
  Object.defineProperty(ProductDrop.prototype, key, { get: () => false });
}

/* ------------------------------------------------------------------------------------------
 * collection
 * ---------------------------------------------------------------------------------------- */
const SORT_OPTIONS = [
  { name: 'Featured', value: 'manual' },
  { name: 'Best selling', value: 'best-selling' },
  { name: 'Alphabetically, A-Z', value: 'title-ascending' },
  { name: 'Alphabetically, Z-A', value: 'title-descending' },
  { name: 'Price, low to high', value: 'price-ascending' },
  { name: 'Price, high to low', value: 'price-descending' },
  { name: 'Date, old to new', value: 'created-ascending' },
  { name: 'Date, new to old', value: 'created-descending' },
];

function sortProducts(list, sortBy) {
  const min = (p) => Math.min(...p.variants.map((v) => v.price));
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base' });
  const byDate = (a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0);
  const copy = list.slice();
  switch (sortBy) {
    case 'title-ascending':
      return copy.sort(byTitle);
    case 'title-descending':
      return copy.sort((a, b) => byTitle(b, a));
    case 'price-ascending':
      return copy.sort((a, b) => min(a) - min(b));
    case 'price-descending':
      return copy.sort((a, b) => min(b) - min(a));
    case 'created-ascending':
      return copy.sort(byDate);
    case 'created-descending':
      return copy.sort((a, b) => byDate(b, a));
    default:
      // "manual" and "best-selling": the order the store returns (sales data is not public).
      return copy;
  }
}

class CollectionDrop extends Drop {
  /**
   * @param c collection record from the store
   * @param rt request runtime
   * @param view {{sortBy?:string, tags?:string[], filters?:object}} only set for the collection the page is about
   */
  constructor(c, rt, view) {
    super();
    this._c = c;
    this._rt = rt;
    this._view = view || null;
    this._pg = {};
    this._memo = {};
  }
  get id() {
    return this._c.id;
  }
  get title() {
    return this._c.title;
  }
  get handle() {
    return this._c.handle;
  }
  get url() {
    return `/collections/${this._c.handle}`;
  }
  get description() {
    return this._c.description || '';
  }
  get image() {
    return this._c.image ? (this._memo.image = this._memo.image || new ImageDrop(this._c.image, this._c.title)) : null;
  }
  get featured_image() {
    if (this.image) return this.image;
    const first = this._all()[0];
    return first ? this._rt.productDrop(first).featured_image : null;
  }
  get published_at() {
    return this._c.published_at;
  }
  get template_suffix() {
    return '';
  }
  get default_sort_by() {
    return this._c.defaultSort || 'manual';
  }
  get sort_by() {
    return (this._view && this._view.sortBy) || '';
  }
  get sort_options() {
    return SORT_OPTIONS;
  }
  get filters() {
    return this._view && this._view.filters ? this._view.filters.list : [];
  }
  get current_type() {
    return null;
  }
  get current_vendor() {
    return null;
  }
  get metafields() {
    return NIL_LOOKUP;
  }
  /** Every product record in the collection, unsorted and unfiltered. */
  _all() {
    if (!this._memo.all) {
      const store = this._rt.app.store;
      this._memo.all = this._c.productHandles.map((h) => store.productsByHandle.get(h)).filter(Boolean);
    }
    return this._memo.all;
  }
  /** Product records after the page's tag filter / storefront filters / sort order. */
  _visible() {
    if (!this._memo.visible) {
      let list = this._all();
      const view = this._view;
      if (view && view.tags && view.tags.length) {
        list = list.filter((p) => view.tags.every((t) => p.tags.some((pt) => handleize(pt) === handleize(t))));
      }
      if (view && view.filters) list = list.filter(view.filters.test);
      list = sortProducts(list, (view && view.sortBy) || this.default_sort_by);
      this._memo.visible = list;
    }
    return this._memo.visible;
  }
  /** Used by the paginate tag: the whole (uncapped) array behind a paginatable property. */
  paginationSource(key) {
    if (key !== 'products') return undefined;
    return this._visible().map((p) => this._rt.productDrop(p));
  }
  setPagination(key, slice) {
    if (slice === null) delete this._pg[key];
    else this._pg[key] = slice;
  }
  get products() {
    if (this._pg.products) return this._pg.products;
    // Outside of a paginate block Shopify exposes at most 50 products.
    return (this._memo.products50 =
      this._memo.products50 ||
      this._visible()
        .slice(0, 50)
        .map((p) => this._rt.productDrop(p)));
  }
  get products_count() {
    return this._visible().length;
  }
  get all_products_count() {
    return this._all().length;
  }
  get all_tags() {
    return uniq(this._all().flatMap((p) => p.tags)).sort();
  }
  get tags() {
    return uniq(this._visible().flatMap((p) => p.tags)).sort();
  }
  get all_types() {
    return uniq(this._all().map((p) => p.product_type).filter(Boolean)).sort();
  }
  get all_vendors() {
    return uniq(this._all().map((p) => p.vendor).filter(Boolean)).sort();
  }
  get next_product() {
    return null;
  }
  get previous_product() {
    return null;
  }
  get object_type() {
    return 'collection';
  }
  toJSON() {
    return { error: 'json not allowed for this object' };
  }
}

function uniq(arr) {
  return Array.from(new Set(arr));
}

module.exports = {
  LFloat,
  formatFloat,
  primitive,
  compare,
  handleize,
  protoRelative,
  httpsUrl,
  stripHtml,
  NilLookup,
  NIL_LOOKUP,
  StringDrop,
  KeyedDrop,
  LookupDrop,
  ColorDrop,
  parseColor,
  rgbToHsl,
  hslToRgb,
  toHex,
  ImageDrop,
  ProductDrop,
  VariantDrop,
  ProductOptionValueDrop,
  CollectionDrop,
  SORT_OPTIONS,
  sortProducts,
  priceStats,
  productJson,
  variantJson,
  imageJson,
  mediaJson,
  uniq,
};
