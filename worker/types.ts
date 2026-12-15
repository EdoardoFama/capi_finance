export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  ENCRYPTION_SECRET?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
  VAPID_SUBJECT?: string;
};

export type Vars = {
  userId: number;
  username: string;
  sessionId: string;
  isAdmin: boolean;
};

export type AppEnv = {
  Bindings: Env;
  Variables: Vars;
};

export const SESSION_COOKIE = 'capi_session';
export const SESSION_DAYS = 14; // Expiração segura de 14 dias
export const MAX_PAYLOAD_BYTES = 32_768; // 32 KB máximo por requisição JSON (proteção contra DoS)
export const MAX_OTP_ATTEMPTS = 5; // Máximo de 5 tentativas antes de destruir o código OTP

export function getEncryptionSecret(env: Env): string {
  return env.ENCRYPTION_SECRET || env.SMTP_PASS || 'capi_finance_aes256_internal_key_v1';
}
