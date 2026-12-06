# Vaquxy Shopify Theme — Complete Site Specification

Single source of truth for the theme build. The **design system** (layout, type, colour, spacing, components,
motion) is taken from the reference storefront `https://vale-forever.org/` (WordPress/WooCommerce, custom
`vale-block` plugin CSS). The **brand, copy, catalogue and policies** are Vaquxy's own
(`https://www.vaquxy.com/`, an existing Shopify store). Nothing from the reference's logo, product imagery,
product names or marketing copy is reused.

Scraped 2026-12-06 with Firecrawl (`/v1/scrape`, markdown + html + screenshot + links), raw `curl`, every linked
stylesheet, and Playwright screenshots at 1440px and 390px.

---

## 1. Project Overview

| | |
|---|---|
| Product | **Vaquxy** — streetwear label (tees, long sleeves, hoodies, sweatsuits, pants, shorts, accessories) |
| Running offer | "2 TEES FOR $100 + FREE SHIPPING" (collection `2-for-100`) |
| Current drop | F/W 26 |
| What the site does | Direct-to-consumer storefront on Shopify |
| Tech stack | Shopify Online Store 2.0 theme: Liquid, JSON templates, section groups, one CSS file, one dependency-free JS file. **Not** Next.js — the site-clone skill's Phase 3 is adapted to a Shopify theme. |
| Repo layout | Theme lives at the repo root (`assets/ config/ layout/ locales/ sections/ snippets/ templates/`) so the branch can be connected with Shopify's GitHub integration or pushed with `shopify theme push`. Non-theme files (`SITE_SPEC.md`, `README.md`, `dev/`) are listed in `.shopifyignore`. |

### 1.1 What is deliberately different from the reference

The reference is a *reseller* and leans on authenticity claims. Vaquxy sells its own product, and its real policies
differ, so these are adapted rather than copied:

| Reference content | Why it can't be copied | Vaquxy default (all editable in the theme editor) |
|---|---|---|
| "Authenticated Reseller", "3-Point Verification", "Every Piece Authenticated", certificate-of-authenticity checklist | Reseller claims; untrue for a first-party brand | Shipping/processing facts from Vaquxy's shipping policy; a "How 2 for $100 works" 3-step section |
| "30-Day Returns · Money-back guarantee" | Vaquxy policy: **all sales final**; exchanges only for wrong size delivered / damaged / defective | Not shown. PDP checklist says to contact support for wrong/damaged items |
| "1 + 1 = 3 · buy 2 get 1 free" | Not a Vaquxy offer | "2 FOR $100 · any 2 tees, free shipping included" |
| "50+ styles / 12K customers / 6 drops", "EST. 2024 — Los Angeles" | Unverifiable for Vaquxy | "40+ Styles" (43 live products), "S–2XL Sizes", "F/W 26 Current drop"; no founding claim |
| Evergreen countdown | A countdown must point at a real deadline | Countdown reads one merchant-set end date/time; hidden when unset or passed |
| Star ratings and customer reviews | Must come from a real reviews app | App-block slots on the product page; no fabricated reviews |
| PayPal Pay Later widget, Klaviyo popup | Third-party embeds | `payment_terms` (Shop Pay Installments) + app embeds |
| Wishlist page (WooCommerce plugin) | No native Shopify wishlist | Browser-stored wishlist with a slide-out drawer (toggle in theme settings) |

---

## 2. Design Tokens

### 2.1 Colour palette (exact values from `vale-block/assets/blocks.css :root`)

| Token | CSS variable | Hex | Use |
|---|---|---|---|
| White | `--vq-white` | `#ffffff` | page background, cards |
| Off-white | `--vq-off` | `#f7f7f7` | alt sections, summary boxes |
| Image well | `--vq-well` | `#ffffff` | behind product photos (cards, gallery, quick shop, cart lines, search, contain-mode category tiles). Theme setting *Product image background*. The reference CSS declares `#f7f7f7` wells; Vaquxy's product photos sit on white, so the default is white to avoid a visible box around each photo. |
| Border | `--vq-brd` | `#e2e2e2` | all 1px hairlines |
| Gray | `--vq-gray` | `#888888` | meta text, struck prices |
| Dark gray | `--vq-dk` | `#444444` | body copy on white |
| Black | `--vq-blk` | `#0e0e0e` | text, dark sections, primary buttons |
| Accent red | `--vq-red` | `#c8102e` | eyebrows, links, sale price, hover states |
| Accent red hover | `--vq-redh` | `#a00d24` | hover of solid red buttons |
| Sale red (deep) | `--vq-sale` | `#b00020` | card sale label, PDP save chip |
| Footer bg | `--vq-foot` | `#0f1012` | footer |
| Footer chip | `--vq-foot-chip` | `#17181c` | footer link pills, hairlines |
| Footer chip hover | `--vq-foot-chip-h` | `#32353f` | |
| Footer text | `--vq-foot-text` | `#a1a4ab` | footer body |
| Footer meta | `--vq-foot-meta` | `#8b8f97` | copyright |
| Dark hairline | — | `#1f1f1f` | trust bar dividers |
| Dark field | — | `#151515` bg / `#2a2a2a` border | newsletter input, promo boxes (`#1a1a1a`/`#2a2a2a`) |
| Success | — | `#4ade80` | newsletter success |

