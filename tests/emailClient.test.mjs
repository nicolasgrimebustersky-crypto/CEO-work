import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Exercise the browser transport with a fake Firebase session and HTTP server.
// No Gmail credentials, customer data, or real send endpoint are used.
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/lib/emailClient.ts")) {
      const source = {
        "@/lib/apiBase": 'export const apiUrl = path => "https://crm.example.test" + path;',
        "@/lib/demo/enabled": 'export const isDemoMode = false;',
        "@/lib/firebase": 'export const getFirebaseAuth = () => globalThis.__emailTestAuth;',
      }[specifier];
      if (source) return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { emailApi } = await import("../lib/emailClient.ts");
hook.deregister();

test("native API calls carry bearer authentication without cross-origin cookies", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.__emailTestAuth = { currentUser: { getIdToken: async () => "test-token" } };
  let observed;
  globalThis.fetch = async (url, options) => {
    observed = { url, options };
    return { ok: true, json: async () => ({ draft: { id: "saved-1", customerId: "commercial-1" } }) };
  };
  try {
    const result = await emailApi("/api/email/drafts", "POST", { customerId: "commercial-1", subject: "Property maintenance", body: "Hello" });
    assert.equal(result.draft.id, "saved-1");
    assert.equal(observed.url, "https://crm.example.test/api/email/drafts");
    assert.equal(observed.options.credentials, "same-origin");
    assert.equal(observed.options.headers.Authorization, "Bearer test-token");
    assert.equal(JSON.parse(observed.options.body).customerId, "commercial-1");
  } finally { globalThis.fetch = originalFetch; delete globalThis.__emailTestAuth; }
});

test("recipient validation and ambiguous-send errors stay visible to the composer", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.__emailTestAuth = { currentUser: { getIdToken: async () => "test-token" } };
  try {
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: "The selected commercial client needs a valid email address." }) });
    await assert.rejects(emailApi("/api/email/send", "POST", { draftId: "saved-1" }), /commercial client needs a valid email/);
    globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => ({ error: "Email delivery could not be confirmed. Check Gmail Sent." }) });
    await assert.rejects(emailApi("/api/email/send", "POST", { draftId: "saved-1" }), /could not be confirmed/);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ drafts: [{ id: "saved-1", status: "uncertain" }] }) });
    const refreshed = await emailApi("/api/email/drafts");
    assert.equal(refreshed.drafts[0].status, "uncertain");
  } finally { globalThis.fetch = originalFetch; delete globalThis.__emailTestAuth; }
});

test("signed-out callers cannot call the mail API", async () => {
  globalThis.__emailTestAuth = { currentUser: null };
  try { await assert.rejects(emailApi("/api/email/drafts"), /Sign in/); }
  finally { delete globalThis.__emailTestAuth; }
});
