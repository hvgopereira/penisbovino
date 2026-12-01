// =====================================================================
// Loja — pagamento (etapa 5).
// * "Finalizar compra" chama a Edge Function create-checkout, que cria o pedido
//   e devolve o link do Mercado Pago.
// * Na volta (?pedido=...&retorno=...), mostra o status real do pedido,
//   consultando o banco até o Mercado Pago confirmar (o webhook marca "pago").
// =====================================================================
(() => {
  const store = window.hugvoStore;
  const client = store?.client;
  const dialog = document.getElementById('orderDialog');
  if (!client || !dialog) {
    return;
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const POLL_MS = 2500;
  const POLL_LIMIT_MS = 120000;
  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  const checkoutBtn = document.querySelector('[data-cart-checkout]');
  let checkingOut = false;
  let pollTimer = null;

  // Only ever redirect to Mercado Pago
  function isMercadoPagoUrl(raw) {
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' && /(^|\.)mercadopago\.com(\.br)?$/.test(url.hostname);
    } catch {
      return false;
    }
  }

  function toast(message) {
    const box = document.getElementById('storeToast');
    if (!box) {
      return;
    }
    box.querySelector('[data-toast-text]').textContent = message;
    box.querySelector('[data-toast-action]').hidden = true;
    box.hidden = false;
    setTimeout(() => {
      box.hidden = true;
    }, 5000);
  }

  function setCheckoutBusy(busy) {
    checkingOut = busy;
    if (!checkoutBtn) {
      return;
    }
    checkoutBtn.disabled = busy;
    checkoutBtn.classList.toggle('is-loading', busy);
    checkoutBtn.textContent = busy ? tr('checkoutRedirecting', 'Abrindo pagamento…') : tr('cartCheckout', 'Finalizar compra');
  }

  async function errorCodeOf(error) {
    try {
      const body = await error?.context?.json?.();
      return body?.error || '';
    } catch {
      return '';
    }
  }

  // ---------- start checkout ----------
  window.addEventListener('cart:checkout', async (event) => {
    event.preventDefault(); // tells cart.js that payment is handled here
    if (checkingOut) {
      return;
    }
    setCheckoutBusy(true);
    try {
      const { data, error } = await client.functions.invoke('create-checkout', {
        body: {
          returnUrl: `${window.location.origin}${window.location.pathname}`,
          termsVersion: window.HUGVO_STORE?.termsVersion
        }
      });
      if (error) {
        const code = await errorCodeOf(error);
        const messages = {
          cart_empty: tr('checkoutErrEmpty', 'Seu carrinho está vazio ou os packs não estão mais disponíveis.'),
          email_not_confirmed: tr('authErrNotConfirmed', 'Confirme seu email antes de entrar. Veja sua caixa de entrada.'),
          not_authenticated: tr('checkoutErrSession', 'Sua sessão expirou. Entre novamente.'),
          terms_not_accepted: tr('checkoutErrTerms', 'Os termos foram atualizados. Recarregue a página e aceite novamente.'),
          payment_provider_error: tr('checkoutErrProvider', 'O Mercado Pago não respondeu. Tente de novo em instantes.')
        };
        toast(messages[code] || tr('checkoutErrGeneric', 'Não foi possível iniciar o pagamento. Tente de novo.'));
        store.cart?.reload?.();
        setCheckoutBusy(false);
        return;
      }
      if (!data?.url || !isMercadoPagoUrl(data.url)) {
        toast(tr('checkoutErrGeneric', 'Não foi possível iniciar o pagamento. Tente de novo.'));
        setCheckoutBusy(false);
        return;
      }
      window.location.assign(data.url);
      // keep the button busy while the browser leaves the page
    } catch (error) {
      console.error('Checkout', error);
      toast(tr('checkoutErrGeneric', 'Não foi possível iniciar o pagamento. Tente de novo.'));
      setCheckoutBusy(false);
    }
  });

  // coming back with the browser "back" button: page may be restored from cache
  window.addEventListener('pageshow', () => setCheckoutBusy(false));

  // ---------- return from Mercado Pago ----------
  function showView(name) {
    dialog.querySelectorAll('[data-order-view]').forEach((view) => {
      view.hidden = view.dataset.orderView !== name;
    });
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  dialog.querySelectorAll('[data-order-close]').forEach((btn) => btn.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
  dialog.addEventListener('close', () => clearTimeout(pollTimer));
  dialog.querySelector('[data-order-retry]')?.addEventListener('click', () => {
    dialog.close();
    store.cart?.open?.();
  });
  dialog.querySelector('[data-order-library]')?.addEventListener('click', () => {
    dialog.close();
    window.dispatchEvent(new CustomEvent('library:open'));
  });

  async function fetchStatus(orderId) {
    const { data, error } = await client.from('orders').select('status').eq('id', orderId).maybeSingle();
    if (error) {
      throw error;
    }
    return data?.status || null;
  }

  async function watchOrder(orderId, returned) {
    const startedAt = Date.now();
    const tick = async () => {
      let status = null;
      try {
        status = await fetchStatus(orderId);
      } catch (error) {
        console.error('Pedido: falha ao consultar', error);
      }
      if (status === 'paid') {
        showView('paid');
        store.cart?.reload?.();
        return;
      }
      if (status === 'refunded') {
        showView('failed');
        return;
      }
      if (Date.now() - startedAt > POLL_LIMIT_MS) {
        showView('slow');
        return;
      }
      pollTimer = setTimeout(tick, POLL_MS);
    };

    showView(returned === 'falha' ? 'failed' : 'waiting');
    if (returned !== 'falha') {
      tick();
    }
  }

  const params = new URLSearchParams(window.location.search);
  const orderId = params.get('pedido');
  const returned = params.get('retorno');
  if (orderId) {
    // clean the address bar right away (no ids in history/shared links)
    window.history.replaceState(null, '', `${window.location.origin}${window.location.pathname}`);
  }
  if (orderId && UUID_RE.test(orderId)) {
    client.auth.getSession().then(({ data }) => {
      if (!data?.session) {
        store.openAuth?.('login', tr('checkoutLoginToSee', 'Entre na sua conta para ver o status do seu pedido.'), () => watchOrder(orderId, returned));
        return;
      }
      watchOrder(orderId, returned);
    });
  }
})();
