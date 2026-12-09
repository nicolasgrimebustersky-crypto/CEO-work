import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { fakeServiceAccountB64 } from "./helpers/fakeServiceAccount.mjs";

register("./helpers/serverAuthLoader.mjs", import.meta.url);
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Assistant tests require the Firestore emulator.");
process.env.FIREBASE_SERVICE_ACCOUNT_KEY = fakeServiceAccountB64("demo-grimebusters-assistant");

const { adminDb } = await import("@/lib/server/admin.ts");
const { DEFAULT_ASSISTANT_PROFILE } = await import("@/lib/assistantProfile.ts");
const {
  getAssistantProfile, saveAssistantProfile, proposeAssistantChange, decideAssistantChange,
} = await import("@/lib/server/assistantProfile.ts");

const actor = (uid) => ({ uid, displayName: uid, email: "crew@example.test", authTime: 10 });
const taskProposal = (title) => ({ kind: "task", title, due: new Date(Date.now() + 86_400_000).toISOString() });

test("settings, enforceable rules, and decision history survive a fresh read", async () => {
  const caller = actor("settings-test");
  const profile = {
    ...DEFAULT_ASSISTANT_PROFILE,
    name: "Scout",
    memory: "Check job handovers before Friday.",
    spokenReplies: true,
    actions: { task: false, finish_task: true, note: false },
    shortcuts: [{ phrase: "morning rundown", destination: "jobs" }],
  };
  const saved = await saveAssistantProfile(caller, profile, 0);
  assert.equal(saved.revision, 1);
  const fromDb = await getAssistantProfile(caller);
  assert.deepEqual(fromDb.profile, saved);
  assert.equal(fromDb.history[0].title, "Updated assistant settings");
  assert.equal(fromDb.history[0].actor, caller.displayName);
  assert.equal(fromDb.history[0].ruleRevision, 1);
  assert.equal(fromDb.history[0].detail.includes(profile.memory), false);
  await assert.rejects(saveAssistantProfile(caller, profile, 0), { status: 409 });
  await assert.rejects(proposeAssistantChange(caller, taskProposal("Blocked")), { status: 403 });
  await assert.rejects(saveAssistantProfile(caller, { ...profile, shortcuts: [{ phrase: "email shortcut", destination: "emails" }] }, 1), { status: 403 });
});

test("a proposal writes nothing until confirmed and concurrent confirmations apply exactly once", async () => {
  const caller = actor("approval-test");
  const other = actor("approval-other");
  const draft = await proposeAssistantChange(caller, taskProposal("Inspect safety checklist"));
  assert.equal(draft.status, "pending");
  const tasks = adminDb().collection("tasks").where("createdBy", "==", caller.uid);
  assert.equal((await tasks.get()).size, 0);
  await assert.rejects(decideAssistantChange(other, draft.id, true), { status: 404 });
  const results = await Promise.all([decideAssistantChange(caller, draft.id, true), decideAssistantChange(caller, draft.id, true)]);
  assert.deepEqual(results.map((entry) => entry.status), ["applied", "applied"]);
  const saved = (await tasks.get()).docs;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].data().title, "Inspect safety checklist");
  assert.equal(saved[0].data().assignedTo, caller.uid);
  const history = (await getAssistantProfile(caller)).history;
  assert.equal(history[0].actor, caller.displayName);
  assert.equal(history[0].outcome, "Follow-up created.");
  assert.ok(history[0].decidedAt);
});

test("declines, rule changes and a later sign-in cannot turn a pending proposal into a write", async () => {
  const caller = actor("decline-test");
  const declined = await proposeAssistantChange(caller, taskProposal("Decline"));
  assert.equal((await decideAssistantChange(caller, declined.id, false)).status, "declined");
  assert.equal((await decideAssistantChange(caller, declined.id, true)).status, "declined");

  const expired = await proposeAssistantChange(caller, taskProposal("Expired"));
  assert.equal((await decideAssistantChange({ ...caller, authTime: 11 }, expired.id, true)).status, "expired");

  const blocked = await proposeAssistantChange(caller, taskProposal("Changed rules"));
  await saveAssistantProfile(caller, { ...DEFAULT_ASSISTANT_PROFILE, actions: { ...DEFAULT_ASSISTANT_PROFILE.actions, task: false } }, 0);
  assert.equal((await decideAssistantChange(caller, blocked.id, true)).status, "blocked");
  assert.equal((await adminDb().collection("tasks").where("createdBy", "==", caller.uid).get()).size, 0);
});

test("approved notes append once and cross-workspace targets, other crew tasks, and money actions are unavailable", async () => {
  const caller = actor("note-test");
  const one = adminDb().collection("customers").doc();
  const outside = adminDb().collection("customers").doc();
  const task = adminDb().collection("tasks").doc();
  await Promise.all([
    one.set({ orgId: "grime-busters", firstName: "Example", notes: [{ id: "previous-note" }] }),
    outside.set({ orgId: "other", firstName: "Outside" }),
    task.set({ orgId: "grime-busters", title: "Other task", assignedTo: "somebody-else" }),
  ]);
  await assert.rejects(proposeAssistantChange(caller, { kind: "note", customerId: outside.id, body: "Wrong org" }), { status: 404 });
  await assert.rejects(proposeAssistantChange(caller, { kind: "finish_task", taskId: task.id }), { status: 403 });
  await assert.rejects(proposeAssistantChange(caller, { kind: "charge_card", amount: 100 }), { status: 400 });
  const draft = await proposeAssistantChange(caller, { kind: "note", customerId: one.id, body: "Leave a gate note." });
  await decideAssistantChange(caller, draft.id, true);
  await decideAssistantChange(caller, draft.id, true);
  const notes = (await one.get()).data().notes;
  assert.equal(notes.length, 2);
  assert.equal(notes[1].authorUid, caller.uid);
  assert.equal(notes[1].text, "Leave a gate note.");
});
