import assert from "node:assert/strict";
import test from "node:test";
import { answerAssistantAssetRead, mileageAssetReply, parseAssistantAssetRead } from "../lib/assistantAssetReads.ts";

test("asset questions recognize typo and shorthand without turning commands into reads", () => {
  assert.deepEqual(parseAssistantAssetRead("what tools are checke out right now"), { kind: "tool_checkouts" });
  assert.deepEqual(parseAssistantAssetRead("Which tools are signed out?"), { kind: "tool_checkouts" });
  assert.deepEqual(parseAssistantAssetRead("how many miles were logged this week"), {
    kind: "mileage", scope: "default", period: "week", previous: false,
  });
  assert.deepEqual(parseAssistantAssetRead("What was my mileage last month?"), {
    kind: "mileage", scope: "self", period: "month", previous: true,
  });
  assert.equal(parseAssistantAssetRead("Check out this tool to Sam"), null);
  assert.equal(parseAssistantAssetRead("Log 20 miles for this week"), null);
  assert.equal(parseAssistantAssetRead("Show our miles this week and last month"), null);
  assert.equal(parseAssistantAssetRead("Mileage next week"), null);
});

test("mileage totals span a new year and only include permitted trips on matching dates", () => {
  const command = parseAssistantAssetRead("How many miles were logged this week?");
  const date = new Date(2026, 11, 30, 15);
  const trips = [
    { orgId: "demo-org", createdBy: "viewer", date: "2026-12-27", miles: 99 },
    { orgId: "demo-org", createdBy: "viewer", date: "2026-12-28", miles: 10.5 },
    { orgId: "demo-org", createdBy: "teammate", date: "2027-01-02", miles: 7.3 },
    { orgId: "demo-org", createdBy: "viewer", date: "2027-01-04", miles: 88 },
    { orgId: "other-org", createdBy: "viewer", date: "2026-12-30", miles: 55 },
  ];
  const viewer = { uid: "viewer", orgId: "demo-org", isOwner: false };
  assert.equal(mileageAssetReply(trips, viewer, command, date), "10.5 miles logged by you across 1 trip, Dec 28, 2026–Jan 3, 2027.");
  assert.equal(mileageAssetReply(trips, { ...viewer, isOwner: true }, command, date), "17.8 miles logged for the business across 2 trips, Dec 28, 2026–Jan 3, 2027.");
  assert.equal(mileageAssetReply(trips, { ...viewer, isOwner: true }, { ...command, scope: "self" }, date), "10.5 miles logged by you across 1 trip, Dec 28, 2026–Jan 3, 2027.");
});

test("a crew member asking for business mileage is offered their own records", async () => {
  const command = parseAssistantAssetRead("How many miles did the team log this week?");
  const reply = await answerAssistantAssetRead(command, { uid: "crew", orgId: "demo-org", isOwner: false });
  assert.match(reply.text, /available to the owner/);
  assert.equal(reply.choices[0].href, "/mileage");
});