Gradients / shadows (verbatim):

- Top banner + PDP promo card: `linear-gradient(135deg, #2c3f5e, #0a1424 70%)`; ink `#1a2942`; cream tag `#ffe8d0` on text `#5a0012`.
- Category card caption: `linear-gradient(to top, rgba(255,255,255,.95), transparent)`.
- Card hover: `border-color: var(--vq-red); box-shadow: 0 6px 20px rgba(0,0,0,.04); transform: translateY(-3px)`.
- Promo "highlight" box: `box-shadow: 0 0 20px rgba(200,16,46,.12)`.
- Quick-shop panel: `0 24px 60px rgba(0,0,0,.3)`; cart drawer `-4px 0 24px rgba(0,0,0,.12)`; search panel `0 8px 32px rgba(0,0,0,.15)`; mobile menu `0 0 40px rgba(0,0,0,.25)`.

Colours are exposed as theme settings (defaults above) and written to `:root` by `snippets/css-variables.liquid`.

### 2.2 Typography

| Role | Font | Source | Variable |
|---|---|---|---|
| Headings, numerals, stat numbers | **Bebas Neue** 400 | self-hosted woff2 in `assets/` (SIL OFL, from `@fontsource/bebas-neue`) | `--vq-font-h: 'Bebas Neue', 'Arial Narrow', sans-serif` |
| Body, nav, buttons, labels | **DM Sans** variable 100–1000 | self-hosted woff2 in `assets/` (SIL OFL, from `@fontsource-variable/dm-sans`) | `--vq-font-b: 'DM Sans', -apple-system, 'Segoe UI', Roboto, sans-serif` |

The reference self-hosts the same two families (`bebas-neue-latin.woff2`, `dm-sans-latin.woff2`); no substitution needed.
Base: `body { font-family: var(--vq-font-b); font-size: 16px; line-height: 1.5; color: #0e0e0e; background: #fff; -webkit-font-smoothing: antialiased }`.

Type scale (desktop → ≤900px → ≤600px):

| Element | Font | Size | Tracking | Other |
|---|---|---|---|---|
| Hero wordmark | H | `clamp(80px,14vw,200px)` → `clamp(60px,12vw,120px)` | 20px → 10px → 8px | line-height .82, white |
| Hero offer line | H | `clamp(20px,2.6vw,34px)` → `clamp(16px,4vw,26px)` | 6px → 3px | separators red, margin 0 12px |
| Hero eyebrow | B 700 | 12px → 9px (≤600) | 6px | uppercase, red |
| Hero sub | B | 13px → 11px | 2px | `rgba(255,255,255,.5)` |
| Section title (rails, categories) | H | 32px | 6px | |
| Banner heading | H | 72px → 36px | 10px → 5px | line-height .9 |
| Banner eyebrow | B 700 | 10px | 5px | red, uppercase |
| Banner sub | B | 15px → 12px → 10px | 3px | `rgba(255,255,255,.5)` |
| About / steps heading | H | 44px → 32px (≤600 about) | 5px / 4px | line-height .95 |
| Promo heading | H | 84px → 52px | 4px | `transform: scaleX(1.25)` → 1.15, origin left |
| Promo body | B 700 | 25px | 4px | uppercase |
| Newsletter heading | H | `clamp(32px,5vw,52px)` | 1px | uppercase |
| Page / collection title | H | 44px → 32px | 6px | |
| PDP title | H | 36px → 26px (≤767) | 4px → 3px | line-height 1 |
| Nav links | B 700 | 11px | 2px | uppercase |
| Buttons | B 700 | 11–12px | 3px | uppercase |
| Marquee | B 700 | 10px | 3px | uppercase, white |
| Card title | B 600 | 12px → 11px | — | line-height 1.3 |
| Card meta | B | 10px → 9px | — | gray |
| Card price | B 700 | 14px → 12px | — | struck 11px gray 400 |
| Body copy | B | 13px | — | line-height 1.8, `#444` |

### 2.3 Spacing, radius, shadows

