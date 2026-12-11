import assert from "node:assert/strict";
import { test } from "node:test";

import {
  incomingTextsReply,
  parseAssistantBusinessRead,
  taxSnapshotReply,
  taxSnapshotYear,
} from "../lib/assistantBusinessReads.ts";

const now = new Date(2026, 11, 10, 15, 30);
const at = (day, hour = 0, month = 11, year = 2026) => ({
  toMillis: () => new Date(year, month, day, hour).getTime(),
});
const note = (id, kind, stamp, text) => ({ id, kind, text, createdAt: stamp, authorName: "Test Client" });
const source = (notes) => [{ id: "demo/client", firstName: "Test", lastName: "Client", notes }];

test("understands everyday questions for incoming SMS and bookkeeping, including the reported wording", () => {
  for (const [question, period] of [
    ["what texts have come in today", "today"], ["Who texted us today?", "today"],
    ["Show what replies came through yesterday", "yesterday"], ["What texts did we receive last week?", "last_week"],
    ["Any incoming texts this week?", "this_week"], ["any new texts", "today"], ["Text messages received today", "today"],
  ]) {
    assert.deepEqual(parseAssistantBusinessRead(question), { kind: "incoming_texts", period }, question);
  }
  for (const [question, year] of [
    ["whats my tax return looking like", "this_year"], ["How are my taxes looking this year?", "this_year"],
    ["How is my tax return looking for 2025?", 2025], ["Show my tax snapshot for last year", "last_year"],
  ]) {
    assert.deepEqual(parseAssistantBusinessRead(question), { kind: "tax_snapshot", year }, question);
  }
  assert.equal(taxSnapshotYear({ kind: "tax_snapshot", year: "last_year" }, now), 2025);
});

test("abstains from outgoing, destructive, named, ambiguous or unsupported requests", () => {
  for (const question of [
    "What texts we just sent today?", "Delete all incoming texts today", "What texts did Terry send us today?", "Text Terry now",
    "What texts came in today or yesterday?", "What texts came in last month?", "Who texted our team chat today?",
    "File my tax return for 2026", "Is my tax return accepted?", "When is my tax return due?",
    "Compare my tax returns for 2024 and 2025", "What is my sales tax return looking like?",
  ]) {
    assert.equal(parseAssistantBusinessRead(question), null, question);
  }
});

test("returns inbound-only SMS for the selected local date, including unknown senders", () => {
  const customers = source([
    note("before", "sms_in", at(9, 23), "Yesterday only"), note("start", "sms_in", at(10), "At midnight"),
    note("out", "sms_out", at(10, 9), "Outgoing only"), note("other", "note", at(10, 10), "Private note"),
    note("last", "sms_in", at(10, 12), "Most recent client message"), note("future", "sms_in", at(10, 16), "Future only"),
  ]);
  const unknown = [{ id: "unmatched", from: "+15550102040", body: "Unmatched message", receivedAt: at(10, 11) }];
  const reply = incomingTextsReply({ kind: "incoming_texts", period: "today" }, customers, unknown, now);
  assert.equal(reply.text, "3 incoming texts today.");
  assert.deepEqual(reply.choices.map((item) => item.label), ["Test Client", "Unknown number ending in 2040", "Test Client", "Open Messages"]);
  assert.match(reply.choices[0].detail, /^12:00 PM · Most recent client message$/);
  assert.equal(reply.choices[0].href, "/messages?customer=demo%2Fclient");
  assert.equal(reply.choices[1].href, "/messages");
  assert.doesNotMatch(JSON.stringify(reply), /Outgoing only|Yesterday only|Future only|Private note|\+1555/);
  const yesterday = incomingTextsReply({ kind: "incoming_texts", period: "yesterday" }, customers, [], now);
  assert.equal(yesterday.text, "1 incoming text yesterday.");
  assert.match(yesterday.choices[0].detail, /Yesterday only/);
});

test("tells the user if unknown numbers are unavailable and limits message previews", () => {
  const long = "Long text ".repeat(30);
  const customers = source(Array.from({ length: 9 }, (_, i) => note(String(i), "sms_in", at(10, i), long)));
  const reply = incomingTextsReply({ kind: "incoming_texts", period: "this_week" }, customers, undefined, now);
  assert.match(reply.text, /9 incoming texts linked to client records this week/);
  assert.match(reply.text, /Showing the 6 most recent/);
  assert.match(reply.text, /unknown numbers couldn’t be checked/);
  assert.equal(reply.choices.length, 7);
  assert.match(reply.choices[0].detail, /…$/);
  assert.ok(reply.choices[0].detail.length < 135);
  const lastWeek = incomingTextsReply({ kind: "incoming_texts", period: "last_week" }, customers, [], now);
  assert.equal(lastWeek.text, "No incoming texts last week.");
});

function expense(id, day, category, amount) {
  return { id, date: day, amount, category, vendor: "", forWhat: "", paymentMethod: "",
    proof: "receipt", notes: "", createdByName: "Owner", receipt: null };
}

test("summarizes recorded tax-year receipts and costs without double counting or estimating a refund", () => {
  const command = { kind: "tax_snapshot", year: "this_year" };
  const source = {
    jobs: [
      { id: "walkup", price: 400, paidAt: at(4, 9, 0) },
      { id: "already-invoiced", price: 500, paidAt: at(12, 12, 1) },
      { id: "prior-year", price: 999, paidAt: at(29, 10, 11, 2025) },
    ],
    documents: [{
      id: "inv1", kind: "invoice", status: "partial", jobId: "already-invoiced", total: 540, taxAmount: 40,
      issuedAt: at(12, 9, 1), payments: [{ amount: 360, receivedAt: at(15, 9, 1) }],
    }],
    expenses: [
      expense("supplies", "2026-02-12", "supplies", 100),
      expense("meals", "2026-03-15", "meals", 60),
      expense("tax", "2026-06-01", "tax_payment", 125),
      expense("remitted", "2026-06-12", "sales_tax_remitted", 20),
      expense("old", "2025-10-12", "supplies", 900),
    ],
    mileage: { method: "actual", trips: [] },
    payRuns: [{ name: "Synthetic Worker", gross: 100, paidOn: "2026-02-02", classification: "w2" }],
  };
  const reply = taxSnapshotReply(command, source, now);
  assert.match(reply.text, /2026 tax-year bookkeeping/);
  assert.match(reply.text, /Money received — \$760\.00/);
  assert.match(reply.text, /Business expenses logged before tax payments — \$160\.00/);
  assert.match(reply.text, /Year-end packet expenses — \$250\.00/);
  assert.match(reply.text, /Year-end packet net profit — \$510\.00/);
  assert.match(reply.text, /Estimated tax payments logged — \$125\.00/);
  assert.match(reply.text, /Sales tax collected — \$26\.67\. Paid to the state — \$20\.00/);
  assert.match(reply.text, /refund or final tax bill depends on your full return/);
  assert.doesNotMatch(reply.text, /Synthetic Worker/);
  assert.equal(reply.choices[0].href, "/reports/packet");

  const partial = { jobs: source.jobs, documents: source.documents, expenses: source.expenses };
  assert.doesNotMatch(taxSnapshotReply(command, partial, now).text, /net profit/);
  assert.match(taxSnapshotReply({ ...command, year: 2027 }, partial, now).text, /hasn’t started yet/);
});
