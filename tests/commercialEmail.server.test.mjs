import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { register } from "node:module";
import { fakeServiceAccountB64 } from "./helpers/fakeServiceAccount.mjs";

register("./helpers/serverAuthLoader.mjs", import.meta.url);

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Run only against the Firestore emulator; this test writes drafts and customers.");
// Node runs the server test files concurrently. automationRun.server clears
// its project's customers before each test, so email fixtures need their own
// emulator namespace rather than sharing demo-grimebusters-views.
process.env.FIREBASE_SERVICE_ACCOUNT_KEY = fakeServiceAccountB64("demo-grimebusters-email");

const { adminDb } = await import("@/lib/server/admin.ts");
const { GmailError } = await import("@/lib/server/gmail.ts");
const { saveEmailDraft, listEmailDrafts, sendEmailDraft: realSendEmailDraft, deleteEmailDraft, buildCommercialMime, readEmailJson } = await import("@/lib/server/commercialEmail.ts");
const sendEmailDraft = (caller, id, request, sender) => realSendEmailDraft(caller, id, request, sender, async () => true);
const caller = { uid: "email-test-owner", displayName: "Test Owner", email: "owner@example.com", authTime: 1 };
const other = { ...caller, uid: "other-owner" };

async function given(extra = {}) {
  const ref = adminDb().collection("customers").doc();
  await ref.set({ orgId: "grime-busters", propertyType: "commercial", status: "customer", email: "property@example.com", ...extra });
  return ref.id;
}
async function draft(customerId) {
  return saveEmailDraft(caller, { customerId, subject: "Exterior maintenance", body: "Hello, property manager." });
}

