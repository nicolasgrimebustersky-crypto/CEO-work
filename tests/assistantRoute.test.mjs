import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";

let caller;
let result;
let rateLimitError;
const requests = [];
const makeMock = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const access = {
  requireCrew() {
    if (!caller) throw new access.ApiError(401, "Sign in.");
    return caller;
  },
  ApiError: class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  },
  consumeRateLimit() {
    if (rateLimitError) throw new access.ApiError(429, "Too many requests.");
  },
  create(input) {
    requests.push(input);
    return result;
  },
};

globalThis.__assistantRouteTest = access;
const mocks = new Map([
  ["@google/genai", "export class GoogleGenAI { interactions = { create: globalThis.__assistantRouteTest.create }; }"],
  ["@/lib/server/auth", "export const { ApiError, requireCrew } = globalThis.__assistantRouteTest; export function errorResponse(error) { return Response.json({ error: error.message }, { status: error.status ?? 500 }); }"],
  ["@/lib/server/rateLimit", "export const { consumeRateLimit } = globalThis.__assistantRouteTest;"],
  ["server-only", "export {};"],
]);
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = mocks.get(specifier);
    return source ? { url: makeMock(source), shortCircuit: true } : nextResolve(specifier, context);
  },
});
const { POST, OPTIONS } = await import("../app/api/assistant/route.ts");
hook.deregister();

beforeEach(() => {
  caller = { uid: "crew", email: "crew@example.test" };
  result = { status: "completed", output_text: "jobs" };
  rateLimitError = false;
  requests.length = 0;
  process.env.GEMINI_API_KEY = "test-credential";
  delete process.env.VERCEL_ENV;
  delete process.env.GEMINI_ASSISTANT_ENABLED;
});

const send = (body) => POST(new Request("https://app.example/api/assistant", {
  method: "POST",
  body: JSON.stringify(body),
}));

test("the assistant route rejects unauthenticated callers, private payloads, and rate limit failures before contacting Gemini", async () => {
  caller = undefined;
  assert.equal((await send({ words: ["jobs"] })).status, 401);
  caller = { uid: "crew", email: "crew@example.test" };
  assert.equal((await send({ words: ["jobs", "marta@example.test"] })).status, 400);
  rateLimitError = true;
  assert.equal((await send({ words: ["jobs"] })).status, 429);
  assert.equal(requests.length, 0);
});

test("production requires the explicit Gemini switch and missing configuration leaves local commands usable", async () => {
  process.env.VERCEL_ENV = "production";
  assert.deepEqual(await (await send({ words: ["jobs"] })).json(), { destination: null, available: false });
  process.env.GEMINI_ASSISTANT_ENABLED = "true";
  delete process.env.GEMINI_API_KEY;
  assert.deepEqual(await (await send({ words: ["jobs"] })).json(), { destination: null, available: false });
  assert.equal(requests.length, 0);
});

test("Gemini can return a permitted screen and never receives tools, records, or the raw request", async () => {
  const response = await send({ words: ["review", "jobs"], raw: "Marta at 123 Oak Avenue" });
  assert.deepEqual(await response.json(), { destination: "jobs", available: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].store, false);
  assert.equal(requests[0].tools, undefined);
  assert.equal(JSON.stringify(requests[0]).includes("Marta"), false);
  assert.deepEqual(JSON.parse(requests[0].input).words, ["review", "jobs"]);
});

test("model output cannot navigate to owner screens, external URLs, or commands", async () => {
  for (const output of ["emails", "https://example.test", "delete_all_customers"]) {
    result = { status: "completed", output_text: output };
    assert.deepEqual(await (await send({ words: ["show", "email"] })).json(), { destination: null, available: true });
  }
  caller = { uid: "owner", email: "solidacreexteriorsllc@gmail.com" };
  result = { status: "completed", output_text: "emails" };
  assert.deepEqual(await (await send({ words: ["show", "email"] })).json(), { destination: "emails", available: true });
});

test("the assistant API accepts the native client's CORS preflight", () => {
  const response = OPTIONS(new Request("https://app.example/api/assistant", {
    method: "OPTIONS",
    headers: { origin: "capacitor://localhost" },
  }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "capacitor://localhost");
});
