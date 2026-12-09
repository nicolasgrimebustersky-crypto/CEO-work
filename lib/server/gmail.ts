import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { metric } from "@vercel/functions";
import { isAdmin } from "@/lib/auth/roles";
import { asOrgId, DEFAULT_ORG_ID } from "@/lib/org";
import { adminAuth, adminDb } from "./admin";

export const GMAIL_EXPECTED_EMAIL = "solidacreexteriorsllc@gmail.com";
export const GMAIL_COOKIE = "gmail_oauth_binding";
const SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const ALLOWED_SCOPES = new Set(["openid", "email", "https://www.googleapis.com/auth/userinfo.email", SEND_SCOPE]);
const TTL_MS = 10 * 60_000;
const ENV_NAMES = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REDIRECT_URI", "GMAIL_TOKEN_ENCRYPTION_KEY"] as const;

export class GmailError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function configuration() {
  const missing: string[] = ENV_NAMES.filter((name) => !process.env[name]?.trim());
  const key = Buffer.from(process.env.GMAIL_TOKEN_ENCRYPTION_KEY ?? "", "base64");
  if (!missing.includes("GMAIL_TOKEN_ENCRYPTION_KEY") && key.length !== 32) missing.push("GMAIL_TOKEN_ENCRYPTION_KEY");
  const redirectUri = process.env.GMAIL_REDIRECT_URI?.trim() ?? "";
  try {
    const url = new URL(redirectUri);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))
      || url.pathname !== "/api/gmail/callback" || url.search || url.hash || url.username || url.password) throw new Error();
  } catch {
    if (!missing.includes("GMAIL_REDIRECT_URI")) missing.push("GMAIL_REDIRECT_URI");
  }
  return { missing, key, redirectUri, clientId: process.env.GMAIL_CLIENT_ID?.trim() ?? "", clientSecret: process.env.GMAIL_CLIENT_SECRET?.trim() ?? "" };
}

function configured() {
  const config = configuration();
  if (config.missing.length) throw new GmailError("not_configured", "Gmail connection setup is incomplete.");
  return config;
}

