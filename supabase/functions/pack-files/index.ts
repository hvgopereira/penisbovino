import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { handlePackFiles } from './handler.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const FILES = 'product-files';
const DELIVERIES = 'product-deliveries';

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
const bucketName = (b: 'files' | 'deliveries') => (b === 'files' ? FILES : DELIVERIES);

Deno.serve((req) =>
  handlePackFiles(req, {
    siteOrigins: SITE_ORIGINS,
    now: () => Date.now(),

    async getUser(authHeader) {
      const client = createClient(SUPABASE_URL, ANON_KEY, {
        auth: { persistSession: false },
        global: { headers: { Authorization: authHeader } },
      });
      const { data, error } = await client.auth.getUser();
      return error || !data.user?.email ? null : { id: data.user.id, email: data.user.email };
    },

    async paidOrderFor(userId, productId) {
      const { data, error } = await admin.rpc('paid_order_for_product', { p_user_id: userId, p_product_id: productId });
      if (error) console.error('paid_order_for_product', error.message);
      return (data as string | null) ?? null;
    },

    async listFiles(productId) {
      const { data, error } = await admin.storage.from(FILES).list(productId, {
        limit: 500,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) {
        console.error('list', error.message);
        return null;
      }
      return (data ?? [])
        .filter((f) => f.id && !f.name.startsWith('.'))
        .map((f) => {
          const tag = String(f.metadata?.eTag ?? f.updated_at ?? f.id).replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase();
          return { name: f.name, size: Number(f.metadata?.size ?? 0), version: tag || 'v1' };
        });
    },

    async listDelivered(orderId, productId) {
      const folder = `${orderId}/${productId}`;
      const { data, error } = await admin.storage.from(DELIVERIES).list(folder, { limit: 1000 });
      if (error) {
        console.error('listDelivered', error.message);
        return null;
      }
      return (data ?? []).filter((f) => f.id).map((f) => `${folder}/${f.name}`);
    },

    async readOriginal(productId, name) {
      const { data, error } = await admin.storage.from(FILES).download(`${productId}/${name}`);
      if (error || !data) {
        console.error('download', error?.message);
        return null;
      }
      return new Uint8Array(await data.arrayBuffer());
    },

    async saveDelivered(path, bytes, contentType) {
      const { error } = await admin.storage.from(DELIVERIES).upload(path, bytes, { contentType, upsert: true });
      if (error) console.error('saveDelivered', error.message);
      return !error;
    },

    async removeDelivered(paths) {
      const { error } = await admin.storage.from(DELIVERIES).remove(paths);
      if (error) console.error('removeDelivered', error.message);
    },

    async signUrls(bucket, items, seconds) {
      const store = admin.storage.from(bucketName(bucket));
      // one call per file: each link needs its own download name
      const urls = await Promise.all(items.map(async ({ path, downloadAs }) => {
        const { data, error } = await store.createSignedUrl(path, seconds, downloadAs ? { download: downloadAs } : undefined);
        if (error) console.error('sign', error.message);
        return data?.signedUrl ?? null;
      }));
      return urls;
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
