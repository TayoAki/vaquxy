'use strict';
/**
 * The Liquid engine: liquidjs plus the Shopify-specific tags and filters the theme uses, and
 * the places where liquidjs differs from Shopify's Ruby Liquid (integer/float arithmetic,
 * nil comparisons, `default`, `date`, `json`, HTML escaping).
 *
 * Everything request-specific is reached through `ctx.globals.__rt` (see lib/theme.js).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const liquidjs = require('liquidjs');
const { Liquid, Drop, Tag, Hash, Tokenizer, evalToken, toValue, defaultOperators, RenderTag, IncludeTag, EchoTag } = liquidjs;
const D = require('./drops');
const { LFloat, ImageDrop, ProductDrop, VariantDrop, CollectionDrop, ColorDrop, handleize } = D;

const SHOP_TIMEZONE = 'America/New_York';

/* ------------------------------------------------------------------------------------------
 * One-time patches to liquidjs internals
 * ---------------------------------------------------------------------------------------- */

// Number literals with a decimal point are floats (`100.0` must not collapse into `100`).
if (!Tokenizer.prototype.__previewPatched) {
  const readNumber = Tokenizer.prototype.readNumber;
  Tokenizer.prototype.readNumber = function () {
    const token = readNumber.call(this);
    if (token && token.getText().includes('.')) token.content = new LFloat(Number(token.getText()));
    return token;
  };
  Tokenizer.prototype.__previewPatched = true;

  // `{% assign x = nil %}{% if x == blank %}` is true on Shopify; liquidjs' nil literal says no.
  const nilDrop = new Tokenizer('nil').readValue().content;
  const blankDrop = new Tokenizer('blank').readValue().content;
  const BlankDrop = blankDrop.constructor;
  const nilEquals = nilDrop.constructor.prototype.equals;
  nilDrop.constructor.prototype.equals = function (value) {
    if (value instanceof BlankDrop) return true;
    return nilEquals.call(this, value);
  };
}

class MissingPartial extends Error {
  constructor(file) {
    super(file ? `missing ${file}` : 'not a snippet name');
    this.file = file;
    this.isMissingPartial = true;
  }
}

/* ------------------------------------------------------------------------------------------
 * Helpers
 * ---------------------------------------------------------------------------------------- */

function str(v) {
  if (v instanceof LFloat) return v.toString();
  v = toValue(v);
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(str).join('');
  return String(v);
}

/** What `{{ value }}` prints. */
function outputString(v) {
  if (v instanceof LFloat) return v.toString();
  if (Array.isArray(v)) return v.map((x) => str(outputString(x))).join('');
  if (v instanceof Drop) {
    const prim = v.valueOf();
    if (prim === v) return v.constructor.name; // Shopify prints e.g. "ProductDrop"
    return prim;
  }
  return v;
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(v) {
  return str(v).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}
function escapeOnce(v) {
  return str(v).replace(/["><']|&(?!([a-zA-Z]+|(#\d+)|(#x[\da-fA-F]+));)/g, (c) => HTML_ESCAPES[c]);
}

/** liquidjs passes `key: value` filter arguments as [key, value] pairs. */
function splitArgs(args) {
  const positional = [];
  const named = {};
  for (const a of args) {
    if (Array.isArray(a) && a.length === 2 && typeof a[0] === 'string') named[a[0]] = a[1];
    else positional.push(a);
  }
  return { positional, named };
}

function rtOf(self) {
  return self.context.globals.__rt;
}

/* ---- numbers ---------------------------------------------------------------------------- */

function toNum(v) {
  if (v instanceof LFloat) return { n: v.n, f: true };
  v = toValue(v);
  if (typeof v === 'number') return { n: v, f: !Number.isInteger(v) };
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^-?\d+\.\d+$/.test(s)) return { n: parseFloat(s), f: true };
    const m = s.match(/^-?\d+/);
    return { n: m ? parseInt(m[0], 10) : 0, f: false };
  }
  return { n: 0, f: false };
}
function wrapNum(n, isFloat) {
  return isFloat ? new LFloat(n) : n;
}
// Ruby Liquid computes float arithmetic in decimal (BigDecimal): 0.1 + 0.2 is 0.3 there.
function decimalParts(n) {
  const s = String(n);
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const [int, frac = ''] = s.split('.');
  return [BigInt(int + frac), frac.length];
}
function fromDecimal(m, scale) {
  const neg = m < 0n;
  const digits = (neg ? -m : m).toString().padStart(scale + 1, '0');
  const text = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return Number((neg ? '-' : '') + text);
}
function decimalOp(op, a, b) {
  const A = decimalParts(a);
  const B = decimalParts(b);
  if (!A || !B) return op === '+' ? a + b : op === '-' ? a - b : a * b;
  if (op === '*') return fromDecimal(A[0] * B[0], A[1] + B[1]);
  const scale = Math.max(A[1], B[1]);
  const x = A[0] * 10n ** BigInt(scale - A[1]);
  const y = B[0] * 10n ** BigInt(scale - B[1]);
  return fromDecimal(op === '+' ? x + y : x - y, scale);
}
function arithmetic(op) {
  return function (a, b) {
    const x = toNum(a);
    const y = toNum(b);
    if (x.f || y.f) return new LFloat(decimalOp(op, x.n, y.n));
    return op === '+' ? x.n + y.n : op === '-' ? x.n - y.n : x.n * y.n;
  };
}
function roundHalfAway(n, digits) {
  const shift = (v, e) => {
    const [m, p = '0'] = String(v).split('e');
    return Number(`${m}e${Number(p) + e}`);
  };
  const r = shift(Math.round(shift(Math.abs(n), digits)), -digits);
  return n < 0 ? -r : r;
}

const mathFilters = {
  plus: arithmetic('+'),
  minus: arithmetic('-'),
  times: arithmetic('*'),
  divided_by(a, b) {
    const x = toNum(a);
    const y = toNum(b);
    if (y.n === 0) throw new Error('divided by 0');
    if (!x.f && !y.f) return Math.floor(x.n / y.n); // integer division, like Ruby
    return new LFloat(x.n / y.n);
  },
  modulo(a, b) {
    const x = toNum(a);
    const y = toNum(b);
    if (y.n === 0) throw new Error('divided by 0');
    return wrapNum(((x.n % y.n) + y.n) % y.n, x.f || y.f);
  },
  round(a, digits) {
    const x = toNum(a);
    const d = toNum(digits).n;
    if (d === 0) return roundHalfAway(x.n, 0);
    return x.f ? new LFloat(roundHalfAway(x.n, d)) : x.n;
  },
  ceil: (a) => Math.ceil(toNum(a).n),
  floor: (a) => Math.floor(toNum(a).n),
  abs(a) {
    const x = toNum(a);
    return wrapNum(Math.abs(x.n), x.f);
  },
  at_least(a, b) {
    const x = toNum(a);
    const y = toNum(b);
    return y.n > x.n ? wrapNum(y.n, y.f) : wrapNum(x.n, x.f);
  },
  at_most(a, b) {
    const x = toNum(a);
    const y = toNum(b);
    return y.n < x.n ? wrapNum(y.n, y.f) : wrapNum(x.n, x.f);
  },
};

/* ---- money ------------------------------------------------------------------------------ */

function groupThousands(intStr, sep) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}
function formatAmount(cents, style) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100));
  const frac = String(abs % 100).padStart(2, '0');
  const rounded = String(Math.round(abs / 100));
  let out;
  switch (style) {
    case 'amount_no_decimals':
      out = groupThousands(rounded, ',');
      break;
    case 'amount_with_comma_separator':
      out = `${groupThousands(whole, '.')},${frac}`;
      break;
    case 'amount_no_decimals_with_comma_separator':
      out = groupThousands(rounded, '.');
      break;
    case 'amount_with_apostrophe_separator':
      out = `${groupThousands(whole, "'")}.${frac}`;
      break;
    case 'amount_no_decimals_with_space_separator':
      out = groupThousands(rounded, ' ');
      break;
    case 'amount_with_space_separator':
      out = `${groupThousands(whole, ' ')},${frac}`;
      break;
    case 'amount_with_period_and_space_separator':
      out = `${groupThousands(whole, ' ')}.${frac}`;
      break;
    default:
      out = `${groupThousands(whole, ',')}.${frac}`;
  }
  return (neg ? '-' : '') + out;
}
function formatMoney(value, format, { trimZeros = false } = {}) {
  if (value === null || value === undefined || value === '') return '';
  const cents = Math.round(toNum(value).n);
  return String(format).replace(/\{\{\s*(\w+)\s*\}\}/, (_, style) => {
    let amount = formatAmount(cents, style);
    if (trimZeros && cents % 100 === 0) amount = amount.replace(/[.,]00$/, '');
    return amount;
  });
}