- Page gutter: `48px` desktop, `16px` ≤900px (`--vq-px: clamp(16px,5vw,48px)` where fluid).
- Content max-width: `1400px` (rails, categories, promo, PDP); about `1000px`; steps grid `900px`; newsletter `620px`; footer container `1600px` with 16px padding.
- Section padding: rails/categories `72px 48px` → `40px 16px`; about/steps `80px 48px` → `48px 16px`; promo `64px 48px` → `40px 16px`; newsletter `72px var(--vq-px)`.
- Grid gaps: rails 12px (8px ≤600); categories 10px; collection grid 14px (10px ≤900, 8px ≤600); steps 24px.
- **Radius: 0 everywhere.** Exceptions: banner pill `999px`, count badges circular, search modal `8px`, mobile bottom sheets `16px 16px 0 0`, PDP badges `3px`.
- Nav height 52px (48px ≤600). Sticky header z-index 900; mobile menu 2000; cart drawer 3000; quick shop 100000.

### 2.4 Motion

| Name | Definition |
|---|---|
| `vq-marquee` | `translateX(0)` → `translateX(var(--vq-marquee-shift,-50%))`, 22s linear infinite |
| `vq-fade-up` | from `opacity:0; translateY(20px)`; .8s ease-out (hero content) |
| `vq-spin` | 360° rotate, .6s linear infinite (loaders) |
| `vq-pulse` | 50% → `opacity:.35`, 1.2s infinite (PDP price note dot) |
| Reveal | `.vq-fi { opacity:0; transform:translateY(18px); transition: all .5s cubic-bezier(.22,1,.36,1) }` → `.is-visible` |
| Hover transitions | `.2s` colour/background; cards `.25s all`; drawers `.35s cubic-bezier(.4,0,.2,1)`; bottom sheets `.3s cubic-bezier(.22,1,.36,1)` |

All motion is disabled under `prefers-reduced-motion: reduce`.

---

## 3. Global Styles

- `*, *::before, *::after { box-sizing: border-box }`, `body { margin:0; min-height:100vh }`, `img { max-width:100%; display:block }`, `a { color: inherit; text-decoration: none }`.
- Focus: `:focus-visible { outline: 2px solid var(--vq-blk); outline-offset: 2px }` (white on dark sections).
- Selection: `::selection { background: var(--vq-red); color: #fff }`.
- `.visually-hidden`, `.vq-skip` (skip link), `body.vq-lock { overflow: hidden }` while a drawer/modal is open.
- CSS class prefix `vq-`; JS hooks are `data-*` attributes or `js-` classes, never styling classes.

## 4. Theme configuration (replaces the skill's "Tailwind config")

`config/settings_schema.json` groups: **Colors** (tokens in 2.1), **Brand** (logo, logo width 100px, footer logo
width 120px, favicon, wordmark text), **Promotion** (sale end date `YYYY-MM-DD`, end time `HH:MM`, UTC offset;
card sale label), **Product cards** (subtitle source, quick shop on/off, image fit, max gallery images 4),
**Wishlist** (on/off), **Cart** (drawer vs page, cart note), **Social** (Instagram etc.), **Favicon**.

---

## 5. Buttons

All buttons: `font-family: var(--vq-font-b); font-weight: 700; text-transform: uppercase; border-radius: 0; cursor: pointer; transition: all .2s`.

| Variant | Class | Default | Hover | Size |
|---|---|---|---|---|
| Solid black | `.vq-btn` | bg `#0e0e0e`, text `#fff`, no border | bg `#c8102e` | padding 15px, 12px / 3px tracking |
| Outline black | `.vq-btn--outline` | bg `#fff`, 1px `#0e0e0e`, text `#0e0e0e` | bg+border `#c8102e`, text `#fff` | same |
| Solid red | `.vq-btn--red` | bg `#c8102e`, text `#fff` | bg `#a00d24` | 13px / 1px tracking, min-height 54px (newsletter), 40px (sticky bar) |
| Hero white | `.vq-hero__btn` | bg `#fff`, text `#0e0e0e`, padding `14px 48px`, 12px / 3px | bg `#c8102e`, text `#fff` | ≤900: `12px 32px`, 11px |
| Ghost on dark | `.vq-fbanner__btn` | 1px `#fff`, text `#fff`, padding `12px 40px`, 11px / 3px | bg+border `#c8102e` | |
| Ghost red on dark | `.vq-promo__btn` | 1px `#c8102e`, text `#fff`, padding `11px 32px`, 11px / 3px | bg `#c8102e` | |
| Text link | `.vq-link` | 11px 700, 2px tracking, uppercase, `#c8102e` | opacity .6 | "View all →" |
| Disabled | any | `opacity:.5; cursor:not-allowed` | no hover change | |

---

## 6. Section-by-Section Spec

### 6.0 Header group (`sections/header.liquid`, sticky, z-index 900)

One sticky wrapper containing three stacked rows:

1. **Offer banner** — bg navy gradient, bottom border `1px #000`, padding `8px 16px`, centred flex, gap 20px, white 13px/600, tracking .08em.
   Pill: bg `#fff`, text `#0a1424`, padding `6px 14px`, radius 999px, 11px/800, tracking .14em, uppercase. Separator `·` at 40% opacity.
   ≤767px: gap 10px, padding `6px 10px`, 11px; pill 9.5px; separator + note hidden.
   Vaquxy copy: pill **"2 for $100"** · offer **"Any 2 tees + Free shipping"** · note **"Offer expires soon"**.