describe("commercial email safeguards", () => {
  test("history returns the newest 200 rather than the first document ids", async () => {
    const historyOwner = { ...caller, uid: "email-history-owner" };
    const batch = adminDb().batch();
    for (let i = 0; i < 205; i++) {
      const ref = adminDb().collection("privateEmailDrafts").doc(`history-${String(i).padStart(3, "0")}`);
      batch.set(ref, { ownerUid: historyOwner.uid, orgId: "grime-busters", customerId: "history-client", subject: `Email ${i}`, body: "Hello", status: "draft", updatedAt: new Date(1_700_000_000_000 + i * 1000).toISOString() });
    }
    await batch.commit();
    const rows = await listEmailDrafts(historyOwner);
    assert.equal(rows.length, 200);
    assert.equal(rows[0].id, "history-204");
    assert.equal(rows[199].id, "history-005");
  });

  test("credential failures before the send endpoint leave a recoverable failed draft", async () => {
    const d = await draft(await given());
    await assert.rejects(sendEmailDraft(caller, d.id, undefined, async () => { throw new GmailError("reconnect_required", "Expired token"); }), /was not sent/);
    assert.equal((await adminDb().collection("privateEmailDrafts").doc(d.id).get()).data().status, "failed");
    assert.equal((await saveEmailDraft(caller, d)).status, "draft");
  });

  test("a disconnected Gmail account leaves the draft editable", async () => {
    const d = await draft(await given());
    let called = false;
    await assert.rejects(realSendEmailDraft(caller, d.id, undefined, async () => { called = true; return { id: "forbidden" }; }, async () => false), /Connect the business Gmail/);
    assert.equal(called, false);
    assert.equal((await adminDb().collection("privateEmailDrafts").doc(d.id).get()).data().status, "draft");
  });
  test("an explicit saved draft sends once even with concurrent requests", async () => {
    const d = await draft(await given());
    let sends = 0;
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    const sender = async () => { sends++; await wait; return { id: "gmail-concurrent-test" }; };
    const first = sendEmailDraft(caller, d.id, undefined, sender);
    while (!sends) await new Promise((resolve) => setTimeout(resolve, 5));
    await assert.rejects(sendEmailDraft(caller, d.id, undefined, sender), /already submitted/);
    release();
    assert.equal((await first).status, "sent");
    assert.equal((await sendEmailDraft(caller, d.id, undefined, sender)).id, "gmail-concurrent-test");
    assert.equal(sends, 1);
    const customer = await adminDb().collection("customers").doc(d.customerId).get();
    assert.equal(customer.data().notes.length, 1);
    assert.equal(customer.data().notes[0].kind, "email_out");
  });

  test("ambiguous delivery remains locked and cannot be edited, deleted or sent again", async () => {
    const d = await draft(await given());
    let sends = 0;
    const sender = async () => { sends++; throw new Error("timeout after provider accepted"); };
    await assert.rejects(sendEmailDraft(caller, d.id, undefined, sender), /could not be confirmed/);
    assert.equal((await adminDb().collection("privateEmailDrafts").doc(d.id).get()).data().status, "uncertain");
    await assert.rejects(sendEmailDraft(caller, d.id, undefined, sender), /already submitted/);
    await assert.rejects(saveEmailDraft(caller, { ...d, body: "Changed" }), /cannot be edited/);
    await assert.rejects(deleteEmailDraft(caller, d.id), /cannot be deleted/);
    assert.equal(sends, 1);
  });

  test("timeline failure preserves the successful receipt and never resends", async () => {
    const d = await draft(await given());
    let sends = 0;
    const sender = async () => {
      sends++;
      await adminDb().collection("customers").doc(d.customerId).delete();
      return { id: "gmail-sent-without-timeline" };
    };
    const result = await sendEmailDraft(caller, d.id, undefined, sender);
    assert.equal(result.status, "sent");
    assert.match(result.warning, /timeline/);
    const receipt = await sendEmailDraft(caller, d.id, undefined, sender);
    assert.equal(receipt.id, "gmail-sent-without-timeline");
    assert.equal(sends, 1);
  });

  test("another uid cannot list, edit, delete or send the owner's draft", async () => {
    const d = await draft(await given());
    assert.equal((await listEmailDrafts(other)).some((item) => item.id === d.id), false);
    await assert.rejects(saveEmailDraft(other, d), /not found/);
    await assert.rejects(deleteEmailDraft(other, d.id), /not found/);
    await assert.rejects(sendEmailDraft(other, d.id, undefined, async () => { throw new Error("must never send"); }), /not found/);
  });

  test("recipient comes only from customer record and is revalidated on send", async () => {
    const d = await draft(await given());
    await adminDb().collection("customers").doc(d.customerId).update({ email: "new-property@example.com" });
    let raw;
    await sendEmailDraft(caller, d.id, undefined, async (value) => { raw = value; return { id: "gmail-new-address" }; });
    assert.match(Buffer.from(raw, "base64url").toString("utf8"), /To: new-property@example.com\r\n/);
    for (const fields of [{ propertyType: "residential" }, { orgId: "other-org" }, { status: "do_not_knock" }, { email: "a@example.com,b@example.com" }]) {
      const customerId = await given();
      const pending = await draft(customerId);
      await adminDb().collection("customers").doc(customerId).update(fields);
      let called = false;
      await assert.rejects(sendEmailDraft(caller, pending.id, undefined, async () => { called = true; return { id: "forbidden" }; }));
      assert.equal(called, false);
    }
  });

  test("MIME preserves Unicode content and rejects header injection", () => {
    const subject = "Seasonal care — café 🌳 ".repeat(6);
    const body = "Hello 🌳\n\nSolid Acre Exteriors";
    const mime = Buffer.from(buildCommercialMime("client@example.com", subject, body, "safe-id"), "base64url").toString("utf8");
    assert.match(mime, /From: Solid Acre Exteriors <solidacreexteriorsllc@gmail.com>/);
    const [headers, encoded] = mime.split("\r\n\r\n");
    assert.equal(Buffer.from(encoded.replaceAll("\r\n", ""), "base64").toString("utf8"), body);
    const encodedSubject = headers.slice(headers.indexOf("Subject: ") + 9, headers.indexOf("\r\nMessage-ID:"));
    const decodedSubject = [...encodedSubject.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((match) => Buffer.from(match[1], "base64").toString("utf8")).join("");
    assert.equal(decodedSubject, subject.trim());
    assert.throws(() => buildCommercialMime("a@example.com\r\nBcc:b@example.com", "Hi", body, "safe-id"));
    assert.throws(() => buildCommercialMime("a@example.com", "Hi\nBcc:b@example.com", body, "safe-id"));
  });

  test("JSON stream enforces the real byte limit", async () => {
    await assert.rejects(readEmailJson(new Request("https://example.com", { method: "POST", body: JSON.stringify({ body: "a".repeat(100_000) }) })), /too large/);
    assert.deepEqual(await readEmailJson(new Request("https://example.com", { method: "POST", body: '{"draftId":"one"}' })), { draftId: "one" });
  });
});
