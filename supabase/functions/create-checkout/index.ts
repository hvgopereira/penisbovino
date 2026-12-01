import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { handleCheckout } from './handler.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const MP_ACCESS_TOKEN = Deno.env.get('MP_ACCESS_TOKEN') ?? '';

// Site oficial + endereços de teste; extras via secret SITE_ORIGINS (separados por vírgula)
const SITE_ORIGINS = [
  'https://hugvopixel.art',
  'https://www.hugvopixel.art',
  'http://localhost:8765',
  'http://localhost:8000',
  'http://127.0.0.1:5500',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  ...(Deno.env.get('SITE_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
];

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
const asUser = (authHeader: string) =>
  createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authHeader } },
  });

Deno.serve((req) =>
  handleCheckout(req, {
    siteOrigins: SITE_ORIGINS,
    webhookUrl: `${SUPABASE_URL}/functions/v1/mp-webhook`,

    async getUser(authHeader) {
      const { data, error } = await asUser(authHeader).auth.getUser();
      if (error || !data.user?.email) return null;
      return { id: data.user.id, email: data.user.email };
    },

    async createOrder(authHeader) {
      // Executa como o próprio usuário: RLS e validações do banco valem
      const { data, error } = await asUser(authHeader).rpc('create_order_from_cart', { p_currency: 'BRL' });
      if (error) {
        console.error('create_order_from_cart', error.message);
        return { errorCode: error.message };
      }
      return { orderId: data as string };
    },

    async getOrder(orderId) {
      const { data, error } = await admin
        .from('orders')
        .select('id, total_cents, currency, order_items(product_id, product_name, unit_price_cents)')
        .eq('id', orderId)
        .single();
      if (error) {
        console.error('getOrder', error.message);
        return null;
      }
      return data;
    },

    async attachPreference(orderId, preferenceId) {
      const { error } = await admin.rpc('attach_order_preference', {
        p_order_id: orderId,
        p_preference_id: preferenceId,
      });
      if (error) console.error('attach_order_preference', error.message);
    },

    async recordTerms(orderId, version) {
      const { error } = await admin.rpc('record_order_terms', { p_order_id: orderId, p_terms_version: version });
      if (error) console.error('record_order_terms', error.message);
      return !error;
    },

    async createPreference(body, idempotencyKey) {
      if (!MP_ACCESS_TOKEN) {
        console.error('MP_ACCESS_TOKEN não configurado');
        return null;
      }
      const res = await fetch('https://api.mercadopago.com/checkout/preferences', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${MP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        console.error('Mercado Pago preferences', res.status, await res.text());
        return null;
      }
      const pref = await res.json();
      return { id: pref.id, init_point: pref.init_point };
    },
  })
);
