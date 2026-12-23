import { Hono, type Context } from "hono";
import type { AppEnv, Env, User } from "../env";
import { ALL_PERMS, currentUser, rowToUser, TOKEN_TTL, type UserRow } from "../lib/auth";
import { hashPassword, randomId, signToken, verifyPassword, verifyToken } from "../lib/crypto";
import { ApiError, badRequest, forbidden, ok, readJson, unauthorized } from "../lib/http";
import { getSecret, getSettings } from "../lib/settings";
import {
  consumeRecoveryCode,
  countRecoveryCodes,
  createTotpSecret,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  replaceRecoveryCodes,
  totpUri,
  verifyTotpAndAdvance,
  verifyTotpStep,
} from "../lib/totp";
import { invalidateMounts } from "../fs/mounts";

export const VERSION = "0.1.0";

const CHALLENGE_TTL = 300;
const MAX_CHALLENGE_ATTEMPTS = 5;

async function isInitialized(db: D1Database) {
  return !!(await db.prepare("SELECT 1 FROM users LIMIT 1").first());
}

async function findUser(env: Env, id: number) {
  return env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
}

async function issue(env: AppEnv["Bindings"], row: UserRow) {
  const token = await signToken(await getSecret(env), { typ: "access", sub: row.id, v: row.token_version }, TOKEN_TTL);
  return { token, user: rowToUser(row) };
}

function checkCredentials(body: { username?: string; password?: string }) {
  const username = body.username?.trim();
  if (!username || !/^[\w.@-]{2,32}$/.test(username)) throw badRequest("username must be 2-32 letters, digits or . _ @ -");
  if (!body.password || body.password.length < 6) throw badRequest("password must be at least 6 characters");
  return { username, password: body.password };
}

/** Signed-in human user (guests cannot manage credentials or two-factor authentication). */
function member(c: Context<AppEnv>): User {
  const user = currentUser(c);
  if (user.role === "guest") throw forbidden("login required");
  return user;
}

async function requirePasswordRow(env: Env, userId: number, password: unknown): Promise<UserRow> {
  const row = await findUser(env, userId);
  if (!row || !(await verifyPassword(typeof password === "string" ? password : "", row.password))) {
    throw new ApiError(403, "INVALID_CREDENTIALS", "current password is wrong");
  }
  return row;
}

interface ChallengePayload {
  typ?: string;
  sub?: number;
  v?: number;
  jti?: string;
}

/** Start a short-lived, single-use challenge after the password step of a 2FA login. */
async function issueChallenge(env: Env, row: UserRow): Promise<string> {
  const id = randomId(32);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO auth_challenges (id, user_id, expires_at, attempts) VALUES (?, ?, ?, 0)").bind(
      id,
      row.id,
      now + CHALLENGE_TTL * 1000,
    ),
  ]);
  return signToken(await getSecret(env), { typ: "2fa", sub: row.id, v: row.token_version, jti: id }, CHALLENGE_TTL);
}

async function verifyChallenge(env: Env, token: unknown): Promise<{ row: UserRow; challengeId: string }> {
  if (typeof token !== "string" || !token) throw new ApiError(400, "INVALID_CHALLENGE", "verification expired, please sign in again");
  const payload = await verifyToken<ChallengePayload>(await getSecret(env), token);
  if (!payload || payload.typ !== "2fa" || typeof payload.sub !== "number" || typeof payload.jti !== "string") {
    throw new ApiError(400, "INVALID_CHALLENGE", "verification expired, please sign in again");
  }
  const ch = await env.DB.prepare("SELECT id, user_id, expires_at, attempts FROM auth_challenges WHERE id = ?")
    .bind(payload.jti)
    .first<{ id: string; user_id: number; expires_at: number; attempts: number }>();
  if (!ch || ch.user_id !== payload.sub || ch.expires_at <= Date.now()) {
    if (ch) await env.DB.prepare("DELETE FROM auth_challenges WHERE id = ?").bind(ch.id).run();
    throw new ApiError(400, "CHALLENGE_EXPIRED", "verification expired, please sign in again");
  }
  const row = await findUser(env, ch.user_id);
  if (!row || row.disabled || !row.totp_enabled || row.token_version !== payload.v) {
    await env.DB.prepare("DELETE FROM auth_challenges WHERE id = ?").bind(ch.id).run();
    throw new ApiError(400, "INVALID_CHALLENGE", "verification expired, please sign in again");
  }
  const bump = await env.DB.prepare("UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = ? AND attempts < ?")
    .bind(ch.id, MAX_CHALLENGE_ATTEMPTS)
    .run();
  if (!bump.meta.changes) {
    await env.DB.prepare("DELETE FROM auth_challenges WHERE id = ?").bind(ch.id).run();
    throw new ApiError(429, "TOO_MANY_ATTEMPTS", "too many attempts, please sign in again");
  }
  return { row, challengeId: ch.id };
}

