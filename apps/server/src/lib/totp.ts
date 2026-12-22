import { Secret, TOTP } from "otpauth";
import type { Env } from "../env";
import { decryptSecret, encryptSecret, sha256 } from "./crypto";
import { getSecret } from "./settings";

const PERIOD = 30;
const DIGITS = 6;
const WINDOW = 1;
const RECOVERY_CODE_COUNT = 10;
/** 32 unambiguous symbols (no 0/O/1/I); masking a random byte gives an unbiased index. */
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RECOVERY_HASH_PREFIX = "totp-recovery:";

export function createTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

function totpWith(secret: string) {
  return new TOTP({
    algorithm: "SHA1",
    digits: DIGITS,
    period: PERIOD,
    secret: Secret.fromBase32(secret),
  });
}

/** `otpauth://` URI consumed by authenticator apps (rendered as a QR code in the UI). */
export function totpUri(secret: string, username: string, issuer: string): string {
  return new TOTP({
    issuer,
    label: username,
    issuerInLabel: true,
    algorithm: "SHA1",
    digits: DIGITS,
    period: PERIOD,
    secret: Secret.fromBase32(secret),
  }).toString();
}

/** Validate a 6-digit TOTP token using a ±1 period window. Returns the matching time step, or null. */
export function verifyTotpStep(secret: string, code: string, afterStep?: number | null): number | null {
  const token = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(token)) return null;
  const now = Date.now();
  const delta = totpWith(secret).validate({ token, timestamp: now, window: WINDOW, afterCounter: afterStep ?? null });
  if (delta === null) return null;
  return TOTP.counter({ period: PERIOD, timestamp: now }) + delta;
}

export async function encryptTotpSecret(env: Env, secret: string): Promise<string> {
  return encryptSecret(await getSecret(env), secret);
}

export async function decryptTotpSecret(env: Env, stored: string): Promise<string | null> {
  return decryptSecret(await getSecret(env), stored);
}

/**
 * Validate a TOTP token for an already-enabled user and atomically record its time step,
 * preventing replay of the same code. Returns the step, or null if the code is invalid/reused.
 */
export async function verifyTotpAndAdvance(
  env: Env,
  userId: number,
  encryptedSecret: string,
  code: string,
  afterStep?: number | null,
): Promise<number | null> {
  const secret = await decryptTotpSecret(env, encryptedSecret);
  if (!secret) return null;
  const step = verifyTotpStep(secret, code, afterStep);
  if (step === null) return null;
  const r = await env.DB.prepare(
    "UPDATE users SET totp_last_used_step = ? WHERE id = ? AND totp_enabled = 1 AND (totp_last_used_step IS NULL OR totp_last_used_step < ?)",
  )
    .bind(step, userId, step)
    .run();
  return r.meta.changes ? step : null;
}

export function generateRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    const raw = [...bytes].map((b) => RECOVERY_ALPHABET[b & 31]).join("");
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function hashRecoveryCode(code: string): Promise<string> {
  return sha256(`${RECOVERY_HASH_PREFIX}${normalizeRecoveryCode(code)}`);
}

export async function replaceRecoveryCodes(env: Env, userId: number, codes: string[]): Promise<void> {
  const hashes = await Promise.all(codes.map(hashRecoveryCode));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM totp_recovery_codes WHERE user_id = ?").bind(userId),
    ...hashes.map((hash) => env.DB.prepare("INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES (?, ?)").bind(userId, hash)),
  ]);
}

/** Atomically consume a single-use recovery code. */
export async function consumeRecoveryCode(env: Env, userId: number, code: string): Promise<boolean> {
  if (normalizeRecoveryCode(code).length !== 10) return false;
  const r = await env.DB.prepare("DELETE FROM totp_recovery_codes WHERE user_id = ? AND code_hash = ?")
    .bind(userId, await hashRecoveryCode(code))
    .run();
  return r.meta.changes > 0;
}

export async function countRecoveryCodes(env: Env, userId: number): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM totp_recovery_codes WHERE user_id = ?").bind(userId).first<{ n: number }>();
  return row?.n ?? 0;
}