/* ---- images ----------------------------------------------------------------------------- */

function imageSourceOf(input, rt) {
  if (input === null || input === undefined || input === false) return null;
  if (input instanceof ImageDrop) return input;
  if (input instanceof ProductDrop) return input.featured_image;
  if (input instanceof VariantDrop) return input.featured_image || input.product.featured_image;
  if (input instanceof CollectionDrop) return input.featured_image;
  if (typeof input === 'string') return input.trim() ? input.trim() : null;
  if (input instanceof Drop) {
    const v = input.valueOf();
    return typeof v === 'string' && v ? v : null;
  }
  if (typeof input === 'object') {
    // line items, articles, generic files
    const inner = input.image || input.featured_image || input.preview_image || input.src || input.url;
    return inner && inner !== input ? imageSourceOf(inner, rt) : null;
  }
  return null;
}

function buildImageUrl(src, params, rt) {
  let url = String(src);
  const m = url.match(/^shopify:\/\/shop_images\/(.+)$/);
  if (m) url = rt.shopFileUrl(m[1]);
  else if (!/^(https?:)?\/\//i.test(url) && !url.startsWith('/')) url = rt.shopFileUrl(url);
  const [base, query = ''] = url.split('?');
  const q = new Map();
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    q.set(i < 0 ? pair : pair.slice(0, i), i < 0 ? '' : pair.slice(i + 1));
  }
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '') continue;
    q.set(k, encodeURIComponent(str(v)));
  }
  const keys = Array.from(q.keys()).sort(); // Shopify orders the parameters alphabetically
  const qs = keys.map((k) => `${k}=${q.get(k)}`).join('&');
  return D.protoRelative(base) + (qs ? `?${qs}` : '');
}

const NAMED_SIZES = { pico: 16, icon: 32, thumb: 50, small: 100, compact: 160, medium: 240, large: 480, grande: 600 };

/* ---- dates ------------------------------------------------------------------------------ */

const DATE_FORMATS = {
  abbreviated_date: '%b %-d, %Y',
  basic: '%-m/%-d/%Y',
  date: '%B %-d, %Y',
  date_at_time: '%B %-d, %Y at %-l:%M %P',
  default: '%A, %B %-d, %Y at %-l:%M %P %z',
  on_date: 'on %b %-d, %Y',
  short: '%-d %b %H:%M',
  long: '%B %d, %Y %H:%M',
};

