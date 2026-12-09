import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { register } from "node:module";
import { Timestamp } from "firebase-admin/firestore";

// Isolate the real OAuth and encryption implementation from Google and Firestore.
const loader = `import ts from ${JSON.stringify(import.meta.resolve("typescript"))};
import {readFile} from "node:fs/promises";
export async function load(u,c,n) {
  if (u.endsWith("/lib/server/auth.ts")) return {format:"module",source:ts.transpileModule(await readFile(new URL(u),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText,shortCircuit:true};
  return n(u,c);
}
export async function resolve(s,c,n) {
  if (s === 'server-only' || s === '@vercel/functions') return {url:'data:text/javascript,'+encodeURIComponent('export function metric() {}'),shortCircuit:true};
  if (s === './admin' && c.parentURL?.includes('/lib/server/')) return {url:'data:text/javascript,'+encodeURIComponent('export function adminDb(){return globalThis.__gmailTest.db} export function adminAuth(){return globalThis.__gmailTest.auth} export const isAdminConfigured=true; export function serviceAccountProblem(){return \"test admin unavailable\"}'),shortCircuit:true};
  return n(s,c);
}`;
register(`data:text/javascript,${encodeURIComponent(loader)}`, import.meta.url);
const gmail = await import("../lib/server/gmail.ts");
const { DEFAULT_ORG_ID } = await import("../lib/org.ts");
const { ADMIN_EMAIL } = await import("../lib/auth/roles.ts");
const { OTP_CLAIM } = await import("../lib/otp.ts");
const store = new Map();
const calls = [];
const originalFetch = globalThis.fetch;
const key = Buffer.alloc(32, 7).toString("base64");
function ref(collection, id) {
  const path = `${collection}/${id}`;
  return {
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    create: async (data) => { assert.ok(!store.has(path)); store.set(path, data); },
    set: async (data) => store.set(path, data),
    delete: async () => store.delete(path),
    path,
  };
}
const db = {
  collection: (name) => ({ doc: (id) => ref(name, id) }),
  runTransaction: async (fn) => fn({ get: (r) => r.get(), delete: (r) => r.delete() }),
};
const owner = { email: ADMIN_EMAIL, disabled: false };
globalThis.__gmailTest = { db, auth: { getUser: async () => owner, verifyIdToken: async () => ({ uid: "owner-uid", email: ADMIN_EMAIL, auth_time: 123, [OTP_CLAIM]: [123] }) } };
beforeEach(() => {
  store.clear(); calls.length = 0; owner.disabled = false; owner.email = ADMIN_EMAIL;
  Object.assign(process.env, { GMAIL_CLIENT_ID: "test-client", GMAIL_CLIENT_SECRET: "test-client-secret", GMAIL_REDIRECT_URI: "https://app.example/api/gmail/callback", GMAIL_TOKEN_ENCRYPTION_KEY: key });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes("userinfo")) return Response.json({ email: gmail.GMAIL_EXPECTED_EMAIL, email_verified: true });
    if (url.includes("messages/send")) return Response.json({ id: "sent-id", threadId: "thread-id" });
    return Response.json({ access_token: "access-value", refresh_token: "refresh-value", scope: "openid email https://www.googleapis.com/auth/gmail.send" });
  };
});
process.on("exit", () => { globalThis.fetch = originalFetch; delete globalThis.__gmailTest; });
async function start() {
  const result = await gmail.gmailAuthorizationUrl("owner-uid");
  const url = new URL(result.url);
  const callback = `https://app.example/api/gmail/callback?state=${url.searchParams.get("state")}&code=code-value`;
  return { ...result, url, request: (cookie = result.cookieValue) => new Request(callback, { headers: { cookie: `${gmail.GMAIL_COOKIE}=${cookie}` } }) };
}

test("OAuth asks for send-only access, offline consent and PKCE; stores hashed state and binding", async () => {
  const started = await start();
  const params = started.url.searchParams;
  assert.equal(params.get("scope"), "openid email https://www.googleapis.com/auth/gmail.send");
  assert.equal(params.get("access_type"), "offline");
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("login_hint"), "solidacreexteriorsllc@gmail.com");
  assert.equal(params.get("include_granted_scopes"), "false");
  const [path, data] = [...store.entries()][0];
  assert.ok(!path.includes(params.get("state")));
  assert.notEqual(data.bindingHash, started.cookieValue);
  assert.equal(data.orgId, DEFAULT_ORG_ID);
  assert.equal(data.uid, "owner-uid");
  assert.ok(data.expiresAt.toMillis() - Date.now() <= 600000);
});

test("state is cookie-bound, expires and is consumed exactly once", async () => {
  const started = await start();
  await assert.rejects(gmail.completeGmailConnection(started.request("x".repeat(43))), { code: "invalid_state" });
  await gmail.completeGmailConnection(started.request());
  await assert.rejects(gmail.completeGmailConnection(started.request()), { code: "invalid_state" });
  const expired = await start();
  const [, state] = [...store.entries()].find(([path]) => path.startsWith("privateGmailOAuthStates/"));
  state.expiresAt = Timestamp.fromMillis(Date.now() - 1);
  await assert.rejects(gmail.completeGmailConnection(expired.request()), { code: "invalid_state" });
});

