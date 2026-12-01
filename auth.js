// =====================================================================
// Contas da loja: cadastro, confirmação de email, login, recuperar senha.
// Usa supabase-js (vendor/) com fluxo PKCE. Depende de script.js (t, currentLang).
// =====================================================================
(() => {
  const config = window.HUGVO_STORE;
  if (!config || !window.supabase?.createClient) {
    console.error('Loja: configuração ou supabase-js ausente.');
    return;
  }

  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseKey, {
    auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  window.hugvoStore = { client };

  const dialog = document.getElementById('authDialog');
  const accountBtn = document.getElementById('accountBtn');
  const accountMenu = document.getElementById('accountMenu');
  const accountEmail = document.getElementById('accountEmail');
  const logoutBtn = document.getElementById('logoutBtn');
  if (!dialog || !accountBtn) {
    return;
  }

  const views = Array.from(dialog.querySelectorAll('[data-auth-view]'));
  const tr = (key, fallback) => (typeof t === 'function' ? t(key, fallback) : fallback);
  const lang = () => (typeof currentLang === 'string' ? currentLang : 'pt');
  const redirectUrl = () => `${window.location.origin}${window.location.pathname}`;

  let currentUser = null;
  let lastFocus = null;
  let afterLogin = null; // e.g. reopen the cart after signing in from checkout

  // ---------- helpers ----------
  function showView(name) {
    views.forEach((view) => {
      view.hidden = view.dataset.authView !== name;
    });
    dialog.querySelectorAll('.auth-feedback').forEach((el) => {
      el.textContent = '';
      el.removeAttribute('data-kind');
    });
    const firstInput = dialog.querySelector(`[data-auth-view="${name}"] input:not([type="hidden"])`);
    requestAnimationFrame(() => firstInput?.focus());
  }

  function openDialog(view = 'login') {
    lastFocus = document.activeElement;
    showView(view);
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function closeDialog() {
    if (dialog.open) {
      dialog.close();
    }
  }

  dialog.addEventListener('close', () => {
    dialog.querySelectorAll('form').forEach((form) => form.reset());
    const next = currentUser ? afterLogin : null;
    afterLogin = null;
    if (next) {
      setTimeout(next, 250);
    } else {
      lastFocus?.focus?.();
    }
  });

  // click on the backdrop closes
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      closeDialog();
    }
  });

  function setFeedback(form, kind, message) {
    const box = form.querySelector('.auth-feedback');
    if (!box) {
      return;
    }
    box.dataset.kind = kind;
    box.textContent = message;
  }

  function setBusy(form, busy) {
    if (busy) {
      const box = form.querySelector('.auth-feedback');
      if (box) {
        box.textContent = '';
        box.removeAttribute('data-kind');
      }
    }
    form.querySelectorAll('button, input').forEach((el) => {
      el.disabled = busy;
    });
    form.classList.toggle('is-busy', busy);
  }

  // Friendly messages; never reveal whether an email has an account
  function errorMessage(error) {
    const code = error?.code || '';
    const msg = String(error?.message || '').toLowerCase();
    if (code === 'invalid_credentials' || msg.includes('invalid login credentials')) {
      return tr('authErrInvalid', 'Email ou senha incorretos.');
    }
    if (code === 'email_not_confirmed' || msg.includes('email not confirmed')) {
      return tr('authErrNotConfirmed', 'Confirme seu email antes de entrar. Veja sua caixa de entrada.');
    }
    if (code === 'weak_password' || msg.includes('password should')) {
      return tr('authErrWeak', 'A senha precisa de pelo menos 8 caracteres, com letras e números.');
    }
    if (code === 'over_email_send_rate_limit' || msg.includes('email rate limit')) {
      return tr('authErrEmailRate', 'O envio de emails atingiu o limite por agora. Aguarde alguns minutos e tente de novo.');
    }
    if (code === 'over_request_rate_limit' || msg.includes('rate limit')) {
      return tr('authErrRate', 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.');
    }
    if (code === 'same_password') {
      return tr('authErrSame', 'A nova senha precisa ser diferente da atual.');
    }
    if (msg.includes('failed to fetch') || msg.includes('network')) {
      return tr('authErrNetwork', 'Sem conexão com o servidor. Verifique sua internet.');
    }
    return tr('authErrGeneric', 'Algo deu errado. Tente novamente.');
  }

  function validPassword(value) {
    return value.length >= 8 && /[A-Za-z]/.test(value) && /\d/.test(value);
  }

  // ---------- header state ----------
  function renderAccount(user) {
    currentUser = user;
    const loggedIn = Boolean(user);
    accountBtn.dataset.state = loggedIn ? 'in' : 'out';
    accountBtn.setAttribute('aria-expanded', 'false');
    accountBtn.setAttribute('aria-haspopup', loggedIn ? 'menu' : 'dialog');
    const label = accountBtn.querySelector('.account-label');
    if (label) {
      label.textContent = loggedIn ? tr('accountMine', 'Minha conta') : tr('accountLogin', 'Entrar');
    }
    if (accountEmail) {
      accountEmail.textContent = user?.email || '';
    }
    if (accountMenu) {
      accountMenu.hidden = true;
    }
  }

  function toggleMenu(open) {
    if (!accountMenu) {
      return;
    }
    const willOpen = open ?? accountMenu.hidden;
    accountMenu.hidden = !willOpen;
    accountBtn.setAttribute('aria-expanded', String(willOpen));
  }

  accountBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (currentUser) {
      toggleMenu();
    } else {
      openDialog('login');
    }
  });

  document.addEventListener('click', (event) => {
    if (accountMenu && !accountMenu.hidden && !accountMenu.contains(event.target)) {
      toggleMenu(false);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && accountMenu && !accountMenu.hidden) {
      toggleMenu(false);
      accountBtn.focus();
    }
  });

  logoutBtn?.addEventListener('click', async () => {
    toggleMenu(false);
    await client.auth.signOut();
  });

  // links inside the dialog that switch view
  dialog.querySelectorAll('[data-auth-goto]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      showView(link.dataset.authGoto);
    });
  });
  dialog.querySelectorAll('[data-auth-close]').forEach((btn) => {
    btn.addEventListener('click', closeDialog);
  });

  // show / hide password
  dialog.querySelectorAll('.auth-reveal').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = btn.parentElement.querySelector('input');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
    });
  });

  // ---------- resend confirmation email ----------
  const resendFromSent = dialog.querySelector('[data-auth-resend="sent"]');
  const resendFromLogin = dialog.querySelector('[data-auth-resend="login"]');
  const COOLDOWN_S = 60;

  function startCooldown(btn) {
    if (!btn) return;
    clearInterval(btn._timer);
    let left = COOLDOWN_S;
    const label = () => `${tr('authResend', 'Reenviar email de confirmação')} (${left}s)`;
    btn.disabled = true;
    btn.textContent = label();
    btn._timer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(btn._timer);
        btn.disabled = false;
        btn.textContent = tr('authResend', 'Reenviar email de confirmação');
        return;
      }
      btn.textContent = label();
    }, 1000);
  }

  async function resend(btn, feedbackTarget) {
    const email = btn?.dataset.email;
    if (!email || btn.disabled) return;
    btn.disabled = true;
    const { error } = await client.auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectUrl() } });
    if (error) {
      btn.disabled = false;
      feedbackTarget(error.code === 'over_email_send_rate_limit' || /rate limit/i.test(error.message || '') ? 'error' : 'error', errorMessage(error));
      return;
    }
    feedbackTarget('success', tr('authResent', 'Enviamos um novo link. Veja sua caixa de entrada e o spam.'));
    startCooldown(btn);
  }

  resendFromSent?.addEventListener('click', () => resend(resendFromSent, (kind, msg) => {
    const box = dialog.querySelector('[data-auth-sent-feedback]');
    box.dataset.kind = kind;
    box.textContent = msg;
  }));
  resendFromLogin?.addEventListener('click', () => resend(resendFromLogin, (kind, msg) => setFeedback(forms.login, kind, msg)));

  // ---------- forms ----------
  const forms = {
    login: dialog.querySelector('#authLoginForm'),
    signup: dialog.querySelector('#authSignupForm'),
    forgot: dialog.querySelector('#authForgotForm'),
    reset: dialog.querySelector('#authResetForm')
  };

  forms.login?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const email = form.email.value.trim();
    const password = form.password.value;
    setBusy(form, true);
    const { error } = await client.auth.signInWithPassword({ email, password });
    setBusy(form, false);
    if (error) {
      setFeedback(form, 'error', errorMessage(error));
      const notConfirmed = error.code === 'email_not_confirmed' || /email not confirmed/i.test(error.message || '');
      resendFromLogin.hidden = !notConfirmed;
      resendFromLogin.dataset.email = email;
      return;
    }
    resendFromLogin.hidden = true;
    closeDialog();
  });

  forms.signup?.terms?.addEventListener('change', (event) => {
    event.target.closest('.terms-check')?.classList.remove('is-invalid');
  });

  forms.signup?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const email = form.email.value.trim();
    const password = form.password.value;
    const displayName = form.display_name.value.trim().slice(0, 60);

    if (!validPassword(password)) {
      setFeedback(form, 'error', tr('authErrWeak', 'A senha precisa de pelo menos 8 caracteres, com letras e números.'));
      form.password.focus();
      return;
    }
    if (password !== form.password_confirm.value) {
      setFeedback(form, 'error', tr('authErrMismatch', 'As senhas não são iguais.'));
      form.password_confirm.focus();
      return;
    }
    if (!form.terms.checked) {
      setFeedback(form, 'error', tr('termsRequiredSignup', 'Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.'));
      form.terms.closest('.terms-check')?.classList.add('is-invalid');
      form.terms.focus();
      return;
    }

    setBusy(form, true);
    const { error } = await client.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectUrl(),
        data: { lang: lang(), display_name: displayName || null, terms_version: config.termsVersion, terms_accepted_at: new Date().toISOString() }
      }
    });
    setBusy(form, false);
    if (error) {
      setFeedback(form, 'error', errorMessage(error));
      return;
    }
    // Same message whether or not the email already had an account
    dialog.querySelector('[data-auth-sent-email]').textContent = email;
    resendFromSent.dataset.email = email;
    startCooldown(resendFromSent);
    showView('sent');
  });

  forms.forgot?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const email = form.email.value.trim();
    setBusy(form, true);
    const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: `${redirectUrl()}?auth=recovery` });
    setBusy(form, false);
    if (error && error.code !== 'user_not_found') {
      setFeedback(form, 'error', errorMessage(error));
      return;
    }
    setFeedback(form, 'success', tr('authForgotSent', 'Se houver uma conta com esse email, enviamos um link para criar uma nova senha.'));
  });

  forms.reset?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = form.password.value;
    if (!validPassword(password)) {
      setFeedback(form, 'error', tr('authErrWeak', 'A senha precisa de pelo menos 8 caracteres, com letras e números.'));
      return;
    }
    if (password !== form.password_confirm.value) {
      setFeedback(form, 'error', tr('authErrMismatch', 'As senhas não são iguais.'));
      return;
    }
    setBusy(form, true);
    const { error } = await client.auth.updateUser({ password });
    setBusy(form, false);
    if (error) {
      setFeedback(form, 'error', errorMessage(error));
      return;
    }
    setFeedback(form, 'success', tr('authResetDone', 'Senha alterada. Você já está conectado.'));
    setTimeout(closeDialog, 1600);
  });

  // ---------- session ----------
  client.auth.onAuthStateChange((event, session) => {
    renderAccount(session?.user ?? null);
    if (event === 'PASSWORD_RECOVERY' && !dialog.open) {
      openDialog('reset');
    }
  });

  // Returning from the confirmation link
  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.slice(1));
  const linkError = params.get('error_code') || hashParams.get('error_code');
  const isRecoveryLink = params.get('auth') === 'recovery';

  client.auth.getSession().then(({ data, error }) => {
    renderAccount(data?.session?.user ?? null);

    if (linkError || (params.has('code') && error)) {
      // e.g. link opened in another browser (PKCE) or expired: the email may
      // already be confirmed server-side, so just ask the user to sign in.
      openDialog('login');
      setFeedback(forms.login, 'info', linkError === 'otp_expired'
        ? tr('authLinkExpired', 'Esse link expirou. Entre ou peça um novo.')
        : tr('authLinkOther', 'Se você já confirmou seu email, é só entrar.'));
    } else if (params.has('code') && data?.session) {
      openDialog(isRecoveryLink ? 'reset' : 'welcome');
    }

    // clean the URL (tokens / codes) without reloading
    if (params.has('code') || isRecoveryLink || linkError || hashParams.has('access_token')) {
      window.history.replaceState(null, '', redirectUrl());
    }
  });

  // Other modules (cart) can ask the user to sign in, with a short reason
  window.hugvoStore.openAuth = (view = 'login', message = '', onSignedIn = null) => {
    afterLogin = onSignedIn;
    openDialog(view);
    if (message && forms[view]) {
      setFeedback(forms[view], 'info', message);
    }
  };

  // keep the header label in the right language
  window.refreshAuthI18n = () => renderAccount(currentUser);
})();