function shopOffset(date) {
  // Offset of the shop's timezone at `date`, as "+hh:mm".
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SHOP_TIMEZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  const minutes = Math.round((asUtc - date.getTime()) / 60000);
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------------------------------
 * Filters
 * ---------------------------------------------------------------------------------------- */

function registerFilters(engine, app) {
  const builtinDate = engine.filters.date;

  // liquidjs extras that do not exist on Shopify: remove them so that using one is reported.
  for (const name of [
    'array_to_sentence_string', 'cgi_escape', 'date_to_long_string', 'date_to_rfc822', 'date_to_string',
    'date_to_xmlschema', 'find_exp', 'find_index_exp', 'group_by', 'group_by_exp', 'has_exp', 'inspect', 'jsonify',
    'normalize_whitespace', 'number_of_words', 'pop', 'push', 'reject_exp', 'sample', 'shift', 'slugify',
    'to_integer', 'unshift', 'uri_escape', 'where_exp', 'xml_escape', 'raw',
  ]) {
    delete engine.filters[name];
  }

  const filters = {
    ...mathFilters,

    /* ---- strings ---- */
    append: (a, b) => str(a) + str(b),
    prepend: (a, b) => str(b) + str(a),
    escape: escapeHtml,
    h: escapeHtml,
    escape_once: escapeOnce,
    handleize: (v) => handleize(str(v)),
    handle: (v) => handleize(str(v)),
    camelize: (v) =>
      str(v)
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join(''),
    pluralize: (count, singular, plural) => (toNum(count).n === 1 ? str(singular) : str(plural)),
    url_escape: (v) => encodeURI(str(v)),
    url_param_escape: (v) => encodeURIComponent(str(v)),
    md5: (v) => crypto.createHash('md5').update(str(v)).digest('hex'),
    sha1: (v) => crypto.createHash('sha1').update(str(v)).digest('hex'),
    hmac_sha1: (v, key) => crypto.createHmac('sha1', str(key)).update(str(v)).digest('hex'),
    base64_url_safe_encode: (v) => Buffer.from(str(v)).toString('base64url'),
    base64_url_safe_decode: (v) => Buffer.from(str(v), 'base64url').toString('utf8'),
    highlight(text, terms) {
      const t = str(terms).trim();
      if (!t) return str(text);
      const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      return str(text).replace(re, (m) => `<strong class="highlight">${m}</strong>`);
    },

    default(value, fallback, ...rest) {
      const { named } = splitArgs(rest);
      const v = value instanceof LFloat ? value.n : toValue(value);
      if (typeof v === 'string' || Array.isArray(v)) return v.length ? value : fallback;
      if (v === false && named.allow_false) return value;
      if (v === null || v === undefined || v === false) return fallback;
      if (typeof v === 'object' && !(v instanceof Drop) && v.constructor === Object && Object.keys(v).length === 0) return fallback;
      return value;
    },

    json(v) {
      let out;
      try {
        out = JSON.stringify(v instanceof Drop && typeof v.toJSON !== 'function' ? toValue(v) : v);
      } catch (e) {
        out = '{"error":"json not allowed for this object"}';
      }
      if (out === undefined) out = 'null';
      return out
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
    },

    t(key, ...args) {
      return rtOf(this).translate(str(key), splitArgs(args).named);
    },
    translate(key, ...args) {
      return rtOf(this).translate(str(key), splitArgs(args).named);
    },

    date(value, ...args) {
      const { positional, named } = splitArgs(args);
      let v = value instanceof LFloat ? value.n : toValue(value);
      if (v === null || v === undefined || v === '') return v === undefined ? null : v;
      let format = positional.length ? str(positional[0]) : '';
      if (named.format) format = DATE_FORMATS[str(named.format)] || DATE_FORMATS.date;
      if (!format) return value; // Ruby Liquid returns the input when no format is given
      if (typeof v === 'string') {
        const s = v.trim();
        const lower = s.toLowerCase();
        if (lower !== 'now' && lower !== 'today' && !/^\d+$/.test(s)) {
          const hasZone = /(Z|[+-]\d{2}:?\d{2}|\b(?:UTC|GMT|[ECMP][SD]T))\s*$/i.test(s);
          if (!hasZone) {
            // A wall-clock time without a zone is in the shop's timezone on Shopify.
            const iso = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?$/);
            if (iso) {
              const time = iso[2] ? (iso[2].length === 5 ? `${iso[2]}:00` : iso[2]) : '00:00:00';
              const guess = new Date(`${iso[1]}T${time}Z`);
              if (!Number.isNaN(guess.getTime())) v = `${iso[1]}T${time}${shopOffset(guess)}`;
            }
          }
        }
      }
      return builtinDate.call(this, v, format);
    },
    time_tag(value, ...args) {
      const { positional, named } = splitArgs(args);
      const v = toValue(value);
      if (v === null || v === undefined || v === '') return '';
      const format = named.format ? DATE_FORMATS[str(named.format)] || DATE_FORMATS.date : positional[0] ? str(positional[0]) : DATE_FORMATS.default;
      const iso = named.datetime ? builtinDate.call(this, v, str(named.datetime)) : builtinDate.call(this, v, '%Y-%m-%dT%H:%M:%SZ', 0);
      const text = builtinDate.call(this, v, format);
      return `<time datetime="${escapeHtml(iso)}">${escapeHtml(text)}</time>`;
    },

    /* ---- money ---- */
    money(v) {
      return formatMoney(v, rtOf(this).shopData.money_format);
    },
    money_with_currency(v) {
      return formatMoney(v, rtOf(this).shopData.money_with_currency_format);
    },
    money_without_trailing_zeros(v) {
      return formatMoney(v, rtOf(this).shopData.money_format, { trimZeros: true });
    },
    money_without_currency(v) {
      return formatMoney(v, '{{amount}}');
    },

    /* ---- urls ---- */
    asset_url(name) {
      const rt = rtOf(this);
      const file = str(name);
      if (file && !rt.app.themeFileExists(`assets/${file}`) && !rt.app.themeFileExists(`assets/${file}.liquid`)) {
        rt.app.warnOnce(`asset:${file}`, `asset_url: assets/${file} does not exist (used in ${rt.currentFile || 'a template'})`);
      }
      return `/assets/${file}`;
    },
    asset_img_url(name, ...args) {
      return `/assets/${str(name)}`;
    },
    global_asset_url: (name) => `//cdn.shopify.com/s/global/${str(name)}`,
    shopify_asset_url: (name) => `//cdn.shopify.com/s/shopify/${str(name)}`,
    file_url(name) {
      return D.protoRelative(rtOf(this).shopFileUrl(str(name)));
    },
    file_img_url(name) {
      return D.protoRelative(rtOf(this).shopFileUrl(str(name)));
    },
    inline_asset_content(name) {
      const src = rtOf(this).app.readThemeFile(`assets/${str(name)}`);
      return src === null ? '' : src;
    },
    image_url(input, ...args) {
      const rt = rtOf(this);
      const { named } = splitArgs(args);
      const source = imageSourceOf(input, rt);
      if (!source) return null;
      const params = {};
      for (const [k, v] of Object.entries(named)) {
        const val = v instanceof LFloat ? Math.round(v.n) : toValue(v);
        if (k === 'width' || k === 'height') {
          if (val !== null && val !== undefined && val !== '') params[k] = Math.min(5760, Math.max(1, Math.round(toNum(val).n)));
        } else {
          params[k] = val;
        }
      }
      if (params.width === undefined && params.height === undefined) {
        rt.app.warnOnce(
          `image_url-nosize:${rt.currentFile}`,
          `image_url without width or height in ${rt.currentFile || 'a template'}: Shopify returns an error for this; the preview returns the original URL`
        );
      }
      const src = source instanceof ImageDrop ? source._i.src : source;
      const url = buildImageUrl(src, params, rt);
      if (source instanceof ImageDrop) rt.imageMeta.set(url, { image: source, params });
      return url;
    },
    img_url(input, ...args) {
      const rt = rtOf(this);
      const { positional, named } = splitArgs(args);
      const source = imageSourceOf(input, rt);
      if (!source) return null;
      const params = {};
      const size = positional.length ? str(positional[0]) : 'small';
      const m = size.match(/^(\d*)x(\d*)$/);
      if (m) {
        if (m[1]) params.width = Number(m[1]);
        if (m[2]) params.height = Number(m[2]);
      } else if (NAMED_SIZES[size]) {
        params.width = NAMED_SIZES[size];
        params.height = NAMED_SIZES[size];
      }
      if (named.crop) params.crop = toValue(named.crop);
      if (named.format) params.format = toValue(named.format);
      const scale = named.scale ? toNum(named.scale).n : 1;
      if (scale > 1) {
        if (params.width) params.width *= scale;
        if (params.height) params.height *= scale;
      }
      return buildImageUrl(source instanceof ImageDrop ? source._i.src : source, params, rt);
    },
    product_img_url(input, ...args) {
      return filters.img_url.call(this, input, ...args);
    },
    collection_img_url(input, ...args) {
      return filters.img_url.call(this, input, ...args);
    },
    article_img_url(input, ...args) {
      return filters.img_url.call(this, input, ...args);
    },
    image_tag(input, ...args) {
      const rt = rtOf(this);
      const { named } = splitArgs(args);
      const url = str(input);
      if (!url) return '';
      const meta = rt.imageMeta.get(url);
      const has = (k) => Object.prototype.hasOwnProperty.call(named, k);
      const given = (k) => {
        const v = toValue(named[k]);
        return v === null || v === undefined || v === false ? null : v instanceof LFloat ? v.n : v;
      };
      // Attribute order as Shopify prints it: src, alt, srcset, width, height, then the rest.
      let alt = '';
      let width = null;
      let height = null;
      let srcset = null;
      if (meta) {
        const img = meta.image;
        alt = img.alt || '';
        const ratio = img.width && img.height ? img.width / img.height : null;
        let w = meta.params.width || null;
        let h = meta.params.height || null;
        if (w && !h && ratio) h = Math.round(w / ratio);
        if (h && !w && ratio) w = Math.round(h * ratio);
        if (w && img.width && w > img.width && !meta.params.height) {
          w = img.width;
          h = img.height;
        }
        const urlWidth = w;
        // "If only one parameter is provided, then only that attribute is added."
        if (has('width') || has('height')) {
          width = has('width') ? given('width') : null;
          height = has('height') ? given('height') : null;
        } else {
          width = w;
          height = h;
        }
        const srcFor = (x) => `${buildImageUrl(img._i.src, { ...meta.params, width: x, height: undefined }, rt)} ${x}w`;
        if (has('widths') && given('widths') !== null) {
          const list = str(given('widths')).split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0);
          if (list.length) srcset = list.map(srcFor).join(', ');
        } else if (urlWidth) {
          const set = new Set([352, 832, 1200, 1920].filter((x) => x < urlWidth));
          const own = has('width') ? Number(given('width')) || null : has('height') ? null : urlWidth;
          if (own) set.add(own);
          if (set.size) srcset = Array.from(set).sort((a, b) => a - b).map(srcFor).join(', ');
        }
      } else {
        if (has('width')) width = given('width');
        if (has('height')) height = given('height');
      }
      if (has('alt')) alt = given('alt') === null ? null : str(given('alt'));
      if (has('srcset')) srcset = given('srcset') === null ? null : str(given('srcset'));
      const attrs = [['src', url]];
      if (alt !== null) attrs.push(['alt', alt]);
      if (srcset) attrs.push(['srcset', srcset]);
      if (width !== null && width !== '') attrs.push(['width', str(width)]);
      if (height !== null && height !== '') attrs.push(['height', str(height)]);
      for (const k of Object.keys(named)) {
        if (['preload', 'widths', 'width', 'height', 'alt', 'srcset'].includes(k)) continue;
        if (given(k) !== null) attrs.push([k, str(given(k))]);
      }
      return `<img ${attrs.map(([k, v]) => `${k}="${escapeHtml(v)}"`).join(' ')}>`;
    },
    stylesheet_tag: (url, media) => `<link href="${escapeHtml(url)}" rel="stylesheet" type="text/css" media="${escapeHtml(media || 'all')}" />`,
    script_tag: (url) => `<script src="${escapeHtml(url)}" type="text/javascript"></script>`,
    preload_tag(url, ...args) {
      const { named } = splitArgs(args);
      return `<link href="${escapeHtml(url)}" rel="preload" as="${escapeHtml(named.as || 'fetch')}">`;
    },
    link_to(text, url, ...args) {
      const { positional, named } = splitArgs(args);
      const attrs = { href: str(url), title: positional.length ? str(positional[0]) : '' };
      for (const [k, v] of Object.entries(named)) attrs[k] = str(v);
      return `<a ${Object.entries(attrs)
        .map(([k, v]) => `${k}="${escapeHtml(v)}"`)
        .join(' ')}>${str(text)}</a>`;
    },
    within(url, collection) {
      const u = str(url);
      const c = toValue(collection);
      if (!c || !c.handle || !u.startsWith('/products/')) return u;
      return `/collections/${c.handle}${u}`;
    },
    sort_by(url, order) {
      const u = str(url);
      return `${u}${u.includes('?') ? '&' : '?'}sort_by=${encodeURIComponent(str(order))}`;
    },
    url_for_type: (type) => `/collections/types?q=${encodeURIComponent(str(type))}`,
    url_for_vendor: (vendor) => `/collections/vendors?q=${encodeURIComponent(str(vendor))}`,
    link_to_type: (type) => `<a href="/collections/types?q=${encodeURIComponent(str(type))}" title="${escapeHtml(type)}">${escapeHtml(type)}</a>`,
    link_to_vendor: (vendor) =>
      `<a href="/collections/vendors?q=${encodeURIComponent(str(vendor))}" title="${escapeHtml(vendor)}">${escapeHtml(vendor)}</a>`,
    link_to_tag(label, tag) {
      const rt = rtOf(this);
      return `<a href="${rt.tagBaseUrl()}/${handleize(str(tag))}" title="Show products matching tag ${escapeHtml(tag)}">${str(label)}</a>`;
    },
    link_to_add_tag(label, tag) {
      const rt = rtOf(this);
      const tags = rt.currentTags().map(handleize);
      const h = handleize(str(tag));
      if (!tags.includes(h)) tags.push(h);
      return `<a href="${rt.tagBaseUrl()}/${tags.join('+')}" title="Narrow selection to products matching tag ${escapeHtml(tag)}">${str(label)}</a>`;
    },
    link_to_remove_tag(label, tag) {
      const rt = rtOf(this);
      const h = handleize(str(tag));
      const tags = rt
        .currentTags()
        .map(handleize)
        .filter((t) => t !== h);
      return `<a href="${rt.tagBaseUrl()}${tags.length ? `/${tags.join('+')}` : ''}" title="Remove tag ${escapeHtml(tag)}">${str(label)}</a>`;
    },
    highlight_active_tag(tag, cssClass) {
      const rt = rtOf(this);
      const active = rt.currentTags().map(handleize).includes(handleize(str(tag)));
      return active ? `<span class="${escapeHtml(cssClass || 'active')}">${str(tag)}</span>` : str(tag);
    },
    customer_login_link: (text) => `<a href="/account/login" id="customer_login_link">${str(text)}</a>`,
    customer_register_link: (text) => `<a href="/account/register" id="customer_register_link">${str(text)}</a>`,
    customer_logout_link: (text) => `<a href="/account/logout" id="customer_logout_link">${str(text)}</a>`,

    /* ---- html generators ---- */
    placeholder_svg_tag(name, cssClass) {
      const cls = cssClass ? ` class="${escapeHtml(cssClass)}"` : '';
      const label = escapeHtml(name);
      return (
        `<svg${cls} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 525.5 525.5" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${label} placeholder">` +
        '<rect width="525.5" height="525.5" fill="#e6e6e6"/>' +
        '<g fill="none" stroke="#b5b5b5" stroke-width="8" stroke-linejoin="round">' +
        '<rect x="162.75" y="182.75" width="200" height="160" rx="6"/>' +
        '<path d="M172.75 322.75l56-62 44 44 30-28 50 46"/><circle cx="312.75" cy="226.75" r="16"/></g></svg>'
      );
    },
    payment_type_svg_tag(type, ...args) {
      const { named } = splitArgs(args);
      const t = str(type);
      const cls = named.class ? ` class="${escapeHtml(named.class)}"` : '';
      const title = t.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      const short = { visa: 'VISA', master: 'MC', american_express: 'AMEX', discover: 'DISC', paypal: 'PayPal', shopify_pay: 'Shop', apple_pay: 'Pay', google_pay: 'GPay', diners_club: 'DC' }[t] || title.slice(0, 5);
      return (
        `<svg${cls} xmlns="http://www.w3.org/2000/svg" role="img" viewBox="0 0 38 24" width="38" height="24" aria-labelledby="pi-${escapeHtml(t)}">` +
        `<title id="pi-${escapeHtml(t)}">${escapeHtml(title)}</title>` +
        '<rect x=".5" y=".5" width="37" height="23" rx="3" fill="#fff" stroke="#000" stroke-opacity=".2"/>' +
        `<text x="19" y="15.5" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="8" font-weight="700" fill="#222">${escapeHtml(short)}</text></svg>`
      );
    },
    payment_type_img_url: (type) => `//cdn.shopify.com/shopifycloud/storefront/assets/payment_icons/${encodeURIComponent(str(type))}.svg`,
    payment_button() {
      return (
        '<div data-shopify="payment-button" class="shopify-payment-button">' +
        '<button type="button" class="shopify-payment-button__button shopify-payment-button__button--unbranded">Buy it now</button></div>'
      );
    },
    payment_terms: () => '',
    structured_data(input) {
      const rt = rtOf(this);
      const origin = rt.request.origin;
      let data = null;
      if (input instanceof ProductDrop) {
        const p = input;
        const offers = p.variants.map((v) => ({
          '@type': 'Offer',
          '@id': `${p.url}?variant=${v.id}#offer`,
          availability: `http://schema.org/${v.available ? 'InStock' : 'OutOfStock'}`,
          price: (v.price / 100).toFixed(2),
          priceCurrency: rt.shopData.currency,
          url: `${origin}${p.url}?variant=${v.id}`,
        }));
        data = {
          '@context': 'http://schema.org/',
          '@id': `${p.url}#product`,
          '@type': p.variants.length > 1 ? 'ProductGroup' : 'Product',
          brand: { '@type': 'Brand', name: p.vendor },
          category: p.type,
          description: D.stripHtml(p.description).replace(/\s+/g, ' ').trim(),
          name: p.title,
          url: `${origin}${p.url}`,
        };
        if (p.featured_image) data.image = `https:${p.featured_image.src}`;
        if (p.variants.length > 1) {
          data.productGroupID = String(p.id);
          data.hasVariant = p.variants.map((v, i) => ({
            '@id': `${p.url}?variant=${v.id}#variant`,
            '@type': 'Product',
            name: `${p.title} - ${v.title}`,
            offers: offers[i],
          }));
        } else {
          data.offers = offers[0];
        }
      } else if (input && typeof input === 'object' && input.object_type === 'article') {
        data = {
          '@context': 'http://schema.org/',
          '@id': `${input.url}#article`,
          '@type': 'Article',
          author: { '@type': 'Person', name: input.author },
          datePublished: input.published_at,
          headline: input.title,
          mainEntityOfPage: { '@type': 'WebPage', '@id': `${origin}${input.url}` },
        };
      }
      if (!data) return '';
      return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
    },
    default_errors(errors) {
      const e = toValue(errors);
      if (!e) return '';
      const list = Array.isArray(e) ? e : Array.isArray(e.messages) ? e.messages : [];
      if (!list.length) return '';
      return `<div class="errors"><ul>${list.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul></div>`;
    },
    default_pagination(paginate, ...args) {
      const { named } = splitArgs(args);
      const p = toValue(paginate);
      if (!p || !p.parts) return '';
      const out = [];
      if (p.previous) out.push(`<span class="prev"><a href="${p.previous.url}" title="">${named.previous ? str(named.previous) : p.previous.title}</a></span>`);
      for (const part of p.parts) {
        if (part.is_link) out.push(`<span class="page"><a href="${part.url}" title="">${part.title}</a></span>`);
        else if (String(part.title) === String(p.current_page)) out.push(`<span class="page current">${part.title}</span>`);
        else out.push(`<span class="deco">${part.title}</span>`);
      }
      if (p.next) out.push(`<span class="next"><a href="${p.next.url}" title="">${named.next ? str(named.next) : p.next.title}</a></span>`);
      return out.join(' ');
    },
    format_address(input) {
      const a = toValue(input);
      if (!a || typeof a !== 'object') return '';
      const name = a.name || [a.first_name, a.last_name].filter(Boolean).join(' ');
      const country = a.country && typeof a.country === 'object' ? a.country.name : a.country;
      const cityLine = [a.city, a.province_code || a.province, a.zip].filter(Boolean).join(' ');
      const lines = [name, a.company, a.address1, a.address2, cityLine, country].filter((l) => l !== null && l !== undefined && l !== '');
      return `<p>${lines.map((l) => escapeHtml(l)).join('<br>')}</p>`;
    },
    // Gift card codes are shown in groups of four characters.
    format_code(code) {
      return (str(code).match(/.{1,4}/g) || []).join(' ');
    },

    /* ---- media (the public products.json feed only has images, so these rarely run) ---- */
    media_tag(media, ...args) {
      const m = toValue(media);
      const type = m && m.media_type;
      if (type === 'video') return filters.video_tag.call(this, media, ...args);
      if (type === 'external_video') return filters.external_video_tag.call(this, media, ...args);
      if (type === 'model') return filters.model_viewer_tag.call(this, media, ...args);
      return filters.image_tag.call(this, filters.image_url.call(this, media, ['width', 1024]), ...args);
    },
    video_tag(media, ...args) {
      const m = toValue(media);
      if (!m || typeof m !== 'object') return '';
      const { named } = splitArgs(args);
      const bool = ['autoplay', 'loop', 'muted', 'controls'].filter((k) => named[k] === true).map((k) => ` ${k}="${k}"`).join('');
      const extra = Object.entries(named)
        .filter(([k, v]) => !['autoplay', 'loop', 'muted', 'controls', 'image_size'].includes(k) && v !== false && v !== null)
        .map(([k, v]) => ` ${k}="${escapeHtml(str(v))}"`)
        .join('');
      const posterUrl = m.preview_image ? filters.image_url.call(this, m.preview_image, ['width', 1200]) : null;
      const poster = posterUrl ? ` poster="${escapeHtml(posterUrl)}"` : '';
      const sources = (Array.isArray(m.sources) ? m.sources : []).map((s) => `<source src="${escapeHtml(s.url)}" type="${escapeHtml(s.mime_type)}">`).join('');
      return `<video playsinline="playsinline"${bool}${extra}${poster}>${sources}</video>`;
    },
    external_video_url(media, ...args) {
      const m = toValue(media);
      if (!m || typeof m !== 'object') return '';
      const { named } = splitArgs(args);
      const params = Object.entries(named).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v === true ? 1 : v === false ? 0 : str(v))}`);
      const base = m.host === 'vimeo' ? `https://player.vimeo.com/video/${m.external_id}` : `https://www.youtube.com/embed/${m.external_id}`;
      const out = new String(params.length ? `${base}?${params.join('&')}` : base);
      out.__media = m;
      return out;
    },
    external_video_tag(input, ...args) {
      const m = input && input.__media ? input.__media : toValue(input);
      const url = input && input.__media ? String(input) : m && m.external_id ? filters.external_video_url.call(this, m).toString() : str(input);
      if (!url) return '';
      const { named } = splitArgs(args);
      const extra = Object.entries(named).map(([k, v]) => ` ${k}="${escapeHtml(str(v))}"`).join('');
      const title = m && m.alt ? escapeHtml(m.alt) : '';
      return `<iframe frameborder="0" allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture" allowfullscreen="allowfullscreen" src="${escapeHtml(url)}" title="${title}"${extra}></iframe>`;
    },
    model_viewer_tag(media, ...args) {
      const m = toValue(media);
      if (!m || typeof m !== 'object') return '';
      const { named } = splitArgs(args);
      const extra = Object.entries(named).map(([k, v]) => ` ${k.replace(/_/g, '-')}="${escapeHtml(str(v))}"`).join('');
      const src = Array.isArray(m.sources) && m.sources[0] ? m.sources[0].url : '';
      return `<model-viewer src="${escapeHtml(src)}" camera-controls="true" style="display: block; position: relative;" data-shopify-feature="1.12" alt="${escapeHtml(m.alt || '')}"${extra}></model-viewer>`;
    },
    metafield_tag: () => '',
    metafield_text: () => '',
    weight_with_unit(grams, unit) {
      const u = str(unit) || 'lb';
      const g = toNum(grams).n;
      const per = { lb: 453.59237, oz: 28.349523, kg: 1000, g: 1 }[u] || 453.59237;
      return `${(g / per).toFixed(u === 'g' ? 0 : 1)} ${u}`;
    },

    /* ---- cart ---- */
    item_count_for_variant(cart, variantId) {
      const c = toValue(cart);
      if (!c || !Array.isArray(c.items)) return 0;
      return c.items.filter((i) => String(i.variant_id) === str(variantId)).reduce((n, i) => n + i.quantity, 0);
    },
    line_items_for(cart, object) {
      const c = toValue(cart);
      if (!c || !Array.isArray(c.items)) return [];
      if (object instanceof VariantDrop) return c.items.filter((i) => String(i.variant_id) === String(object.id));
      if (object instanceof ProductDrop) return c.items.filter((i) => String(i.product_id) === String(object.id));
      return [];
    },

    /* ---- colours ---- */
    color_to_rgb(v) {
      const c = D.parseColor(v);
      if (!c) return str(v);
      return c.a < 1 ? `rgba(${c.r}, ${c.g}, ${c.b}, ${+c.a.toFixed(2)})` : `rgb(${c.r}, ${c.g}, ${c.b})`;
    },
    color_to_hex(v) {
      const c = D.parseColor(v);
      return c ? D.toHex(c.r, c.g, c.b) : str(v);
    },
    color_to_hsl(v) {
      const c = D.parseColor(v);
      if (!c) return str(v);
      const [h, s, l] = D.rgbToHsl(c.r, c.g, c.b).map(Math.round);
      return c.a < 1 ? `hsla(${h}, ${s}%, ${l}%, ${+c.a.toFixed(2)})` : `hsl(${h}, ${s}%, ${l}%)`;
    },
    color_extract(v, component) {
      const c = D.parseColor(v);
      if (!c) return null;
      const [h, s, l] = D.rgbToHsl(c.r, c.g, c.b).map(Math.round);
      return { red: c.r, green: c.g, blue: c.b, alpha: new LFloat(c.a), hue: h, saturation: s, lightness: l }[str(component)];
    },
    color_brightness(v) {
      const c = D.parseColor(v);
      if (!c) return null;
      return new LFloat(Math.round(((c.r * 299 + c.g * 587 + c.b * 114) / 1000) * 100) / 100);
    },
    color_modify(v, component, amount) {
      const c = D.parseColor(v);
      if (!c) return str(v);
      const n = toNum(amount).n;
      const key = str(component);
      let [h, s, l] = D.rgbToHsl(c.r, c.g, c.b);
      if (key === 'alpha') c.a = Math.max(0, Math.min(1, n));
      else if (key === 'red') c.r = n;
      else if (key === 'green') c.g = n;
      else if (key === 'blue') c.b = n;
      else {
        if (key === 'hue') h = n;
        if (key === 'saturation') s = n;
        if (key === 'lightness') l = n;
        [c.r, c.g, c.b] = D.hslToRgb(h, s, l);
      }
      return c.a < 1 ? `rgba(${c.r}, ${c.g}, ${c.b}, ${+c.a.toFixed(2)})` : D.toHex(c.r, c.g, c.b);
    },
    color_lighten(v, amount) {
      const c = D.parseColor(v);
      if (!c) return str(v);
      const [h, s, l] = D.rgbToHsl(c.r, c.g, c.b);
      return D.toHex(...D.hslToRgb(h, s, Math.min(100, l + toNum(amount).n)));
    },
    color_darken(v, amount) {
      const c = D.parseColor(v);
      if (!c) return str(v);
      const [h, s, l] = D.rgbToHsl(c.r, c.g, c.b);
      return D.toHex(...D.hslToRgb(h, s, Math.max(0, l - toNum(amount).n)));
    },
    color_mix(a, b, weight) {
      const x = D.parseColor(a);
      const y = D.parseColor(b);
      if (!x || !y) return str(a);
      const w = Math.max(0, Math.min(100, toNum(weight).n)) / 100;
      const mix = (p, q) => Math.round(p * w + q * (1 - w));
      const alpha = x.a * w + y.a * (1 - w);
      const rgb = [mix(x.r, y.r), mix(x.g, y.g), mix(x.b, y.b)];
      return alpha < 1 ? `rgba(${rgb.join(', ')}, ${+alpha.toFixed(2)})` : D.toHex(...rgb);
    },
  };

  for (const [name, fn] of Object.entries(filters)) engine.registerFilter(name, fn);
}

