// =====================================================================
// Termos de Uso e Política de Privacidade (#termos / #privacidade).
// Página própria, como a loja: esconde o resto do site enquanto aberta.
// =====================================================================
(() => {
  const page = document.getElementById('termos');
  if (!page) {
    return;
  }
  const ROUTES = { '#termos': 'terms', '#privacidade': 'privacy', '#terms': 'terms', '#privacy': 'privacy' };
  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  let returnScroll = 0;

  function headerOffset() {
    const header = document.querySelector('.topbar');
    return (header ? header.offsetHeight : 0) + 12;
  }

  // the visible copy (PT or EN) of a heading
  function anchor(name) {
    return [...page.querySelectorAll(`[data-legal-anchor="${name}"]`)].find((el) => el.offsetParent !== null) || null;
  }

  function scrollToAnchor(name, behavior) {
    const el = anchor(name);
    if (!el) {
      return;
    }
    const top = el.getBoundingClientRect().top + window.scrollY - headerOffset();
    window.scrollTo({ top: Math.max(0, top), behavior });
  }

  function apply() {
    const section = ROUTES[window.location.hash];
    const isOpen = document.body.classList.contains('legal-mode');
    if (section) {
      if (!isOpen) {
        returnScroll = window.scrollY;
      }
      document.body.classList.add('legal-mode');
      page.hidden = false;
      document.title = `${tr('legalTitle', 'Termos e Privacidade')} | Hugvo`;
      requestAnimationFrame(() => {
        if (section === 'terms') {
          window.scrollTo({ top: 0, behavior: 'instant' });
        } else {
          scrollToAnchor(section, 'instant');
        }
      });
      return;
    }
    if (!isOpen) {
      return;
    }
    document.body.classList.remove('legal-mode');
    page.hidden = true;
    if (!document.body.classList.contains('shop-mode')) {
      document.title = tr('title', 'Portfólio Hugvo');
    }
    const id = decodeURIComponent(window.location.hash.slice(1));
    const target = id && id !== 'loja' ? document.getElementById(id) : null;
    requestAnimationFrame(() => {
      if (document.body.classList.contains('shop-mode')) {
        return;
      }
      if (target) {
        const top = target.getBoundingClientRect().top + window.scrollY - headerOffset() + 4;
        window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
      } else {
        window.scrollTo({ top: returnScroll, behavior: 'instant' });
      }
    });
  }

  page.querySelectorAll('[data-legal-jump]').forEach((btn) => {
    btn.addEventListener('click', () => scrollToAnchor(btn.dataset.legalJump, 'smooth'));
  });

  window.addEventListener('hashchange', apply);
  window.addEventListener('i18n:changed', () => {
    if (document.body.classList.contains('legal-mode')) {
      document.title = `${tr('legalTitle', 'Termos e Privacidade')} | Hugvo`;
    }
  });
  apply();
})();
