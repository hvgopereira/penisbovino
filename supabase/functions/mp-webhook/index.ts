import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { handleWebhook } from './handler.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
const MP_ACCESS_TOKEN = Deno.env.get('MP_ACCESS_TOKEN') ?? '';

Deno.serve((req) =>
  handleWebhook(req, {
    webhookSecret: Deno.env.get('MP_WEBHOOK_SECRET') ?? '',
    log: (...args) => console.error('[mp-webhook]', ...args),

    async getPayment(id) {
      if (!MP_ACCESS_TOKEN) return null;
      const res = await fetch(`https://api.mercadopago.com/v1/payments/${id}`, {
        headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}` },
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 404) return 'not_found';
      if (!res.ok) {
        console.error('[mp-webhook] consulta do pagamento', id, res.status);
        return null;
      }
      return await res.json();
    },

    async markPaid(orderId, paymentId, amountCents, currency) {
      const { error } = await admin.rpc('mark_order_paid', {
        p_order_id: orderId,
        p_payment_id: paymentId,
        p_amount_cents: amountCents,
        p_currency: currency,
      });
      return { error: error?.message };
    },

    async markRefunded(orderId, paymentId) {
      const { error } = await admin.rpc('mark_order_refunded', { p_order_id: orderId, p_payment_id: paymentId });
      return { error: error?.message };
    },
  })
);
