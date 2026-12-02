// =====================================================================
// Hugvo — marca de autoria e de comprador em arquivos PNG.
//
// Usado em dois lugares (mesmo arquivo):
//   * Edge Function pack-files: personaliza cada PNG entregue ao comprador;
//   * painel do dono ("Verificar arquivo"): lê as marcas de um PNG suspeito.
//
// Duas marcas, nenhuma muda a aparência da arte:
//   1. Texto nos metadados do PNG (autor, direitos, licença, pedido).
//   2. Código do pedido escondido nas cores de pixels 100% transparentes,
//      longe das bordas da arte (alfa 0 = cor invisível; a paleta visível
//      não muda e não há "halo" mesmo com filtragem linear).
// =====================================================================

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MAGIC = [0x48, 0x56, 0x01]; // "HV" + versão 1
const PAYLOAD_LENGTH = 24; // magic(3) + uuid(16) + crc32(4) + 1 livre = 8 pixels
const MAX_PIXELS = 4 * 1024 * 1024; // acima disso só os metadados
const OUR_KEYWORDS = new Set(['Author', 'Copyright', 'License', 'Hugvo-Order', 'Source']);

// ---------- CRC32 (PNG/zip) ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes, start = 0, end = bytes.length, seed = 0) {
  let c = (seed ^ 0xffffffff) >>> 0;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------- zlib via the platform (native, fast) ----------
async function pipe(data, transform) {
  const stream = new Blob([data]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const inflate = (data) => pipe(data, new DecompressionStream('deflate'));
const deflate = (data) => pipe(data, new CompressionStream('deflate'));

// ---------- chunks ----------
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

export function isPng(bytes) {
  return bytes.length > 8 && SIGNATURE.every((v, i) => bytes[i] === v);
}

export function readChunks(bytes) {
  if (!isPng(bytes)) throw new Error('not_png');
  const chunks = [];
  let o = 8;
  while (o + 12 <= bytes.length) {
    const length = u32(bytes, o);
    const type = ascii(bytes, o + 4, 4);
    if (o + 12 + length > bytes.length) throw new Error('truncated_png');
    chunks.push({ type, data: bytes.subarray(o + 8, o + 8 + length) });
    o += 12 + length;
    if (type === 'IEND') break;
  }
  if (!chunks.length || chunks[0].type !== 'IHDR') throw new Error('bad_png');
  return chunks;
}

function makeChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

function joinChunks(chunks) {
  const parts = chunks.map((c) => c.raw || makeChunk(c.type, c.data));
  const total = 8 + parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  out.set(SIGNATURE, 0);
  let o = 8;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------- text metadata ----------
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function iTXt(keyword, text) {
  // keyword \0 compressionFlag compressionMethod languageTag \0 translatedKeyword \0 text(UTF-8)
  const k = encoder.encode(keyword);
  const t = encoder.encode(text);
  const data = new Uint8Array(k.length + 5 + t.length);
  data.set(k, 0);
  data.set(t, k.length + 5); // the 5 bytes in between are zero
  return { type: 'iTXt', data };
}

export function readText(bytes) {
  const out = {};
  for (const chunk of readChunks(bytes)) {
    const d = chunk.data;
    if (chunk.type !== 'tEXt' && chunk.type !== 'iTXt') continue;
    const zero = d.indexOf(0);
    if (zero < 1) continue;
    const keyword = ascii(d, 0, zero);
    if (chunk.type === 'tEXt') {
      out[keyword] = String.fromCharCode(...d.subarray(zero + 1));
    } else if (d[zero + 1] === 0) {
      // uncompressed iTXt: skip language tag and translated keyword
      let o = zero + 3;
      o = d.indexOf(0, o) + 1;
      o = d.indexOf(0, o) + 1;
      if (o > 0) out[keyword] = decoder.decode(d.subarray(o));
    }
  }
  return out;
}

// ---------- pixels (8-bit RGBA, not interlaced) ----------
function header(chunks) {
  const h = chunks[0].data;
  return { width: u32(h, 0), height: u32(h, 4), depth: h[8], colorType: h[9], interlace: h[12] };
}

export function supportsPixelMark(bytes) {
  try {
    const h = header(readChunks(bytes));
    return h.depth === 8 && h.colorType === 6 && h.interlace === 0 && h.width * h.height <= MAX_PIXELS;
  } catch {
    return false;
  }
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export async function decodeRGBA(bytes) {
  const chunks = readChunks(bytes);
  const h = header(chunks);
  if (h.depth !== 8 || h.colorType !== 6 || h.interlace !== 0 || h.width * h.height > MAX_PIXELS) return null;
  const idat = chunks.filter((c) => c.type === 'IDAT');
  const joined = new Uint8Array(idat.reduce((s, c) => s + c.data.length, 0));
  let o = 0;
  for (const c of idat) {
    joined.set(c.data, o);
    o += c.data.length;
  }
  const raw = await inflate(joined);
  const stride = h.width * 4;
  if (raw.length < (stride + 1) * h.height) throw new Error('short_png_data');
  const px = new Uint8Array(stride * h.height);
  for (let y = 0; y < h.height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x];
      const a = x >= 4 ? px[row + x - 4] : 0;
      const b = y > 0 ? px[prev + x] : 0;
      const c = x >= 4 && y > 0 ? px[prev + x - 4] : 0;
      let out;
      switch (filter) {
        case 0: out = v; break;
        case 1: out = v + a; break;
        case 2: out = v + b; break;
        case 3: out = v + ((a + b) >> 1); break;
        case 4: out = v + paeth(a, b, c); break;
        default: throw new Error('bad_filter');
      }
      px[row + x] = out & 0xff;
    }
  }
  return { width: h.width, height: h.height, pixels: px, chunks };
}

// Re-encode keeping every other chunk (color profile, gamma, etc.) as it was.
async function encodeRGBA(image) {
  const { width, height, pixels, chunks } = image;
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  const candidate = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const dst = y * (stride + 1);
    // pick the cheapest of None / Sub / Up (usual heuristic: smallest sum)
    let best = 0;
    let bestSum = Infinity;
    for (const filter of [0, 1, 2]) {
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const v = pixels[row + x];
        const pred = filter === 1 ? (x >= 4 ? pixels[row + x - 4] : 0) : filter === 2 ? (y > 0 ? pixels[row - stride + x] : 0) : 0;
        const d = (v - pred) & 0xff;
        sum += d < 128 ? d : 256 - d;
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = filter;
      }
    }
    raw[dst] = best;
    for (let x = 0; x < stride; x++) {
      const v = pixels[row + x];
      const pred = best === 1 ? (x >= 4 ? pixels[row + x - 4] : 0) : best === 2 ? (y > 0 ? pixels[row - stride + x] : 0) : 0;
      candidate[x] = (v - pred) & 0xff;
    }
    raw.set(candidate, dst + 1);
  }
  const idat = await deflate(raw);
  const out = [];
  let placed = false;
  for (const c of chunks) {
    if (c.type === 'IDAT') {
      if (!placed) out.push({ type: 'IDAT', data: idat });
      placed = true;
    } else {
      out.push(c);
    }
  }
  return out;
}

