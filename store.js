// =====================================================================
// Loja — vitrine (página inicial) e loja completa (#loja).
// * Página inicial: carrossel com destaques (3 por vez), setas e arrastar.
// * #loja: página da loja com busca, categorias, promoção e ordenação.
// Dados do banco entram sempre como texto (textContent), nunca como HTML.
// Depende de auth.js (window.hugvoStore.client) e script.js (t, currentLang).
// =====================================================================
(() => {
  const client = window.hugvoStore?.client;
  const rail = document.getElementById('storeGrid');
  const dialog = document.getElementById('productDialog');
  const shop = document.getElementById('loja');
  if (!client || !rail || !dialog || !shop) {
    return;
  }

  const MEDIA_BUCKET = 'product-media';
  const PLACEHOLDER = 'images/packs-img.gif';
  const HOME_LIMIT = 9;
  const CATEGORIES = ['outfits', 'monsters', 'items', 'decorations', 'effects', 'other'];
  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  const lang = () => (typeof currentLang === 'string' ? currentLang : 'pt');

  const home = {
    section: document.getElementById('packs-home'),
    empty: document.getElementById('storeEmpty'),
    error: document.getElementById('storeError'),
    prev: document.querySelector('[data-rail-prev]'),
    next: document.querySelector('[data-rail-next]'),
    more: document.querySelector('[data-store-more]')
  };
  const ui = {
    grid: shop.querySelector('[data-shop-grid]'),
    search: shop.querySelector('[data-shop-search]'),
    sort: shop.querySelector('[data-shop-sort]'),
    chips: shop.querySelector('[data-shop-chips]'),
    count: shop.querySelector('[data-shop-count]'),
    empty: shop.querySelector('[data-shop-empty]'),
    clear: shop.querySelector('[data-shop-clear]')
  };

  let products = [];
  let loaded = false;
  let openProductId = null;
  const filters = { query: '', category: 'all', promo: false, sort: 'featured' };

  // ---------- formatting ----------
  // PT mostra Real; EN mostra Dólar como referência (a cobrança é sempre em BRL)
  const isEn = () => lang() === 'en';
  const priceCents = (p) => (isEn() ? p.price_usd_cents : p.price_brl_cents);
  const compareCents = (p) => {
    const value = isEn() ? p.compare_at_usd_cents : p.compare_at_brl_cents;
    return value && value > priceCents(p) ? value : null;
  };
  const money = (cents) => new Intl.NumberFormat(isEn() ? 'en-US' : 'pt-BR', {
    style: 'currency',
    currency: isEn() ? 'USD' : 'BRL'
  }).format(cents / 100);
  const discountOf = (p) => {
    const was = compareCents(p);
    return was ? Math.round((1 - priceCents(p) / was) * 100) : 0;
  };

  const nameOf = (p) => (isEn() ? p.name_en : p.name_pt);
  const descriptionOf = (p) => (isEn() ? p.description_en : p.description_pt) || '';
  const categoryLabel = (c) => tr(`shopCat_${c}`, c);
  const normalize = (text) => String(text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function coverUrl(product) {
    return product.cover_path
      ? client.storage.from(MEDIA_BUCKET).getPublicUrl(product.cover_path).data.publicUrl
      : PLACEHOLDER;
  }

  // ---------- cover framing (adjusted by the owner in the panel) ----------
  const clamp = (n, min, max, fallback) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  };
  function framingOf(p) {
    return {
      fit: p?.cover_fit === 'cover' ? 'cover' : 'contain',
      zoom: clamp(p?.cover_zoom, 1, 3, 1),
      x: clamp(p?.cover_pos_x, 0, 100, 50),
      y: clamp(p?.cover_pos_y, 0, 100, 50)
    };
  }
  // Big art (Full HD) looks jagged when shrunk with "pixelated": smooth it.
  // Small pixel art that is enlarged stays crisp.
  function setRendering(img, scale) {
    img.classList.toggle('is-smooth', scale < 1);
  }
  function scaleInBox(img, boxW, boxH, f) {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return 1;
    const fitScale = f.fit === 'cover' ? Math.max(boxW / w, boxH / h) : Math.min(boxW / w, boxH / h);
    return fitScale * f.zoom;
  }
  function frameCover(img, product) {
    const f = framingOf(product);
    img.style.setProperty('--cover-fit', f.fit);
    img.style.setProperty('--cover-zoom', String(f.zoom));
    img.style.setProperty('--cover-x', `${f.x}%`);
    img.style.setProperty('--cover-y', `${f.y}%`);
    const update = () => {
      const box = img.parentElement?.getBoundingClientRect();
      // hidden cards (e.g. shop page closed) are measured against the usual card size
      const boxW = box?.width || 400;
      const boxH = box?.height || 300;
      setRendering(img, scaleInBox(img, boxW, boxH, f));
    };
    if (img.complete && img.naturalWidth) update();
    else img.addEventListener('load', update, { once: true });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---------- card ----------
  function priceBlock(product, className = 'product-price') {
    const wrap = el('div', 'product-price-wrap');
    const was = compareCents(product);
    if (was) {
      const old = el('s', 'product-price-old', money(was));
      old.setAttribute('aria-label', `${tr('shopWas', 'De')} ${money(was)}`);
      wrap.append(old);
    }
    wrap.append(el('p', className, money(priceCents(product))));
    return wrap;
  }

  function renderSkeletons(target, count = 3) {
    target.replaceChildren(...Array.from({ length: count }, () => {
      const card = el('div', 'product-card is-skeleton');
      card.setAttribute('aria-hidden', 'true');
      card.append(el('div', 'product-cover'), el('div', 'product-body'));
      return card;
    }));
  }

  function renderCard(product, index) {
    const card = el('article', 'product-card');
    card.style.setProperty('--n', String(Math.min(index, 8)));

    const coverBtn = el('button', 'product-cover');
    coverBtn.type = 'button';
    coverBtn.setAttribute('aria-label', `${tr('storeDetails', 'Ver detalhes')}: ${nameOf(product)}`);
    const img = el('img');
    img.src = coverUrl(product);
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    if (!product.cover_path) img.classList.add('is-placeholder');
    else frameCover(img, product);
    coverBtn.append(img);
    const off = discountOf(product);
    if (off > 0) coverBtn.append(el('span', 'product-badge', `-${off}%`));

    const body = el('div', 'product-body');
    body.append(
      el('p', 'product-category', categoryLabel(product.category)),
      el('h3', 'product-name', nameOf(product)),
      el('p', 'product-desc', descriptionOf(product))
    );
    const detailsBtn = el('button', 'product-details-btn', tr('storeDetails', 'Ver detalhes'));
    detailsBtn.type = 'button';
    const footer = el('div', 'product-footer');
    const cartBtn = el('button', 'product-cart-btn');
    cartBtn.type = 'button';
    cartBtn.dataset.cartBtn = product.id;
    footer.append(priceBlock(product), cartBtn);
    body.append(detailsBtn, footer);
    card.append(coverBtn, body);

    const open = () => openProduct(product.id);
    coverBtn.addEventListener('click', open);
    detailsBtn.addEventListener('click', open);
    cartBtn.addEventListener('click', () => handleCartClick(product.id));
    updateCartButton(cartBtn, product.id);
    return card;
  }

  // ---------- home carousel ----------
  function homeProducts() {
    return products
      .slice()
      .sort((a, b) => Number(b.is_featured) - Number(a.is_featured)
        || a.sort_order - b.sort_order
        || new Date(b.created_at) - new Date(a.created_at))
      .slice(0, HOME_LIMIT);
  }

  function updateRailArrows() {
    const max = rail.scrollWidth - rail.clientWidth - 2;
    const scrollable = max > 0;
    home.prev.hidden = !scrollable;
    home.next.hidden = !scrollable;
    home.prev.disabled = rail.scrollLeft <= 8; // snap may settle a few px from 0
    home.next.disabled = rail.scrollLeft >= max - 6;
  }

  function renderHome() {
    const list = homeProducts();
    home.error.hidden = true;
    home.empty.hidden = list.length > 0;
    rail.hidden = list.length === 0;
    home.more.hidden = list.length === 0;
    rail.replaceChildren(...list.map(renderCard));
    requestAnimationFrame(updateRailArrows);
  }

  function scrollRail(direction) {
    rail.scrollBy({ left: direction * rail.clientWidth, behavior: 'smooth' });
  }

  home.prev.addEventListener('click', () => scrollRail(-1));
  home.next.addEventListener('click', () => scrollRail(1));
  rail.addEventListener('scroll', () => requestAnimationFrame(updateRailArrows), { passive: true });
  rail.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') scrollRail(1);
    if (event.key === 'ArrowLeft') scrollRail(-1);
  });
  window.addEventListener('resize', () => requestAnimationFrame(updateRailArrows));

  // ---------- full shop ----------
  function filtered() {
    const q = normalize(filters.query).trim();
    const list = products.filter((p) => {
      if (filters.category !== 'all' && p.category !== filters.category) return false;
      if (filters.promo && !compareCents(p)) return false;
      if (q) {
        const haystack = normalize(`${p.name_pt} ${p.name_en} ${descriptionOf(p)} ${categoryLabel(p.category)}`);
        return q.split(/\s+/).every((word) => haystack.includes(word));
      }
      return true;
    });
    const sorters = {
      featured: (a, b) => Number(b.is_featured) - Number(a.is_featured) || a.sort_order - b.sort_order || new Date(b.created_at) - new Date(a.created_at),
      newest: (a, b) => new Date(b.created_at) - new Date(a.created_at),
      'price-asc': (a, b) => priceCents(a) - priceCents(b),
      'price-desc': (a, b) => priceCents(b) - priceCents(a)
    };
    return list.sort(sorters[filters.sort] || sorters.featured);
  }

  function renderChips() {
    const used = CATEGORIES.filter((c) => products.some((p) => p.category === c));
    const chip = (value, label, pressed) => {
      const btn = el('button', 'shop-chip', label);
      btn.type = 'button';
      btn.dataset.value = value;
      btn.setAttribute('aria-pressed', String(pressed));
      return btn;
    };
    const chips = [chip('all', tr('shopAll', 'Todos'), filters.category === 'all')];
    used.forEach((c) => chips.push(chip(c, categoryLabel(c), filters.category === c)));
    if (products.some((p) => compareCents(p))) {
      const promo = chip('promo', tr('shopPromo', 'Em promoção'), filters.promo);
      promo.classList.add('is-promo');
      chips.push(promo);
    }
    ui.chips.replaceChildren(...chips);
  }

  function renderShop() {
    if (!loaded) return;
    renderChips();
    const list = filtered();
    ui.grid.replaceChildren(...list.map(renderCard));
    ui.grid.hidden = list.length === 0;
    ui.empty.hidden = list.length > 0;
    const hasFilters = filters.query || filters.category !== 'all' || filters.promo;
    ui.clear.hidden = !hasFilters;
    ui.count.textContent = list.length === 1
      ? tr('shopCountOne', '1 pack')
      : `${list.length} ${tr('shopCountMany', 'packs')}`;
    ui.empty.querySelector('[data-shop-empty-text]').textContent = products.length
      ? tr('shopNoResults', 'Nenhum pack encontrado com esses filtros.')
      : tr('storeEmpty', 'Novos packs chegando em breve.');
  }

  ui.chips.addEventListener('click', (event) => {
    const btn = event.target.closest('.shop-chip');
    if (!btn) return;
    if (btn.dataset.value === 'promo') {
      filters.promo = !filters.promo;
    } else {
      filters.category = btn.dataset.value;
    }
    renderShop();
  });

  let searchTimer = null;
  ui.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      filters.query = ui.search.value.slice(0, 80);
      renderShop();
    }, 180);
  });
  ui.sort.addEventListener('change', () => {
    filters.sort = ui.sort.value;
    renderShop();
  });
  ui.clear.addEventListener('click', () => {
    filters.query = '';
    filters.category = 'all';
    filters.promo = false;
    ui.search.value = '';
    renderShop();
    ui.search.focus();
  });

  // ---------- route: #loja shows the full shop ----------
  let returnScroll = 0;
  function applyRoute() {
    const inShop = window.location.hash === '#loja';
    const wasInShop = document.body.classList.contains('shop-mode');
    if (inShop === wasInShop) return;
    if (inShop) {
      returnScroll = window.scrollY;
      document.body.classList.add('shop-mode');
      shop.hidden = false;
      window.scrollTo({ top: 0, behavior: 'instant' });
      renderShop();
      document.title = `${tr('shopTitle', 'Loja')} | Hugvo`;
    } else {
      document.body.classList.remove('shop-mode');
      shop.hidden = true;
      document.title = tr('title', 'Portfólio Hugvo');
      // leaving through a menu link (#portfolio, #contact...): go to that section
      const id = decodeURIComponent(window.location.hash.slice(1));
      const target = id ? document.getElementById(id) : null;
      requestAnimationFrame(() => {
        if (target) {
          const header = document.querySelector('.topbar');
          const top = target.getBoundingClientRect().top + window.scrollY - (header ? header.offsetHeight : 0) - 8;
          window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
        } else {
          window.scrollTo({ top: returnScroll, behavior: 'instant' });
        }
        updateRailArrows();
      });
    }
  }
  window.addEventListener('hashchange', applyRoute);
  window.hugvoStore.openShop = () => {
    window.location.hash = 'loja';
  };

  // ---------- cart buttons (states come from cart.js) ----------
  const CART_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shape-rendering="crispEdges"><path fill="currentColor" d="M0 1h3v1h1v2h11v1h-1v3h-1v1H5v1h9v2H4v-1H3V3H2V2H0zm5 13h2v2H5zm6 0h2v2h-2z"/></svg>';
  const CHECK_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shape-rendering="crispEdges"><path fill="currentColor" d="M13 3h2v2h-1v1h-1v1h-1v1h-1v1h-1v1H9v1H8v1H7v1H5v-1H4v-1H3V9H2V8h2v1h1v1h2V9h1V8h1V7h1V6h1V5h1V4h1z"/></svg>';

  function cartState(productId) {
    const cart = window.hugvoStore.cart;
    if (!cart) return 'add';
    if (cart.isOwned(productId)) return 'owned';
    if (cart.isBusy(productId)) return 'busy';
    return cart.has(productId) ? 'in-cart' : 'add';
  }

  function updateCartButton(btn, productId) {
    const state = cartState(productId);
    const labels = {
      add: tr('storeAdd', 'Adicionar'),
      busy: tr('storeAdding', 'Adicionando…'),
      'in-cart': tr('storeInCart', 'No carrinho'),
      owned: tr('storeOwned', 'Comprado')
    };
    const full = btn.classList.contains('product-add');
    btn.dataset.state = state;
    btn.disabled = state === 'busy';
    btn.innerHTML = state === 'in-cart' || state === 'owned' ? CHECK_ICON : CART_ICON;
    const label = document.createElement('span');
    label.textContent = full && state === 'add'
      ? tr('storeAddToCart', 'Adicionar ao carrinho')
      : full && state === 'owned' ? tr('storeOwnedOpen', 'Comprado: ver em Minhas compras') : labels[state];
    btn.append(label);
    btn.setAttribute('aria-label', label.textContent);
  }

  function handleCartClick(productId) {
    const cart = window.hugvoStore.cart;
    if (!cart) return;
    if (cart.isOwned(productId)) {
      if (dialog.open) dialog.close();
      window.dispatchEvent(new CustomEvent('library:open'));
      return;
    }
    if (cart.has(productId)) {
      if (dialog.open) dialog.close();
      cart.open();
      return;
    }
    cart.add(productId);
  }

  function refreshCartButtons() {
    document.querySelectorAll('[data-cart-btn]').forEach((btn) => updateCartButton(btn, btn.dataset.cartBtn));
  }
  window.addEventListener('cart:change', refreshCartButtons);

  // ---------- product dialog ----------
  function fillDialog(product) {
    dialog.querySelector('[data-product-name]').textContent = nameOf(product);
    dialog.querySelector('[data-product-category]').textContent = categoryLabel(product.category);
    const priceBox = dialog.querySelector('[data-product-price]');
    priceBox.replaceChildren(priceBlock(product, 'product-dialog-price-value'));
    const off = discountOf(product);
    if (off > 0) priceBox.append(el('span', 'product-badge is-inline', `-${off}%`));
    dialog.querySelector('[data-product-desc]').textContent = descriptionOf(product);
    const img = dialog.querySelector('[data-product-cover]');
    img.classList.remove('is-smooth');
    img.src = coverUrl(product);
    img.classList.toggle('is-placeholder', !product.cover_path);
    zoomBtn.disabled = !product.cover_path;
    zoomBtn.dataset.src = product.cover_path ? img.src : '';
    if (product.cover_path) {
      // the details view always shows the whole image
      frameCover(img, { cover_fit: 'contain' });
    }

    const preview = dialog.querySelector('[data-product-preview]');
    preview.hidden = !product.preview_video_id;
    if (product.preview_video_id) {
      preview.href = `https://www.youtube.com/watch?v=${encodeURIComponent(product.preview_video_id)}`;
    }
    const addBtn = dialog.querySelector('[data-add-to-cart]');
    addBtn.dataset.cartBtn = product.id;
    addBtn.hidden = false;
    updateCartButton(addBtn, product.id);
  }

  function openProduct(id) {
    const product = products.find((p) => p.id === id);
    if (!product) return;
    openProductId = id;
    fillDialog(product);
    if (!dialog.open) dialog.showModal();
  }

  dialog.addEventListener('close', () => {
    openProductId = null;
  });
  dialog.querySelector('[data-add-to-cart]')?.addEventListener('click', (event) => {
    handleCartClick(event.currentTarget.dataset.cartBtn);
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.querySelectorAll('[data-product-close]').forEach((btn) => btn.addEventListener('click', () => dialog.close()));

  // ---------- enlarged image (lightbox) ----------
  const zoomBtn = dialog.querySelector('[data-product-zoom]');
  const lightbox = document.getElementById('coverLightbox');
  const lbStage = lightbox?.querySelector('[data-lightbox-stage]');
  const lbImg = lightbox?.querySelector('[data-lightbox-img]');
  let lbZoomed = false;

  function layoutLightbox(focus) {
    const w = lbImg.naturalWidth;
    const h = lbImg.naturalHeight;
    if (!w || !h) return;
    const fit = Math.min((window.innerWidth * 0.94) / w, (window.innerHeight * 0.84) / h);
    // pixel art grows in whole steps so every pixel stays the same size
    const fitScale = fit >= 1 ? Math.floor(fit) : fit;
    const scale = lbZoomed ? Math.max(1, fitScale * 2) : fitScale;
    lbImg.style.width = `${Math.round(w * scale)}px`;
    lbImg.style.height = `${Math.round(h * scale)}px`;
    setRendering(lbImg, scale);
    lightbox.classList.toggle('is-zoomed', lbZoomed);
    if (lbZoomed && focus) {
      lbStage.scrollLeft = focus.x * lbStage.scrollWidth - lbStage.clientWidth / 2;
      lbStage.scrollTop = focus.y * lbStage.scrollHeight - lbStage.clientHeight / 2;
    }
  }

  function openLightbox(src) {
    if (!lightbox || !src) return;
    lbZoomed = false;
    lbImg.style.width = '';
    lbImg.style.height = '';
    lbImg.onload = () => layoutLightbox();
    lbImg.src = src;
    if (lbImg.complete) layoutLightbox();
    lightbox.showModal();
  }

  zoomBtn?.addEventListener('click', () => openLightbox(zoomBtn.dataset.src));
  lbImg?.addEventListener('click', (event) => {
    const rect = lbImg.getBoundingClientRect();
    const focus = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
    lbZoomed = !lbZoomed;
    layoutLightbox(focus);
  });
  lightbox?.querySelector('[data-lightbox-close]')?.addEventListener('click', () => lightbox.close());
  lightbox?.addEventListener('click', (event) => {
    if (event.target === lightbox || event.target === lbStage) lightbox.close();
  });
  window.addEventListener('resize', () => {
    if (lightbox?.open) layoutLightbox();
  });

  window.hugvoStore.frameCover = frameCover;

  // ---------- data ----------
  async function load() {
    renderSkeletons(rail);
    renderSkeletons(ui.grid, 6);
    const { data, error } = await client
      .from('products')
      .select('id, slug, name_pt, name_en, description_pt, description_en, price_brl_cents, price_usd_cents, compare_at_brl_cents, compare_at_usd_cents, category, is_featured, sort_order, created_at, cover_path, cover_fit, cover_zoom, cover_pos_x, cover_pos_y, preview_video_id')
      .eq('is_active', true) // buyers/admin can read inactive packs (library); the shop shows only active ones
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Loja: falha ao carregar packs', error);
      rail.replaceChildren();
      rail.hidden = true;
      home.empty.hidden = true;
      home.more.hidden = true;
      home.error.hidden = false;
      ui.grid.replaceChildren();
      return;
    }
    products = data || [];
    loaded = true;
    renderHome();
    renderShop();
  }

  document.getElementById('storeRetry')?.addEventListener('click', load);

  // language switch: re-render texts and prices
  window.refreshStoreI18n = () => {
    if (!loaded) return;
    renderHome();
    renderShop();
    if (document.body.classList.contains('shop-mode')) document.title = `${tr('shopTitle', 'Loja')} | Hugvo`;
    const current = products.find((p) => p.id === openProductId);
    if (current && dialog.open) fillDialog(current);
  };

  window.hugvoStore.products = () => products.slice();
  window.hugvoStore.refreshShop = load; // admin panel refreshes the shop after edits
  applyRoute();
  load();
})();
