# Theme preview (local, no Shopify store)

A small Node server that renders the theme at the repository root with
[liquidjs](https://liquidjs.com/) plus an emulation of the Shopify-specific parts, so pages
can be opened and screenshotted without a store.

**It is an approximation for layout and visual checks.** It is not Shopify's renderer:
before publishing, check the theme on a real store (theme preview / `shopify theme dev`).

## Run

```bash
cd dev/preview && npm install        # once (installs liquidjs)
node dev/preview/server.js           # http://localhost:4173  (index of pages: /__preview)
node dev/preview/server.js 4200      # another port
```

Theme files are re-read on every request: edit, reload. Restart only after changing files
in `dev/preview/` itself.

| Option | Meaning |
| --- | --- |
| `[port]` / `--port N` / `$PORT` | Port (default 4173) |
| `--refresh` | Download the product catalogue again |
| `--theme <dir>` | Render another theme folder |
| `--catalogue <dir>` | Use `products.json` / `collections.json` from a folder instead of the store catalogue |
| `--quiet` | Do not log requests |

### Screenshots

```bash
node dev/preview/screenshot.js <url-path> <out.png> [width=1440] [height=900] [full|viewport]
node dev/preview/screenshot.js / dev/preview/out/home.png
node dev/preview/screenshot.js /products/vaq-trust-me-tee dev/preview/out/pdp-mobile.png 390 844 viewport
node dev/preview/screenshot.js /cart dev/preview/out/cart.png 1440 900 full --add=44507262451801:2
node dev/preview/screenshot.js / dev/preview/out/drawer.png 1440 900 viewport --click='[data-cart-open]'
```

Uses the globally installed Playwright (Chromium). It waits for fonts, scrolls the page once
so lazy images load, then captures. Below 600px wide it emulates a touch device. If no server
is listening on `$PREVIEW_URL` (default `http://localhost:4173`) it starts a temporary one.
Extra options: `--add=<variant id>[:qty]`, `--click=<selector>`, `--selector=<selector>`,
`--wait=<ms>`, `--scale=<n>`, `--mobile`, `--desktop`, `--animations`. Console errors, failed
requests, broken images and horizontal overflow are printed to stderr.

### Self-test

```bash
node dev/preview/fixtures/run.js     # or: npm test (in dev/preview)
```

Renders the tiny theme in `fixtures/theme` with the fixed catalogue in `fixtures/catalogue`
and checks the harness itself (schema defaults, blocks, `form`, `paginate`, `image_url`,
money, `t`, cart API, section rendering). It does not test the real theme.

## Data

- **Products and collections** come from the live store's public JSON
  (`/products.json`, `/collections.json`, `/collections/<handle>/products.json`), fetched with
  `curl` and cached in `dev/preview/.cache/`. `--refresh` refetches. Prices are in cents,
  like Shopify.
- **Everything else is placeholder content** defined in `lib/store.js`: the menus
  (`main-menu`, `footer`), two pages (`contact`, `sample-page`), a blog (`news`) with three
  sample articles, four policies, four countries, and a sample customer / order / gift card
  for the account and gift card templates.
- **Images in settings** (`shopify://shop_images/X`) point at
  `https://www.vaquxy.com/cdn/shop/files/X`. Their real dimensions are read once from the
  file header (cached); if that fails they are 2000x1333.

## Overriding theme settings

- `dev/preview/overrides.json`: `{ "settings": { "color_accent": "#00aa00" } }`, applied on
  top of `config/settings_data.json`. Optional keys: `"linklists"` (replace or add menus,
  `{ "main-menu": { "title": "...", "links": [{ "title": "...", "url": "..." }] } }`) and
  `"filters": true` (see below).
- Per request: `?preview_settings=<url-encoded JSON>`, for example
  `/?preview_settings=%7B%22sale_end_date%22%3A%222030-01-01%22%7D`.

## What is emulated

**Pages**: `/`, `/products/:handle`, `/collections`, `/collections/:handle` (`?sort_by=`,
`?page=`, `/collections/all`), `/cart`, `/search?q=`, `/pages/:handle` (uses
`page.<handle>.json` when it exists), `/blogs/:handle`, `/blogs/:handle/:article`,
`/policies/:handle` (rendered with the page template), `/account/login`, `/account/register`,
`/account`, `/account/addresses`, `/account/orders/:id`, `/account/activate/...`,
`/account/reset/...`, `/password` (with `layout/password.liquid`), `/gift_cards/...`,
anything else is the 404 template with status 404. `/assets/<file>` serves theme assets.

**AJAX**: `/products/:handle.js`, `/cart.js`, `/cart/add.js`, `/cart/change.js`,
`/cart/update.js`, `/cart/clear.js` (JSON, form-encoded or multipart bodies; `sections` and
`sections_url` for bundled section rendering), `?sections=a,b` and `?section_id=a` on any
page, `/search/suggest` (`section_id` or `.json`), `/recommendations/products`. Posts to
`/localization`, `/contact`, `/cart` and the account forms answer with a 303 redirect
(`/contact` adds `?contact_posted=true` or `?customer_posted=true`, like Shopify, so success
messages can be seen). The cart lives in memory, one per browser cookie.

**Liquid**: JSON templates, section groups, `{% section %}`, `{% sections %}`, `{% schema %}`
(defaults, blocks, `block_order`, `disabled`, setting types resolved to objects),
`{% form %}`, `{% paginate %}`, `{% style %}`, `{% javascript %}`, `{% stylesheet %}`,
`{% render %}`, `{% layout %}`; the Shopify filters the theme uses (money, `image_url`,
`image_tag`, `asset_url`, `t`, `date`/`time_tag`, colour filters, `placeholder_svg_tag`,
`payment_type_svg_tag`, `payment_button`, `default_errors`, `format_address`, ...); the
global objects (`shop`, `settings`, `routes`, `request`, `template`, `cart`, `collections`,
`all_products`, `linklists`, `pages`, `blogs`, `localization`, `search`,
`predictive_search`, `recommendations`, ...). Ruby Liquid behaviour is reproduced where
liquidjs differs (integer and float arithmetic, `nil` comparisons, `default`, `date` in the
shop's time zone, `json` escaping).

**Diagnostics**: a missing section, snippet or template leaves
`<!-- preview: missing sections/foo.liquid -->` in the HTML and one line on stderr. A Liquid
error inside a section shows a red box with the message and file name; the rest of the page
still renders. Unknown filters and tags, missing translations, missing assets, settings that
are not in a schema and `image_url` without a size are logged once each to stderr (also
listed on `/__preview`).

## What is not emulated

- **Checkout, customer accounts, payments, apps, app blocks, analytics.** Forms submit
  nowhere real. `payment_button` prints Shopify's placeholder markup only; `payment_terms`
  prints nothing. `content_for_header` is a small `window.Shopify` stub.
- **Liquid errors**: Shopify prints `Liquid error (...)` inline and keeps rendering the same
  file; the preview replaces the whole section with the red box. Shopify is stricter about
  some things the preview only warns about (settings missing from a schema, `image_url`
  without a width or height, unknown filters).
- **Catalogue limits**: only what the public JSON exposes. No inventory quantities,
  metafields, videos or 3D models, selling plans, discounts, markets or multiple currencies
  and languages (one currency, USD; one language, English). Collection sort orders
  `manual` and `best-selling` both use the order the store returns.
- **Storefront filtering** (`collection.filters`, `search.filters`) is empty by default.
  `?preview_filters=1` (or `"filters": true` in `overrides.json`) turns on a rough emulation
  for collections: availability, price and size/colour options.
- **Search** is a simple prefix match on titles, vendor, type and tags, not Shopify's search.
  **Recommendations** are other products from the same collections.
- **Images**: `image_url` builds the same URL shape as Shopify (`?v=...&width=...`) on the
  store's CDN, so the browser needs network access to show them. `payment_type_svg_tag` and
  `placeholder_svg_tag` draw simplified stand-ins, not Shopify's artwork.
  `shopify_asset_url` points at `cdn.shopify.com/s/shopify/<file>`, which only has the older
  support scripts (the gift card QR code script is not there).
- **Section ids** are stable but not Shopify's (`template--<number>__<key>`,
  `sections--<group file name>__<key>`).
- **Theme editor** behaviour (`request.design_mode`, `block.shopify_attributes`, presets).
- Validation Shopify performs on upload (schema rules, JSON template rules, file size and
  count limits). Run `shopify theme check` for that.
