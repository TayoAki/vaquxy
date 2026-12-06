'use strict';
/**
 * In-memory cart that answers like Shopify's AJAX Cart API (/cart.js, /cart/add.js, ...).
 * One cart per browser (keyed by a cookie), forgotten when the server restarts.
 */
const crypto = require('crypto');
const { httpsUrl, stripHtml } = require('./drops');

class CartError extends Error {
  constructor(status, description) {
    super(description);
    this.status = status;
    this.description = description;
  }
  toJSON() {
    return { status: this.status, message: 'Cart Error', description: this.description };
  }
}

function lineKey(variantId, properties) {
  const hash = crypto
    .createHash('md5')
    .update(JSON.stringify(properties || {}))
    .digest('hex');
  return `${variantId}:${hash}`;
}

function toQuantity(q, fallback) {
  if (q === undefined || q === null || q === '') return fallback;
  const n = parseInt(q, 10);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

class Cart {
  constructor(store) {
    this.store = store;
    this.token = crypto.randomBytes(16).toString('hex');
    this.lines = []; // { key, variantId, quantity, properties }
    this.note = null;
    this.attributes = {};
  }

  _lookup(variantId) {
    const hit = this.store.variantsById.get(String(variantId));
    if (!hit) throw new CartError(404, 'Cannot find variant');
    return hit;
  }

  add(input) {
    const variantId = input.id;
    if (variantId === undefined || variantId === null || variantId === '') {
      throw new CartError(400, 'Parameter Missing or Invalid: Required parameter missing or invalid: items');
    }
    const { product, variant } = this._lookup(variantId);
    const quantity = toQuantity(input.quantity, 1);
    if (!variant.available) {
      const name = product.variants.length === 1 && variant.title === 'Default Title' ? product.title : `${product.title} - ${variant.title}`;
      throw new CartError(422, `The product '${name}' is already sold out.`);
    }
    const properties = input.properties && typeof input.properties === 'object' ? input.properties : {};
    const key = lineKey(variant.id, properties);
    let line = this.lines.find((l) => l.key === key);
    if (line) {
      line.quantity += quantity;
    } else {
      line = { key, variantId: variant.id, quantity, properties };
      this.lines.unshift(line); // newest first, like Shopify
    }
    return this.lineJson({ ...line, quantity });
  }

  _find(input) {
    if (input.line !== undefined && input.line !== null && input.line !== '') {
      const idx = parseInt(input.line, 10) - 1;
      return this.lines[idx] || null;
    }
    const id = String(input.id === undefined ? '' : input.id);
    return this.lines.find((l) => l.key === id) || this.lines.find((l) => String(l.variantId) === id) || null;
  }

  change(input) {
    const line = this._find(input);
    if (!line) {
      if (input.line !== undefined && input.line !== null && input.line !== '') {
        throw new CartError(400, 'Parameter Missing or Invalid: line');
      }
      throw new CartError(404, 'no valid id or line parameter');
    }
    const quantity = toQuantity(input.quantity, line.quantity);
    if (input.properties && typeof input.properties === 'object') line.properties = input.properties;
    if (quantity === 0) this.lines = this.lines.filter((l) => l !== line);
    else line.quantity = quantity;
    return this.toJSON();
  }

  update(input) {
    const updates = input.updates;
    if (Array.isArray(updates)) {
      const snapshot = this.lines.slice();
      updates.forEach((q, i) => {
        if (snapshot[i]) snapshot[i].quantity = toQuantity(q, snapshot[i].quantity);
      });
    } else if (updates && typeof updates === 'object') {
      for (const [id, q] of Object.entries(updates)) {
        const quantity = toQuantity(q, null);
        if (quantity === null) continue;
        const line = this._find({ id });
        if (line) line.quantity = quantity;
        else if (quantity > 0) this.add({ id, quantity });
      }
    }
    this.lines = this.lines.filter((l) => l.quantity > 0);
    if (input.note !== undefined) this.note = input.note === '' ? null : String(input.note);
    if (input.attributes && typeof input.attributes === 'object') Object.assign(this.attributes, input.attributes);
    return this.toJSON();
  }

  clear() {
    this.lines = [];
    this.note = null;
    this.attributes = {};
    return this.toJSON();
  }

  get itemCount() {
    return this.lines.reduce((n, l) => n + l.quantity, 0);
  }

  lineJson(line) {
    const { product, variant } = this._lookup(line.variantId);
    const single = product.variants.length === 1 && variant.title === 'Default Title';
    const img = variant.featured_image || product.images[0] || null;
    const linePrice = variant.price * line.quantity;
    return {
      id: variant.id,
      properties: line.properties || {},
      quantity: line.quantity,
      variant_id: variant.id,
      key: line.key,
      title: single ? product.title : `${product.title} - ${variant.title}`,
      price: variant.price,
      original_price: variant.price,
      presentment_price: variant.price / 100,
      discounted_price: variant.price,
      line_price: linePrice,
      original_line_price: linePrice,
      total_discount: 0,
      discounts: [],
      sku: variant.sku || '',
      grams: variant.grams || 0,
      vendor: product.vendor,
      taxable: variant.taxable,
      product_id: product.id,
      product_has_only_default_variant: single,
      gift_card: false,
      final_price: variant.price,
      final_line_price: linePrice,
      url: `/products/${product.handle}?variant=${variant.id}`,
      featured_image: img
        ? {
            aspect_ratio: img.width && img.height ? Math.round((img.width / img.height) * 1000) / 1000 : null,
            alt: img.alt || product.title,
            height: img.height,
            url: httpsUrl(img.src),
            width: img.width,
          }
        : { aspect_ratio: null, alt: null, height: null, url: null, width: null },
      image: img ? httpsUrl(img.src) : null,
      handle: product.handle,
      requires_shipping: variant.requires_shipping,
      product_type: product.product_type,
      product_title: product.title,
      product_description: stripHtml(product.body_html).replace(/\s+/g, ' ').trim(),
      variant_title: single ? null : variant.title,
      variant_options: [variant.option1, variant.option2, variant.option3].filter((o) => o !== null && o !== undefined),
      options_with_values: single
        ? []
        : product.options.map((o) => ({ name: o.name, value: variant[`option${o.position}`] })),
      line_level_discount_allocations: [],
      line_level_total_discount: 0,
      has_components: false,
    };
  }

  toJSON() {
    // Drop lines whose variant vanished from the catalogue (e.g. after a cache refresh).
    this.lines = this.lines.filter((l) => this.store.variantsById.has(String(l.variantId)));
    const items = this.lines.map((l) => this.lineJson(l));
    const total = items.reduce((n, i) => n + i.final_line_price, 0);
    return {
      token: this.token,
      note: this.note,
      attributes: this.attributes,
      original_total_price: total,
      total_price: total,
      total_discount: 0,
      total_weight: items.reduce((n, i) => n + i.grams * i.quantity, 0),
      item_count: items.reduce((n, i) => n + i.quantity, 0),
      items,
      requires_shipping: items.some((i) => i.requires_shipping),
      currency: 'USD',
      items_subtotal_price: total,
      cart_level_discount_applications: [],
      discount_codes: [],
    };
  }
}

module.exports = { Cart, CartError };