/* ------------------------------------------------------------------------------------------
 * Tags
 * ---------------------------------------------------------------------------------------- */

function readBlock(tag, token, remainTokens, parser, endName) {
  const templates = [];
  const stream = parser
    .parseStream(remainTokens)
    .on(`tag:${endName}`, () => stream.stop())
    .on('template', (tpl) => templates.push(tpl))
    .on('end', () => {
      throw new Error(`tag ${token.getText()} not closed`);
    });
  stream.start();
  return templates;
}

class SectionTag extends Tag {
  constructor(token, remainTokens, liquid) {
    super(token, remainTokens, liquid);
    this.value = this.tokenizer.readValue();
    if (!this.value) throw new Error(`section name expected in ${token.getText()}`);
  }
  *render(ctx, emitter) {
    const name = str(yield evalToken(this.value, ctx));
    emitter.write(ctx.globals.__rt.renderStaticSection(name));
  }
}

class SectionsTag extends Tag {
  constructor(token, remainTokens, liquid) {
    super(token, remainTokens, liquid);
    this.value = this.tokenizer.readValue();
    if (!this.value) throw new Error(`section group name expected in ${token.getText()}`);
  }
  *render(ctx, emitter) {
    const name = str(yield evalToken(this.value, ctx));
    emitter.write(ctx.globals.__rt.renderSectionGroup(name));
  }
}