2. **Marquee** — bg `#0e0e0e`, padding `7px 0`, items 10px/700, tracking 3px, uppercase, white, `padding: 0 36px`, track duplicated and animated 22s. Items (blocks): "Any 2 tees for $100", "Free shipping included", "Vaquxy F/W 26", "New drop — sweatsuits", "Worldwide shipping".
3. **Nav bar** — height 52px, padding `0 48px`, bg `rgba(255,255,255,.97)` + `backdrop-filter: blur(16px)`, bottom border `1px #e2e2e2`, flex space-between.
   - Left: logo image, max-height 40px (text wordmark fallback: Bebas Neue 24px, tracking 8px).
   - Centre: menu links 11px/700, tracking 2px, uppercase, gap 28px; hover + current = red. Dropdown: white, `1px solid #0e0e0e`, min-width 180px, items `9px 16px` 11px/500 tracking .08em with `#e2e2e2` dividers, hover bg `#f7f7f7`, fades in `.18s` with `translateY(-4px)→0`.
   - Right (gap 20px): country/currency toggle (11px/700, tracking 2px, chevron; menu `1px #0e0e0e`, hidden ≤1015px), search, wishlist heart, account, cart bag. Icons 18–19px stroke 1.6 (Feather). Count badges: 16px circle, bg red, white 9px/700, offset `top:-6px; right:-8px`.
   - ≤900px: links hidden; left cluster = hamburger (22×2px bars, 6px apart, morphs to ×) + account icon; logo centred; right = search, wishlist, cart. Padding `0 16px`; ≤600px height 48px.
   - Menu (linklist `main-menu`): Home, 2FOR100, Hoodies, Sweatsuits, Ready To Wear, Pants, Accessories.
4. **Mobile menu** — fixed left panel, width 70%, white, slide `translateX(-100%)→0` .35s; backdrop `rgba(0,0,0,.4)`. Head: close ✕ (36px) right-aligned, min-height 56px. Links: Bebas Neue 29px, tracking .04em, padding `11px 0`, `#e2e2e2` dividers, each preceded by an 18px red double-chevron mask icon that nudges 3px on hover. Footer: padding 24px, country selector + secondary links 12px, tracking .1em, uppercase, gray.
5. **Search panel** — fixed overlay `rgba(0,0,0,.5)`; card max-width 800px, top offset 80px, radius 8px, padding 24px. Input row 16px with bottom border, search icon, close × with left border. Results: "N results" 12px gray, grid `repeat(auto-fill,minmax(140px,1fr))` gap 16px, square image well `#f5f5f5` radius 4px, title 12px (2-line clamp), price 11px/600 (sale red). Uses Shopify predictive search.
6. **Cart drawer** — right panel 420px, title "Review Your Cart (N)" Bebas Neue 22px tracking 4px, close ×. Line: 64px image well (`#f7f7f7`, 1px border), title 12px/600, variant 11px gray, qty stepper (32px squares, 1px border), price 13px/700, remove ×. Footer: subtotal 14px/700, shipping note 11px red, buttons stacked 8px: Checkout (solid black → red, 11px, tracking 3px, padding 14px), View cart (outline). Empty: centred 13px gray "Your cart is empty."
7. **Sticky mobile offer bar** (≤900px, fixed bottom, z 200): bg `#0e0e0e`, padding `10px 24px`, gap 48px, shadow `0 -2px 12px rgba(0,0,0,.18)`. Title Bebas Neue 26px tracking 3px white; sub 10px tracking 1px uppercase `rgba(255,255,255,.5)`; button red, min-height 40px, padding `10px 28px`, 13px/700. Copy: **"2 FOR $100"** / "Free shipping included" / **"Shop"**.

### 6.1 Hero (`sections/hero.liquid`) — dark

- `height: 100vh` (≤900: auto, `min-height: 80vh`, padding `60px 16px`), centred flex, bg `#0e0e0e`, cover image (separate desktop + mobile image pickers, switch at 900px), overlay `rgba(14,14,14,.6)` (opacity setting).
- Content centred, `vq-fade-up`: eyebrow → wordmark `h1` → offer line → sub → button → countdown.
- Countdown: label 10px/700, tracking 4px, `rgba(255,255,255,.4)`, margin-bottom 12px; boxes 60×68px (≤900: 44×52), `1px solid rgba(255,255,255,.12)`, bg `rgba(255,255,255,.03)`; number Bebas Neue 30px (20px); unit 8px/700 tracking 2px `rgba(255,255,255,.3)`; `:` separators Bebas Neue 24px at 15% white; gap 10px (6px).
- Vaquxy copy: eyebrow "Vaquxy · F/W 26"; wordmark "VAQUXY"; offer segments "2 TEES" · "$100" · "FREE SHIPPING"; sub "Mix any two tees from the 2 for $100 collection. Free shipping included."; button "Shop Now →" → `/collections/2-for-100`; label "Offer ends in".

