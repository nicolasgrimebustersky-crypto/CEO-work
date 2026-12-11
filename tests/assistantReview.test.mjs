import assert from "node:assert/strict";
import test from "node:test";
import { parseAssistantReviewRequest, prepareAssistantReviewRequest } from "../lib/assistantReview.ts";
import { reviewRequestText } from "../lib/messages.ts";

const url = "https://g.page/r/ExampleToken/review";
const customer = { id: "casey", orgId: "org", firstName: "Casey", lastName: "Sample", phone: "5025550110", notes: [] };
const stamp = (ms) => ({ toMillis: () => ms });
const job = {
  id: "completed-job",
  customerId: "casey",
  orgId: "org",
  status: "complete",
  completedAt: stamp(20),
  scheduledStart: stamp(10),
  paymentCollected: true,
  reviewRequestedAt: null,
};

test("recognizes a named Google review request without treating bulk sends as review drafts", () => {
  assert.equal(parseAssistantReviewRequest("send a google review request to casey sample"), "casey sample");
  assert.equal(parseAssistantReviewRequest("Could you ask Casey Sample to leave a Google review?"), "Casey Sample");
  assert.equal(parseAssistantReviewRequest("Send Casey Sample the Google review link."), "Casey Sample");
  assert.equal(parseAssistantReviewRequest("Send a Google review request to all my clients."), null);
  assert.equal(parseAssistantReviewRequest("Send a Google review request to Casey Sample and then delete their record"), null);
});

test("prepares a reviewable message with the configured URL and opt-out", () => {
  const result = prepareAssistantReviewRequest(customer, [job], " " + url + " ");
  assert.equal(result.ready, true);
  assert.equal(result.reviewJobId, job.id);
  assert.match(result.body, /Hi Casey/);
  assert.match(result.body, /Reply STOP to opt out\./);
  assert.equal(result.body.split("\n\n").at(-1), url);
});

test("only the latest eligible completion can be drafted", () => {
  const laterUnpaid = { ...job, id: "latest-job", completedAt: stamp(30), paymentCollected: false };
  const result = prepareAssistantReviewRequest(customer, [job, laterUnpaid], url);
  assert.deepEqual(result, { ready: false, reason: "Can’t prepare the review request because payment was not collected on site." });
  const offOrg = { ...job, orgId: "other-org" };
  assert.match(prepareAssistantReviewRequest(customer, [offOrg], url).reason, /find a completed job/);
});

test("refuses opt-out, missing review links, and a previous successful request", () => {
  const optedOut = { ...customer, smsOptOut: { at: "", keyword: "STOP" } };
  assert.match(prepareAssistantReviewRequest(optedOut, [job], url).reason, /replied STOP/);
  assert.match(prepareAssistantReviewRequest(customer, [job], "javascript:alert(1)").reason, /no Google review link/);
  assert.match(prepareAssistantReviewRequest(customer, [{ ...job, reviewRequestedAt: stamp(25) }], url).reason, /already requested/);
});

test("consistent timeline proof blocks duplicates after the job stamp fails", () => {
  const oldUrl = "https://g.page/r/OlderToken/review";
  const sent = { kind: "sms_out", text: reviewRequestText("Casey", oldUrl), createdAt: stamp(25) };
  const withProof = { ...customer, firstName: "Updated", notes: [sent] };
  assert.match(prepareAssistantReviewRequest(withProof, [job], url).reason, /already recorded/);
  const withFailedNote = { ...customer, notes: [{ ...sent, text: "Text failed to send (review_request):\n\n" + sent.text }] };
  assert.equal(prepareAssistantReviewRequest(withFailedNote, [job], url).ready, true);
  const oldAsk = { ...customer, notes: [{ ...sent, createdAt: stamp(19) }] };
  assert.equal(prepareAssistantReviewRequest(oldAsk, [job], url).ready, true);
});
