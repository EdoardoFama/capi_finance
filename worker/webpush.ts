// Implementação Web Push pura em Web Crypto API (RFC 8291 aes128gcm + RFC 8292 VAPID ES256)

export type PushSubscriptionData = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushPayload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  icon?: string;
  badge?: string;
};

export type VapidConfig = {
  publicKey: string;
  privateJwk: string;
  subject: string;
};

const te = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(str: string): Uint8Array {
  const norm = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrs) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrs) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}

async function hkdfDerive(
  ikmBytes: Uint8Array,
  saltBytes: Uint8Array,
  infoBytes: Uint8Array,
  lengthBits: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', toArrayBuffer(ikmBytes), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(saltBytes),
      info: toArrayBuffer(infoBytes),
    },
    key,
    lengthBits,
  );
  return new Uint8Array(bits);
}

export async function buildVapidJwt(audience: string, vapid: VapidConfig): Promise<string> {
  const headerB64 = base64UrlEncode(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payloadB64 = base64UrlEncode(
    te.encode(JSON.stringify({ aud: audience, exp, sub: vapid.subject })),
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const jwk = JSON.parse(vapid.privateJwk) as JsonWebKey;
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  // Web Crypto ECDSA P-256 retorna 64 bytes raw (r || s) conforme esperado pelo JWS ES256
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    toArrayBuffer(te.encode(signingInput)),
  );
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
}

export async function encryptWebPushPayload(
  payload: PushPayload,
  sub: PushSubscriptionData,
): Promise<Uint8Array> {
  const uaPublicBytes = base64UrlDecode(sub.p256dh);
  const authSecret = base64UrlDecode(sub.auth);

  // Gera par efêmero ECDH P-256 para esta mensagem
  const asKeyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const asPublicBytes = new Uint8Array(
    (await crypto.subtle.exportKey('raw', asKeyPair.publicKey)) as ArrayBuffer,
  );
  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const ecdhBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey } as unknown as Parameters<SubtleCrypto['deriveBits']>[0],
    asKeyPair.privateKey,
    256,
  );
  const ecdhSecret = new Uint8Array(ecdhBits);

  const salt = crypto.getRandomValues(new Uint8Array(16));

  // RFC 8291 Section 3.3
  const authInfo = concatBytes(te.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdfDerive(ecdhSecret, authSecret, authInfo, 256);

  const cek = await hkdfDerive(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hkdfDerive(ikm, salt, te.encode('Content-Encoding: nonce\0'), 96);

  const aesKey = await crypto.subtle.importKey('raw', toArrayBuffer(cek), 'AES-GCM', false, ['encrypt']);
  const plaintext = te.encode(JSON.stringify(payload));
  const padded = concatBytes(plaintext, new Uint8Array([2]));

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce) },
    aesKey,
    toArrayBuffer(padded),
  );
  const ciphertext = new Uint8Array(cipherBuf);

  // Header aes128gcm (86 bytes): salt (16) + rs=4096 BE (4) + idlen=65 (1) + asPublicBytes (65)
  const header = concatBytes(
    salt,
    new Uint8Array([0, 0, 16, 0]),
    new Uint8Array([asPublicBytes.length]),
    asPublicBytes,
  );

  return concatBytes(header, ciphertext);
}

export async function sendWebPush(
  sub: PushSubscriptionData,
  payload: PushPayload,
  vapid: VapidConfig,
): Promise<{ ok: boolean; status: number; gone: boolean; error?: string }> {
  try {
    const origin = new URL(sub.endpoint).origin;
    const [jwt, encryptedBody] = await Promise.all([
      buildVapidJwt(origin, vapid),
      encryptWebPushPayload(payload, sub),
    ]);

    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'high',
      },
      body: toArrayBuffer(encryptedBody),
    });

    const gone = res.status === 404 || res.status === 410;
    const error = res.ok ? undefined : await res.text().catch(() => `HTTP ${res.status}`);
    return { ok: res.ok, status: res.status, gone, error };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      gone: false,
      error: (err as Error).message || 'Erro desconhecido ao enviar Web Push',
    };
  }
}
