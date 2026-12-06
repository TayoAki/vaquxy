# Vaquxy — Shopify theme

An Online Store 2.0 theme for [vaquxy.com](https://www.vaquxy.com). The layout and design system follow the
structure documented in [`SITE_SPEC.md`](SITE_SPEC.md) (dark hero with a countdown, trust bar, product rails,
category tiles, full-bleed banners, deal promo, steps, email signup, dark footer); all content, products, policies
and imagery are Vaquxy's own.

No build step: the theme is plain Liquid, one stylesheet (`assets/theme.css`) and one script (`assets/theme.js`).

## Install

**Shopify CLI**

```bash
shopify theme push --unpublished --store your-store.myshopify.com
```

**Or upload a zip** — zip the folders `assets config layout locales sections snippets templates` and upload it in
*Online Store → Themes → Add theme → Upload zip file*.

**Or connect this repository** in *Online Store → Themes → Add theme → Connect from GitHub*. `.shopifyignore`
keeps the docs and dev tooling out of the store.

Preview the theme before publishing it.

## After installing — things to check in the theme editor

| Where | What |
|---|---|
| Theme settings → Promotion | **Offer end date.** Every countdown (hero, deal promo, product offer card) counts down to this one date and hides itself when the date is empty or has passed. It ships empty, so no countdown shows until you set it. |
| Theme settings → Brand | Logo (`IMG_3879.png` from your store files is pre-selected), favicon, footer logo. |
| Theme settings → Colors | **Product image background** is white to match your current product photos. If you shoot on grey or transparent backgrounds later, change it here. |
| Home page → Hero / Image banner | The hero and "Complete The Fit" banner point at two images already in your store files. Swap them for new shots any time; set the focal point on the image so the crop is right on wide screens. |
| Home page → Brand story | The first paragraph is placeholder copy — replace it with your own story. Add a portrait photo (the logo is shown until you do). |
| Header | Offer banner text, scrolling announcements, menu (`main-menu`). |
| Product page → Offer card | Shown only on products in the `2-for-100` collection. Add a footnote that says how the deal is applied (automatic discount or code). |
| Product page → Variant picker | Pick a page to use as the **Size guide** pop-up. |
| Footer group → Mobile offer bar | The bar pinned to the bottom of phones. |
| Shopify admin → Discounts | The theme only *displays* the 2 for $100 offer. The discount itself is configured in Shopify. |
| Search & Discovery app | Choose which filters appear on collection pages. |

The copy about shipping times and returns on the home page and product page was written from the store's published
shipping and refund policies. Update it if those policies change.

## Structure

```
assets/      theme.css, theme.js, customer.js, self-hosted fonts (Bebas Neue, DM Sans — SIL OFL, see /licenses)
config/      theme settings
layout/      theme.liquid, password.liquid
locales/     en.default.json
sections/    header + footer groups, home sections, product, collection, cart, search, pages, blog, accounts
snippets/    product card, cart line, filters, icons, countdown, quick shop, wishlist drawer, …
templates/   JSON templates (+ gift_card.liquid)
dev/preview/ local preview server used during development (not uploaded to Shopify)
```

## Features

- Sticky header with offer banner, scrolling announcements, dropdown menus, country/currency selector
- Predictive search overlay, cart drawer (Section Rendering API), browser-stored wishlist, Quick Shop modal
- Product cards with swipeable photos, sale badges and percentage
- Product page with swipe gallery + lightbox, variant buttons with availability, dynamic checkout, offer card,
  size-guide pop-up, collapsible rows, app-block slot (reviews etc.), product recommendations
- Collection page with Search & Discovery filters, sorting, mobile filter/sort sheets and "Load more"
- Works without JavaScript for the essentials (navigation links, add to cart, cart updates, pagination, filters)

## Local preview (development)

```bash
cd dev/preview && npm install && node server.js
```

Then open <http://localhost:4173>. The preview server renders the theme with the store's public catalogue and
approximates Shopify's Liquid; it is a development aid, not a substitute for previewing on Shopify.

## Linting

```bash
shopify theme check
```