function digest(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function connectionRef() { return adminDb().collection("privateGmailConnections").doc(DEFAULT_ORG_ID); }
function encrypt(token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", configured().key, iv);
  cipher.setAAD(Buffer.from(`gmail:${DEFAULT_ORG_ID}:${GMAIL_EXPECTED_EMAIL}:v1`));
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string): string {
  try {
    const [version, iv, tag, ciphertext, extra] = value.split(".");
    if (version !== "v1" || !iv || !tag || !ciphertext || extra) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", configured().key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(`gmail:${DEFAULT_ORG_ID}:${GMAIL_EXPECTED_EMAIL}:v1`));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch { throw new GmailError("reconnect_required", "Reconnect the business Gmail account."); }
}

async function googleJson(url: string, init: RequestInit, operation: "exchange" | "identity" | "refresh" | "send"): Promise<Record<string, unknown>> {
  const started = performance.now();
  let outcome = "error";
  try {
    const response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) {
      if (body.error === "invalid_grant") throw new GmailError("reconnect_required", "Reconnect the business Gmail account.");
      throw new GmailError(operation === "send" ? "send_failed" : "google_failed", operation === "send" ? "Gmail could not confirm delivery. Check Sent before retrying." : "Google could not complete the Gmail connection.");
    }
    outcome = "success";
    return body;
  } catch (error) {
    if (error instanceof GmailError) throw error;
    throw new GmailError(operation === "send" ? "send_uncertain" : "google_unavailable", operation === "send" ? "Gmail did not confirm delivery. Check Sent before retrying." : "Google is unavailable. Try connecting Gmail again.");
  } finally {
    metric("gmail.api.requests", 1, { operation, outcome });
    metric("gmail.api.duration_ms", performance.now() - started, { operation, outcome });
  }
}

export async function getGmailStatus() {
  const config = configuration();
  const base = { configured: config.missing.length === 0, connected: false, email: null as string | null, expectedEmail: GMAIL_EXPECTED_EMAIL, missing: config.missing };
  if (!base.configured) return base;
  try {
    const snapshot = await connectionRef().get();
    const data = snapshot.data();
    if (!snapshot.exists || !data) return base;
    if (data.email !== GMAIL_EXPECTED_EMAIL || data.orgId !== DEFAULT_ORG_ID || typeof data.refreshToken !== "string") return { ...base, error: "reconnect_required" };
    decrypt(data.refreshToken);
    return { ...base, connected: true, email: GMAIL_EXPECTED_EMAIL };
  } catch { return { ...base, error: "connection_unavailable" }; }
}

export async function gmailAuthorizationUrl(uid: string): Promise<{ url: string; cookieValue: string }> {
  const config = configured();
  const state = randomBytes(32).toString("base64url");
  const cookieValue = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const now = Date.now();
  await adminDb().collection("privateGmailOAuthStates").doc(digest(state)).create({
    uid, orgId: DEFAULT_ORG_ID, bindingHash: digest(cookieValue), verifier,
    createdAt: Timestamp.fromMillis(now), expiresAt: Timestamp.fromMillis(now + TTL_MS),
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri,
    response_type: "code", scope: `openid email ${SEND_SCOPE}`, access_type: "offline", prompt: "consent",
    include_granted_scopes: "false", login_hint: GMAIL_EXPECTED_EMAIL, state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }).toString();
  return { url: url.toString(), cookieValue };
}

export async function completeGmailConnection(request: Request): Promise<void> {
  const config = configured();
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const binding = request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${GMAIL_COOKIE}=`))?.slice(GMAIL_COOKIE.length + 1) ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(binding)) throw new GmailError("invalid_state", "The Gmail connection request expired.", 400);
  const stateRef = adminDb().collection("privateGmailOAuthStates").doc(digest(state));
  const saved = await adminDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(stateRef);
    const data = snapshot.data();
    const bindingHash = typeof data?.bindingHash === "string" ? data.bindingHash : "";
    if (!data || !(data.expiresAt instanceof Timestamp) || data.expiresAt.toMillis() < Date.now()
      || data.orgId !== DEFAULT_ORG_ID || bindingHash.length !== 64
      || !timingSafeEqual(Buffer.from(bindingHash), Buffer.from(digest(binding)))) throw new GmailError("invalid_state", "The Gmail connection request expired.", 400);
    transaction.delete(stateRef);
    return data;
  });
  const user = await adminAuth().getUser(saved.uid);
  const profile = await adminDb().collection("users").doc(saved.uid).get();
  if (user.disabled || !isAdmin(user.email) || asOrgId(profile.data()?.orgId) !== DEFAULT_ORG_ID
    || (user.tokensValidAfterTime && Date.parse(user.tokensValidAfterTime) > saved.createdAt.toMillis())) throw new GmailError("not_authorized", "Only the owner can connect Gmail.", 403);
  if (url.searchParams.has("error")) throw new GmailError("consent_denied", "Gmail connection was cancelled.", 400);
  const code = url.searchParams.get("code");
  if (!code || code.length > 4096) throw new GmailError("invalid_callback", "Google did not return a connection code.", 400);
  const tokens = await googleJson("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
    client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri,
    code, code_verifier: saved.verifier, grant_type: "authorization_code",
  }) }, "exchange");
  if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string"
    || typeof tokens.scope !== "string" || (!tokens.scope.split(" ").includes(SEND_SCOPE) || tokens.scope.split(" ").some((scope) => !ALLOWED_SCOPES.has(scope)))) throw new GmailError("scope_required", "Grant Gmail send access and reconnect.", 400);
  const identity = await googleJson("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${tokens.access_token}` } }, "identity");
  if (identity.email !== GMAIL_EXPECTED_EMAIL || identity.email_verified !== true) throw new GmailError("wrong_mailbox", `Connect ${GMAIL_EXPECTED_EMAIL}.`, 400);
  await connectionRef().set({ orgId: DEFAULT_ORG_ID, email: GMAIL_EXPECTED_EMAIL, refreshToken: encrypt(tokens.refresh_token),
    connectedBy: saved.uid, connectedAt: Timestamp.now(), scopes: [SEND_SCOPE] });
}

export async function disconnectGmail(): Promise<void> {
  const ref = connectionRef();
  const snapshot = await ref.get();
  const data = snapshot.data();
  await ref.delete();
  if (typeof data?.refreshToken === "string") {
    try {
      const token = decrypt(data.refreshToken);
      await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10_000) });
    } catch { /* Local access is removed even if Google is temporarily unavailable. */ }
  }
}

export async function sendGmailMessage(raw: string): Promise<{ id: string; threadId?: string }> {
  const config = configured();
  const data = (await connectionRef().get()).data();
  if (!data || data.orgId !== DEFAULT_ORG_ID || data.email !== GMAIL_EXPECTED_EMAIL || typeof data.refreshToken !== "string") throw new GmailError("not_connected", "Connect the business Gmail account first.", 409);
  const tokens = await googleJson("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
    client_id: config.clientId, client_secret: config.clientSecret, refresh_token: decrypt(data.refreshToken), grant_type: "refresh_token",
  }) }, "refresh");
  if (typeof tokens.access_token !== "string" || (typeof tokens.scope === "string" && !tokens.scope.split(" ").includes(SEND_SCOPE))) throw new GmailError("reconnect_required", "Reconnect Gmail and grant send access.");
  // No automatic retry: a timeout can occur after Gmail has accepted delivery.
  const sent = await googleJson(`https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(GMAIL_EXPECTED_EMAIL)}/messages/send`, {
    method: "POST", headers: { Authorization: `Bearer ${tokens.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw }),
  }, "send");
  if (typeof sent.id !== "string") throw new GmailError("send_uncertain", "Gmail did not confirm delivery. Check Sent before retrying.");
  return { id: sent.id, ...(typeof sent.threadId === "string" ? { threadId: sent.threadId } : {}) };
}
