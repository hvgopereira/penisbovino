import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { handlePackFiles } from './handler.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BUCKET = 'product-files';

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

Deno.serve((req) =>
  handlePackFiles(req, {
    siteOrigins: SITE_ORIGINS,

    async getUser(authHeader) {
      const client = createClient(SUPABASE_URL, ANON_KEY, {
        auth: { persistSession: false },
        global: { headers: { Authorization: authHeader } },
      });
      const { data, error } = await client.auth.getUser();
      return error || !data.user ? null : { id: data.user.id };
    },

    async paidOrderFor(userId, productId) {
      const { data, error } = await admin.rpc('paid_order_for_product', { p_user_id: userId, p_product_id: productId });
      if (error) console.error('paid_order_for_product', error.message);
      return (data as string | null) ?? null;
    },

    async listFiles(productId) {
      const { data, error } = await admin.storage.from(BUCKET).list(productId, {
        limit: 500,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) {
        console.error('list', error.message);
        return null;
      }
      return (data ?? [])
        .filter((f) => f.id && !f.name.startsWith('.'))
        .map((f) => ({ name: f.name, size: Number(f.metadata?.size ?? 0) }));
    },

    async signUrls(paths, seconds, download) {
      const { data, error } = await admin.storage
        .from(BUCKET)
        .createSignedUrls(paths, seconds, download ? { download: true } : undefined);
      if (error) {
        console.error('sign', error.message);
        return null;
      }
      return data.map((d) => d.signedUrl ?? null);
    },

    async recordAccess(e) {
      const { error } = await admin.rpc('record_download', {
        p_user_id: e.userId,
        p_order_id: e.orderId,
        p_product_id: e.productId,
        p_purpose: e.purpose,
        p_files: e.files,
        p_ip: e.ip,
        p_user_agent: e.userAgent,
      });
      if (error) console.error('record_download', error.message);
      return !error;
    },
  })
);