class StyleTag extends Tag {
  constructor(token, remainTokens, liquid, parser) {
    super(token, remainTokens, liquid);
    this.templates = readBlock(this, token, remainTokens, parser, 'endstyle');
  }
  *render(ctx, emitter) {
    emitter.write('<style data-shopify>');
    yield this.liquid.renderer.renderTemplates(this.templates, ctx, emitter);
    emitter.write('</style>');
  }
}

/** Shopify's `{% layout 'name' %}` / `{% layout none %}` for .liquid templates. */
class ShopifyLayoutTag extends Tag {
  constructor(token, remainTokens, liquid) {
    super(token, remainTokens, liquid);
    this.raw = token.args.trim();
    this.value = this.raw === 'none' ? null : this.tokenizer.readValue();
  }
  *render(ctx) {
    const rt = ctx.globals.__rt;
    rt.layoutOverride = this.value ? str(yield evalToken(this.value, ctx)) : false;
  }
}

const FORM_TYPES = {
  activate_customer_password: { action: '/account/activate' },
  cart: { action: '/cart', id: 'cart_form', class: 'shopify-cart-form', multipart: true },
  contact: { action: '/contact#contact_form', id: 'contact_form', class: 'contact-form' },
  create_customer: { action: '/account', id: 'create_customer', extra: { 'data-login-with-shop-sign-up': 'true' } },
  currency: { action: '/cart/update', id: 'currency_form', class: 'shopify-currency-form', multipart: true, returnTo: true },
  customer: { action: '/contact#contact_form', id: 'contact_form', class: 'contact-form' },
  customer_address: { action: '/account/addresses', id: 'address_form_new' },
  customer_login: { action: '/account/login', id: 'customer_login', extra: { 'data-login-with-shop-sign-in': 'true' } },
  guest_login: { action: '/account/login', id: 'customer_login_guest', trailing: '<input type="hidden" name="guest" value="true" />' },
  localization: { action: '/localization', id: 'localization_form', class: 'shopify-localization-form', multipart: true, method: 'put', returnTo: true },
  new_comment: { action: '/comments#comment_form', id: 'comment_form', class: 'comment-form' },
  product: { action: '/cart/add', class: 'shopify-product-form', multipart: true },
  recover_customer_password: { action: '/account/recover' },
  reset_customer_password: { action: '/account/reset' },
  storefront_password: { action: '/password', id: 'login_form', class: 'storefront-password-form' },
};

