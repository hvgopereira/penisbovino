// =====================================================================
// Loja — Minhas compras (etapa 6).
// * Packs comprados: arquivos em product-files/<product_id>/...
//   (o banco só deixa listar/baixar quem comprou; links expiram em 5 min).
// * "Baixar tudo" monta um .zip no próprio navegador (sem servidor).
// * Histórico de pedidos (pago, aguardando, reembolsado).
// Evento "library:open" abre esta janela de qualquer lugar do site.
// =====================================================================
(() => {
  const store = window.hugvoStore;
  const client = store?.client;
  const dialog = document.getElementById('libraryDialog');
  if (!client || !dialog) {
    return;
  }

  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  const lang = () => (typeof currentLang === 'string' ? currentLang : 'pt');

  const packsEl = dialog.querySelector('[data-library-packs]');
  const ordersEl = dialog.querySelector('[data-library-orders]');
  const emptyEl = dialog.querySelector('[data-library-empty]');
  const errorEl = dialog.querySelector('[data-library-error]');
  const loadingEl = dialog.querySelector('[data-library-loading]');
  const ordersBlock = dialog.querySelector('[data-library-orders-block]');

  let user = null;
  let state = { packs: [], orders: [] };

  // ---------- small helpers ----------
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const fmtDate = (iso) => new Intl.DateTimeFormat(lang() === 'en' ? 'en-US' : 'pt-BR', { dateStyle: 'medium' }).format(new Date(iso));
  const fmtMoney = (cents, currency) => new Intl.NumberFormat(lang() === 'en' ? 'en-US' : 'pt-BR', { style: 'currency', currency }).format(cents / 100);
  const fileLabel = (name) => name.replace(/\.[a-z0-9]+$/i, '');
  const safeName = (text) => (text || 'pack').normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'pack';

  function coverUrl(product) {
    return product?.cover_path
      ? client.storage.from('product-media').getPublicUrl(product.cover_path).data.publicUrl
      : 'images/packs-img.gif';
  }

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---------- minimal ZIP (method "store": PNGs are already compressed) ----------
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function makeZip(files) {
    const encoder = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const local = [];
    const central = [];
    let offset = 0;

    for (const file of files) {
      const name = encoder.encode(file.name);
      const crc = crc32(file.data);
      const size = file.data.length;

      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(6, 0x0800, true); // UTF-8 names
      lh.setUint16(10, dosTime, true);
      lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, size, true);
      lh.setUint32(22, size, true);
      lh.setUint16(26, name.length, true);
      local.push(new Uint8Array(lh.buffer), name, file.data);

      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(12, dosTime, true);
      ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, size, true);
      ch.setUint32(24, size, true);
      ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);

      offset += 30 + name.length + size;
    }

    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...local, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
  }
  store.makeZip = makeZip; // exposed for automated tests

  // ---------- data ----------
  // Files go through the pack-files Edge Function: it checks the purchase,
  // records each access (proof of delivery) and returns short-lived links.
  async function packFiles(productId, action, names) {
    const { data, error } = await client.functions.invoke('pack-files', {
      body: { productId, action, files: names }
    });
    if (error) throw error;
    return data?.files || [];
  }

  async function listFiles(productId) {
    const files = await packFiles(productId, 'list');
    return files.map((f) => ({ name: f.name, productId, size: f.size || 0 }));
  }

  async function load() {
    const { data: orders, error } = await client
      .from('orders')
      .select('id, status, currency, total_cents, created_at, paid_at, order_items(product_id, product_name, unit_price_cents)')
      .in('status', ['paid', 'pending', 'refunded'])
      .order('created_at', { ascending: false });
    if (error) throw error;

    // owned packs: items of paid orders (first purchase date wins)
    const owned = new Map();
    for (const order of orders.filter((o) => o.status === 'paid').reverse()) {
      for (const item of order.order_items) {
        if (!owned.has(item.product_id)) {
          owned.set(item.product_id, { productId: item.product_id, fallbackName: item.product_name, paidAt: order.paid_at });
        }
      }
    }

    const ids = [...owned.keys()];
    let products = [];
    if (ids.length) {
      const res = await client.from('products').select('id, slug, name_pt, name_en, cover_path').in('id', ids);
      if (res.error) throw res.error;
      products = res.data || [];
    }
    const byId = new Map(products.map((p) => [p.id, p]));

    state = {
      packs: ids.map((id) => ({ ...owned.get(id), product: byId.get(id) || null, files: null })).reverse(),
      orders
    };
  }

  // ---------- rendering ----------
  const packName = (pack) => (pack.product ? (lang() === 'en' ? pack.product.name_en : pack.product.name_pt) : pack.fallbackName);

  const STATUS = {
    paid: ['libraryStatusPaid', 'Pago'],
    pending: ['libraryStatusPending', 'Aguardando pagamento'],
    refunded: ['libraryStatusRefunded', 'Reembolsado']
  };

  function renderOrders() {
    ordersBlock.hidden = state.orders.length === 0;
    ordersEl.replaceChildren(...state.orders.map((order) => {
      const li = el('li', 'order-row');
      const main = el('div', 'order-main');
      main.append(
        el('p', 'order-items', order.order_items.map((i) => i.product_name).join(', ')),
        el('p', 'order-date', fmtDate(order.created_at))
      );
      const side = el('div', 'order-side');
      const badge = el('span', `order-status status-${order.status}`, tr(...STATUS[order.status]));
      side.append(el('p', 'order-total', fmtMoney(order.total_cents, order.currency)), badge);
      li.append(main, side);
      return li;
    }));
  }

  function renderPacks() {
    emptyEl.hidden = state.packs.length > 0;
    packsEl.hidden = state.packs.length === 0;
    packsEl.replaceChildren(...state.packs.map((pack, index) => {
      const li = el('li', 'lib-pack');
      li.style.setProperty('--n', String(Math.min(index, 6)));

      const head = el('div', 'lib-pack-head');
      const img = el('img', 'lib-cover');
      img.src = coverUrl(pack.product);
      img.alt = '';
      const info = el('div', 'lib-info');
      info.append(
        el('p', 'lib-name', packName(pack)),
        el('p', 'lib-date', `${tr('libraryBoughtOn', 'Comprado em')} ${fmtDate(pack.paidAt)}`)
      );
      const actions = el('div', 'lib-actions');
      const zipBtn = el('button', 'btn2 lib-download', tr('libraryDownloadAll', 'Baixar tudo'));
      zipBtn.type = 'button';
      const toggle = el('button', 'lib-toggle', tr('libraryShowFiles', 'Ver arquivos'));
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      actions.append(zipBtn, toggle);
      head.append(img, info, actions);

      const files = el('div', 'lib-files');
      files.hidden = true;
      const status = el('p', 'lib-status');
      status.setAttribute('role', 'status');

      li.append(head, status, files);

      zipBtn.addEventListener('click', () => downloadAll(pack, zipBtn, status));
      toggle.addEventListener('click', () => toggleFiles(pack, toggle, files, status));
      return li;
    }));
  }

  function render() {
    renderPacks();
    renderOrders();
  }

  // ---------- actions ----------
  async function ensureFiles(pack) {
    if (!pack.files) {
      pack.files = await listFiles(pack.productId);
    }
    return pack.files;
  }

  // action: 'view' (previews) or 'download'. Each buyer gets personalised copies;
  // big packs are prepared in parts, so we ask again until nothing is pending.
  // Returns Map(name -> short-lived link); with license: true it also has the license file.
  async function signedUrls(files, action, opts = {}) {
    const productId = files[0].productId;
    const urls = new Map();
    let remaining = files.map((f) => f.name);
    for (let round = 0; round < 80 && remaining.length; round++) {
      const { data, error } = await client.functions.invoke('pack-files', {
        body: { productId, action, files: remaining, license: Boolean(opts.license), packName: opts.packName }
      });
      if (error) throw error;
      for (const f of data?.files || []) urls.set(f.name, f.url);
      remaining = (data?.pending || []).filter((name) => !urls.has(name));
      opts.onProgress?.(files.length - remaining.length, files.length);
    }
    if (remaining.length) throw new Error('files still pending');
    for (const f of files) {
      if (!urls.get(f.name)) throw new Error(`no link for ${f.name}`);
    }
    return urls;
  }

  function setStatus(statusEl, kind, message) {
    statusEl.dataset.kind = kind;
    statusEl.textContent = message;
  }

  async function toggleFiles(pack, toggle, box, statusEl) {
    const open = box.hidden;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? tr('libraryHideFiles', 'Ocultar arquivos') : tr('libraryShowFiles', 'Ver arquivos');
    box.hidden = !open;
    if (!open || box.dataset.loaded) return;

    try {
      const files = await ensureFiles(pack);
      if (!files.length) {
        setStatus(statusEl, 'info', tr('libraryNoFiles', 'Os arquivos deste pack estão sendo preparados. Fale comigo no Discord se precisar.'));
        return;
      }
      const previews = await signedUrls(files, 'view', {
        onProgress: (done, total) => setStatus(statusEl, 'info', `${tr('libraryPreparing', 'Preparando')} ${done}/${total}`)
      });
      setStatus(statusEl, '', '');
      box.replaceChildren(...files.map((file) => {
        const btn = el('button', 'lib-file');
        btn.type = 'button';
        btn.setAttribute('aria-label', `${tr('libraryDownload', 'Baixar')} ${file.name}`);
        if (/\.png$/i.test(file.name)) {
          const thumb = el('img');
          thumb.src = previews.get(file.name);
          thumb.alt = '';
          thumb.loading = 'lazy';
          btn.append(thumb);
        }
        btn.append(el('span', 'lib-file-name', fileLabel(file.name)));
        btn.addEventListener('click', () => downloadOne(file, statusEl));
        return btn;
      }));
      box.dataset.loaded = '1';
    } catch (error) {
      console.error('Biblioteca: arquivos', error);
      setStatus(statusEl, 'error', tr('libraryFilesError', 'Não foi possível carregar os arquivos. Tente de novo.'));
    }
  }

  async function downloadOne(file, statusEl) {
    try {
      const url = (await signedUrls([file], 'download')).get(file.name);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.append(a);
      a.click();
      a.remove();
    } catch (error) {
      console.error('Biblioteca: download', error);
      setStatus(statusEl, 'error', tr('libraryFilesError', 'Não foi possível carregar os arquivos. Tente de novo.'));
    }
  }

  async function downloadAll(pack, btn, statusEl) {
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    try {
      const files = await ensureFiles(pack);
      if (!files.length) {
        setStatus(statusEl, 'info', tr('libraryNoFiles', 'Os arquivos deste pack estão sendo preparados. Fale comigo no Discord se precisar.'));
        return;
      }
      // a single ready-made .zip: download it as is
      if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
        await downloadOne(files[0], statusEl);
        return;
      }
      const urls = await signedUrls(files, 'download', {
        license: true,
        packName: packName(pack),
        onProgress: (done, total) => {
          btn.textContent = `${tr('libraryPreparing', 'Preparando')} ${done}/${total}`;
        }
      });
      // personalised files + the license note, in one zip
      const list = [...files.map((f) => f.name), ...[...urls.keys()].filter((n) => !files.some((f) => f.name === n))];
      const entries = [];
      const used = new Set();
      for (let i = 0; i < list.length; i++) {
        btn.textContent = `${tr('libraryDownloading', 'Baixando')} ${i + 1}/${list.length}`;
        const res = await fetch(urls.get(list[i]));
        if (!res.ok) throw new Error(`download ${res.status}`);
        let name = list[i];
        while (used.has(name)) name = `_${name}`;
        used.add(name);
        entries.push({ name, data: new Uint8Array(await res.arrayBuffer()) });
      }
      const zipName = `${safeName(pack.product?.slug || packName(pack))}.zip`;
      saveBlob(makeZip(entries), zipName);
      setStatus(statusEl, 'success', tr('libraryZipDone', 'Download iniciado.'));
    } catch (error) {
      console.error('Biblioteca: zip', error);
      setStatus(statusEl, 'error', tr('libraryFilesError', 'Não foi possível carregar os arquivos. Tente de novo.'));
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  // ---------- open / close ----------
  async function open() {
    if (!user) {
      store.openAuth?.('login', tr('libraryLoginFirst', 'Entre na sua conta para ver suas compras.'), open);
      return;
    }
    errorEl.hidden = true;
    loadingEl.hidden = false;
    packsEl.hidden = true;
    emptyEl.hidden = true;
    ordersBlock.hidden = true;
    if (!dialog.open) dialog.showModal();
    try {
      await load();
      render();
    } catch (error) {
      console.error('Biblioteca', error);
      errorEl.hidden = false;
    } finally {
      loadingEl.hidden = true;
    }
  }

  dialog.querySelectorAll('[data-library-close]').forEach((btn) => btn.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.querySelector('[data-library-retry]')?.addEventListener('click', open);
  dialog.querySelector('[data-library-browse]')?.addEventListener('click', () => {
    dialog.close();
    store.openShop?.();
  });

  window.addEventListener('library:open', open);
  document.getElementById('libraryBtn')?.addEventListener('click', () => {
    document.getElementById('accountMenu').hidden = true;
    document.getElementById('accountBtn')?.setAttribute('aria-expanded', 'false');
    open();
  });

  client.auth.onAuthStateChange((_event, session) => {
    user = session?.user ?? null;
    if (!user && dialog.open) dialog.close();
  });

  window.refreshLibraryI18n = () => {
    if (dialog.open && (state.packs.length || state.orders.length)) render();
  };
})();