test("wrong mailbox, unverified mailbox, missing send grant and disabled owner cannot connect", async () => {
  for (const failure of ["wrong", "unverified", "scope", "broad_scope", "disabled"]) {
    const started = await start();
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (url.includes("userinfo")) return Response.json({ email: failure === "wrong" ? "solidacreexteriors@gmail.com" : gmail.GMAIL_EXPECTED_EMAIL, email_verified: failure !== "unverified" });
      if (failure === "broad_scope") return Response.json({ access_token: "access", refresh_token: "refresh", scope: "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly" });
      if (failure === "scope") return Response.json({ access_token: "access", refresh_token: "refresh", scope: "openid email" });
      return previousFetch(url, init);
    };
    owner.disabled = failure === "disabled";
    await assert.rejects(gmail.completeGmailConnection(started.request()), { code: failure === "disabled" ? "not_authorized" : (failure === "scope" || failure === "broad_scope") ? "scope_required" : "wrong_mailbox" });
    assert.equal(store.has(`privateGmailConnections/${DEFAULT_ORG_ID}`), false);
    globalThis.fetch = previousFetch;
    owner.disabled = false;
  }
});

test("refresh token is encrypted, status exposes no tokens and send refreshes server-side", async () => {
  const started = await start();
  await gmail.completeGmailConnection(started.request());
  const saved = store.get(`privateGmailConnections/${DEFAULT_ORG_ID}`);
  assert.ok(!JSON.stringify(saved).includes("refresh-value"));
  assert.ok(saved.refreshToken.startsWith("v1."));
  assert.deepEqual(await gmail.sendGmailMessage("encoded-message"), { id: "sent-id", threadId: "thread-id" });
  assert.equal(calls.filter((call) => call.url.includes("messages/send")).length, 1);
  const status = await gmail.getGmailStatus();
  assert.equal(status.connected, true);
  assert.ok(!JSON.stringify(status).includes("token"));
  saved.refreshToken = saved.refreshToken.slice(0, -3) + "abc";
  await assert.rejects(gmail.sendGmailMessage("encoded-message"), { code: "reconnect_required" });
});

test("failed Gmail send is never automatically retried and provider details are redacted", async () => {
  const started = await start();
  await gmail.completeGmailConnection(started.request());
  const previousFetch = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async (url, init) => {
    if (url.includes("messages/send")) { sends++; return Response.json({ error: "secret-provider-detail" }, { status: 500 }); }
    return previousFetch(url, init);
  };
  await assert.rejects(gmail.sendGmailMessage("encoded-message"), (error) => error.code === "send_failed" && !error.message.includes("secret-provider-detail"));
  assert.equal(sends, 1);
});

test("disconnect removes local credentials even if revocation is unavailable", async () => {
  const started = await start();
  await gmail.completeGmailConnection(started.request());
  globalThis.fetch = async () => { throw new Error("offline"); };
  await gmail.disconnectGmail();
  assert.equal((await gmail.getGmailStatus()).connected, false);
});

test("missing or malformed setup reports variable names only", async () => {
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = "too-short";
  process.env.GMAIL_REDIRECT_URI = "https://evil.example/not-callback";
  const status = await gmail.getGmailStatus();
  assert.equal(status.configured, false);
  assert.deepEqual(status.missing.sort(), ["GMAIL_REDIRECT_URI", "GMAIL_TOKEN_ENCRYPTION_KEY"]);
  await assert.rejects(gmail.gmailAuthorizationUrl("owner"), { code: "not_configured" });
});

test("a send timeout has an uncertain result and is never retried", async () => {
  const started = await start();
  await gmail.completeGmailConnection(started.request());
  const previousFetch = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async (url, init) => {
    if (url.includes("messages/send")) { sends++; throw new DOMException("Timed out", "TimeoutError"); }
    return previousFetch(url, init);
  };
  await assert.rejects(gmail.sendGmailMessage("encoded-message"), { code: "send_uncertain" });
  assert.equal(sends, 1);
});

test("callback redirects only to fixed email page and clears secure binding without reflecting query", async () => {
  const previousMode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const { GET } = await import("../app/api/gmail/callback/route.ts");
    const response = await GET(new Request("https://app.example/api/gmail/callback?error=access_denied&code=secret-code&returnTo=https://evil.example"));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/emails?gmail=error&reason=invalid_state");
    assert.match(response.headers.get("set-cookie"), /HttpOnly; SameSite=Lax; Max-Age=0; Secure/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.ok(![...response.headers.values()].join(" ").includes("secret-code"));
    assert.equal(await response.text(), "");
  } finally {
    if (previousMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousMode;
  }
});

test("native status and disconnect routes expose CORS preflights and authenticated responses", async () => {
  const statusRoute = await import("../app/api/gmail/status/route.ts");
  const disconnectRoute = await import("../app/api/gmail/disconnect/route.ts");
  for (const route of [statusRoute, disconnectRoute]) {
    const response = route.OPTIONS(new Request("https://app.example/api/gmail/status", { method: "OPTIONS", headers: { origin: "capacitor://localhost", "access-control-request-method": "GET", "access-control-request-headers": "authorization,content-type" } }));
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "capacitor://localhost");
    assert.match(response.headers.get("access-control-allow-headers"), /Authorization/);
    const forbidden = route.OPTIONS(new Request("https://app.example/api/gmail/status", { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
    assert.equal(forbidden.headers.get("access-control-allow-origin"), null);
  }
  for (const handler of [statusRoute.GET, disconnectRoute.POST]) {
    const unauthorized = await handler(new Request("https://app.example/api/gmail/status", { headers: { origin: "capacitor://localhost" } }));
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("access-control-allow-origin"), "capacitor://localhost");
    assert.deepEqual(await unauthorized.json(), { error: "Missing bearer token." });
    const authorized = await handler(new Request("https://app.example/api/gmail/status", { headers: { origin: "capacitor://localhost", authorization: "Bearer fixture-session" } }));
    assert.equal(authorized.status, 200);
    assert.equal(authorized.headers.get("access-control-allow-origin"), "capacitor://localhost");
    assert.ok(!JSON.stringify(await authorized.json()).includes("refresh-value"));
  }
});