### 6.2 Trust bar (`sections/trust-bar.liquid`) — dark

- bg `#0e0e0e`, top/bottom border `#1f1f1f`; 4-col grid, each col padding `40px 24px`, centred column, gap 10px, left border `#1f1f1f` (none on first).
- Icon 26px white; title Bebas Neue 17px tracking 1px uppercase white; subtitle 13px `rgba(255,255,255,.5)`.
- ≤900: 2×2 with top borders on row 2; ≤520: padding `24px 12px`, icon 20px, title 13px, sub 11px.
- Vaquxy blocks (from the shipping policy): ✓ "Free Shipping" / "Included with any 2 tees for $100"; ⊚ "Ships In 3–5 Days" / "Orders processed in 3–5 business days"; → "Tracked Delivery" / "US delivery 2–5 business days after processing"; ⇄ "Worldwide Shipping" / "International delivery in 1–2 weeks".

### 6.3 Product rail (`sections/featured-collection.liquid`) — light, used ×3

- Padding `72px 48px`; header max-width 1400px, flex space-between, align end, margin-bottom 28px.
- Title Bebas Neue 32px tracking 6px + inline badge (`padding 3px 10px`, 9px/700, tracking 2px, margin-left 8px). Badge styles: `best` = white, 1px `#e2e2e2`; `sale` = black; `new` = red.
- "View All →" text link (red) right. ≤900: header stacks, link under title.
- Grid: 6 columns, gap 12px → 3 cols ≤1200 → 2 cols ≤900 (gap 8px ≤600). Shows 6 products.
- Instances: **"2 FOR $100"** badge best "Free Shipping" → `2-for-100`; **"Sweatsuits"** badge sale "F/W 26" → `sweatsuits`; **"Hoodies"** badge new "New" → `hoodies`.

### 6.4 Product card (`snippets/product-card.liquid`)

- `article`, white, `1px #e2e2e2`, hover = red border + lift (2.1). Sold out: opacity .55.
- Image well: square, bg `#f7f7f7`, image `object-fit: contain`. Up to 4 product images in a swipeable strip (scroll-snap), first eager-ish, rest lazy.
  - Indicators: desktop 5px dots (`rgba(14,14,14,.25)`, active black), bottom 8px, moving to 40px on hover; mobile = full-width 3px bars flush to the bottom edge.
  - Arrows (hover-capable ≥768px only): 28px squares, `rgba(255,255,255,.9)`, 1px border, appear on card hover.
- Badges: top-left "SALE" (black, `3px 7px`, 9px/700, tracking 1.5px) or "SOLD OUT" (gray); top-right `-NN%` (bg `#0a0a0a`, 10px/700, `3px 6px`). ≤600: 7–8px.
- Wishlist heart: 28px white square, 1px border, top-right under the % chip (32px from top; 7px if no chip); hidden until hover on desktop, always visible ≤767 (24px).
- Quick Shop: black bar button (`7px 20px`, 9px/700, tracking 2px) sliding up over the image foot on hover; ≤767 it is a static full-width bar under the image.
- Info: padding `10px 10px 14px`. Title 12px/600 (2 lines). Subtitle 10px gray (vendor or product type). Sale label 10.5px/800 tracking .2em `#b00020` uppercase (shrinks via container query). Price 14px/700; on sale: struck compare price first (11px gray) then current price in red.

### 6.5 Categories (`sections/collection-list.liquid`) — light

- Padding `72px 48px`; header centred, title 32px/6px, sub 12px gray tracking 1px, margin-bottom 36px.
- Grid `repeat(var(--cols,3),1fr)`, gap 10px, max-width 1400px. Card: aspect 3/4, `1px #e2e2e2`, hover red border, cover image, bottom caption with the white gradient, padding 18px; name Bebas Neue 20px tracking 3px; red arrow "→" 10px/700.
- ≤900: 2 cols; ≤767: last odd card spans full width at aspect `2 / 1.5`.
- Vaquxy: title "Categories", sub "Find your lane"; blocks Hoodies → `hoodies`, Sweatsuits → `sweatsuits`, Pants → `bottoms-1`. Image = block image, else collection image, else first product image.

### 6.6 Full-bleed banner (`sections/image-banner.liquid`) — dark (light variant available), used ×2