class FormTag extends Tag {
  constructor(token, remainTokens, liquid, parser) {
    super(token, remainTokens, liquid);
    const tk = this.tokenizer;
    this.typeToken = tk.readValue();
    if (!this.typeToken) throw new Error(`form type expected in ${token.getText()}`);
    tk.skipBlank();
    if (tk.peek() === ',') {
      const afterComma = tk.p + 1;
      tk.p = afterComma;
      tk.skipBlank();
      const ident = tk.readIdentifier();
      tk.skipBlank();
      const isHashKey = ident.size() > 0 && tk.peek() === ':';
      tk.p = afterComma;
      if (!isHashKey) this.paramToken = tk.readValue();
    }
    this.hash = new Hash(tk);
    this.templates = readBlock(this, token, remainTokens, parser, 'endform');
  }
  *render(ctx, emitter) {
    const rt = ctx.globals.__rt;
    const type = str(yield evalToken(this.typeToken, ctx));
    const param = this.paramToken ? yield evalToken(this.paramToken, ctx) : undefined;
    const args = yield* this.hash.render(ctx);
    const spec = FORM_TYPES[type];
    if (!spec) {
      rt.app.warnOnce(`form:${type}`, `unknown form type "${type}" in ${rt.currentFile || 'a template'}`);
    }
    const def = { ...(spec || { action: '/' }) };
    let trailing = def.trailing || '';
    const hidden = [
      ['form_type', type],
      ['utf8', '✓'],
    ];
    const formObject = { errors: null, 'posted_successfully?': false, password_needed: false };

    if (type === 'product') {
      const product = param instanceof ProductDrop ? param : null;
      if (product) {
        def.id = `product_form_${product.id}`;
        trailing = `<input type="hidden" name="product-id" value="${product.id}" />`;
        const sectionId = rt.currentSectionId;
        if (sectionId) trailing += `<input type="hidden" name="section-id" value="${escapeHtml(sectionId)}" />`;
      }
    } else if (type === 'new_comment') {
      const article = toValue(param);
      def.action = `${(article && article.url) || ''}/comments#comment_form`;
      Object.assign(formObject, { author: '', email: '', body: '' });
    } else if (type === 'customer_address') {
      const address = toValue(param);
      if (address && address.id) {
        def.action = `/account/addresses/${address.id}`;
        def.id = `address_form_${address.id}`;
        def.method = 'put';
      }
      const fields = ['first_name', 'last_name', 'company', 'address1', 'address2', 'city', 'country', 'province', 'zip', 'phone'];
      for (const f of fields) formObject[f] = (address && address[f]) || '';
      const suffix = address && address.id ? address.id : 'new';
      formObject.set_as_default_checkbox = `<input type="checkbox" id="address_default_address_${suffix}" name="address[default]" value="1">`;
    } else if (type === 'contact' || type === 'customer') {
      const flag = type === 'contact' ? 'contact_posted' : 'customer_posted';
      formObject['posted_successfully?'] = rt.request.query[flag] === 'true';
      Object.assign(formObject, { email: '', name: '', body: '' });
    } else if (type === 'storefront_password') {
      formObject.password_needed = true;
    }

    const attrs = [];
    const id = args.id !== undefined ? str(args.id) : def.id;
    const cssClass = args.class !== undefined ? str(args.class) : def.class;
    if (id) attrs.push(['id', id]);
    attrs.push(['accept-charset', 'UTF-8']);
    if (cssClass) attrs.push(['class', cssClass]);
    if (def.multipart) attrs.push(['enctype', 'multipart/form-data']);
    for (const [k, v] of Object.entries(def.extra || {})) attrs.push([k, v]);
    let returnTo = def.returnTo ? rt.request.path : null;
    for (const [k, v] of Object.entries(args)) {
      if (k === 'id' || k === 'class') continue;
      if (k === 'return_to') {
        returnTo = str(v);
        continue;
      }
      const val = toValue(v);
      if (val === null || val === undefined || val === false) continue;
      attrs.push([k, val === true ? k : str(v)]);
    }
    if (def.method) hidden.push(['_method', def.method]);
    if (returnTo !== null) hidden.push(['return_to', returnTo]);
    formObject.id = id || '';

    emitter.write(
      `<form method="post" action="${escapeHtml(def.action)}"${attrs.map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join('')}>` +
        hidden.map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}" />`).join('')
    );
    ctx.push({ form: formObject });
    try {
      yield this.liquid.renderer.renderTemplates(this.templates, ctx, emitter);
    } finally {
      ctx.pop();
    }
    emitter.write(`${trailing}</form>`);
  }
}

