// =====================================================================
// Loja — vitrine de packs (etapa 3).
// Lê "products" do Supabase (RLS: só packs ativos). Dados do banco são
// sempre inseridos como texto (textContent), nunca como HTML.
// Depende de auth.js (window.hugvoStore.client) e script.js (t, currentLang).
// =====================================================================
(() => {
  const client = window.hugvoStore?.client;
  const grid = document.getElementById('storeGrid');
  const emptyBox = document.getElementById('storeEmpty');
  const errorBox = document.getElementById('storeError');
  const dialog = document.getElementById('productDialog');
  if (!client || !grid || !dialog) {
    return;
  }

  const MEDIA_BUCKET = 'product-media';
  const PLACEHOLDER = 'images/packs-img.gif';
  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  const lang = () => (typeof currentLang === 'string' ? currentLang : 'pt');

  let products = [];
  let openProductId = null;

  // ---------- formatting ----------
  // PT mostra Real; EN mostra Dólar (decisão de cobrança em aberto: ver etapa 5)
  function priceOf(product) {
    const isEn = lang() === 'en';
    const cents = isEn ? product.price_usd_cents : product.price_brl_cents;
    return new Intl.NumberFormat(isEn ? 'en-US' : 'pt-BR', {
      style: 'currency',
      currency: isEn ? 'USD' : 'BRL'
    }).format(cents / 100);
  }

  const nameOf = (p) => (lang() === 'en' ? p.name_en : p.name_pt);
  const descriptionOf = (p) => (lang() === 'en' ? p.description_en : p.description_pt) || '';

  function coverUrl(product) {
    if (!product.cover_path) {
      return PLACEHOLDER;
    }
    return client.storage.from(MEDIA_BUCKET).getPublicUrl(product.cover_path).data.publicUrl;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  // ---------- rendering ----------
  function renderSkeletons(count = 3) {
    grid.replaceChildren(...Array.from({ length: count }, () => {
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
    if (!product.cover_path) {
      img.classList.add('is-placeholder');
    }
    coverBtn.append(img);

    const body = el('div', 'product-body');
    const title = el('h3', 'product-name', nameOf(product));
    const desc = el('p', 'product-desc', descriptionOf(product));
    const footer = el('div', 'product-footer');
    const price = el('p', 'product-price', priceOf(product));
    const cartBtn = el('button', 'product-cart-btn');
    cartBtn.type = 'button';
    cartBtn.dataset.cartBtn = product.id;
    footer.append(price, cartBtn);
    const detailsBtn = el('button', 'product-details-btn', tr('storeDetails', 'Ver detalhes'));
    detailsBtn.type = 'button';
    body.append(title, desc, detailsBtn, footer);
    card.append(coverBtn, body);

    const open = () => openProduct(product.id);
    coverBtn.addEventListener('click', open);
    detailsBtn.addEventListener('click', open);
    cartBtn.addEventListener('click', () => handleCartClick(product.id));
    updateCartButton(cartBtn, product.id);
    return card;
  }

  function render() {
    errorBox.hidden = true;
    emptyBox.hidden = products.length > 0;
    grid.hidden = products.length === 0;
    grid.replaceChildren(...products.map(renderCard));
  }

  // ---------- cart buttons (states come from cart.js) ----------
  const CART_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shape-rendering="crispEdges"><path fill="currentColor" d="M0 1h3v1h1v2h11v1h-1v3h-1v1H5v1h9v2H4v-1H3V3H2V2H0zm5 13h2v2H5zm6 0h2v2h-2z"/></svg>';
  const CHECK_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shape-rendering="crispEdges"><path fill="currentColor" d="M13 3h2v2h-1v1h-1v1h-1v1h-1v1h-1v1H9v1H8v1H7v1H5v-1H4v-1H3V9H2V8h2v1h1v1h2V9h1V8h1V7h1V6h1V5h1V4h1z"/></svg>';

  function cartState(productId) {
    const cart = window.hugvoStore.cart;
    if (!cart) {
      return 'add';
    }
    if (cart.isOwned(productId)) {
      return 'owned';
    }
    if (cart.isBusy(productId)) {
      return 'busy';
    }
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
    btn.setAttribute('aria-label', `${label.textContent}`);
  }

  function handleCartClick(productId) {
    const cart = window.hugvoStore.cart;
    if (!cart) {
      return;
    }
    if (cart.isOwned(productId)) {
      if (dialog.open) {
        dialog.close();
      }
      window.dispatchEvent(new CustomEvent('library:open'));
      return;
    }
    if (cart.has(productId)) {
      if (dialog.open) {
        dialog.close();
      }
      cart.open();
      return;
    }
    cart.add(productId);
  }

  function refreshCartButtons() {
    document.querySelectorAll('[data-cart-btn]').forEach((btn) => {
      updateCartButton(btn, btn.dataset.cartBtn);
    });
  }

  window.addEventListener('cart:change', refreshCartButtons);

  // ---------- product dialog ----------
  function fillDialog(product) {
    dialog.querySelector('[data-product-name]').textContent = nameOf(product);
    dialog.querySelector('[data-product-price]').textContent = priceOf(product);
    dialog.querySelector('[data-product-desc]').textContent = descriptionOf(product);
    const img = dialog.querySelector('[data-product-cover]');
    img.src = coverUrl(product);
    img.classList.toggle('is-placeholder', !product.cover_path);

    const preview = dialog.querySelector('[data-product-preview]');
    if (product.preview_video_id) {
      preview.href = `https://www.youtube.com/watch?v=${encodeURIComponent(product.preview_video_id)}`;
      preview.hidden = false;
    } else {
      preview.hidden = true;
    }
    const addBtn = dialog.querySelector('[data-add-to-cart]');
    addBtn.dataset.cartBtn = product.id;
    addBtn.hidden = false;
    updateCartButton(addBtn, product.id);
  }

  function openProduct(id) {
    const product = products.find((p) => p.id === id);
    if (!product) {
      return;
    }
    openProductId = id;
    fillDialog(product);
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  dialog.addEventListener('close', () => {
    openProductId = null;
  });
  dialog.querySelector('[data-add-to-cart]')?.addEventListener('click', (event) => {
    handleCartClick(event.currentTarget.dataset.cartBtn);
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
  dialog.querySelectorAll('[data-product-close]').forEach((btn) => {
    btn.addEventListener('click', () => dialog.close());
  });

  // ---------- data ----------
  async function load() {
    renderSkeletons();
    const { data, error } = await client
      .from('products')
      .select('id, slug, name_pt, name_en, description_pt, description_en, price_brl_cents, price_usd_cents, cover_path, preview_video_id')
      .eq('is_active', true) // buyers/admin can read inactive packs (library); the shop shows only active ones
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Loja: falha ao carregar packs', error);
      grid.replaceChildren();
      grid.hidden = true;
      emptyBox.hidden = true;
      errorBox.hidden = false;
      return;
    }
    products = data || [];
    render();
  }

  document.getElementById('storeRetry')?.addEventListener('click', load);

  // language switch: re-render texts and prices
  window.refreshStoreI18n = () => {
    if (products.length) {
      render();
    }
    const current = products.find((p) => p.id === openProductId);
    if (current && dialog.open) {
      fillDialog(current);
    }
  };

  window.hugvoStore.products = () => products.slice();
  window.hugvoStore.refreshShop = load; // admin panel refreshes the shop after edits
  load();
})();
