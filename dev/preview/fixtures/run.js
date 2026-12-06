#!/usr/bin/env node
'use strict';
/**
 * Self-test of the preview harness against the tiny theme in fixtures/theme and the fixed
 * catalogue in fixtures/catalogue (no network, no dependency on the real theme).
 *
 *   node dev/preview/fixtures/run.js
 *
 * It checks the harness (schema defaults, blocks, form, paginate, image_url, money, t, the
 * cart API, section rendering...), not the theme. Expected stderr lines from the fixtures
 * (unknown filter, missing snippet, a deliberate Liquid error) are part of the test.
 */
const path = require('path');
const { createServer } = require('../server');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
}
function has(name, haystack, needle) {
  const ok = typeof haystack === 'string' && haystack.includes(needle);
  check(name, ok, ok ? '' : `expected to find: ${needle}`);
}
function lacks(name, haystack, needle) {
  const ok = typeof haystack === 'string' && !haystack.includes(needle);
  check(name, ok, ok ? '' : `expected NOT to find: ${needle}`);
}
function item(html, key) {
  const m = html.match(new RegExp(`<li data-t="${key}">([\\s\\S]*?)</li>`));
  return m ? m[1].trim() : null;
}
function eq(name, actual, expected) {
  check(name, actual === expected, actual === expected ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function main() {
  const stderr = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    stderr.push(String(chunk));
    return true;
  };

  const server = createServer({
    port: 0,
    themeRoot: path.join(__dirname, 'theme'),
    catalogueDir: path.join(__dirname, 'catalogue'),
    previewDir: __dirname,
    quiet: true,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const request = async (url, options = {}) => {
    const res = await fetch(base + url, { redirect: 'manual', ...options, headers: { ...(options.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, text, headers: res.headers, json: () => JSON.parse(text) };
  };
  const post = (url, body, headers = {}) => request(url, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } });

  try {
    /* ---- home: schema defaults, blocks, groups, static sections ---- */
    const home = await request('/');
    const html = home.text;
    eq('home: status 200', home.status, 200);
    has('layout: content_for_header is emitted', html, 'window.Shopify');
    has('layout: body class from template.name', html, '<body class="template-index" data-template="index" data-page-type="index">');
    has('section group: wrapper id and group class', html, '<div id="shopify-section-sections--fx-group__announce" class="shopify-section shopify-section-group-fx-group">');
    has('section group: settings from the group JSON', html, 'data-location="header">From the group</p>');
    lacks('section group: disabled section is skipped', html, 'Disabled section');
    has('static section: id is the file name, schema default used', html, '<div id="shopify-section-fx-static" class="shopify-section"><p class="fx-static" data-id="fx-static" data-location="static">Static default</p>');
    check('template section: wrapper uses schema tag and class', /<section id="shopify-section-template--\d+__defaults" class="shopify-section fx-wrap">/.test(html), 'wrapper for "defaults" not found');
    has('schema defaults: text', html, '<h2>Default heading</h2>');
    has('schema defaults: range is a number', html, '<p class="count">4|5</p>');
    has('schema defaults: checkbox', html, '<p class="check">true</p>');
    has('schema defaults: color object', html, '<p class="color">#c8102e|200|rgb(200, 16, 46)</p>');
    has('schema defaults: blank image_picker is nil', html, '<p class="image">no image</p>');
    has('schema defaults: blank collection is nil', html, '<p class="collection">no collection|</p>');
    has('schema defaults: link_list default resolves to a menu', html, '<p class="menu">Search,Contact</p>');
    has('schema defaults: richtext', html, '<div class="rich"><p>Default body</p></div>');
    has('template settings override defaults', html, '<h2>Custom heading</h2>');
    has('template settings: range and checkbox', html, '<p class="count">7|8</p>\n  <p class="check">false</p>');
    has('template settings: shop image gets the store file URL and default size', html, '<p class="image">//www.vaquxy.com/cdn/shop/files/fixture.png?width=400|2000x1333</p>');
    has('template settings: collection object', html, '<p class="collection">Fixture Tees|12</p>');
    has('template settings: product object', html, '<p class="product">Fixture Tee 3</p>');
    has('template settings: url resolves shopify:// links', html, '<p class="url">/collections/fixture-tees</p>');
    has('template settings: richtext links are resolved', html, '<a href="/pages/contact">body</a>');
    has('blocks: block_order respected, disabled skipped, block defaults merged', html, '<ul><li  data-type="item" data-id="b3">Third|9</li><li  data-type="item" data-id="b1">First|3</li></ul>');
    lacks('template: disabled section is skipped', html, 'data-location="template">Static default');
    has('global settings: settings_data over schema default', html, 'data-text="from settings_data"');
    has('global settings: schema default', html, 'data-color="#ff0000"');
    has('global settings: overrides.json', html, 'data-flag="false"');
    has('globals: customer is nil, menu is available', html, 'data-customer="no">7 menu links</p>');

    /* ---- filters ---- */
    eq('money', item(html, 'money'), '$13.50');
    eq('money: thousands separator', item(html, 'money-thousands'), '$1,234.50');
    eq('money_without_trailing_zeros', item(html, 'money-nozeros'), '$70');
    eq('money_with_currency', item(html, 'money-currency'), '$13.50 USD');
    eq('money_without_currency', item(html, 'money-plain'), '13.50');
    eq('t: plain keys are HTML-escaped', item(html, 't-plain'), 'Tom &amp; Jerry');
    eq('t: _html keys are not escaped', item(html, 't-html'), '<b>Bold</b> text');
    eq('t: interpolation', item(html, 't-var'), 'Hello Ada');
    eq('t: interpolated values are escaped for plain keys', item(html, 't-var-escaped'), 'Hello &lt;b&gt;Ada&lt;/b&gt;');
    eq('t: nothing is escaped for _html keys (time_tag passed in)', item(html, 't-html-var'), 'Placed on <time datetime="2026-03-05T12:00:00Z">March 5, 2026</time>');
    eq('t: pluralisation (one)', item(html, 't-one'), '1 item');
    eq('t: pluralisation (other)', item(html, 't-other'), '3 items');
    eq('t: missing key', item(html, 't-missing'), 'translation missing: en.fx.nope');
    eq('image_url: width', item(html, 'image-url'), '//cdn.shopify.com/s/files/1/0000/0001/files/fixture-3-1.png?v=1700000000&width=300');
    eq('image_url: parameters sorted, product input', item(html, 'image-url-crop'), '//cdn.shopify.com/s/files/1/0000/0001/files/fixture-3-1.png?crop=center&height=100&v=1700000000&width=200');
    eq(
      'image_tag',
      item(html, 'image-tag'),
      '<img src="//cdn.shopify.com/s/files/1/0000/0001/files/fixture-3-1.png?v=1700000000&amp;width=300" alt="Fixture Tee 3" srcset="//cdn.shopify.com/s/files/1/0000/0001/files/fixture-3-1.png?v=1700000000&amp;width=300 300w" width="300" height="375">'
    );
    has('image_tag: widths, sizes, extra attributes', item(html, 'image-tag-attrs') || '', 'width=400 400w" width="600" height="750" loading="lazy" class="fx-img" sizes="50vw">');
    eq('divided_by: integer division', item(html, 'int-div'), '2');
    eq('divided_by: float division', item(html, 'float-div'), '2.5');
    eq('times: float result keeps .0', item(html, 'float-times'), '7.0');
    eq('round', item(html, 'round'), '5|4.45');
    eq('discount percentage arithmetic', item(html, 'percent'), '66');
    eq('default (nil, allow_false, empty string)', item(html, 'default'), 'fallback|false|empty');
    eq('date: zone-less strings are shop-local', item(html, 'date'), 'Mar 5, 2026 14:30');
    eq('handleize', item(html, 'handle'), 'hello-world-co');
    eq('escape', item(html, 'escape'), '&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&lt;/a&gt;');
    eq('json', item(html, 'json'), '"a\\u003cb"|["Size"]');
    eq('asset_url', item(html, 'asset'), '/assets/fixture.css');
    eq('color filters and color object', item(html, 'color'), 'rgb(255, 0, 0)|rgba(255, 0, 0, 0.5)|255');
    eq('nil == blank, nil comparisons are false', item(html, 'blank'), 'blank|not gt');
    eq('size of products / collections / variants', item(html, 'size'), '12|2|3');
    eq('unknown filter passes the value through', item(html, 'unknown-filter'), 'kept');
    eq('unknown tag is ignored', item(html, 'unknown-tag'), 'after tag');
    has('render with parameters', item(html, 'render') || '', 'data-label="Card" data-index="0">Fixture Tee 3:$13.50:sale</span>');
    has('render for ... as', item(html, 'render-for') || '', 'data-index="2">Fixture Tee 1:$11.00</span>');
    eq('render: missing snippet leaves a comment', item(html, 'render-missing'), '<!-- preview: missing snippets/fx-missing-snippet.liquid -->');
    has('placeholder_svg_tag', item(html, 'placeholder') || '', '<svg class="fx-placeholder"');
    has('style tag', html, '<style data-shopify>\n  .fx-filters { color: #ff0000; }\n</style>');
    has('javascript tag: Liquid inside is not rendered', html, "window.fxJavascript = '{{ not rendered }}';");
    has('stylesheet tag', html, '.fx-stylesheet { color: blue; }');
    lacks('schema tag prints nothing', html, '"name": "Fixture filters"');

    /* ---- forms ---- */
    check(
      'form product',
      /<form method="post" action="\/cart\/add" id="fx-product-form" accept-charset="UTF-8" class="fx-form" enctype="multipart\/form-data" data-kind="product"><input type="hidden" name="form_type" value="product" \/><input type="hidden" name="utf8" value="✓" \/><input type="hidden" name="id" value="9100000000010"><input type="hidden" name="product-id" value="9000000000001" \/><input type="hidden" name="section-id" value="template--\d+__forms" \/><\/form>/.test(html),
      'product form markup differs'
    );
    has('form contact', html, '<form method="post" action="/contact#contact_form" id="contact_form" accept-charset="UTF-8" class="contact-form"><input type="hidden" name="form_type" value="contact" /><input type="hidden" name="utf8" value="✓" />');
    has('form customer (newsletter)', html, '<form method="post" action="/contact#contact_form" id="fx-newsletter" accept-charset="UTF-8" class="contact-form"><input type="hidden" name="form_type" value="customer" />');
    has('form cart', html, '<form method="post" action="/cart" id="cart_form" accept-charset="UTF-8" class="fx-cart-form" enctype="multipart/form-data"><input type="hidden" name="form_type" value="cart" />');
    has('form localization', html, '<form method="post" action="/localization" id="fx-locale" accept-charset="UTF-8" class="shopify-localization-form" enctype="multipart/form-data"><input type="hidden" name="form_type" value="localization" /><input type="hidden" name="utf8" value="✓" /><input type="hidden" name="_method" value="put" /><input type="hidden" name="return_to" value="/" />');
    has('form customer_login', html, '<form method="post" action="/account/login" id="customer_login" accept-charset="UTF-8" data-login-with-shop-sign-in="true">');
    lacks('form.posted_successfully? is false by default', html, 'fx-posted');
    has('form.posted_successfully? after a contact post', (await request('/?contact_posted=true')).text, '<p class="fx-posted">Thanks</p>');

    /* ---- robustness ---- */
    has('Liquid error: red box with message and file', html, 'Liquid error in sections/fx-error.liquid\ndivided by 0');
    has('Liquid error: the rest of the page still renders', html, 'id="fx-globals"');
    has('missing section leaves a comment', html, '<!-- preview: missing sections/fx-does-not-exist.liquid -->');
    const log = stderr.join('');
    has('stderr: unknown filter logged with file', log, 'unknown filter "fx_unknown_filter" in sections/fx-filters.liquid');
    has('stderr: unknown tag logged with file', log, 'unknown tag "fx_unknown_tag" in sections/fx-filters.liquid');
    has('stderr: missing section logged', log, 'missing sections/fx-does-not-exist.liquid');
    has('stderr: missing snippet logged', log, 'missing snippets/fx-missing-snippet.liquid');
    await request('/');
    eq('stderr: unknown filter is logged once', stderr.join('').split('unknown filter "fx_unknown_filter"').length - 1, 1);

    /* ---- settings overrides in the URL ---- */
    const inline = await request(`/?preview_settings=${encodeURIComponent(JSON.stringify({ fx_text: 'inline', fx_color: '#00ff00' }))}`);
    has('?preview_settings overrides global settings', inline.text, 'data-text="inline" data-color="#00ff00"');

    /* ---- collection: paginate + sort ---- */
    const page2 = (await request('/collections/fixture-tees?page=2')).text;
    has('paginate: object', page2, 'data-pages="3" data-current="2" data-items="12" data-size="5" data-offset="5"');
    has('paginate: page slice', page2, '<ul><li>fixture-tee-6</li><li>fixture-tee-7</li><li>fixture-tee-8</li><li>fixture-tee-9</li><li>fixture-tee-10</li></ul>');
    has('paginate: previous/next urls', page2, '<p class="prev">/collections/fixture-tees?page=1</p>\n  <p class="next">/collections/fixture-tees?page=3</p>');
    has('paginate: parts', page2, '<p class="parts">[1:/collections/fixture-tees?page=1][2][3:/collections/fixture-tees?page=3]</p>');
    has('default_pagination', page2, '<span class="page current">2</span> <span class="page"><a href="/collections/fixture-tees?page=3" title="">3</a></span> <span class="next"><a href="/collections/fixture-tees?page=3" title="">Next &raquo;</a></span>');
    has('collection counts outside paginate', page2, '<p class="fx-sort">|manual|12|12|12</p>');
    const sorted = (await request('/collections/fixture-tees?sort_by=price-descending')).text;
    has('sort_by=price-descending', sorted, '<ul><li>fixture-tee-12</li><li>fixture-tee-11</li><li>fixture-tee-10</li><li>fixture-tee-9</li><li>fixture-tee-8</li></ul>');
    has('sort_by is kept in pagination links', sorted, '/collections/fixture-tees?sort_by=price-descending&page=2');
    has('collection.sort_by reflects the URL', sorted, '<p class="fx-sort">price-descending|');
    const titleDesc = (await request('/collections/fixture-pair?sort_by=title-ascending')).text;
    has('sort_by=title-ascending', titleDesc, '<ul><li>fixture-tee-1</li><li>fixture-tee-3</li></ul>');
    has('manual order follows the collection', (await request('/collections/fixture-pair')).text, '<ul><li>fixture-tee-3</li><li>fixture-tee-1</li></ul>');
    has('/collections/all lists every product', (await request('/collections/all?page=3')).text, 'data-pages="3" data-current="3" data-items="12"');
    eq('unknown collection is a 404', (await request('/collections/nope')).status, 404);

    /* ---- product ---- */
    const product = (await request('/products/fixture-tee-2')).text;
    has('product: first available variant', product, 'data-available="true" data-variant="9100000000021" data-variant-title="M" data-selected="none"');
    const variant = (await request('/products/fixture-tee-2?variant=9100000000022')).text;
    has('product: ?variant= selects a variant', variant, 'data-variant="9100000000022" data-variant-title="L" data-selected="9100000000022"');
    has('product: options_with_values', variant, '<p class="option" data-name="Size" data-selected="L">S/M/L</p>');
    const sale = (await request('/products/fixture-tee-3')).text;
    has('product: price and compare_at_price in cents', sale, 'data-price="$13.50" data-compare="$40.00"');
    const embedded = JSON.parse(sale.match(/<script type="application\/json" id="fx-product-json">([\s\S]*?)<\/script>/)[1]);
    eq('product | json: price in cents', embedded.price, 1350);
    eq('product | json: options are names', JSON.stringify(embedded.options), '["Size"]');
    eq('product | json: variants', embedded.variants.length, 3);
    has('product: sold out', (await request('/products/fixture-tee-5')).text, 'data-available="false"');
    eq('unknown product is a 404', (await request('/products/nope')).status, 404);

    const ajax = await request('/products/fixture-tee-3.js');
    const pj = ajax.json();
    has('product.js: content type', ajax.headers.get('content-type') || '', 'application/json');
    eq('product.js: options with values', JSON.stringify(pj.options), '[{"name":"Size","position":1,"values":["S","M","L"]}]');
    eq('product.js: prices in cents', `${pj.price}/${pj.compare_at_price}/${pj.variants[0].price}/${pj.variants[0].compare_at_price}`, '1350/4000/1350/4000');
    eq('product.js: images are URLs, media present', `${typeof pj.images[0]}/${pj.featured_image === pj.images[0]}/${pj.media.length}`, 'string/true/2');
    eq('product.js: unknown handle is a 404', (await request('/products/nope.js')).status, 404);

    /* ---- cart API ---- */
    const empty = (await request('/cart.js')).json();
    eq('cart.js: empty cart', `${empty.item_count}/${empty.total_price}/${empty.items.length}/${empty.currency}`, '0/0/0/USD');
    const added = await post('/cart/add.js', { id: 9100000000031, quantity: 2, sections: 'fx-cart', sections_url: '/cart' });
    const addedJson = added.json();
    eq('cart/add.js: line item', `${added.status}/${addedJson.variant_id}/${addedJson.quantity}/${addedJson.price}/${addedJson.line_price}/${addedJson.title}`, '200/9100000000031/2/1350/2700/Fixture Tee 3 - M');
    has('cart/add.js: bundled section rendering', (addedJson.sections || {})['fx-cart'] || '', 'data-count="2" data-total="$27.00">Fixture Tee 3 / M x2 = $27.00;</p>');
    const form = await request('/cart/add.js', { method: 'POST', body: 'id=9100000000010&quantity=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    eq('cart/add.js: form-encoded body', `${form.status}/${form.json().variant_id}`, '200/9100000000010');
    const multipart = await request('/cart/add.js', { method: 'POST', body: (() => { const f = new FormData(); f.append('id', '9100000000010'); f.append('quantity', '2'); f.append('sections', 'fx-cart'); return f; })() });
    eq('cart/add.js: multipart body (FormData)', `${multipart.status}/${multipart.json().quantity}/${typeof multipart.json().sections['fx-cart']}`, '200/2/string');
    const many = await post('/cart/add.js', { items: [{ id: 9100000000041, quantity: 1 }, { id: 9100000000061, quantity: 1 }] });
    eq('cart/add.js: items[]', `${many.status}/${many.json().items.length}`, '200/2');
    const soldOut = await post('/cart/add.js', { id: 9100000000050, quantity: 1 });
    eq('cart/add.js: sold out is a 422', `${soldOut.status}/${soldOut.json().status}/${soldOut.json().message}`, '422/422/Cart Error');
    eq('cart/add.js: unknown variant is a 404', (await post('/cart/add.js', { id: 1, quantity: 1 })).status, 404);
    const cart = (await request('/cart.js')).json();
    eq('cart.js: totals', `${cart.item_count}/${cart.total_price}/${cart.items.length}`, `7/${2700 + 3300 + 1400 + 1600}/4`);
    const key = cart.items.find((i) => i.variant_id === 9100000000031).key;
    const changed = (await post('/cart/change.js', { id: key, quantity: 1, sections: 'fx-cart' })).json();
    eq('cart/change.js by key', `${changed.item_count}/${changed.items.find((i) => i.key === key).quantity}`, '6/1');
    has('cart/change.js: sections', changed.sections['fx-cart'], 'data-count="6"');
    const removed = (await post('/cart/change.js', { line: 1, quantity: 0 })).json();
    eq('cart/change.js by line removes with quantity 0', `${removed.items.length}`, '3');
    const updated = (await post('/cart/update.js', { updates: { 9100000000031: 5 }, note: 'hello' })).json();
    eq('cart/update.js', `${updated.items.find((i) => i.variant_id === 9100000000031).quantity}/${updated.note}`, '5/hello');
    has('cart page renders the cart object', (await request('/cart')).text, 'Fixture Tee 3 / M x5 = $67.50;');
    has('layout sees cart.item_count', (await request('/')).text, `data-cart="${updated.item_count}"`);
    const cleared = (await post('/cart/clear.js', {})).json();
    eq('cart/clear.js', `${cleared.item_count}/${cleared.items.length}`, '0/0');
    const formPost = await request('/cart/add', { method: 'POST', body: 'id=9100000000010', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    eq('POST /cart/add without AJAX redirects to the cart', `${formPost.status}/${formPost.headers.get('location')}`, '303//cart');

    /* ---- section rendering API ---- */
    const sections = (await request('/?sections=fx-static,sections--fx-group__announce,nope')).json();
    has('?sections= static section', sections['fx-static'] || '', '<div id="shopify-section-fx-static" class="shopify-section">');
    has('?sections= group section', sections['sections--fx-group__announce'] || '', 'From the group');
    eq('?sections= unknown id is null', sections.nope, null);
    const single = await request('/cart?section_id=fx-cart');
    has('?section_id= returns HTML', single.text, '<div id="shopify-section-fx-cart" class="shopify-section"><p class="fx-cart" data-count="1"');
    eq('?section_id= unknown is a 404', (await request('/?section_id=nope')).status, 404);
    const tplId = (html.match(/id="shopify-section-(template--\d+__custom)"/) || [])[1];
    has('?section_id= with a template section id', (await request(`/?section_id=${tplId}`)).text, '<h2>Custom heading</h2>');

    /* ---- predictive search, recommendations ---- */
    const suggest = await request('/search/suggest?q=tee%201&section_id=predictive-search&resources[type]=product&resources[limit]=4');
    has('search/suggest section rendering', suggest.text, '<ul class="fx-predictive" data-terms="tee 1"><li>Fixture Tee 1</li><li>Fixture Tee 10</li><li>Fixture Tee 11</li><li>Fixture Tee 12</li></ul>');
    const suggestJson = (await request('/search/suggest.json?q=tee&resources[type]=product&resources[limit]=3')).json();
    eq('search/suggest.json', `${suggestJson.resources.results.products.length}/${suggestJson.resources.results.products[0].price}`, '3/11.00');
    const rec = await request('/recommendations/products?product_id=9000000000003&limit=4&section_id=fx-product');
    has('recommendations section rendering', rec.text, '<div class="fx-recommendations" data-performed="true">fixture-tee-1 fixture-tee-2 fixture-tee-4 fixture-tee-5 </div>');
    eq('recommendations JSON', (await request('/recommendations/products.json?product_id=9000000000003&limit=2')).json().products.length, 2);

    /* ---- other routes ---- */
    const notFound = await request('/definitely/not/here');
    eq('unknown URL: status 404', notFound.status, 404);
    has('unknown URL: 404 template', notFound.text, 'data-template="404"');
    has('page.<handle>.json is preferred', (await request('/pages/contact')).text, 'data-template="page.contact"');
    has('page.json for other pages', (await request('/pages/sample-page')).text, 'Default page template');
    has('policies render as a page', (await request('/policies/refund-policy')).text, 'data-template="page" data-page-type="policy"');
    const password = (await request('/password')).text;
    has('password uses layout/password.liquid', password, '<body class="fx-password-layout">');
    has('missing template leaves a comment', (await request('/search?q=x')).text, '<!-- preview: missing templates/search.json -->');
    const css = await request('/assets/fixture.css');
    eq('assets: content type', `${css.status}/${css.headers.get('content-type')}`, '200/text/css; charset=utf-8');
    eq('assets: path traversal is refused', (await request('/assets/..%2f..%2frun.js')).status !== 200, true);
    eq('assets: missing file is a 404', (await request('/assets/nope.js')).status, 404);
    const localization = await request('/localization', { method: 'POST', body: 'form_type=localization&country_code=CA&return_to=%2Fcart', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    eq('POST /localization redirects to return_to', `${localization.status}/${localization.headers.get('location')}`, '303//cart');
    const contact = await request('/contact', { method: 'POST', body: 'form_type=contact', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `${base}/pages/contact` } });
    eq('POST /contact redirects back to the Referer', `${contact.status}/${contact.headers.get('location')}`, '303//pages/contact?contact_posted=true#contact_form');
    const cartPost = await request('/cart', { method: 'POST', body: 'updates%5B%5D=3', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    eq('POST /cart redirects', `${cartPost.status}/${cartPost.headers.get('location')}`, '303//');
    eq('POST /cart applies updates[]', (await request('/cart.js')).json().item_count, 3);
  } finally {
    process.stderr.write = write;
    server.close();
  }

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok || !r.detail ? '' : `\n       ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