// pixels that are transparent AND whose 8 neighbours are transparent too
function eligible(pixels, width, height) {
  const list = [];
  const alpha = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : pixels[(y * width + x) * 4 + 3]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha(x, y) !== 0) continue;
      let clear = true;
      for (let dy = -1; dy <= 1 && clear; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (alpha(x + dx, y + dy) !== 0) {
            clear = false;
            break;
          }
        }
      }
      if (clear) list.push((y * width + x) * 4);
    }
  }
  return list;
}

function uuidBytes(uuid) {
  const hex = String(uuid).replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error('bad_uuid');
  return Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
}

function bytesToUuid(b) {
  const hex = [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function payloadFor(orderId) {
  const p = new Uint8Array(PAYLOAD_LENGTH);
  p.set(MAGIC, 0);
  p.set(uuidBytes(orderId), 3);
  new DataView(p.buffer).setUint32(19, crc32(p, 0, 19));
  return p;
}

// writes the payload over and over in the eligible pixels; returns copies written
function embed(pixels, width, height, orderId) {
  const slots = eligible(pixels, width, height);
  const payload = payloadFor(orderId);
  const perCopy = PAYLOAD_LENGTH / 3;
  const copies = Math.floor(slots.length / perCopy);
  for (let s = 0; s < copies * perCopy; s++) {
    const i = slots[s];
    const k = (s % perCopy) * 3;
    pixels[i] = payload[k];
    pixels[i + 1] = payload[k + 1];
    pixels[i + 2] = payload[k + 2];
  }
  return copies;
}

export function extractOrderId(image) {
  const slots = eligible(image.pixels, image.width, image.height);
  const stream = new Uint8Array(slots.length * 3);
  slots.forEach((i, s) => stream.set(image.pixels.subarray(i, i + 3), s * 3));
  const found = new Map();
  for (let o = 0; o + 23 <= stream.length; o++) {
    if (stream[o] !== MAGIC[0] || stream[o + 1] !== MAGIC[1] || stream[o + 2] !== MAGIC[2]) continue;
    const crc = new DataView(stream.buffer, stream.byteOffset + o + 19, 4).getUint32(0);
    if (crc !== crc32(stream, o, o + 19)) continue;
    const id = bytesToUuid(stream.subarray(o + 3, o + 19));
    found.set(id, (found.get(id) || 0) + 1);
  }
  // the id with the most intact copies wins
  return [...found.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

// ---------- public API ----------
/**
 * Personalises a PNG for one buyer.
 * @param {Uint8Array} bytes original PNG
 * @param {{ orderId: string, text: Record<string, string> }} info
 * @returns {Promise<{ bytes: Uint8Array, pixelCopies: number }>}
 */
export async function markPng(bytes, info) {
  let chunks;
  let pixelCopies = 0;
  const image = supportsPixelMark(bytes) ? await decodeRGBA(bytes).catch(() => null) : null;
  if (image) {
    pixelCopies = embed(image.pixels, image.width, image.height, info.orderId);
    chunks = pixelCopies > 0 ? await encodeRGBA(image) : readChunks(bytes);
  } else {
    chunks = readChunks(bytes);
  }
  // our text goes right after the header; any old copy of it is replaced
  const isOurs = (c) => (c.type === 'tEXt' || c.type === 'iTXt') && OUR_KEYWORDS.has(ascii(c.data, 0, Math.max(0, c.data.indexOf(0))));
  const rest = chunks.filter((c) => c.type !== 'IHDR' && !isOurs(c));
  const text = Object.entries(info.text).map(([k, v]) => iTXt(k, v));
  return { bytes: joinChunks([chunks[0], ...text, ...rest]), pixelCopies };
}

/**
 * Reads every mark from a PNG (owner's "Verificar arquivo" tool).
 * @returns {Promise<{ text: Record<string,string>, orderId: string|null, pixelCheck: 'ok'|'none'|'unsupported' }>}
 */
export async function inspectPng(bytes) {
  const text = readText(bytes);
  let orderId = null;
  let pixelCheck = 'unsupported';
  if (supportsPixelMark(bytes)) {
    const image = await decodeRGBA(bytes);
    orderId = image ? extractOrderId(image) : null;
    pixelCheck = orderId ? 'ok' : 'none';
  }
  return { text, orderId, pixelCheck };
}