- Height 560px (≤900: auto, min 320px, padding `48px 16px`; ≤600: 400px), bg `#0e0e0e`, cover photo, overlay `rgba(10,10,10,.6)`, two 1px red stripes at 15% opacity at `top:30%` and `bottom:30%`.
- Centred: eyebrow → heading → sub → ghost button.
- Instances: **"New Drop" / "Complete The Fit." / "Zip-ups, sweatpants, full sets — built to be worn together" / "Shop Sweatsuits"** → `sweatsuits`; **"Members" / "Become A Member." / "Unlock VIP offers and early access" / "Unlock VIP Offers"** → Vaquxy's existing sign-up link.

### 6.7 Brand story (`sections/brand-story.liquid`) — light

- Padding `80px 48px`; inner max-width 1000px, 2 equal columns, gap 64px, centred vertically (≤900: 1 column, gap 32px).
- Left: heading 44px (second word in red), "since" line 10px/700 gray tracking 3px, paragraphs 13px/1.8 `#444`, stats row (3 cols, gap 14px, margin-top 24px, padding-top 20px, top border): number Bebas Neue 32px red, label 9px/700 gray tracking 2px uppercase.
- Right: 3/4 image, 1px border, plus an offset accent frame (`top:-8px; right:-8px; bottom:8px; left:8px; border: 1px solid red; opacity:.1`).
- Vaquxy: "We Are **VAQUXY**"; since line "Streetwear · Born From Pressure"; body: "Vaquxy is streetwear born from pressure — washed fabrics, heavy graphics and cuts made to be lived in." / "Shop now and elevate your style with our exclusive streetwear collection. Limited stock available."; stats "40+ Styles", "S–2XL Sizes", "F/W 26 Current drop". (Brand paragraph 1 is placeholder copy for the merchant to replace.)

### 6.8 Deal promo (`sections/promo-deal.liquid`) — dark

- bg `#0e0e0e`, padding `64px 48px`; inner 1400px flex space-between gap 40px (≤900: column, centred).
- Left: heading (scaled-X Bebas Neue 84px), body 25px/700 tracking 4px uppercase (max-width 460px), ghost red button, then "Ends in" label (white, 25px, margin-top 16px) + compact countdown (boxes 52×58, number 26px, labels white).
- Right: product boxes row (gap 12px, align end). Box 132×168px, bg `#1a1a1a`, 1px `#2a2a2a`, padding 14px, gap 12px: image fills, price label Bebas Neue 18px tracking 2px white. 2nd box lifted 16px. A "highlight" box gets the red border + glow and shows struck price + red text. Totals row right-aligned: "TOTAL:" Bebas 18px, struck sum 20px at 55% white, deal total 28px red. ≤600: boxes 114×146.
- Vaquxy: heading "2 FOR $100"; body "Any 2 tees. Free shipping included."; button "Shop the deal" → `2-for-100`; boxes = first two products of `2-for-100`; total = struck sum of the two prices → "$100".

### 6.9 Steps (`sections/steps.liquid`) — off-white

- bg `#f7f7f7`, top border, padding `80px 48px`. Top block max-width 600px centred, margin-bottom 48px: eyebrow (10px/700 tracking 5px red), heading 44px tracking 4px (two lines), body 14px/1.7 `#444`.
- Grid 3 cols gap 24px max-width 900px (≤900: 1 col). Card white, 1px border, padding `36px 28px`, centred, hover red border: number Bebas Neue 36px red, title 14px/700, text 13px/1.5 `#444`.
- Footnote 11px gray tracking .5px, margin-top 36px.
- Vaquxy: eyebrow "How it works"; heading "Two Tees. / One Price."; body "Pick any two tees from the 2 for $100 collection. Free shipping is included."; 01 "Pick Your Two" — "Choose any two tees from the 2 for $100 collection. Mix graphics and sizes."; 02 "Add To Bag" — "Add both tees to your bag in the sizes you want."; 03 "Check Out" — "Two tees for $100, with free shipping included."; note "Offer terms and availability can change. See the collection page for current details."

### 6.10 Newsletter (`sections/newsletter.liquid`) — dark

- bg `#0e0e0e`, padding `72px var(--vq-px)`; inner 620px centred. Eyebrow 12px/700 tracking 3px red; heading; body 15px/1.6 `rgba(255,255,255,.6)` max-width 440px.
- Form max-width 480px: input (flex 1, min-height 54px, padding `15px 16px`, bg `#151515`, 1px `#2a2a2a`, white 15px, placeholder `#777`, focus border red) + red button (min-height 54px, padding `15px 36px`). ≤520: stacked.
- Success `#4ade80` 14px/600; error red; legal 11px `rgba(255,255,255,.35)`.
- Vaquxy: "Join the list" / "JOIN THE FAMILY" / "Discounts and early access. No spam." / "Subscribe" / "By subscribing you agree to the Terms of Use and Privacy Policy." Native Shopify customer form (`newsletter` tag).

### 6.11 Footer (`sections/footer.liquid`) — dark