function buildPagination({ total, pageSize, currentPage, windowSize, urlFor }) {
  const pages = Math.ceil(total / pageSize);
  const part = (title, page) => ({ title, url: urlFor(page), is_link: true });
  const noLink = (title) => ({ title, is_link: false });
  const paginate = {
    current_page: currentPage,
    current_offset: (currentPage - 1) * pageSize,
    items: total,
    page_size: pageSize,
    pages,
    page_param: 'page',
    previous: currentPage > 1 ? part('&laquo; Previous', currentPage - 1) : null,
    next: currentPage < pages ? part('Next &raquo;', currentPage + 1) : null,
    parts: [],
  };
  // Same walk as Ruby Liquid's paginate tag: first, last, a window around the current page.
  if (pages > 1) {
    let hellip = false;
    for (let page = 1; page <= pages; page++) {
      if (page === currentPage) {
        paginate.parts.push(noLink(page));
      } else if (page === 1 || page === pages) {
        paginate.parts.push(part(page, page));
      } else if (page <= currentPage - windowSize || page >= currentPage + windowSize) {
        if (hellip) continue;
        paginate.parts.push(noLink('&hellip;'));
        hellip = true;
        continue;
      } else {
        paginate.parts.push(part(page, page));
      }
      hellip = false;
    }
  }
  return paginate;
}

class PaginateTag extends Tag {
  constructor(token, remainTokens, liquid, parser) {
    super(token, remainTokens, liquid);
    const tk = this.tokenizer;
    this.collection = tk.readValue();
    tk.skipBlank();
    const by = tk.readIdentifier();
    this.size = tk.readValue();
    if (!this.collection || by.content !== 'by' || !this.size) {
      throw new Error(`illegal tag: ${token.getText()} (expected "paginate array by page_size")`);
    }
    this.hash = new Hash(tk);
    this.templates = readBlock(this, token, remainTokens, parser, 'endpaginate');
  }
  *render(ctx, emitter) {
    const rt = ctx.globals.__rt;
    const pageSize = Math.max(1, Math.min(250, Math.trunc(toNum(yield evalToken(this.size, ctx)).n) || 50));
    const args = yield* this.hash.render(ctx);
    const windowSize = args.window_size !== undefined ? Math.max(1, toNum(args.window_size).n) : 3;

    // Resolve "a.b.c" into the object that owns the array and the property name.
    const props = [];
    const token = this.collection;
    if (!token.props || token.variable) throw new Error(`cannot paginate ${token.getText()}`);
    for (const prop of token.props) {
      props.push('content' in prop && !(prop.content instanceof Drop) ? prop.content : toValue(yield evalToken(prop, ctx)));
    }
    const key = props[props.length - 1];
    const owner = props.length > 1 ? ctx.getSync(props.slice(0, -1)) : null;

    let full;
    if (owner && typeof owner.paginationSource === 'function') full = owner.paginationSource(key);
    if (full === undefined) full = ctx.getSync(props);
    if (full && !Array.isArray(full) && typeof full[Symbol.iterator] === 'function') full = Array.from(full);
    if (!Array.isArray(full)) full = [];

    const pages = Math.max(1, Math.ceil(full.length / pageSize));
    const currentPage = Math.max(1, Math.trunc(Number(rt.request.query.page)) || 1);
    const slice = full.slice((currentPage - 1) * pageSize, currentPage * pageSize);
    const paginate = buildPagination({ total: full.length, pageSize, currentPage, windowSize, urlFor: (page) => rt.pageUrl(page) });
    paginate.pages = pages === 1 && full.length === 0 ? 0 : paginate.pages;

    // Make the paginated path return the current page, also inside rendered snippets.
    let restore;
    const scope = {};
    if (owner && typeof owner.setPagination === 'function') {
      owner.setPagination(key, slice);
      restore = () => owner.setPagination(key, null);
    } else if (owner && typeof owner === 'object') {
      const previous = Object.getOwnPropertyDescriptor(owner, key);
      Object.defineProperty(owner, key, { value: slice, configurable: true, enumerable: true, writable: true });
      restore = () => {
        if (previous) Object.defineProperty(owner, key, previous);
        else delete owner[key];
      };
    } else {
      scope[key] = slice;
      restore = () => {};
    }
    scope.paginate = paginate;
    ctx.push(scope);
    try {
      yield this.liquid.renderer.renderTemplates(this.templates, ctx, emitter);
    } finally {
      ctx.pop();
      restore();
    }
  }
}

