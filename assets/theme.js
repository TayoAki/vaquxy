/* Vaquxy theme — storefront behaviour. Vanilla JS, no dependencies.
   1 helpers · 2 layers (dialogs) · 3 header · 4 search · 5 cart · 6 product cards
   7 wishlist · 8 quick shop · 9 product page · 10 collection · 11 misc */
(function () {
  'use strict';

  var theme = window.theme || {};
  var routes = theme.routes || {};
  var strings = theme.strings || {};
  var doc = document;
  var root = doc.documentElement;
  var rootUrl = (routes.root || '/').replace(/\/$/, '') + '/';

  /* 1. Helpers ------------------------------------------------------------ */
  function $(sel, ctx) { return (ctx || doc).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); }
  function on(el, type, fn, opts) { if (el) el.addEventListener(type, fn, opts); }

  function delegate(type, selector, fn) {
    doc.addEventListener(type, function (e) {
      var target = e.target instanceof Element ? e.target.closest(selector) : null;
      if (target) fn(e, target);
    });
  }

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return ESC[c]; });
  }

  function parseHTML(html) { return new DOMParser().parseFromString(html, 'text/html'); }

  function formatMoney(cents) {
    cents = Number(cents) || 0;
    var format = theme.moneyFormat || '${{amount}}';
    function fmt(precision, thousands, decimal) {
      var parts = (cents / 100).toFixed(precision).split('.');
      var whole = parts[0].replace(/(\d)(?=(\d{3})+(?!\d))/g, '$1' + thousands);
      return whole + (parts[1] ? decimal + parts[1] : '');
    }
    return format.replace(/\{\{\s*(\w+)\s*\}\}/, function (match, key) {
      switch (key) {
        case 'amount_no_decimals': return fmt(0, ',', '.');
        case 'amount_with_comma_separator': return fmt(2, '.', ',');
        case 'amount_no_decimals_with_comma_separator': return fmt(0, '.', ',');
        case 'amount_with_apostrophe_separator': return fmt(2, "'", '.');
        case 'amount_no_decimals_with_space_separator': return fmt(0, ' ', ',');
        case 'amount_with_space_separator': return fmt(2, ' ', ',');
        case 'amount_with_period_and_space_separator': return fmt(2, ' ', '.');
        default: return fmt(2, ',', '.');
      }
    });
  }

  function imageUrl(src, width) {
    if (!src) return '';
    return src + (src.indexOf('?') > -1 ? '&' : '?') + 'width=' + width;
  }

  function rafThrottle(fn) {
    var queued = false;
    return function () {
      if (queued) return;
      queued = true;
      window.requestAnimationFrame(function () { queued = false; fn(); });
    };
  }

  var toastTimer;
  function toast(message) {
    var el = $('[data-toast]');
    if (!el || !message) return;
    el.textContent = message;
    el.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.classList.remove('is-visible'); }, 2600);
  }

  var productCache = {};
  function getProduct(handle) {
    if (!productCache[handle]) {
      productCache[handle] = fetch(rootUrl + 'products/' + encodeURIComponent(handle) + '.js', {
        headers: { Accept: 'application/json' }
      }).then(function (res) {
        if (!res.ok) throw new Error('Product ' + res.status);
        return res.json();
      });
      productCache[handle].catch(function () { delete productCache[handle]; });
    }
    return productCache[handle];
  }

  function priceHTML(price, compareAt) {
    if (compareAt > price) {
      return '<s>' + formatMoney(compareAt) + '</s><span class="is-sale">' + formatMoney(price) + '</span>';
    }
    return formatMoney(price);
  }

  /* 2. Layers: drawers, modals, sheets ------------------------------------- */
  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  var layers = [];
  var lockCount = 0;

  function focusables(el) {
    return $$(FOCUSABLE, el).filter(function (node) { return node.getClientRects().length > 0; });
  }

  function lockScroll() {
    lockCount += 1;
    if (lockCount === 1) doc.body.classList.add('vq-lock');
  }

  function unlockScroll() {
    lockCount = Math.max(0, lockCount - 1);
    if (!lockCount) doc.body.classList.remove('vq-lock');
  }

  function isOpen(el) { return !!el && el.classList.contains('is-open'); }

  function openLayer(el, opts) {
    if (!el || isOpen(el)) return;
    opts = opts || {};
    layers.push({ el: el, opener: doc.activeElement, onClose: opts.onClose });
    el.classList.add('is-open');
    lockScroll();
    window.setTimeout(function () {
      var target = opts.focus || focusables(el)[0];
      if (target) target.focus({ preventScroll: true });
    }, 60);
  }

  function closeLayer(el) {
    if (!el) return;
    var index = -1;
    layers.forEach(function (layer, i) { if (layer.el === el) index = i; });
    if (index < 0) return;
    var layer = layers.splice(index, 1)[0];
    el.classList.remove('is-open');
    unlockScroll();
    if (layer.onClose) layer.onClose();
    if (layer.opener && doc.contains(layer.opener) && layer.opener.focus) {
      layer.opener.focus({ preventScroll: true });
    }
  }

  on(doc, 'keydown', function (e) {
    var top = layers[layers.length - 1];
    if (!top) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeLayer(top.el);
      return;
    }
    if (e.key !== 'Tab') return;
    var nodes = focusables(top.el);
    if (!nodes.length) { e.preventDefault(); return; }
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    if (!top.el.contains(doc.activeElement)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && doc.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && doc.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  delegate('click', '[data-drawer-close]', function (e, target) { closeLayer(target.closest('.vq-drawer')); });
  delegate('click', '[data-modal-open]', function (e, target) {
    var modal = doc.getElementById(target.getAttribute('data-modal-open'));
    if (modal) { e.preventDefault(); openLayer(modal); }
  });
  delegate('click', '[data-modal-close]', function (e, target) { closeLayer(target.closest('[data-modal]')); });
  delegate('click', '[data-modal]', function (e, target) { if (e.target === target) closeLayer(target); });

  /* 3. Header ---------------------------------------------------------------- */
  function initHeader() {
    var section = $('.vq-header-section');
    if (section) {
      var setHeight = function () { root.style.setProperty('--vq-header-h', section.offsetHeight + 'px'); };
      setHeight();
      if ('ResizeObserver' in window) new ResizeObserver(setHeight).observe(section);
      else on(window, 'resize', setHeight);
    }

    var menu = $('[data-menu]');
    var backdrop = $('[data-menu-backdrop]');
    var toggle = $('[data-menu-open]');
    if (menu && toggle) {
      var closeMenu = function () { closeLayer(menu); };
      on(toggle, 'click', function () {
        if (isOpen(menu)) { closeMenu(); return; }
        toggle.setAttribute('aria-expanded', 'true');
        if (backdrop) backdrop.classList.add('is-open');
        openLayer(menu, {
          onClose: function () {
            toggle.setAttribute('aria-expanded', 'false');
            if (backdrop) backdrop.classList.remove('is-open');
          }
        });
      });
      on(backdrop, 'click', closeMenu);
      on($('[data-menu-close]', menu), 'click', closeMenu);
      on(window, 'resize', rafThrottle(function () {
        if (isOpen(menu) && window.innerWidth > 900) closeMenu();
      }));
    }

    // Country / currency dropdowns
    function closeLocales(except) {
      $$('[data-locale]').forEach(function (wrap) {
        if (wrap === except) return;
        var btn = $('[data-locale-toggle]', wrap);
        var list = $('.vq-locale__menu', wrap);
        if (btn) btn.setAttribute('aria-expanded', 'false');
        if (list) list.hidden = true;
      });
    }
    delegate('click', '[data-locale-toggle]', function (e, btn) {
      var wrap = btn.closest('[data-locale]');
      var list = $('.vq-locale__menu', wrap);
      var open = btn.getAttribute('aria-expanded') === 'true';
      closeLocales(wrap);
      btn.setAttribute('aria-expanded', open ? 'false' : 'true');
      if (list) list.hidden = open;
    });
    on(doc, 'click', function (e) {
      if (!(e.target instanceof Element) || !e.target.closest('[data-locale]')) closeLocales();
    });
    on(doc, 'keydown', function (e) { if (e.key === 'Escape') closeLocales(); });
  }

  /* 4. Search ------------------------------------------------------------------ */
  function initSearch() {
    var panel = $('[data-search]');
    if (!panel) return;
    var input = $('[data-search-input]', panel);
    var results = $('[data-search-results]', panel);
    var status = $('[data-search-status]', panel);
    var controller = null;
    var timer = null;
    var lastTerm = '';

    delegate('click', '[data-search-open]', function (e) {
      e.preventDefault();
      openLayer(panel, { focus: input });
    });
    delegate('click', '[data-search-close]', function () { closeLayer(panel); });

    function reset() {
      if (controller) controller.abort();
      lastTerm = '';
      results.innerHTML = '';
      status.hidden = true;
    }

    function run(term) {
      if (term === lastTerm) return;
      lastTerm = term;
      if (controller) controller.abort();
      controller = 'AbortController' in window ? new AbortController() : null;
      status.textContent = strings.searching || '';
      status.hidden = false;
      var url = (routes.predictiveSearch || '/search/suggest') +
        '?q=' + encodeURIComponent(term) +
        '&' + encodeURIComponent('resources[type]') + '=product,collection,page' +
        '&' + encodeURIComponent('resources[limit]') + '=8' +
        '&' + encodeURIComponent('resources[options][unavailable_products]') + '=last' +
        '&section_id=predictive-search';
      fetch(url, { signal: controller ? controller.signal : undefined })
        .then(function (res) {
          if (!res.ok) throw new Error('Search ' + res.status);
          return res.text();
        })
        .then(function (html) {
          var parsed = parseHTML(html);
          var section = parsed.querySelector('#shopify-section-predictive-search') || parsed.body;
          results.innerHTML = section.innerHTML;
          status.hidden = true;
        })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return;
          // Predictive search unavailable: the form still submits to the search page.
          results.innerHTML = '';
          status.hidden = true;
        });
    }

    on(input, 'input', function () {
      var term = input.value.trim();
      window.clearTimeout(timer);
      if (term.length < 2) { reset(); return; }
      timer = window.setTimeout(function () { run(term); }, 250);
    });
  }

  /* 5. Cart ----------------------------------------------------------------------- */
  var Cart = {
    drawer: null,

    sectionIds: function () {
      var ids = ['cart-drawer'];
      var page = $('[data-cart-page]');
      if (page && page.getAttribute('data-section-id')) ids.push(page.getAttribute('data-section-id'));
      return ids;
    },

    handle: function (res) {
      return res.json().then(function (data) {
        if (!res.ok || (data && data.status && data.status >= 400)) {
          throw new Error((data && (data.description || data.message)) || strings.cartError || 'Cart error');
        }
        return data;
      });
    },

    post: function (url, payload) {
      payload.sections = Cart.sectionIds().join(',');
      payload.sections_url = window.location.pathname;
      return fetch(url + '.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(payload)
      }).then(Cart.handle).then(function (data) {
        Cart.render(data.sections);
        return data;
      });
    },

    addItems: function (items) {
      return Cart.post(routes.cartAdd || '/cart/add', { items: items });
    },

    addForm: function (form) {
      var body = new FormData(form);
      body.append('sections', Cart.sectionIds().join(','));
      body.append('sections_url', window.location.pathname);
      return fetch((routes.cartAdd || '/cart/add') + '.js', {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: body
      }).then(Cart.handle).then(function (data) {
        Cart.render(data.sections);
        return data;
      });
    },

    change: function (key, quantity) {
      var drawer = Cart.drawer;
      var page = $('[data-cart-page]');
      if (drawer) drawer.classList.add('is-busy');
      if (page) page.setAttribute('aria-busy', 'true');
      return Cart.post(routes.cartChange || '/cart/change', { id: key, quantity: quantity })
        .then(function () {
          var scope = isOpen(drawer) ? drawer : page;
          var line = scope ? $('[data-key="' + (window.CSS && CSS.escape ? CSS.escape(key) : key) + '"] [data-qty-input]', scope) : null;
          if (line) line.focus({ preventScroll: true });
          else if (isOpen(drawer)) {
            var close = $('.vq-drawer__close', drawer);
            if (close) close.focus({ preventScroll: true });
          }
        })
        .catch(function (err) {
          $$('[data-cart-error]').forEach(function (el) {
            el.textContent = err.message;
            el.hidden = false;
          });
        })
        .then(function () {
          if (drawer) drawer.classList.remove('is-busy');
          if (page) page.removeAttribute('aria-busy');
        });
    },

    render: function (sections) {
      if (!sections) return;
      var drawerHTML = sections['cart-drawer'];
      if (drawerHTML) {
        var fresh = parseHTML(drawerHTML).querySelector('[data-cart-panel]');
        var panel = $('[data-cart-panel]');
        if (fresh && panel) {
          panel.innerHTML = fresh.innerHTML;
          Cart.setCount(parseInt(fresh.getAttribute('data-count'), 10) || 0);
        }
      }
      var page = $('[data-cart-page]');
      if (page) {
        var pageHTML = sections[page.getAttribute('data-section-id')];
        var freshPage = pageHTML ? parseHTML(pageHTML).querySelector('[data-cart-page]') : null;
        if (freshPage) page.innerHTML = freshPage.innerHTML;
      }
    },

    setCount: function (count) {
      $$('[data-cart-count]').forEach(function (el) {
        el.textContent = count;
        el.hidden = count < 1;
      });
    },

    open: function () {
      if (theme.cartType === 'drawer' && Cart.drawer && theme.template !== 'cart') openLayer(Cart.drawer);
      else window.location.href = routes.cart || '/cart';
    },

    init: function () {
      Cart.drawer = $('[data-cart-drawer]');

      delegate('click', '[data-cart-open]', function (e) {
        if (theme.cartType !== 'drawer' || !Cart.drawer || theme.template === 'cart') return;
        e.preventDefault();
        openLayer(Cart.drawer);
      });

      delegate('click', '[data-qty-minus], [data-qty-plus]', function (e, btn) {
        var wrap = btn.closest('.vq-qty');
        var input = wrap ? $('[data-qty-input]', wrap) : null;
        if (!input) return;
        var line = btn.closest('[data-line]');
        var min = line ? 0 : 1;
        var value = parseInt(input.value, 10);
        if (isNaN(value)) value = min;
        value = Math.max(min, value + (btn.hasAttribute('data-qty-plus') ? 1 : -1));
        input.value = value;
        if (line) Cart.change(line.getAttribute('data-key'), value);
      });

      delegate('change', '[data-line] [data-qty-input]', function (e, input) {
        var line = input.closest('[data-line]');
        var value = Math.max(0, parseInt(input.value, 10) || 0);
        Cart.change(line.getAttribute('data-key'), value);
      });

      delegate('click', '[data-line-remove]', function (e, link) {
        var line = link.closest('[data-line]');
        if (!line) return;
        e.preventDefault();
        Cart.change(line.getAttribute('data-key'), 0);
      });
    }
  };

  /* 6. Product cards ------------------------------------------------------------- */
  var touchOnly = window.matchMedia && window.matchMedia('(hover: none)').matches;
  var cardObserver = null;

  function loadCardImages(card, all) {
    $$('img[data-src]', card).forEach(function (img, i) {
      if (!all && i > 0) return;
      if (img.getAttribute('data-srcset')) img.srcset = img.getAttribute('data-srcset');
      img.src = img.getAttribute('data-src');
      img.removeAttribute('data-src');
      img.removeAttribute('data-srcset');
    });
  }

  function initCards(ctx) {
    if (!cardObserver && 'IntersectionObserver' in window) {
      cardObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          cardObserver.unobserve(entry.target);
          // Touch devices swipe straight away, so have the second photo ready.
          loadCardImages(entry.target, false);
        });
      }, { rootMargin: '200px 0px' });
    }

    $$('[data-card]', ctx).forEach(function (card) {
      if (card.vqReady) return;
      card.vqReady = true;
      var strip = $('[data-card-strip]', card);
      if (!strip) return;
      var slides = $$('.vq-card__slide', strip);
      if (slides.length < 2) return;
      var dots = $$('.vq-card__dot', card);

      function current() { return strip.clientWidth ? Math.round(strip.scrollLeft / strip.clientWidth) : 0; }
      function go(index) {
        loadCardImages(card, true);
        index = (index + slides.length) % slides.length;
        strip.scrollTo({ left: index * strip.clientWidth, behavior: 'smooth' });
      }

      on(strip, 'scroll', rafThrottle(function () {
        loadCardImages(card, true);
        var index = current();
        dots.forEach(function (dot, i) { dot.classList.toggle('is-active', i === index); });
      }), { passive: true });

      on(card, 'pointerenter', function () { loadCardImages(card, true); }, { once: true });
      on($('[data-card-prev]', card), 'click', function (e) { e.preventDefault(); go(current() - 1); });
      on($('[data-card-next]', card), 'click', function (e) { e.preventDefault(); go(current() + 1); });

      if (touchOnly && cardObserver) cardObserver.observe(card);
    });
  }

  /* 7. Wishlist (stored in the browser) --------------------------------------------- */
  var Wishlist = {
    key: 'vq:wishlist',
    drawer: null,

    get: function () {
      try {
        var list = JSON.parse(window.localStorage.getItem(Wishlist.key));
        return Array.isArray(list) ? list.filter(function (h) { return typeof h === 'string'; }) : [];
      } catch (err) {
        return [];
      }
    },

    set: function (list) {
      try { window.localStorage.setItem(Wishlist.key, JSON.stringify(list)); } catch (err) { /* storage unavailable */ }
      Wishlist.sync();
    },

    toggle: function (handle) {
      var list = Wishlist.get();
      var index = list.indexOf(handle);
      if (index > -1) list.splice(index, 1);
      else list.unshift(handle);
      Wishlist.set(list);
      return index === -1;
    },

    sync: function () {
      var list = Wishlist.get();
      $$('[data-wishlist-toggle]').forEach(function (btn) {
        btn.setAttribute('aria-pressed', list.indexOf(btn.getAttribute('data-handle')) > -1 ? 'true' : 'false');
      });
      $$('[data-wishlist-count]').forEach(function (el) {
        el.textContent = list.length;
        el.hidden = list.length < 1;
      });
      var titleCount = $('[data-wishlist-title-count]');
      if (titleCount) titleCount.textContent = list.length ? '(' + list.length + ')' : '';
    },

    render: function () {
      var box = $('[data-wishlist-items]');
      if (!box) return;
      var list = Wishlist.get();
      if (!list.length) {
        box.innerHTML = '<div class="vq-drawer__empty"><p>' + esc(strings.wishlistEmpty) + '</p></div>';
        return;
      }
      if (!box.children.length) box.innerHTML = '<div class="vq-drawer__empty"><p>' + esc(strings.loading) + '</p></div>';
      Promise.all(list.map(function (handle) {
        return getProduct(handle).catch(function () { return null; });
      })).then(function (products) {
        var html = '';
        var valid = [];
        products.forEach(function (product, i) {
          if (!product) return;
          valid.push(list[i]);
          var url = rootUrl + 'products/' + encodeURIComponent(product.handle);
          var image = product.featured_image
            ? '<img src="' + esc(imageUrl(product.featured_image, 200)) + '" alt="" width="200" height="200" loading="lazy">'
            : '';
          html +=
            '<div class="vq-line" data-handle="' + esc(product.handle) + '">' +
              '<a class="vq-line__img" href="' + esc(url) + '" tabindex="-1" aria-hidden="true">' + image + '</a>' +
              '<div class="vq-line__main">' +
                '<a class="vq-line__title" href="' + esc(url) + '">' + esc(product.title) + '</a>' +
                '<div class="vq-line__meta vq-search__price">' + priceHTML(product.price, product.compare_at_price) + '</div>' +
                (product.available && $('[data-quick]')
                  ? '<button type="button" class="vq-btn vq-btn--sm" style="margin-top:10px" data-quick-shop data-handle="' + esc(product.handle) + '">' + esc(strings.quickShop) + '</button>'
                  : '<a class="vq-btn vq-btn--sm vq-btn--outline" style="margin-top:10px" href="' + esc(url) + '">' + esc(product.available ? strings.viewDetails : strings.soldOut) + '</a>') +
              '</div>' +
              '<div class="vq-line__side">' +
                '<button type="button" class="vq-line__remove" data-wishlist-remove aria-label="' + esc(strings.remove) + ': ' + esc(product.title) + '">&times;</button>' +
              '</div>' +
            '</div>';
        });
        if (valid.length !== list.length) Wishlist.set(valid);
        box.innerHTML = html || '<div class="vq-drawer__empty"><p>' + esc(strings.wishlistEmpty) + '</p></div>';
      });
    },

    init: function () {
      Wishlist.drawer = $('[data-wishlist-drawer]');
      Wishlist.sync();

      delegate('click', '[data-wishlist-toggle]', function (e, btn) {
        e.preventDefault();
        var added = Wishlist.toggle(btn.getAttribute('data-handle'));
        toast(added ? strings.wishlistAdded : strings.wishlistRemoved);
      });

      delegate('click', '[data-wishlist-open]', function (e) {
        if (!Wishlist.drawer) return;
        e.preventDefault();
        Wishlist.render();
        openLayer(Wishlist.drawer);
      });

      delegate('click', '[data-wishlist-remove]', function (e, btn) {
        var line = btn.closest('[data-handle]');
        if (!line) return;
        Wishlist.toggle(line.getAttribute('data-handle'));
        Wishlist.render();
        var close = $('.vq-drawer__close', Wishlist.drawer);
        if (close) close.focus({ preventScroll: true });
      });

      on(window, 'storage', function (e) { if (e.key === Wishlist.key) Wishlist.sync(); });
    }
  };

  /* 8. Quick shop ------------------------------------------------------------------- */
  var Quick = {
    el: null,
    product: null,
    selected: [],
    index: 0,
    count: 0,

    init: function () {
      Quick.el = $('[data-quick]');
      if (!Quick.el) return;
      Quick.slides = $('[data-quick-slides]', Quick.el);
      Quick.dots = $('[data-quick-dots]', Quick.el);
      Quick.body = $('[data-quick-body]', Quick.el);
      Quick.prev = $('[data-quick-prev]', Quick.el);
      Quick.next = $('[data-quick-next]', Quick.el);

      delegate('click', '[data-quick-shop]', function (e, btn) {
        e.preventDefault();
        Quick.open(btn.getAttribute('data-handle'));
      });
      delegate('click', '[data-quick-close]', function () { closeLayer(Quick.el); });
      on(Quick.prev, 'click', function () { Quick.go(Quick.index - 1); });
      on(Quick.next, 'click', function () { Quick.go(Quick.index + 1); });
      delegate('click', '[data-quick-dot]', function (e, dot) { Quick.go(parseInt(dot.getAttribute('data-quick-dot'), 10)); });
      delegate('click', '[data-quick-value]', function (e, btn) {
        Quick.selected[parseInt(btn.getAttribute('data-quick-option'), 10)] = btn.getAttribute('data-quick-value');
        Quick.update(true);
      });
      delegate('click', '[data-quick-add]', function (e, btn) { Quick.add(btn); });
    },

    open: function (handle) {
      if (!Quick.el || !handle) return;
      Quick.product = null;
      Quick.slides.innerHTML = '';
      Quick.slides.style.transform = '';
      Quick.dots.innerHTML = '';
      Quick.prev.hidden = true;
      Quick.next.hidden = true;
      Quick.body.innerHTML = '<div class="vq-quick__loading">' + esc(strings.loading) + '</div>';
      openLayer(Quick.el, { focus: $('.vq-quick__close', Quick.el) });
      var url = rootUrl + 'products/' + encodeURIComponent(handle);
      getProduct(handle).then(function (product) {
        if (!isOpen(Quick.el)) return;
        Quick.product = product;
        Quick.build(url);
      }).catch(function () {
        Quick.body.innerHTML = '<a class="vq-quick__view" href="' + esc(url) + '">' + esc(strings.viewDetails) + '</a>';
      });
    },

    hasOptions: function () {
      var product = Quick.product;
      return !(product.variants.length === 1 && product.variants[0].title === 'Default Title');
    },

    build: function (url) {
      var product = Quick.product;
      var images = (product.images || []).slice(0, 8);
      Quick.count = images.length;
      Quick.index = 0;
      Quick.slides.innerHTML = images.map(function (src, i) {
        return '<div class="vq-quick__slide"><img src="' + esc(imageUrl(src, 800)) + '" alt="' + (i === 0 ? esc(product.title) : '') +
          '" width="800" height="800"' + (i > 0 ? ' loading="lazy"' : '') + '></div>';
      }).join('');
      Quick.dots.innerHTML = images.length > 1 ? images.map(function (src, i) {
        return '<button type="button" class="vq-quick__dot' + (i === 0 ? ' is-on' : '') + '" data-quick-dot="' + i + '" aria-label="' +
          esc((strings.goToSlide || '').replace('[index]', i + 1)) + '"></button>';
      }).join('') : '';
      Quick.prev.hidden = Quick.next.hidden = images.length < 2;

      // Pre-select options that only have one value; the shopper picks the rest.
      Quick.selected = product.options.map(function (option) {
        return option.values.length === 1 ? option.values[0] : null;
      });

      var html = '';
      if (product.vendor) html += '<div class="vq-quick__brand">' + esc(product.vendor) + '</div>';
      html += '<a class="vq-quick__name" href="' + esc(url) + '">' + esc(product.title) + '</a>';
      html += '<div class="vq-quick__price" data-quick-price></div>';
      if (Quick.hasOptions()) {
        product.options.forEach(function (option, optionIndex) {
          html += '<div class="vq-quick__group" role="group" aria-label="' + esc(option.name) + '">' +
            '<div class="vq-quick__label">' + esc(option.name) + '</div><div class="vq-quick__sizes">';
          option.values.forEach(function (value) {
            html += '<button type="button" class="vq-quick__size" data-quick-option="' + optionIndex + '" data-quick-value="' + esc(value) +
              '" aria-pressed="false">' + esc(value) + '</button>';
          });
          html += '</div></div>';
        });
      }
      html += '<div class="vq-quick__error" data-quick-error role="alert" hidden></div>';
      html += '<button type="button" class="vq-btn vq-quick__add" data-quick-add>' + esc(strings.addToCart) + '</button>';
      html += '<a class="vq-quick__view" href="' + esc(url) + '">' + esc(strings.viewDetails) + '</a>';
      Quick.body.innerHTML = html;
      Quick.update(false);
    },

    variant: function () {
      var product = Quick.product;
      if (!Quick.hasOptions()) return product.variants[0];
      if (Quick.selected.some(function (value) { return value == null; })) return null;
      return product.variants.filter(function (variant) {
        return variant.options.every(function (value, i) { return value === Quick.selected[i]; });
      })[0] || null;
    },

    update: function (moveGallery) {
      var product = Quick.product;
      if (!product) return;
      $$('[data-quick-value]', Quick.body).forEach(function (btn) {
        var optionIndex = parseInt(btn.getAttribute('data-quick-option'), 10);
        var value = btn.getAttribute('data-quick-value');
        var active = Quick.selected[optionIndex] === value;
        var purchasable = product.variants.some(function (variant) {
          return variant.available && variant.options.every(function (option, i) {
            if (i === optionIndex) return option === value;
            return Quick.selected[i] == null || option === Quick.selected[i];
          });
        });
        btn.classList.toggle('is-active', active);
        btn.classList.toggle('is-oos', !purchasable);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });

      var complete = !Quick.selected.some(function (value) { return value == null; }) || !Quick.hasOptions();
      var variant = Quick.variant();
      var price = $('[data-quick-price]', Quick.body);
      var add = $('[data-quick-add]', Quick.body);
      var error = $('[data-quick-error]', Quick.body);
      if (error) error.hidden = true;
      if (price) {
        price.innerHTML = variant
          ? priceHTML(variant.price, variant.compare_at_price)
          : priceHTML(product.price, product.compare_at_price);
      }
      if (add) {
        if (!complete) {
          add.disabled = false;
          add.textContent = strings.addToCart;
        } else if (!variant) {
          add.disabled = true;
          add.textContent = strings.unavailable;
        } else {
          add.disabled = !variant.available;
          add.textContent = variant.available ? strings.addToCart : strings.soldOut;
        }
      }
      if (moveGallery && variant && variant.featured_image && variant.featured_image.position <= Quick.count) {
        Quick.go(variant.featured_image.position - 1);
      }
    },

    go: function (index) {
      if (!Quick.count) return;
      Quick.index = (index + Quick.count) % Quick.count;
      Quick.slides.style.transform = 'translateX(-' + (Quick.index * 100) + '%)';
      $$('[data-quick-dot]', Quick.dots).forEach(function (dot, i) { dot.classList.toggle('is-on', i === Quick.index); });
    },

    add: function (btn) {
      var product = Quick.product;
      if (!product) return;
      var error = $('[data-quick-error]', Quick.body);
      var missing = -1;
      Quick.selected.forEach(function (value, i) { if (value == null && missing < 0) missing = i; });
      if (Quick.hasOptions() && missing > -1) {
        if (error) {
          error.textContent = (strings.selectOption || '').replace('[option]', product.options[missing].name);
          error.hidden = false;
        }
        return;
      }
      var variant = Quick.variant();
      if (!variant || !variant.available) return;
      btn.classList.add('is-loading');
      btn.setAttribute('aria-busy', 'true');
      Cart.addItems([{ id: variant.id, quantity: 1 }]).then(function () {
        closeLayer(Quick.el);
        if (isOpen(Wishlist.drawer)) closeLayer(Wishlist.drawer);
        toast(strings.added);
        Cart.open();
      }).catch(function (err) {
        if (error) {
          error.textContent = err.message;
          error.hidden = false;
        }
      }).then(function () {
        btn.classList.remove('is-loading');
        btn.removeAttribute('aria-busy');
      });
    }
  };

  /* 9. Product page ------------------------------------------------------------------- */
  var lightbox = null;
  function openLightbox(src, alt) {
    if (!lightbox) {
      lightbox = doc.createElement('div');
      lightbox.className = 'vq-lightbox';
      lightbox.setAttribute('role', 'dialog');
      lightbox.setAttribute('aria-modal', 'true');
      lightbox.tabIndex = -1;
      lightbox.innerHTML = '<img alt="" width="1600" height="1600">';
      doc.body.appendChild(lightbox);
      on(lightbox, 'click', function () { closeLayer(lightbox); });
    }
    var img = $('img', lightbox);
    img.src = src;
    img.alt = alt || '';
    lightbox.setAttribute('aria-label', alt || '');
    openLayer(lightbox, { focus: lightbox });
  }

  function initProduct(ctx) {
    $$('[data-product]', ctx).forEach(function (section) {
      if (section.vqReady) return;
      section.vqReady = true;

      var variants = [];
      try { variants = JSON.parse($('[data-product-json]', section).textContent) || []; } catch (err) { variants = []; }

      var stage = $('[data-gallery-stage]', section);
      var slides = stage ? $$('.vq-pdp__slide', stage) : [];
      var thumbs = $$('[data-gallery-thumb]', section);
      var dots = $$('[data-gallery-dot]', section);
      var picker = $('[data-variant-picker]', section);
      var fieldsets = picker ? $$('fieldset', picker) : [];
      var select = $('[data-variant-select]', section);
      var form = $('form[data-type="add-to-cart-form"]', section);
      var addBtn = $('[data-add-to-cart]', section);
      var addText = $('[data-add-text]', section);
      var formError = $('[data-form-error]', section);
      var priceBox = $('[data-price]', section);

      // Gallery
      function goTo(index, instant) {
        if (!stage || index < 0 || index >= slides.length) return;
        stage.scrollTo({ left: index * stage.clientWidth, behavior: instant ? 'auto' : 'smooth' });
      }
      function mark(index) {
        thumbs.forEach(function (thumb, i) {
          if (i === index) thumb.setAttribute('aria-current', 'true');
          else thumb.removeAttribute('aria-current');
        });
        dots.forEach(function (dot, i) {
          if (i === index) dot.setAttribute('aria-current', 'true');
          else dot.removeAttribute('aria-current');
        });
      }
      if (stage) {
        on(stage, 'scroll', rafThrottle(function () {
          if (stage.clientWidth) mark(Math.round(stage.scrollLeft / stage.clientWidth));
        }), { passive: true });
        thumbs.forEach(function (thumb, i) { on(thumb, 'click', function () { goTo(i); }); });
        dots.forEach(function (dot, i) { on(dot, 'click', function () { goTo(i); }); });
        on(stage, 'click', function (e) {
          var slide = e.target instanceof Element ? e.target.closest('[data-zoom]') : null;
          if (!slide || window.innerWidth < 768) return;
          var img = $('img', slide);
          openLightbox(slide.getAttribute('data-zoom'), img ? img.alt : '');
        });
      }

      // Variants
      function selectedOptions() {
        return fieldsets.map(function (fieldset) {
          var checked = $('input:checked', fieldset);
          return checked ? checked.value : null;
        });
      }

      function findVariant(options) {
        return variants.filter(function (variant) {
          return variant.options.every(function (value, i) { return value === options[i]; });
        })[0] || null;
      }

      function markAvailability(options) {
        fieldsets.forEach(function (fieldset, optionIndex) {
          $$('input', fieldset).forEach(function (input) {
            var purchasable = variants.some(function (variant) {
              return variant.available && variant.options.every(function (value, i) {
                if (i === optionIndex) return value === input.value;
                return options[i] == null || value === options[i];
              });
            });
            input.classList.toggle('is-unavailable', !purchasable);
          });
          var label = $('[data-option-selected]', fieldset);
          if (label) label.textContent = options[optionIndex] || '';
        });
      }

      function renderPrice(variant) {
        if (!priceBox || !variant) return;
        var onSale = variant.compare_at_price > variant.price;
        var pct = onSale ? Math.round((variant.compare_at_price - variant.price) * 100 / variant.compare_at_price) : 0;
        var now = $('[data-price-now]', priceBox);
        var old = $('[data-price-old]', priceBox);
        var oldValue = $('[data-price-old-value]', priceBox);
        var label = $('[data-price-label]', priceBox);
        var pctEl = $('[data-price-pct]', priceBox);
        var save = $('[data-price-save]', priceBox);
        if (now) now.innerHTML = formatMoney(variant.price);
        if (old) old.hidden = !onSale;
        if (oldValue && onSale) oldValue.innerHTML = formatMoney(variant.compare_at_price);
        if (label) label.hidden = !onSale;
        if (pctEl) { pctEl.hidden = !onSale; pctEl.textContent = '-' + pct + '%'; }
        if (save) {
          save.hidden = !onSale;
          if (onSale) {
            save.innerHTML = esc(priceBox.getAttribute('data-save-template') || '')
              .replace('[amount]', formatMoney(variant.compare_at_price - variant.price));
          }
        }
        var badges = $('[data-gallery-badges]', section);
        var badgePct = $('[data-badge-pct]', section);
        if (badges) badges.hidden = !onSale;
        if (badgePct) badgePct.textContent = '-' + pct + '%';
      }

      function renderVariant(variant, moveGallery) {
        var dynamic = $('[data-dynamic-checkout]', section);
        if (formError) formError.hidden = true;
        if (!variant) {
          if (addBtn) addBtn.disabled = true;
          if (addText) addText.textContent = strings.unavailable;
          if (dynamic) dynamic.hidden = true;
          return;
        }
        if (select) select.value = String(variant.id);
        var installments = $('[data-installments-id]', section);
        if (installments) {
          installments.value = variant.id;
          installments.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (addBtn) addBtn.disabled = !variant.available;
        if (addText) addText.textContent = variant.available ? strings.addToCart : strings.soldOut;
        if (dynamic) dynamic.hidden = !variant.available;
        renderPrice(variant);

        if (moveGallery && variant.featured_media) {
          slides.forEach(function (slide, i) {
            if (slide.getAttribute('data-media-id') === String(variant.featured_media.id)) goTo(i);
          });
        }
        if (window.history && window.history.replaceState && section.closest('main')) {
          var url = new URL(window.location.href);
          url.searchParams.set('variant', variant.id);
          window.history.replaceState({}, '', url.toString());
        }
      }

      if (picker) {
        on(picker, 'change', function () {
          var options = selectedOptions();
          markAvailability(options);
          renderVariant(findVariant(options), true);
        });
        markAvailability(selectedOptions());
      }

      if (form) {
        on(form, 'submit', function (e) {
          e.preventDefault();
          if (!addBtn || addBtn.disabled || addBtn.classList.contains('is-loading')) return;
          addBtn.classList.add('is-loading');
          addBtn.setAttribute('aria-busy', 'true');
          if (formError) formError.hidden = true;
          Cart.addForm(form).then(function () {
            toast(strings.added);
            Cart.open();
          }).catch(function (err) {
            if (formError) {
              formError.textContent = err.message;
              formError.hidden = false;
            }
          }).then(function () {
            addBtn.classList.remove('is-loading');
            addBtn.removeAttribute('aria-busy');
          });
        });
      }
    });
  }

  function initRecommendations() {
    $$('[data-recommendations]').forEach(function (el) {
      var url = el.getAttribute('data-url');
      if (!url || el.vqReady || el.children.length) return;
      el.vqReady = true;
      fetch(url).then(function (res) {
        if (!res.ok) throw new Error('Recommendations ' + res.status);
        return res.text();
      }).then(function (html) {
        var fresh = parseHTML(html).querySelector('[data-recommendations]');
        if (!fresh || !fresh.children.length) return;
        el.innerHTML = fresh.innerHTML;
        initCards(el);
        Wishlist.sync();
      }).catch(function () { /* recommendations are optional */ });
    });
  }

  /* 10. Collection + search results -------------------------------------------------- */
  function initCollection() {
    var wrap = $('[data-collection]');
    if (!wrap) return;

    function applySort(value) {
      var url = new URL(window.location.href);
      url.searchParams.set('sort_by', value);
      url.searchParams.delete('page');
      window.location.href = url.toString();
    }
    delegate('change', '[data-sort]', function (e, selectEl) { applySort(selectEl.value); });
    delegate('click', '[data-sort-option]', function (e, btn) { applySort(btn.getAttribute('data-sort-option')); });

    // Filters: the sidebar applies on change, the mobile sheet on "Apply filters".
    $$('[data-facets]', wrap).forEach(function (form) {
      on(form, 'submit', function () {
        $$('input[type="number"]', form).forEach(function (input) { if (input.value === '') input.disabled = true; });
      });
      if (form.closest('[data-sheet]')) return;
      on(form, 'change', function (e) {
        if (!e.target || e.target.type !== 'checkbox') return;
        if (form.requestSubmit) form.requestSubmit();
        else form.submit();
      });
    });

    // Bottom sheets
    var overlay = $('[data-sheet-overlay]', wrap);
    delegate('click', '[data-sheet-open]', function (e, btn) {
      var sheet = $('[data-sheet="' + btn.getAttribute('data-sheet-open') + '"]', wrap);
      if (!sheet) return;
      if (overlay) overlay.classList.add('is-open');
      openLayer(sheet, { onClose: function () { if (overlay) overlay.classList.remove('is-open'); } });
    });
    delegate('click', '[data-sheet-close]', function (e, btn) { closeLayer(btn.closest('[data-sheet]')); });
    on(overlay, 'click', function () { $$('[data-sheet].is-open', wrap).forEach(closeLayer); });

    // Load more
    delegate('click', '[data-load-more]', function (e, link) {
      e.preventDefault();
      if (link.classList.contains('is-loading')) return;
      var grid = $('[data-grid]', wrap);
      if (!grid) { window.location.href = link.href; return; }
      link.classList.add('is-loading');
      link.setAttribute('aria-busy', 'true');
      fetch(link.href).then(function (res) {
        if (!res.ok) throw new Error('Page ' + res.status);
        return res.text();
      }).then(function (html) {
        var parsed = parseHTML(html);
        var freshGrid = parsed.querySelector('[data-grid]');
        if (!freshGrid) throw new Error('No grid');
        var before = grid.children.length;
        $$('[data-card]', freshGrid).forEach(function (card) { grid.appendChild(doc.importNode(card, true)); });
        initCards(grid);
        Wishlist.sync();

        var count = $('[data-more-count]', wrap);
        if (count) {
          count.textContent = (strings.showing || '')
            .replace('[shown]', grid.children.length)
            .replace('[total]', count.getAttribute('data-total'));
        }
        var next = parsed.querySelector('.vq-pagination a[rel="next"]');
        if (next) link.href = next.getAttribute('href');
        else link.hidden = true;

        var firstNew = grid.children[before];
        var focusTarget = firstNew ? $('.vq-card__name a', firstNew) : null;
        if (focusTarget) focusTarget.focus({ preventScroll: true });
      }).catch(function () {
        window.location.href = link.href;
      }).then(function () {
        link.classList.remove('is-loading');
        link.removeAttribute('aria-busy');
      });
    });
  }

  /* 11. Misc ------------------------------------------------------------------------- */
  var countdownTimer = null;
  function initCountdowns() {
    var timers = $$('[data-countdown]');
    window.clearInterval(countdownTimer);
    if (!timers.length) return;

    function pad(n) { return n < 10 ? '0' + n : String(n); }
    function put(el, unit, value) {
      var node = $('[data-cd="' + unit + '"]', el);
      if (node) node.textContent = pad(value);
    }
    function tick() {
      var now = Date.now();
      var running = 0;
      timers.forEach(function (el) {
        var end = Date.parse(el.getAttribute('data-end'));
        var left = Math.floor((end - now) / 1000);
        if (isNaN(end) || left <= 0) {
          (el.closest('[data-countdown-wrap]') || el).hidden = true;
          return;
        }
        running += 1;
        put(el, 'd', Math.floor(left / 86400));
        put(el, 'h', Math.floor((left % 86400) / 3600));
        put(el, 'm', Math.floor((left % 3600) / 60));
        put(el, 's', left % 60);
      });
      if (!running) window.clearInterval(countdownTimer);
    }
    tick();
    countdownTimer = window.setInterval(tick, 1000);
  }

  var revealObserver = null;
  function initReveal(ctx) {
    var items = $$('.vq-fi:not(.is-visible)', ctx);
    if (!items.length) return;
    if (!('IntersectionObserver' in window)) {
      items.forEach(function (el) { el.classList.add('is-visible'); });
      return;
    }
    if (!revealObserver) {
      revealObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-visible');
          revealObserver.unobserve(entry.target);
        });
      }, { rootMargin: '0px 0px -6% 0px', threshold: 0.05 });
    }
    items.forEach(function (el) { revealObserver.observe(el); });
  }

  function initMisc() {
    var topBtn = $('[data-back-to-top]');
    if (topBtn) {
      var toggleTop = rafThrottle(function () { topBtn.classList.toggle('is-visible', window.scrollY > 600); });
      on(window, 'scroll', toggleTop, { passive: true });
      toggleTop();
      on(topBtn, 'click', function () {
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
        var skip = $('.vq-skip');
        if (skip) skip.focus({ preventScroll: true });
      });
    }

    if ($('[data-offer-bar]')) doc.body.classList.add('has-vq-bar');

    var formFocus = $('[data-form-focus]');
    if (formFocus) {
      formFocus.scrollIntoView({ block: 'center' });
      formFocus.focus({ preventScroll: true });
    }
  }

  function init() {
    initHeader();
    initSearch();
    Cart.init();
    Wishlist.init();
    Quick.init();
    initCards(doc);
    initProduct(doc);
    initRecommendations();
    initCollection();
    initCountdowns();
    initReveal(doc);
    initMisc();
  }

  if (doc.readyState === 'loading') on(doc, 'DOMContentLoaded', init);
  else init();

  // Theme editor: re-initialise sections as the merchant adds or edits them.
  on(doc, 'shopify:section:load', function (e) {
    initCards(e.target);
    initProduct(e.target);
    initRecommendations();
    initCountdowns();
    initReveal(e.target);
    Wishlist.sync();
    if ($('[data-offer-bar]')) doc.body.classList.add('has-vq-bar');
  });
  on(doc, 'shopify:section:unload', function () {
    window.setTimeout(function () {
      doc.body.classList.toggle('has-vq-bar', !!$('[data-offer-bar]'));
      initCountdowns();
    }, 0);
  });
})();