async function verifySecondFactor(env: Env, row: UserRow, code: string): Promise<boolean> {
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed.replace(/\s+/g, ""))) {
    if (!row.totp_secret) return false;
    return (await verifyTotpAndAdvance(env, row.id, row.totp_secret, trimmed, row.totp_last_used_step)) !== null;
  }
  return consumeRecoveryCode(env, row.id, trimmed);
}

export const publicRoutes = new Hono<AppEnv>().get("/info", async (c) => {
  const s = await getSettings(c.env);
  return ok(c, { siteTitle: s.siteTitle, siteLogo: s.siteLogo, guestEnabled: s.guestEnabled, webdavEnabled: s.webdavEnabled, s3Enabled: s.s3Enabled, initialized: await isInitialized(c.env.DB), version: VERSION });
});

export const authRoutes = new Hono<AppEnv>()
  .post("/setup", async (c) => {
    if (await isInitialized(c.env.DB)) throw new ApiError(409, "ALREADY_INITIALIZED", "setup has already been completed");
    const { username, password } = checkCredentials(await readJson(c));
    const now = Date.now();
    const stmts = [
      c.env.DB.prepare(
        "INSERT INTO users (username, password, role, base_path, perms, created_at) SELECT ?, ?, 'admin', '/', ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)",
      ).bind(username, await hashPassword(password), JSON.stringify(ALL_PERMS), now),
    ];
    if (c.env.BUCKET) {
      stmts.push(
        c.env.DB.prepare(
          "INSERT OR IGNORE INTO mounts (id, path, driver, config, remark, updated_at) VALUES (?, '/', 'r2', ?, 'Default storage', ?)",
        ).bind(randomId(12), JSON.stringify({ binding: "BUCKET", prefix: "" }), now),
      );
    }
    const [res] = await c.env.DB.batch(stmts);
    if (!res.meta.changes) throw new ApiError(409, "ALREADY_INITIALIZED", "setup has already been completed");
    invalidateMounts();
    const row = await c.env.DB.prepare("SELECT * FROM users WHERE username = ?").bind(username).first<UserRow>();
    return ok(c, await issue(c.env, row!));
  })

  .post("/login", async (c) => {
    const body = await readJson<{ username?: string; password?: string }>(c);
    const row = await c.env.DB.prepare("SELECT * FROM users WHERE username = ?").bind(body.username?.trim() ?? "").first<UserRow>();
    // Always run a hash to keep timing uniform for unknown users.
    const valid = await verifyPassword(body.password ?? "", row?.password ?? "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$x");
    if (!row || !valid) throw new ApiError(401, "INVALID_CREDENTIALS", "wrong username or password");
    if (row.disabled) throw new ApiError(403, "DISABLED", "this account is disabled");
    if (row.totp_enabled) {
      return ok(c, { twoFactorRequired: true, challengeToken: await issueChallenge(c.env, row) });
    }
    return ok(c, await issue(c.env, row));
  })

  .post("/2fa/verify", async (c) => {
    const body = await readJson<{ challengeToken?: unknown; code?: string }>(c);
    const { row } = await verifyChallenge(c.env, body.challengeToken);
    const usedRecovery = !/^\d{6}$/.test((body.code ?? "").trim().replace(/\s+/g, ""));
    if (!(await verifySecondFactor(c.env, row, body.code ?? ""))) {
      throw new ApiError(401, "INVALID_CODE", "invalid verification code");
    }
    await c.env.DB.prepare("DELETE FROM auth_challenges WHERE user_id = ?").bind(row.id).run();
    const issued = await issue(c.env, row);
    return ok(c, usedRecovery ? { ...issued, recoveryCodesRemaining: await countRecoveryCodes(c.env, row.id) } : issued);
  })

  .get("/me", (c) => ok(c, { user: currentUser(c) }))

  .get("/2fa", async (c) => {
    const user = member(c);
    const row = await findUser(c.env, user.id);
    if (!row) throw forbidden("login required");
    return ok(c, {
      enabled: !!row.totp_enabled,
      recoveryCodesRemaining: row.totp_enabled ? await countRecoveryCodes(c.env, user.id) : 0,
    });
  })

  .post("/2fa/setup", async (c) => {
    const user = member(c);
    const body = await readJson<{ password?: string }>(c);
    const row = await requirePasswordRow(c.env, user.id, body.password);
    if (row.totp_enabled) throw new ApiError(409, "ALREADY_ENABLED", "two-factor authentication is already enabled");
    const secret = createTotpSecret();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_last_used_step = NULL WHERE id = ?").bind(
        await encryptTotpSecret(c.env, secret),
        user.id,
      ),
      c.env.DB.prepare("DELETE FROM totp_recovery_codes WHERE user_id = ?").bind(user.id),
    ]);
    const issuer = (await getSettings(c.env)).siteTitle || "cf-pan";
    return ok(c, { secret, otpauthUri: totpUri(secret, row.username, issuer) });
  })

  .post("/2fa/enable", async (c) => {
    const user = member(c);
    const body = await readJson<{ password?: string; code?: string }>(c);
    const row = await requirePasswordRow(c.env, user.id, body.password);
    if (row.totp_enabled) throw new ApiError(409, "ALREADY_ENABLED", "two-factor authentication is already enabled");
    if (!row.totp_secret) throw badRequest("start two-factor setup first");
    const secret = await decryptTotpSecret(c.env, row.totp_secret);
    if (!secret) throw badRequest("start two-factor setup first");
    if (verifyTotpStep(secret, body.code ?? "", null) === null) {
      throw new ApiError(400, "INVALID_CODE", "invalid verification code");
    }
    const recoveryCodes = generateRecoveryCodes();
    const hashes = await Promise.all(recoveryCodes.map(hashRecoveryCode));
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET totp_enabled = 1, totp_last_used_step = NULL, token_version = token_version + 1 WHERE id = ?").bind(user.id),
      c.env.DB.prepare("DELETE FROM totp_recovery_codes WHERE user_id = ?").bind(user.id),
      ...hashes.map((hash) => c.env.DB.prepare("INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES (?, ?)").bind(user.id, hash)),
      c.env.DB.prepare("DELETE FROM auth_challenges WHERE user_id = ?").bind(user.id),
    ]);
    const fresh = await findUser(c.env, user.id);
    return ok(c, { token: (await issue(c.env, fresh!)).token, recoveryCodes });
  })

  .post("/2fa/disable", async (c) => {
    const user = member(c);
    const body = await readJson<{ password?: string; code?: string }>(c);
    const row = await requirePasswordRow(c.env, user.id, body.password);
    if (!row.totp_enabled || !row.totp_secret) throw badRequest("two-factor authentication is not enabled");
    if (!(await verifySecondFactor(c.env, row, body.code ?? ""))) {
      throw new ApiError(400, "INVALID_CODE", "invalid verification code");
    }
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_last_used_step = NULL, token_version = token_version + 1 WHERE id = ?").bind(
        user.id,
      ),
      c.env.DB.prepare("DELETE FROM totp_recovery_codes WHERE user_id = ?").bind(user.id),
      c.env.DB.prepare("DELETE FROM auth_challenges WHERE user_id = ?").bind(user.id),
    ]);
    const fresh = await findUser(c.env, user.id);
    return ok(c, { token: (await issue(c.env, fresh!)).token });
  })

  .post("/2fa/recovery-codes", async (c) => {
    const user = member(c);
    const body = await readJson<{ password?: string; code?: string }>(c);
    const row = await requirePasswordRow(c.env, user.id, body.password);
    if (!row.totp_enabled || !row.totp_secret) throw badRequest("two-factor authentication is not enabled");
    if ((await verifyTotpAndAdvance(c.env, row.id, row.totp_secret, body.code ?? "", row.totp_last_used_step)) === null) {
      throw new ApiError(400, "INVALID_CODE", "invalid verification code");
    }
    const recoveryCodes = generateRecoveryCodes();
    await replaceRecoveryCodes(c.env, user.id, recoveryCodes);
    return ok(c, { recoveryCodes });
  })

  .post("/password", async (c) => {
    const user = currentUser(c);
    if (user.role === "guest") throw unauthorized();
    const { oldPassword, newPassword } = await readJson<{ oldPassword?: string; newPassword?: string }>(c);
    const row = await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first<UserRow>();
    if (!row || !(await verifyPassword(oldPassword ?? "", row.password))) throw new ApiError(403, "INVALID_CREDENTIALS", "current password is wrong");
    if (!newPassword || newPassword.length < 6) throw badRequest("password must be at least 6 characters");
    // Bumping token_version signs out every other session.
    await c.env.DB.prepare("UPDATE users SET password = ?, token_version = token_version + 1 WHERE id = ?")
      .bind(await hashPassword(newPassword), user.id)
      .run();
    // Hand the caller a fresh token so this session survives.
    const fresh = await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first<UserRow>();
    return ok(c, { token: (await issue(c.env, fresh!)).token });
  });