/** `render` that turns a missing snippet into an HTML comment instead of failing the section. */
class ShopifyRenderTag extends RenderTag {
  *render(ctx, emitter) {
    const rt = ctx.globals.__rt;
    const previous = rt.currentFile;
    if (typeof this.file === 'string') rt.currentFile = `snippets/${this.file}.liquid`;
    try {
      yield* super.render(ctx, emitter);
    } catch (e) {
      const missing = findMissingPartial(e);
      if (!missing) throw e;
      rt.currentFile = previous;
      emitter.write(rt.app.missingFile(missing.file, rt));
    } finally {
      rt.currentFile = previous;
    }
  }
}
class ShopifyIncludeTag extends IncludeTag {
  *render(ctx, emitter) {
    try {
      yield* super.render(ctx, emitter);
    } catch (e) {
      const missing = findMissingPartial(e);
      if (!missing) throw e;
      emitter.write(ctx.globals.__rt.app.missingFile(missing.file, ctx.globals.__rt));
    }
  }
}
function findMissingPartial(e) {
  for (let cur = e, i = 0; cur && i < 5; cur = cur.originalError, i++) {
    if (cur.isMissingPartial) return cur;
  }
  return null;
}

class ShopifyEchoTag extends EchoTag {
  *render(ctx, emitter) {
    if (!this.value) return;
    const val = yield this.value.value(ctx, false);
    emitter.write(outputString(val));
  }
}

function makeNoopTag() {
  return class UnknownTag extends Tag {
    render() {}
  };
}

/* ------------------------------------------------------------------------------------------
 * Engine
 * ---------------------------------------------------------------------------------------- */

function isBuiltinComparable(v) {
  return v instanceof Drop && !(v instanceof LFloat) && typeof v.gt === 'function' && typeof v.equals === 'function';
}
function orderingOperator(name) {
  const builtin = defaultOperators[name];
  return function (l, r, ctx) {
    if (isBuiltinComparable(l) || isBuiltinComparable(r)) return builtin(l, r, ctx);
    return D.compare(name, l, r);
  };
}

/**
 * Raw-content tags are handled before parsing because liquidjs would otherwise tokenize
 * their bodies: `schema` is cut out (its JSON is returned), `javascript`/`stylesheet` are
 * passed through as inline <script>/<style>, `doc` is dropped. Line numbers are preserved.
 */
function preprocess(source) {
  let schema = null;
  let schemaError = null;
  const blank = (text) => text.replace(/[^\n]/g, '');
  let out = source.replace(/\{%-?\s*schema\s*-?%\}([\s\S]*?)\{%-?\s*endschema\s*-?%\}/g, (all, body) => {
    try {
      schema = JSON.parse(body);
    } catch (e) {
      schemaError = e;
    }
    return blank(all);
  });
  out = out.replace(/\{%-?\s*doc\s*-?%\}[\s\S]*?\{%-?\s*enddoc\s*-?%\}/g, blank);
  out = out.replace(
    /\{%-?\s*(javascript|stylesheet)\s*-?%\}([\s\S]*?)\{%-?\s*end\1\s*-?%\}/g,
    (all, kind, body) => {
      const tag = kind === 'javascript' ? 'script' : 'style';
      return `<${tag} data-preview-${kind}>{% raw %}${body}{% endraw %}</${tag}>`;
    }
  );
  return { source: out, schema, schemaError };
}

const STRUCTURAL_TAGS = new Set(['else', 'elsif', 'when']);

function createEngine(app) {
  const engine = new Liquid({
    root: [app.themeRoot],
    partials: [path.join(app.themeRoot, 'snippets')],
    extname: '.liquid',
    cache: false,
    jsTruthy: false,
    strictFilters: false,
    strictVariables: false,
    ownPropertyOnly: true,
    relativeReference: false,
    timezoneOffset: SHOP_TIMEZONE,
    preserveTimezones: true,
    outputEscape: outputString,
    operators: {
      ...defaultOperators,
      '>': orderingOperator('>'),
      '>=': orderingOperator('>='),
      '<': orderingOperator('<'),
      '<=': orderingOperator('<='),
    },
  });

  registerFilters(engine, app);

  // liquidjs' template inheritance tags are not Shopify Liquid.
  delete engine.tags.block;
  engine.registerTag('layout', ShopifyLayoutTag);
  engine.registerTag('section', SectionTag);
  engine.registerTag('sections', SectionsTag);
  engine.registerTag('style', StyleTag);
  engine.registerTag('form', FormTag);
  engine.registerTag('paginate', PaginateTag);
  engine.registerTag('render', ShopifyRenderTag);
  engine.registerTag('include', ShopifyIncludeTag);
  engine.registerTag('echo', ShopifyEchoTag);

  // Unknown filters render as a no-op in liquidjs; report each one once with its file.
  engine.filters = new Proxy(engine.filters, {
    get(target, name) {
      if (typeof name === 'string' && !(name in target)) {
        app.warnOnce(`filter:${name}`, `unknown filter "${name}" in ${app.parsingFile || app.renderingFile || 'a template'} (ignored, the value passes through unchanged)`);
      }
      return target[name];
    },
  });

  // Unknown tags: report once and render nothing, unless it is a stray block keyword
  // (`endif` without `if`...), which stays a parse error.
  const noops = new Map();
  engine.tags = new Proxy(engine.tags, {
    get(target, name) {
      if (typeof name !== 'string' || name in target) return target[name];
      if (STRUCTURAL_TAGS.has(name)) return undefined;
      if (name.startsWith('end') && name.slice(3) in target) return undefined;
      app.warnOnce(`tag:${name}`, `unknown tag "${name}" in ${app.parsingFile || 'a template'} (ignored)`);
      if (!noops.has(name)) noops.set(name, makeNoopTag());
      return noops.get(name);
    },
  });

  // Snippets are loaded by the app (fresh from disk on every render).
  engine._parsePartialFile = function* (file) {
    return app.loadSnippet(file);
  };

  return engine;
}

module.exports = {
  createEngine,
  preprocess,
  MissingPartial,
  escapeHtml,
  str,
  formatMoney,
  buildPagination,
  SHOP_TIMEZONE,
};
