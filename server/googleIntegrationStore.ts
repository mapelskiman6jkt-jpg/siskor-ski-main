import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';
import type { Transaction } from 'firebase-admin/firestore';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const GOOGLE_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/drive.readonly',
];

type GoogleTokenPayload = {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
};

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Konfigurasi server ${name} belum tersedia.`);
  return value;
}

function encryptionKey(): Buffer {
  const raw = requiredEnv('GOOGLE_TOKEN_ENCRYPTION_KEY');
  let key: Buffer;
  try {
    key = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  } catch {
    throw new Error('GOOGLE_TOKEN_ENCRYPTION_KEY harus berupa 32 byte dalam format hex atau base64.');
  }
  if (key.length !== 32) throw new Error('GOOGLE_TOKEN_ENCRYPTION_KEY harus berisi tepat 32 byte.');
  return key;
}

function encryptSecret(value: string): { ciphertext: string; iv: string; tag: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function decryptSecret(value: { ciphertext: string; iv: string; tag: string }): string {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    encryptionKey(),
    Buffer.from(value.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(value.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function integrationRef(uid: string) {
  return getAdminFirestore().doc(`workspaces/${uid}/integrations/google`);
}

function stateCollection() {
  return getAdminFirestore().collection('googleOAuthStates');
}

function callbackUri(): string {
  return requiredEnv('GOOGLE_OAUTH_REDIRECT_URI');
}

function clientCredentials() {
  return {
    client_id: requiredEnv('GOOGLE_OAUTH_CLIENT_ID'),
    client_secret: requiredEnv('GOOGLE_OAUTH_CLIENT_SECRET'),
  };
}

export function isValidGoogleEmail(value: string | undefined): boolean {
  return typeof value === 'string' &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export async function beginGoogleOAuth(uid: string, expectedEmail?: string): Promise<string> {
  if (!isValidGoogleEmail(expectedEmail)) {
    throw new Error('Identitas Google belum terverifikasi pada sesi Firebase. Hubungkan ulang akun Google lalu coba lagi.');
  }
  const state = crypto.randomBytes(32).toString('base64url');
  await stateCollection().doc(crypto.createHash('sha256').update(state).digest('hex')).set({
    uid,
    expectedEmail: expectedEmail?.toLowerCase() || null,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });

  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', requiredEnv('GOOGLE_OAUTH_CLIENT_ID'));
  url.searchParams.set('redirect_uri', callbackUri());
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  return url.toString();
}

export async function completeGoogleOAuth(state: string, code: string): Promise<string> {
  if (!state || !code || state.length > 256 || code.length > 4096) {
    throw new Error('Respons OAuth Google tidak lengkap.');
  }
  const stateHash = crypto.createHash('sha256').update(state).digest('hex');
  const stateRef = stateCollection().doc(stateHash);
  const stateData = await getAdminFirestore().runTransaction(async (transaction: Transaction) => {
    const stateSnap = await transaction.get(stateRef);
    if (!stateSnap.exists) throw new Error('Sesi koneksi Google tidak ditemukan atau sudah digunakan.');
    const data = stateSnap.data()!;
    transaction.delete(stateRef);
    return data;
  });
  const expiresAt = stateData.expiresAt?.toDate?.() as Date | undefined;
  if (!stateData.uid || !expiresAt || expiresAt.getTime() < Date.now()) {
    throw new Error('Sesi koneksi Google sudah kedaluwarsa. Silakan ulangi dari aplikasi.');
  }

  const credentials = clientCredentials();
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: credentials.client_id,
      client_secret: credentials.client_secret,
      redirect_uri: callbackUri(),
      grant_type: 'authorization_code',
    }),
  });
  const tokens = await response.json() as GoogleTokenPayload & { error?: string; error_description?: string };
  if (!response.ok || !tokens.access_token) {
    throw new Error(tokens.error_description || tokens.error || 'Google gagal menerbitkan token akses.');
  }

  const userResponse = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  const profile = await userResponse.json() as { email?: string; sub?: string };
  if (!userResponse.ok || !profile.sub || !profile.email) {
    throw new Error('Identitas akun Google tidak dapat diverifikasi.');
  }
  if (stateData.expectedEmail && String(stateData.expectedEmail).toLowerCase() !== profile.email.toLowerCase()) {
    throw new Error('Akun Google untuk Drive/Gmail berbeda dengan akun Google yang terhubung ke identitas SISKOR. Ulangi dan pilih akun yang sama.');
  }

  const ref = integrationRef(String(stateData.uid));
  const existing = await ref.get();
  const previous = existing.data();
  const refreshToken = tokens.refresh_token
    ? encryptSecret(tokens.refresh_token)
    : previous?.refreshToken;

  if (!refreshToken) {
    throw new Error('Google tidak memberikan refresh token. Cabut izin aplikasi pada akun Google lalu ulangi koneksi.');
  }

  await ref.set({
    provider: 'google',
    googleSubject: profile.sub,
    email: profile.email || null,
    refreshToken,
    scopes: tokens.scope?.split(' ') || GOOGLE_SCOPES,
    connectedAt: new Date(),
    tokenExpiresAt: new Date(Date.now() + Math.max(60, tokens.expires_in || 3600) * 1000),
    updatedAt: new Date(),
  }, { merge: true });

  return String(stateData.uid);
}

export async function getGoogleIntegrationStatus(uid: string) {
  const snap = await integrationRef(uid).get();
  if (!snap.exists) return { connected: false, email: null, scopes: [] as string[] };
  const data = snap.data()!;
  return {
    connected: Boolean(data.refreshToken?.ciphertext),
    email: data.email || null,
    scopes: Array.isArray(data.scopes) ? data.scopes : [],
    connectedAt: data.connectedAt?.toDate?.()?.toISOString?.() || null,
  };
}

export async function getGoogleAccessToken(uid: string): Promise<string> {
  const ref = integrationRef(uid);
  const snap = await ref.get();
  if (!snap.exists || !snap.data()?.refreshToken) {
    throw new Error('Akun Google belum dihubungkan. Hubungkan Google Drive terlebih dahulu.');
  }
  const data = snap.data()!;
  const refreshToken = decryptSecret(data.refreshToken);
  const credentials = clientCredentials();
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.client_id,
      client_secret: credentials.client_secret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const tokens = await response.json() as GoogleTokenPayload & { error?: string; error_description?: string };
  if (!response.ok || !tokens.access_token) {
    throw new Error(tokens.error_description || tokens.error || 'Gagal memperbarui koneksi Google.');
  }
  await ref.set({
    tokenExpiresAt: new Date(Date.now() + Math.max(60, tokens.expires_in || 3600) * 1000),
    updatedAt: new Date(),
  }, { merge: true });
  return tokens.access_token;
}

export async function disconnectGoogle(uid: string): Promise<void> {
  await integrationRef(uid).delete();
}