- bg `#0f1012`, top border `#17181c`, padding `32px 0 16px`, container 1600px/16px.
- Top grid `2fr 3fr`, gap 48px (1 col <768px). Brand column (gap 16px): logo 120px, description `#a1a4ab` line-height 1.6, contact line with underlined link, social icon buttons (40px circles `#17181c`), country selector (label 12px/600 tracking .12em uppercase; option chips `1px rgba(255,255,255,.35)`, 11px/600, active filled).
- Menus: 3 columns, gap 24px; title 14px/700 uppercase tracking .05em white; links are pills (`8px 12px`, bg `#17181c`, 14px white, hover `#32353f`), stacked gap 8px.
- Bottom bar: top border, copyright 14px `#8b8f97`; "SECURE PAYMENTS" 12px/700 + text chips (`4px 8px`, bg `#17181c`, 12px/700 uppercase) from the shop's enabled payment types; "Back to top ↑" button (appears after scroll).
- Vaquxy: description "Shop now and elevate your style with our exclusive streetwear collection. Limited stock available."; contact "Email us: vaquxyhelp@gmail.com"; Instagram `instagram.com/vaquxy`; menus **Shop** (main menu), **Policies** (auto-listed shop policies), **Contact Us** (Email us, Contact form → `/pages/contact`); "© {year} Vaquxy. All rights reserved."

### 6.12 Collection page (`sections/main-collection.liquid`)

- Breadcrumb bar: padding `16px 48px`, 12px gray, bottom border, separators "→" in border colour.
- Page header: padding `28px 48px 0`, title 44px tracking 6px, count 12px gray; right: sort select (padding `8px 32px 8px 12px`, 1px border, 12px/500, custom caret).
- Layout grid `220px 1fr`, padding `20px 48px 72px`. Sidebar sticky (`top: header + 8px`), right border, padding-right 28px. Filter group: header button 10px/700 tracking 2px uppercase with `−/+` icon, body list 12px `#444` with 15px square checkboxes (active = red fill + white tick); colour swatches 24px circles; size chips (`5px 12px`, 10px/700, 1px border, active red); price range min/max inputs (72px, 11px). "Clear all" red 10px/700.
- Active filter chips row: chips `6px 10px` 1px border 12px with ×; "Clear all" red.
- Grid: 4 cols gap 14px → 3 (≤1200) → 2 (≤900, gap 10 → 8). Padding-left 28px.
- Load more: outline button `13px 52px` + "Showing X of Y" 11px gray; falls back to prev/next links without JS.
- ≤900: sidebar hidden; sticky bar under the nav with two 50% buttons **Filter** / **Sort** (11px/700 tracking 2px, red dot when filters active) opening bottom sheets (radius 16px top, handle 36×4, header Bebas Neue 22px tracking 4px, "Apply filters" solid button).
- Empty: "No products found" Bebas Neue 28px + reset link.

### 6.13 Product page (`sections/main-product.liquid`)

