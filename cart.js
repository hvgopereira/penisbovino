// =====================================================================
// Loja — carrinho (etapa 4).
//
// * Visitante: carrinho guardado no navegador (localStorage).
// * Logado: carrinho na tabela cart_items (RLS: só o próprio).
// * Ao entrar, o carrinho do visitante é juntado ao da conta.
// * Packs já comprados não entram no carrinho (o banco também bloqueia).
// * O preço mostrado é informativo: o total cobrado é recalculado no servidor.
//
// API: window.hugvoStore.cart = { has, isOwned, add, remove, open, items }
// Evento: "cart:change" em window sempre que o carrinho ou as compras mudam.
// =====================================================================
(() => {
  const store = window.hugvoStore;
  const client = store?.client;
  const drawer = document.getElementById('cartDrawer');
  const cartBtn = document.getElementById('cartBtn');
  if (!client || !drawer || !cartBtn) {
    return;
  }

  const GUEST_KEY = 'hugvo-cart-guest';
  const MAX_ITEMS = 50;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const PRODUCT_FIELDS = 'id, name_pt, name_en, price_brl_cents, price_usd_cents, cover_path, is_active';
  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  const lang = () => (typeof currentLang === 'string' ? currentLang : 'pt');

  const listEl = drawer.querySelector('[data-cart-list]');
  const emptyEl = drawer.querySelector('[data-cart-empty]');
  const footerEl = drawer.querySelector('[data-cart-footer]');
  const totalEl = drawer.querySelector('[data-cart-total]');
  const countEl = drawer.querySelector('[data-cart-count]');
  const noteEl = drawer.querySelector('[data-cart-note]');
  const checkoutBtn = drawer.querySelector('[data-cart-checkout]');
  const badge = cartBtn.querySelector('[data-cart-badge]');
  const toast = document.getElementById('storeToast');

  let user = null;
  let items = [];          // [{ id, name_pt, name_en, price_brl_cents, price_usd_cents, cover_path }]
  let owned = new Set();   // product ids already bought
  let busy = new Set();    // product ids with a pending add/remove
  let loadSeq = 0;

  // ---------- helpers ----------
  function formatPrice(cents) {
    const isEn = lang() === 'en';
    return new Intl.NumberFormat(isEn ? 'en-US' : 'pt-BR', {
      style: 'currency',
      currency: isEn ? 'USD' : 'BRL'
    }).format(cents / 100);
  }

  const priceCents = (p) => (lang() === 'en' ? p.price_usd_cents : p.price_brl_cents);
  const nameOf = (p) => (lang() === 'en' ? p.name_en : p.name_pt);

  function coverUrl(p) {
    return p.cover_path
      ? client.storage.from('product-media').getPublicUrl(p.cover_path).data.publicUrl
      : 'images/packs-img.gif';
  }

  function readGuest() {
    try {
      const list = JSON.parse(localStorage.getItem(GUEST_KEY) || '[]');
      return Array.isArray(list) ? [...new Set(list.filter((id) => UUID_RE.test(id)))].slice(0, MAX_ITEMS) : [];
    } catch {
      return [];
    }
  }

  function writeGuest(ids) {
    try {
      if (ids.length) {
        localStorage.setItem(GUEST_KEY, JSON.stringify(ids.slice(0, MAX_ITEMS)));
      } else {
        localStorage.removeItem(GUEST_KEY);
      }
    } catch {
      // storage unavailable (private mode): cart lives only in memory
    }
  }

  let toastTimer = null;
  function showToast(message, action) {
    if (!toast) {
      return;
    }
    toast.querySelector('[data-toast-text]').textContent = message;
    const actionBtn = toast.querySelector('[data-toast-action]');
    if (action) {
      actionBtn.textContent = action.label;
      actionBtn.onclick = () => {
        hideToast();
        action.run();
      };
      actionBtn.hidden = false;
    } else {
      actionBtn.hidden = true;
    }
    toast.hidden = false;
    toast.classList.remove('is-leaving');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 4000);
  }

  function hideToast() {
    if (!toast || toast.hidden) {
      return;
    }
    toast.classList.add('is-leaving');
    setTimeout(() => {
      toast.hidden = true;
      toast.classList.remove('is-leaving');
    }, 200);
  }

  function emit() {
    window.dispatchEvent(new CustomEvent('cart:change'));
  }

  // ---------- data ----------
  async function fetchProducts(ids) {
    if (!ids.length) {
      return [];
    }
    const { data, error } = await client.from('products').select(PRODUCT_FIELDS).in('id', ids);
    if (error) {
      throw error;
    }
    const byId = new Map((data || []).filter((p) => p.is_active).map((p) => [p.id, p]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  async function fetchOwned() {
    const { data, error } = await client.from('orders').select('order_items(product_id)').eq('status', 'paid');
    if (error) {
      throw error;
    }
    return new Set((data || []).flatMap((o) => (o.order_items || []).map((i) => i.product_id)));
  }

  async function load() {
    const seq = ++loadSeq;
    try {
      if (user) {
        const [cartRes, ownedSet] = await Promise.all([
          client.from('cart_items')
            .select(`product_id, added_at, products(${PRODUCT_FIELDS})`)
            .order('added_at', { ascending: true }),
          fetchOwned()
        ]);
        if (cartRes.error) {
          throw cartRes.error;
        }
        if (seq !== loadSeq) {
          return;
        }
        owned = ownedSet;
        const rows = cartRes.data || [];
        items = rows.map((r) => r.products).filter((p) => p && p.is_active && !owned.has(p.id));
        // packs disabled by the admin or already bought: clean them up quietly
        const stale = rows.filter((r) => !r.products || !r.products.is_active || owned.has(r.product_id)).map((r) => r.product_id);
        if (stale.length) {
          client.from('cart_items').delete().in('product_id', stale).then(() => {});
        }
      } else {
        const ids = readGuest();
        const products = await fetchProducts(ids);
        if (seq !== loadSeq) {
          return;
        }
        owned = new Set();
        items = products;
        if (products.length !== ids.length) {
          writeGuest(products.map((p) => p.id));
        }
      }
    } catch (error) {
      console.error('Carrinho: falha ao carregar', error);
    }
    render();
    emit();
  }

  // Guest cart -> account (one by one, so one invalid pack doesn't block the rest)
  async function mergeGuestCart() {
    const ids = readGuest();
    if (!ids.length || !user) {
      return;
    }
    for (const productId of ids) {
      const { error } = await client.from('cart_items').insert({ user_id: user.id, product_id: productId });
      if (error && error.code !== '23505' && error.code !== '42501') {
        console.warn('Carrinho: item não transferido', productId, error.message);
      }
    }
    writeGuest([]);
  }

  // ---------- public actions ----------
  async function add(productId) {
    if (!UUID_RE.test(productId) || busy.has(productId)) {
      return;
    }
    if (owned.has(productId)) {
      showToast(tr('cartAlreadyOwned', 'Você já possui este pack.'));
      return;
    }
    if (items.some((p) => p.id === productId)) {
      open();
      return;
    }
    if (items.length >= MAX_ITEMS) {
      showToast(tr('cartFull', 'Seu carrinho está cheio.'));
      return;
    }

    busy.add(productId);
    emit();
    try {
      if (user) {
        const { error } = await client.from('cart_items').insert({ user_id: user.id, product_id: productId });
        if (error && error.code !== '23505') {
          throw error;
        }
      } else {
        writeGuest([...readGuest(), productId]);
      }
      const product = (store.products?.() || []).find((p) => p.id === productId)
        || (await fetchProducts([productId]))[0];
      if (product && !items.some((p) => p.id === productId)) {
        items.push(product);
      }
      render();
      showToast(tr('cartAdded', 'Adicionado ao carrinho.'), {
        label: tr('cartView', 'Ver carrinho'),
        run: open
      });
    } catch (error) {
      console.error('Carrinho: falha ao adicionar', error);
      showToast(tr('cartAddFail', 'Não foi possível adicionar. Tente de novo.'));
      load();
    } finally {
      busy.delete(productId);
      emit();
    }
  }

  async function remove(productId) {
    if (busy.has(productId)) {
      return;
    }
    const previous = items;
    items = items.filter((p) => p.id !== productId);   // optimistic
    render();
    emit();
    if (user) {
      busy.add(productId);
      const { error } = await client.from('cart_items').delete().eq('product_id', productId);
      busy.delete(productId);
      if (error) {
        items = previous;
        render();
        emit();
        showToast(tr('cartRemoveFail', 'Não foi possível remover. Tente de novo.'));
      }
    } else {
      writeGuest(readGuest().filter((id) => id !== productId));
    }
  }

  // ---------- drawer ----------
  function render() {
    const count = items.length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
    cartBtn.setAttribute('aria-label', `${tr('cartTitle', 'Carrinho')} (${count})`);
    countEl.textContent = String(count);

    emptyEl.hidden = count > 0;
    footerEl.hidden = count === 0;
    listEl.hidden = count === 0;

    listEl.replaceChildren(...items.map((p) => {
      const li = document.createElement('li');
      li.className = 'cart-item';

      const thumb = document.createElement('img');
      thumb.className = 'cart-thumb';
      thumb.src = coverUrl(p);
      thumb.alt = '';
      thumb.loading = 'lazy';

      const info = document.createElement('div');
      info.className = 'cart-info';
      const name = document.createElement('p');
      name.className = 'cart-name';
      name.textContent = nameOf(p);
      const price = document.createElement('p');
      price.className = 'cart-price';
      price.textContent = formatPrice(priceCents(p));
      info.append(name, price);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'cart-remove';
      removeBtn.setAttribute('aria-label', `${tr('cartRemove', 'Remover')}: ${nameOf(p)}`);
      removeBtn.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shape-rendering="crispEdges"><path fill="currentColor" d="M6 1h4v1h4v2H2V2h4zM3 5h10v9H3zm2 2v5h2V7zm4 0v5h2V7z"/></svg>';
      removeBtn.addEventListener('click', () => remove(p.id));

      li.append(thumb, info, removeBtn);
      return li;
    }));

    const total = items.reduce((sum, p) => sum + priceCents(p), 0);
    totalEl.textContent = formatPrice(total);
    noteEl.textContent = lang() === 'en'
      ? tr('cartNoteUsd', 'Reference price in US dollars. You pay in Brazilian reais (BRL); your bank converts it.')
      : tr('cartNoteBrl', 'Pagamento por Pix ou cartão, pelo Mercado Pago.');
  }

  let lastFocus = null;
  function open() {
    lastFocus = document.activeElement;
    hideToast();
    render();
    if (!drawer.open) {
      drawer.showModal();
    }
  }

  function close() {
    if (!drawer.open) {
      return;
    }
    drawer.classList.add('is-closing');
    setTimeout(() => {
      drawer.classList.remove('is-closing');
      drawer.close();
    }, 220);
  }

  drawer.addEventListener('close', () => lastFocus?.focus?.());
  drawer.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  drawer.addEventListener('click', (event) => {
    if (event.target === drawer) {
      close();
    }
  });
  drawer.querySelectorAll('[data-cart-close]').forEach((btn) => btn.addEventListener('click', close));
  drawer.querySelector('[data-cart-browse]')?.addEventListener('click', () => {
    close();
    setTimeout(() => store.openShop?.(), 240);
  });
  cartBtn.addEventListener('click', open);

  const termsBox = drawer.querySelector('[data-cart-terms]');
  const termsInput = drawer.querySelector('[data-cart-terms-input]');
  const termsError = drawer.querySelector('[data-cart-terms-error]');
  termsInput?.addEventListener('change', () => {
    termsBox.classList.remove('is-invalid');
    termsError.hidden = true;
  });

  checkoutBtn.addEventListener('click', () => {
    if (!items.length) {
      return;
    }
    if (termsInput && !termsInput.checked) {
      termsBox.classList.remove('is-invalid');
      void termsBox.offsetWidth; // restart the shake
      termsBox.classList.add('is-invalid');
      termsError.hidden = false;
      termsInput.focus();
      return;
    }
    if (!user) {
      close();
      setTimeout(() => store.openAuth?.(
        'login',
        tr('cartLoginToCheckout', 'Entre ou crie sua conta para finalizar a compra. Seu carrinho fica salvo.'),
        open
      ), 240);
      return;
    }
    // Payment (stage 5) listens to this event and takes over
    const event = new CustomEvent('cart:checkout', { cancelable: true });
    window.dispatchEvent(event);
    if (!event.defaultPrevented) {
      showToast(tr('cartCheckoutSoon', 'O pagamento será liberado em breve.'));
    }
  });

  // ---------- session ----------
  client.auth.onAuthStateChange((event, session) => {
    const nextUser = session?.user ?? null;
    const changed = (nextUser?.id || null) !== (user?.id || null);
    user = nextUser;
    if (!changed && event !== 'INITIAL_SESSION') {
      return;
    }
    // never await Supabase calls inside this callback (library recommendation)
    setTimeout(async () => {
      if (user) {
        await mergeGuestCart();
      }
      await load();
    }, 0);
  });

  // other tabs (guest cart)
  window.addEventListener('storage', (event) => {
    if (event.key === GUEST_KEY && !user) {
      load();
    }
  });

  // logged in: refresh when coming back to the tab
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && user) {
      load();
    }
  });

  store.cart = {
    has: (id) => items.some((p) => p.id === id),
    isOwned: (id) => owned.has(id),
    isBusy: (id) => busy.has(id),
    add,
    remove,
    open,
    items: () => items.slice(),
    reload: load
  };
  window.refreshCartI18n = () => render();
  render();
})();
