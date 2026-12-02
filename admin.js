// =====================================================================
// Loja — painel do dono (etapa 7).
// Visível só para admins (linha própria em "admins"). Toda escrita é
// validada no banco pelas regras de segurança (RLS); aqui só há UX.
// =====================================================================
(() => {
  const store = window.hugvoStore;
  const client = store?.client;
  const dialog = document.getElementById('adminDialog');
  const menuBtn = document.getElementById('adminBtn');
  if (!client || !dialog || !menuBtn) {
    return;
  }

  const MEDIA = 'product-media';
  const FILES = 'product-files';
  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  const lang = () => (typeof currentLang === 'string' ? currentLang : 'pt');
  const $ = (sel) => dialog.querySelector(sel);

  let isAdmin = false;
  let products = [];
  let editing = null; // product being edited (null = new)
  let editingFiles = [];
  let confirmTimer = null;

  // ---------- helpers ----------
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const money = (cents, currency) =>
    new Intl.NumberFormat(currency === 'USD' ? 'en-US' : 'pt-BR', { style: 'currency', currency }).format(cents / 100);
  const fmtDate = (iso) =>
    new Intl.DateTimeFormat(lang() === 'en' ? 'en-US' : 'pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));

  // "49,90" / "49.90" / "49" -> 4990 ; invalid -> null
  function parseCents(raw) {
    const text = String(raw || '').trim().replace(/\s/g, '').replace(/^R\$|^US\$|^\$/i, '');
    if (!/^\d{1,6}([.,]\d{1,2})?$/.test(text)) return null;
    const [int, dec = ''] = text.replace(',', '.').split('.');
    return Number(int) * 100 + Number(dec.padEnd(2, '0'));
  }
  const centsToInput = (cents) => (cents / 100).toFixed(2).replace('.', lang() === 'en' ? '.' : ',');

  function youtubeId(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
    const match = text.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
    return match ? match[1] : null;
  }

  const slugify = (text) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'pack';
  const safeFileName = (name) => name.normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\w.-]+/g, '_').replace(/^_+/, '').slice(-120) || 'arquivo.png';

  function coverUrl(p) {
    return p?.cover_path ? client.storage.from(MEDIA).getPublicUrl(p.cover_path).data.publicUrl : 'images/packs-img.gif';
  }

  function feedback(target, kind, message) {
    target.dataset.kind = kind;
    target.textContent = message;
  }

  function showTab(name) {
    dialog.querySelectorAll('[data-admin-tab]').forEach((tab) => {
      const active = tab.dataset.adminTab === name;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    dialog.querySelectorAll('[data-admin-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.adminPanel !== name;
    });
    if (name === 'sales') loadSales();
    if (name === 'packs') loadProducts();
  }

  // ---------- packs list ----------
  async function fileCount(productId) {
    const { data } = await client.storage.from(FILES).list(productId, { limit: 500 });
    return (data || []).filter((f) => f.id && !f.name.startsWith('.')).length;
  }

  async function loadProducts() {
    const list = $('[data-admin-products]');
    const status = $('[data-admin-products-status]');
    status.textContent = '';
    const { data, error } = await client.from('products')
      .select('id, slug, name_pt, name_en, description_pt, description_en, price_brl_cents, price_usd_cents, compare_at_brl_cents, compare_at_usd_cents, category, is_featured, cover_path, cover_fit, cover_zoom, cover_pos_x, cover_pos_y, preview_video_id, is_active, sort_order, created_at')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });
    if (error) {
      feedback(status, 'error', tr('adminLoadError', 'Não foi possível carregar. Tente de novo.'));
      return;
    }
    products = data || [];
    $('[data-admin-empty]').hidden = products.length > 0;
    list.replaceChildren(...products.map((p) => {
      const li = el('li', 'admin-row');
      const img = el('img', 'admin-thumb');
      img.src = coverUrl(p);
      img.alt = '';
      const info = el('div', 'admin-info');
      info.append(
        el('p', 'admin-name', p.name_pt),
        el('p', 'admin-meta', `${money(p.price_brl_cents, 'BRL')} · ${money(p.price_usd_cents, 'USD')}`
          + (p.compare_at_brl_cents ? ` · promoção (de ${money(p.compare_at_brl_cents, 'BRL')})` : '')
          + (p.is_featured ? ' · destaque' : ''))
      );
      const pill = el('span', `admin-pill ${p.is_active ? 'is-on' : ''}`, p.is_active ? tr('adminActive', 'Ativo') : tr('adminDraft', 'Rascunho'));
      const edit = el('button', 'admin-link', tr('adminEdit', 'Editar'));
      edit.type = 'button';
      edit.addEventListener('click', () => openEditor(p));
      li.append(img, info, pill, edit);
      return li;
    }));
  }

  // ---------- editor ----------
  const form = () => $('#adminForm');

  async function openEditor(product) {
    editing = product || null;
    const f = form();
    f.reset();
    f.dataset.confirmNoFiles = '';
    feedback($('[data-admin-form-status]'), '', '');
    $('[data-admin-view="list"]').hidden = true;
    $('[data-admin-view="editor"]').hidden = false;
    $('[data-admin-editor-title]').textContent = editing ? editing.name_pt : tr('adminNewPack', 'Novo pack');
    const delBtn = $('[data-admin-delete]');
    delBtn.hidden = !editing;
    delBtn.dataset.confirm = '';
    delBtn.disabled = false;
    delBtn.textContent = tr('adminDelete', 'Apagar pack');
    clearTimeout(confirmTimer);
    $('[data-admin-uploads]').hidden = !editing;
    $('[data-admin-save-first]').hidden = Boolean(editing);

    if (editing) {
      f.name_pt.value = editing.name_pt;
      f.name_en.value = editing.name_en;
      f.description_pt.value = editing.description_pt || '';
      f.description_en.value = editing.description_en || '';
      f.price_brl.value = centsToInput(editing.price_brl_cents);
      f.price_usd.value = (editing.price_usd_cents / 100).toFixed(2);
      f.preview.value = editing.preview_video_id ? `https://youtu.be/${editing.preview_video_id}` : '';
      f.sort_order.value = editing.sort_order;
      f.is_active.checked = editing.is_active;
      f.is_featured.checked = editing.is_featured;
      f.category.value = editing.category || 'other';
      f.compare_brl.value = editing.compare_at_brl_cents ? centsToInput(editing.compare_at_brl_cents) : '';
      f.compare_usd.value = editing.compare_at_usd_cents ? (editing.compare_at_usd_cents / 100).toFixed(2) : '';
      $('[data-admin-cover-preview]').src = coverUrl(editing);
      setFraming(editing);
      await refreshFiles();
    } else {
      f.sort_order.value = '0';
      f.category.value = 'other';
      $('[data-admin-cover-preview]').src = 'images/packs-img.gif';
      editingFiles = [];
    }
    f.name_pt.focus();
  }

  function closeEditor() {
    $('[data-admin-view="editor"]').hidden = true;
    $('[data-admin-view="list"]').hidden = false;
    editing = null;
    loadProducts();
  }

  async function refreshFiles() {
    const box = $('[data-admin-files]');
    const current = editing;
    if (!current) return;
    const { data, error } = await client.storage.from(FILES).list(current.id, { limit: 500, sortBy: { column: 'name', order: 'asc' } });
    if (error) {
      box.replaceChildren(el('li', 'admin-file-empty', tr('adminLoadError', 'Não foi possível carregar. Tente de novo.')));
      return;
    }
    editingFiles = (data || []).filter((f) => f.id && !f.name.startsWith('.'));
    $('[data-admin-file-count]').textContent = String(editingFiles.length);
    if (!editingFiles.length) {
      box.replaceChildren(el('li', 'admin-file-empty', tr('adminNoFiles', 'Nenhum arquivo ainda. Envie os PNGs (ou um .zip) que o comprador vai baixar.')));
      return;
    }
    box.replaceChildren(...editingFiles.map((file) => {
      const li = el('li', 'admin-file');
      li.append(el('span', 'admin-file-name', file.name));
      const size = file.metadata?.size ? `${Math.max(1, Math.round(file.metadata.size / 1024))} KB` : '';
      li.append(el('span', 'admin-file-size', size));
      const remove = el('button', 'cart-remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `${tr('cartRemove', 'Remover')}: ${file.name}`);
      remove.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shape-rendering="crispEdges"><path fill="currentColor" d="M6 1h4v1h4v2H2V2h4zM3 5h10v9H3zm2 2v5h2V7zm4 0v5h2V7z"/></svg>';
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        const { error: delError } = await client.storage.from(FILES).remove([`${current.id}/${file.name}`]);
        if (delError) feedback($('[data-admin-form-status]'), 'error', delError.message);
        await refreshFiles();
      });
      li.append(remove);
      return li;
    }));
  }

  async function uniqueSlug(base, ignoreId) {
    let slug = base;
    for (let i = 2; i < 50; i++) {
      const { data } = await client.from('products').select('id').eq('slug', slug).maybeSingle();
      if (!data || data.id === ignoreId) return slug;
      slug = `${base}-${i}`;
    }
    return `${base}-${Date.now()}`;
  }

  async function save(event) {
    event.preventDefault();
    const f = form();
    const status = $('[data-admin-form-status]');
    const priceBrl = parseCents(f.price_brl.value);
    const priceUsd = parseCents(f.price_usd.value);
    const preview = youtubeId(f.preview.value);
    const sortOrder = Number.parseInt(f.sort_order.value || '0', 10);

    if (!f.name_pt.value.trim() || !f.name_en.value.trim()) {
      return feedback(status, 'error', tr('adminErrName', 'Preencha o nome em português e em inglês.'));
    }
    if (priceBrl === null || priceBrl < 100 || priceUsd === null || priceUsd < 100) {
      return feedback(status, 'error', tr('adminErrPrice', 'Preços inválidos. Use valores como 49,90 (mínimo 1,00).'));
    }
    const optionalCents = (raw) => (String(raw || '').trim() ? parseCents(raw) : undefined);
    const compareBrl = optionalCents(f.compare_brl.value);
    const compareUsd = optionalCents(f.compare_usd.value);
    if (compareBrl === null || compareUsd === null
      || (compareBrl !== undefined && compareBrl <= priceBrl)
      || (compareUsd !== undefined && compareUsd <= priceUsd)) {
      return feedback(status, 'error', 'O preço original da promoção precisa ser maior que o preço atual (ou deixe em branco).');
    }
    if (preview === null) {
      return feedback(status, 'error', tr('adminErrVideo', 'Link do YouTube inválido.'));
    }
    // activating without files is allowed (test packs), but only after a second click
    if (f.is_active.checked && editingFiles.length === 0 && f.dataset.confirmNoFiles !== '1') {
      f.dataset.confirmNoFiles = '1';
      return feedback(status, 'warn', 'Este pack não tem arquivos: quem comprar não terá o que baixar. '
        + 'Para ativar mesmo assim (por exemplo, um pack de teste), clique em Salvar de novo.');
    }
    f.dataset.confirmNoFiles = '';

    const row = {
      name_pt: f.name_pt.value.trim().slice(0, 120),
      name_en: f.name_en.value.trim().slice(0, 120),
      description_pt: f.description_pt.value.trim().slice(0, 4000),
      description_en: f.description_en.value.trim().slice(0, 4000),
      price_brl_cents: priceBrl,
      price_usd_cents: priceUsd,
      preview_video_id: preview || null,
      sort_order: Number.isFinite(sortOrder) ? sortOrder : 0,
      is_active: f.is_active.checked,
      is_featured: f.is_featured.checked,
      category: f.category.value,
      compare_at_brl_cents: compareBrl ?? null,
      compare_at_usd_cents: compareUsd ?? null
    };

    const saveBtn = f.querySelector('[type="submit"]');
    saveBtn.disabled = true;
    feedback(status, 'info', tr('adminSaving', 'Salvando…'));
    let result;
    if (editing) {
      result = await client.from('products').update(row).eq('id', editing.id).select().single();
    } else {
      row.slug = await uniqueSlug(slugify(row.name_pt));
      row.is_active = false; // new packs start as draft until files are uploaded
      result = await client.from('products').insert(row).select().single();
    }
    saveBtn.disabled = false;

    if (result.error) {
      return feedback(status, 'error', `${tr('adminSaveError', 'Não foi possível salvar.')} ${result.error.message}`);
    }
    const wasNew = !editing;
    editing = result.data;
    $('[data-admin-editor-title]').textContent = editing.name_pt;
    $('[data-admin-delete]').hidden = false;
    $('[data-admin-uploads]').hidden = false;
    $('[data-admin-save-first]').hidden = true;
    feedback(status, 'success', wasNew
      ? tr('adminCreated', 'Pack criado como rascunho. Agora envie a capa e os arquivos.')
      : tr('adminSaved', 'Alterações salvas.'));
    if (wasNew) await refreshFiles();
    window.hugvoStore.refreshShop?.();
  }

  // ---------- cover framing: how the cover sits inside the shop card ----------
  const framing = $('[data-admin-framing]');
  const frame = $('[data-admin-cover-frame]');
  const preview = $('[data-admin-cover-preview]');
  const framingStatus = $('[data-framing-status]');
  const framingHint = framingStatus?.textContent || '';
  const fr = { fit: 'contain', zoom: 100, x: 50, y: 50 };

  function paintFraming() {
    const product = { cover_fit: fr.fit, cover_zoom: fr.zoom / 100, cover_pos_x: fr.x, cover_pos_y: fr.y };
    window.hugvoStore.frameCover?.(preview, product);
    framing.querySelector(`[name="cover_fit"][value="${fr.fit}"]`).checked = true;
    framing.elements.cover_zoom.value = String(fr.zoom);
    framing.elements.cover_pos_x.value = String(fr.x);
    framing.elements.cover_pos_y.value = String(fr.y);
    framing.querySelector('[data-out="zoom"]').textContent = `${fr.zoom}%`;
    framing.querySelector('[data-out="x"]').textContent = `${fr.x}%`;
    framing.querySelector('[data-out="y"]').textContent = `${fr.y}%`;
  }

  function setFraming(product) {
    fr.fit = product?.cover_fit === 'cover' ? 'cover' : 'contain';
    fr.zoom = Math.round((Number(product?.cover_zoom) || 1) * 100);
    fr.x = Number.isFinite(Number(product?.cover_pos_x)) ? Number(product.cover_pos_x) : 50;
    fr.y = Number.isFinite(Number(product?.cover_pos_y)) ? Number(product.cover_pos_y) : 50;
    framing.hidden = !product?.cover_path;
    framingStatus.textContent = framingHint;
    framingStatus.removeAttribute('data-kind');
    paintFraming();
  }

  const clampInt = (v, min, max) => Math.round(Math.min(max, Math.max(min, v)));

  framing?.addEventListener('input', (event) => {
    const { name, value } = event.target;
    if (name === 'cover_fit') fr.fit = value === 'cover' ? 'cover' : 'contain';
    if (name === 'cover_zoom') fr.zoom = clampInt(Number(value), 100, 300);
    if (name === 'cover_pos_x') fr.x = clampInt(Number(value), 0, 100);
    if (name === 'cover_pos_y') fr.y = clampInt(Number(value), 0, 100);
    paintFraming();
  });

  // drag the image to move it; mouse wheel to zoom
  let drag = null;
  frame?.addEventListener('pointerdown', (event) => {
    if (framing.hidden) return;
    drag = { x: event.clientX, y: event.clientY, fx: fr.x, fy: fr.y, w: frame.clientWidth, h: frame.clientHeight };
    frame.setPointerCapture(event.pointerId);
    frame.classList.add('is-dragging');
  });
  frame?.addEventListener('pointermove', (event) => {
    if (!drag) return;
    fr.x = clampInt(drag.fx - ((event.clientX - drag.x) / drag.w) * 100, 0, 100);
    fr.y = clampInt(drag.fy - ((event.clientY - drag.y) / drag.h) * 100, 0, 100);
    paintFraming();
  });
  const endDrag = () => {
    drag = null;
    frame.classList.remove('is-dragging');
  };
  frame?.addEventListener('pointerup', endDrag);
  frame?.addEventListener('pointercancel', endDrag);
  frame?.addEventListener('wheel', (event) => {
    if (framing.hidden) return;
    event.preventDefault();
    fr.zoom = clampInt(fr.zoom + (event.deltaY < 0 ? 10 : -10), 100, 300);
    paintFraming();
  }, { passive: false });

  $('[data-framing-reset]')?.addEventListener('click', () => {
    setFraming({ cover_path: editing?.cover_path, cover_fit: 'contain', cover_zoom: 1, cover_pos_x: 50, cover_pos_y: 50 });
  });

  $('[data-framing-save]')?.addEventListener('click', async (event) => {
    const current = editing;
    if (!current) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    const row = { cover_fit: fr.fit, cover_zoom: fr.zoom / 100, cover_pos_x: fr.x, cover_pos_y: fr.y };
    const { data, error } = await client.from('products').update(row).eq('id', current.id).select().single();
    btn.disabled = false;
    if (error) return feedback(framingStatus, 'error', error.message);
    if (editing?.id === current.id) editing = data;
    feedback(framingStatus, 'success', 'Enquadramento salvo. A loja já mostra assim.');
    window.hugvoStore.refreshShop?.();
  });

  // ---------- cover watermark (public image only; delivered files are untouched) ----------
  const COVER_MIN_WIDTH = 480;
  const COVER_MAX_WIDTH = 1920;
  const COVER_MAX_BYTES = 5 * 1024 * 1024;

  async function watermarkCover(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('image_load'));
        i.src = url;
      });
      // small pixel art grows in whole steps (crisp pixels); huge images shrink
      let scale = 1;
      if (img.naturalWidth < COVER_MIN_WIDTH) scale = Math.ceil(COVER_MIN_WIDTH / img.naturalWidth);
      else if (img.naturalWidth > COVER_MAX_WIDTH) scale = COVER_MAX_WIDTH / img.naturalWidth;
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = scale < 1;
      ctx.drawImage(img, 0, 0, w, h);

      try {
        await document.fonts?.load('600 20px "Pixelify Sans"');
      } catch { /* system font is fine */ }

      // faint diagonal pattern across the whole image (hard to crop out)
      const size = Math.max(12, Math.round(Math.min(w, h) / 16));
      ctx.save();
      ctx.font = `600 ${size}px "Pixelify Sans", "Space Grotesk", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.translate(w / 2, h / 2);
      ctx.rotate(-Math.PI / 7);
      const label = 'hugvopixel.art';
      const stepX = ctx.measureText(label).width + size * 3;
      const stepY = size * 4;
      const reach = Math.hypot(w, h);
      for (let y = -reach, row = 0; y <= reach; y += stepY, row++) {
        for (let x = -reach + (row % 2) * (stepX / 2); x <= reach; x += stepX) {
          ctx.lineWidth = Math.max(1, size / 10);
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)';
          ctx.strokeText(label, x, y);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
          ctx.fillText(label, x, y);
        }
      }
      ctx.restore();

      // clear signature in the corner
      const badge = Math.max(12, Math.round(Math.min(w, h) / 20));
      ctx.font = `600 ${badge}px "Pixelify Sans", "Space Grotesk", sans-serif`;
      const text = '© Hugvo · hugvopixel.art';
      const tw = ctx.measureText(text).width;
      const pad = Math.round(badge * 0.5);
      const bx = w - tw - pad * 3;
      const by = h - badge - pad * 3;
      ctx.fillStyle = 'rgba(4, 7, 14, 0.62)';
      ctx.fillRect(bx, by, tw + pad * 2, badge + pad * 1.4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + pad, by + (badge + pad * 1.4) / 2);

      const toBlob = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      let blob = await toBlob('image/png');
      if (!blob || blob.size > COVER_MAX_BYTES) blob = await toBlob('image/webp', 0.92);
      if (!blob || blob.size > COVER_MAX_BYTES) throw new Error('too_big');
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // ---------- "Verificar arquivo": which purchase did this PNG come from? ----------
  async function verifyFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    const box = $('[data-admin-verify-result]');
    if (!file) return;
    box.hidden = false;
    box.dataset.kind = 'info';
    box.replaceChildren(el('p', '', 'Lendo o arquivo…'));
    try {
      const { inspectPng } = await import('./pngmark.js?v=20261202-mark');
      const info = await inspectPng(new Uint8Array(await file.arrayBuffer()));
      const orderId = info.orderId || info.text['Hugvo-Order'] || null;
      const rows = [];
      if (orderId) {
        const { data } = await client.rpc('admin_orders', { p_limit: 1000 });
        const order = (data || []).find((o) => o.id === orderId);
        box.dataset.kind = order?.status === 'paid' ? 'success' : 'error';
        rows.push(el('p', 'admin-verify-title', `Este arquivo saiu do pedido ${orderId.slice(0, 8)}`));
        if (order) {
          const labels = { paid: 'Pago', pending: 'Aguardando pagamento', refunded: 'REEMBOLSADO: uso não autorizado' };
          rows.push(
            el('p', '', `Comprador: ${order.buyer_email || 'conta apagada'}`),
            el('p', '', `Pack: ${order.items || '—'} · ${fmtDate(order.created_at)}`),
            el('p', 'admin-verify-status', `Situação: ${labels[order.status] || order.status}`)
          );
          if (order.first_access_at) {
            rows.push(el('p', '', `Primeiro acesso aos arquivos: ${fmtDateTime(order.first_access_at)} · ${order.downloads} download(s)`));
          }
        } else {
          rows.push(el('p', '', 'Pedido não encontrado na lista de vendas.'));
        }
        rows.push(el('p', 'admin-verify-how', info.orderId
          ? 'Identificado pelo código invisível nos pixels (resiste a recorte e a reenvio sem os metadados).'
          : 'Identificado pelos metadados do arquivo.'));
      } else {
        box.dataset.kind = 'warn';
        rows.push(
          el('p', 'admin-verify-title', 'Nenhuma marca de compra encontrada'),
          el('p', '', 'Pode ser um arquivo anterior a este sistema, convertido para o formato do jogo (.spr), redesenhado ou um PNG que não é seu. A arte idêntica à sua, junto com seus originais e os registros de venda, continua sendo prova.')
        );
      }
      if (info.text.License) rows.push(el('p', 'admin-verify-meta', info.text.License));
      box.replaceChildren(...rows);
    } catch (error) {
      console.error('Verificar arquivo', error);
      box.dataset.kind = 'error';
      box.replaceChildren(el('p', '', 'Não foi possível ler este arquivo. Confira se é um PNG.'));
    }
  }

  async function uploadCover(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    const status = $('[data-admin-form-status]');
    const current = editing;
    if (!file || !current) return;
    if (!/^image\/(png|webp|gif|jpeg)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
      return feedback(status, 'error', tr('adminErrCover', 'A capa precisa ser PNG, WEBP, GIF ou JPG de até 5 MB.'));
    }
    feedback(status, 'info', tr('adminUploading', 'Enviando…'));
    let upload = file;
    if ($('[data-admin-cover-watermark]')?.checked && file.type !== 'image/gif') {
      try {
        upload = await watermarkCover(file);
      } catch (error) {
        console.error('marca d\'água', error);
        return feedback(status, 'error', 'Não foi possível aplicar a marca d\'água nesta imagem. Tente outro arquivo.');
      }
    }
    const ext = upload.type.split('/')[1].replace('jpeg', 'jpg');
    const path = `${current.id}/cover-${Date.now()}.${ext}`;
    const up = await client.storage.from(MEDIA).upload(path, upload, { contentType: upload.type, cacheControl: '31536000' });
    if (up.error) return feedback(status, 'error', up.error.message);
    const old = current.cover_path;
    const { data, error } = await client.from('products').update({ cover_path: path }).eq('id', current.id).select().single();
    if (error) return feedback(status, 'error', error.message);
    if (editing?.id === current.id) editing = data;
    if (old) client.storage.from(MEDIA).remove([old]);
    if (editing?.id === current.id) {
      $('[data-admin-cover-preview]').src = coverUrl(data);
      setFraming(data);
    }
    feedback(status, 'success', tr('adminCoverDone', 'Capa atualizada.'));
    window.hugvoStore.refreshShop?.();
  }

  async function uploadFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    const status = $('[data-admin-form-status]');
    const current = editing;
    if (!files.length || !current) return;
    const bad = files.find((f) => !(f.type === 'image/png' || f.type === 'application/zip' || /\.zip$/i.test(f.name)) || f.size > 50 * 1024 * 1024);
    if (bad) {
      return feedback(status, 'error', `${tr('adminErrFile', 'Só PNG ou .zip de até 50 MB:')} ${bad.name}`);
    }
    for (let i = 0; i < files.length; i++) {
      feedback(status, 'info', `${tr('adminUploading', 'Enviando…')} ${i + 1}/${files.length}`);
      const file = files[i];
      const contentType = /\.zip$/i.test(file.name) ? 'application/zip' : 'image/png';
      const { error } = await client.storage.from(FILES)
        .upload(`${current.id}/${safeFileName(file.name)}`, file, { contentType, upsert: true });
      if (error) {
        await refreshFiles();
        return feedback(status, 'error', `${file.name}: ${error.message}`);
      }
    }
    await refreshFiles();
    feedback(status, 'success', `${files.length} ${tr('adminFilesDone', 'arquivo(s) enviado(s).')}`);
  }

  // delete with an inline confirmation (no browser pop-ups)
  async function removePack() {
    const btn = $('[data-admin-delete]');
    const status = $('[data-admin-form-status]');
    const current = editing;
    if (!current || btn.disabled) return;
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1';
      btn.textContent = tr('adminDeleteConfirm', 'Clique de novo para apagar');
      clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => {
        btn.dataset.confirm = '';
        btn.textContent = tr('adminDelete', 'Apagar pack');
      }, 4000);
      return;
    }
    clearTimeout(confirmTimer);
    btn.disabled = true;
    btn.dataset.confirm = '';
    btn.textContent = tr('adminDelete', 'Apagar pack');
    const files = editingFiles.map((f) => `${current.id}/${f.name}`);
    const { error } = await client.from('products').delete().eq('id', current.id);
    btn.disabled = false;
    if (error) {
      return feedback(status, 'error', error.code === '23503'
        ? tr('adminErrHasSales', 'Este pack já foi vendido e não pode ser apagado. Desative-o para tirar da loja.')
        : error.message);
    }
    if (files.length) await client.storage.from(FILES).remove(files);
    if (current.cover_path) await client.storage.from(MEDIA).remove([current.cover_path]);
    window.hugvoStore.refreshShop?.();
    closeEditor();
  }

  // ---------- sales ----------
  async function loadSales() {
    const list = $('[data-admin-sales]');
    const status = $('[data-admin-sales-status]');
    status.textContent = '';
    const { data, error } = await client.rpc('admin_orders', { p_limit: 300 });
    if (error) {
      feedback(status, 'error', tr('adminLoadError', 'Não foi possível carregar. Tente de novo.'));
      return;
    }
    const paid = (data || []).filter((o) => o.status === 'paid');
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const sum = (rows) => rows.reduce((s, o) => s + (o.currency === 'BRL' ? o.total_cents : 0), 0);
    $('[data-admin-stat="count"]').textContent = String(paid.length);
    $('[data-admin-stat="total"]').textContent = money(sum(paid), 'BRL');
    $('[data-admin-stat="month"]').textContent = money(sum(paid.filter((o) => new Date(o.paid_at) >= monthStart)), 'BRL');
    $('[data-admin-sales-empty]').hidden = (data || []).length > 0;

    const labels = { paid: tr('libraryStatusPaid', 'Pago'), pending: tr('libraryStatusPending', 'Aguardando pagamento'), refunded: tr('libraryStatusRefunded', 'Reembolsado') };
    list.replaceChildren(...(data || []).map((o) => {
      const li = el('li', 'order-row');
      const main = el('div', 'order-main');
      main.append(el('p', 'order-items', o.items || '—'), el('p', 'order-date', `${fmtDate(o.created_at)} · ${o.buyer_email || tr('adminDeletedUser', 'conta apagada')}`));
      if (o.status !== 'pending') {
        // proof for disputes: terms accepted + when the files were accessed
        const proof = el('p', 'order-proof');
        const terms = o.terms_accepted_at ? `Termos aceitos (${o.terms_version})` : 'Sem registro de termos';
        const access = o.first_access_at
          ? `Arquivos acessados em ${fmtDateTime(o.first_access_at)} · ${o.downloads} download${o.downloads === 1 ? '' : 's'}`
          : 'Arquivos ainda não acessados';
        proof.textContent = `${terms} · ${access}`;
        proof.classList.toggle('is-accessed', Boolean(o.first_access_at));
        main.append(proof);
        if (o.first_access_at) {
          const btn = el('button', 'order-proof-btn', 'Ver histórico de acesso');
          btn.type = 'button';
          const log = el('ul', 'order-access-log');
          log.hidden = true;
          btn.addEventListener('click', () => toggleAccessLog(o.id, btn, log));
          main.append(btn, log);
        }
      }
      const side = el('div', 'order-side');
      side.append(el('p', 'order-total', money(o.total_cents, o.currency)), el('span', `order-status status-${o.status}`, labels[o.status] || o.status));
      li.append(main, side);
      return li;
    }));
  }

  function fmtDateTime(iso) {
    return new Date(iso).toLocaleString(lang() === 'en' ? 'en-US' : 'pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
  }

  async function toggleAccessLog(orderId, btn, log) {
    log.hidden = !log.hidden;
    btn.textContent = log.hidden ? 'Ver histórico de acesso' : 'Ocultar histórico';
    if (log.hidden || log.dataset.loaded) return;
    const { data, error } = await client.rpc('admin_order_access', { p_order_id: orderId });
    if (error) {
      log.replaceChildren(el('li', '', 'Não foi possível carregar.'));
      return;
    }
    log.dataset.loaded = '1';
    log.replaceChildren(...(data || []).map((row) => {
      const what = row.purpose === 'download' ? 'Download' : 'Visualizou';
      const files = row.files.length > 3 ? `${row.files.slice(0, 3).join(', ')} +${row.files.length - 3}` : row.files.join(', ');
      const li = el('li', '', `${fmtDateTime(row.created_at)} · ${what}: ${files}`);
      li.append(el('span', 'order-access-meta', `IP ${row.ip || '—'} · ${row.user_agent || ''}`));
      return li;
    }));
  }

  // ---------- wiring ----------
  dialog.querySelectorAll('[data-admin-tab]').forEach((tab) => tab.addEventListener('click', () => showTab(tab.dataset.adminTab)));
  dialog.querySelectorAll('[data-admin-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
  $('[data-admin-new]').addEventListener('click', () => openEditor(null));
  $('[data-admin-back]').addEventListener('click', closeEditor);
  $('[data-admin-delete]').addEventListener('click', removePack);
  form().addEventListener('submit', save);
  $('#adminCoverInput').addEventListener('change', uploadCover);
  $('#adminFilesInput').addEventListener('change', uploadFiles);
  $('[data-admin-verify-input]')?.addEventListener('change', verifyFile);

  menuBtn.addEventListener('click', () => {
    document.getElementById('accountMenu').hidden = true;
    document.getElementById('accountBtn')?.setAttribute('aria-expanded', 'false');
    if (!isAdmin) return;
    $('[data-admin-view="editor"]').hidden = true;
    $('[data-admin-view="list"]').hidden = false;
    if (!dialog.open) dialog.showModal();
    showTab('packs');
  });

  async function checkAdmin(user) {
    isAdmin = false;
    if (user) {
      const { data } = await client.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
      isAdmin = Boolean(data);
    }
    menuBtn.hidden = !isAdmin;
    if (!isAdmin && dialog.open) dialog.close();
  }

  client.auth.onAuthStateChange((_event, session) => {
    setTimeout(() => checkAdmin(session?.user ?? null), 0);
  });
})();