- Breadcrumb bar as 6.12 (`14px 48px`).
- Main grid 2 equal columns, max-width 1400px, padding `0 48px`.
- Gallery (left, sticky, padding `32px 32px 32px 0`, right border): main image square, bg `#f7f7f7`, 1px border, `object-fit: contain`, badges overlay top-left (`-NN%` deep red chip + black "label" chip with red dot); thumbs 72px squares gap 8px, active/hover black border. ≤767: full-bleed swipe slider with pill dots (7px, active 22px wide black) + thumb strip.
- Info (right, padding `32px 0 64px 40px`): vendor eyebrow 11px/700 tracking 3px red; title; reviews app slot; price block — sale label (11px/900 tracking .2em deep red), row: struck old 16px `#8a8a8a`, now 34px/800 `#111`, `-NN%` black chip 12px/800, right-aligned "YOU SAVE $X" deep-red chip; optional note with pulsing dot.
- Offer card (optional block, navy gradient, 1px `#1a2942`, padding 18px): cream corner tag, title 20px/800 with cream operators, sub 13px `#d6dbe6`, timer units (min-width 48px, 1px `rgba(255,255,255,.14)`, bg `rgba(255,255,255,.08)`), green ✓ apply line.
- Options: label 12px/700 tracking 1.5px + "Size Guide" red underlined link (opens modal with a chosen page's content); buttons `10px 18px` 1px border 13px/600; active black fill; unavailable = 35% opacity + strike.
- Buttons: Add to cart (solid, flex 1, padding 15px) + 52px wishlist square; Buy it now (outline, full width) via Shopify dynamic checkout.
- Secure payment row (title 13px/700 + payment icons), delivery line (truck icon, 13px, top border), checklist (red ticks, 13px), accordions (header 12px/700 tracking 2px uppercase with `+`, body 13px/1.7 `#444`).
- Vaquxy defaults: delivery "Ships in **3–5 business days** · US delivery 2–5 business days after processing"; checklist "Tracking emailed as soon as your order ships" / "Worldwide shipping — international delivery in 1–2 weeks" / "All sales final — double-check your size before ordering" / "Wrong size or damaged item delivered? Contact us and we'll make it right"; accordions "Product details" (description), "Shipping" and "Returns" (policy summaries + links).
- Related rail "Complete The Fit" (`sections/related-products.liquid`): padding `64px 48px`, top border, title Bebas Neue 28px tracking 5px, 6-col grid of product cards from Shopify recommendations.

### 6.14 Other templates

Cart page, search results, generic page, contact page, blog, article, collections list, 404, password, gift card and
classic customer-account pages reuse the same tokens: Bebas Neue page titles (44px/6px), 1px bordered square
inputs, black/outline buttons, 1400px max width with 48px/16px gutters.

---

## 7. Assets

| Asset | Source | Handling |
|---|---|---|
| Logo | Vaquxy store file `IMG_3879.png` | `shopify://shop_images/IMG_3879.png` in header/footer settings; text wordmark fallback |
| Hero image | Vaquxy store file `IMG_1673_2.heic` | `image_picker`; black background fallback |
| Member banner | Vaquxy store file `DSC7578_under25MP.jpg` | `image_picker`; black background fallback |
| Category images | none set on the collections | fall back to the collection's first product image |
| Product images | Shopify product media | `image_url` with `srcset` |
| Icons | Feather-style inline SVG (`snippets/icon.liquid`) | search, heart, user, bag, chevrons, truck, check, close, plus/minus, instagram, tiktok, x, facebook, youtube |
| Fonts | `bebas-neue-latin(-ext)-400-normal.woff2`, `dm-sans-latin(-ext)-wght-normal.woff2` | in `assets/`, `font-display: swap`, latin preloaded |

No reference-site images, logos or product photos are used.

## 8. Third-party integrations

| Service | Where | Notes |
|---|---|---|
| Shopify customer marketing | newsletter form | native `customer` form with `newsletter` tag |
| Shopify predictive search | search panel | `/search/suggest` section rendering |
| Shopify Search & Discovery | collection/search filters | storefront filtering (`collection.filters`) |
| Shop Pay / dynamic checkout | product page | `payment_button`, `payment_terms` |
| Postscript (SMS) | already installed on vaquxy.com as an app embed | member banner links to the existing sign-up URL |
| Reviews | product page | `@app` block slot — no reviews are faked |

## 9. Build conventions

**Files**

```
layout/      theme.liquid, password.liquid
config/      settings_schema.json, settings_data.json
locales/     en.default.json
sections/    header-group.json, footer-group.json, header, footer, mobile-offer-bar, hero, trust-bar,
             featured-collection, collection-list, image-banner, brand-story, promo-deal, steps, newsletter,
             rich-text, apps, main-product, related-products, main-collection, main-list-collections,
             main-cart, cart-drawer, main-search, predictive-search, main-page, contact-form, main-blog,
             main-article, main-404, main-password, main-login, main-register, main-account, main-order,
             main-addresses, main-activate-account, main-reset-password
snippets/    css-variables, meta-tags, icon, responsive-image, product-card, collection-card, cart-line,
             countdown, breadcrumbs, facets, pagination, country-selector, quick-shop, wishlist-drawer,
             search-panel, mobile-menu
templates/   index, product, collection, list-collections, cart, search, page, page.contact, blog, article,
             404, password (JSON); gift_card.liquid; customers/*.json
assets/      theme.css, theme.js, customer.js, 4 woff2 fonts
```

**Liquid** (kept to a small, portable subset so `dev/preview` can render it locally):
tags `assign capture if unless case for break liquid echo render section sections schema form paginate comment
layout`; filters `asset_url image_url money money_without_trailing_zeros t json escape strip strip_html
truncatewords handleize default append replace remove remove_last split join slice size plus minus times
divided_by round ceil at_least at_most downcase capitalize date url_encode newline_to_br placeholder_svg_tag
payment_type_svg_tag payment_button payment_terms structured_data default_errors` plus the media tags
(`video_tag`, `external_video_tag`, `model_viewer_tag`) and customer/gift-card helpers used only on those
templates. Images are written as explicit `<img>` tags with `width`/`height` (no `image_tag`).

**JS hooks** are `data-*` attributes (never classes): `data-cart-open`, `data-cart-drawer`, `data-line`,
`data-qty-*`, `data-search-*`, `data-menu-*`, `data-card*`, `data-quick-*`, `data-wishlist-*`, `data-product`,
`data-variant-picker`, `data-gallery-*`, `data-collection`, `data-facets`, `data-sheet*`, `data-load-more`,
`data-countdown`, `data-modal*`.

**Verification**: `@shopify/theme-check-node` must report no errors; `dev/preview` renders every template with
Vaquxy's public catalogue and Playwright screenshots are compared against the reference at 1440px and 390px.
