import "server-only";

import { FieldValue, Timestamp, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { isAdmin } from "@/lib/auth/roles";
import { canOpenDestination, findDestination } from "@/lib/crmAssistant";
import {
  DEFAULT_ASSISTANT_PROFILE,
  validateAssistantPreferences,
  type AssistantChange,
  type AssistantDecision,
  type AssistantProfile,
  type DecisionStatus,
} from "@/lib/assistantProfile";
import { asOrgId } from "@/lib/org";
import { routes } from "@/lib/routes";
import { MAX_TITLE } from "@/lib/tasks";
import { adminDb } from "./admin";
import { ApiError, type CrewCaller } from "./auth";

const PROFILES = "privateAssistantProfiles";
const APPROVAL_TTL = 10 * 60 * 1000;
const validId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,128}$/.test(value);
const iso = (value: unknown) => value instanceof Timestamp ? value.toDate().toISOString() : null;
const text = (value: unknown) => typeof value === "string" ? value : "";
const stamp = (caller: CrewCaller) => ({
  updatedAt: FieldValue.serverTimestamp(),
  updatedBy: caller.uid,
  updatedByName: caller.displayName,
});

function profileRef(caller: CrewCaller) {
  return adminDb().collection(PROFILES).doc(caller.uid);
}

async function callerOrg(caller: CrewCaller) {
  const membership = await adminDb().collection("users").doc(caller.uid).get();
  return asOrgId(membership.data()?.orgId);
}

function readProfile(snapshot: DocumentSnapshot, orgId: string): AssistantProfile {
  if (!snapshot.exists) return DEFAULT_ASSISTANT_PROFILE;
  const data = snapshot.data()!;
  if (data.orgId !== orgId) throw new ApiError(403, "That assistant profile belongs to a different workspace.");
  const profile = validateAssistantPreferences(data);
  if (!profile || !Number.isSafeInteger(data.revision) || data.revision < 1) {
    throw new ApiError(409, "The assistant settings need to be reviewed.");
  }
  return { ...profile, revision: data.revision };
}

function dto(snapshot: DocumentSnapshot): AssistantDecision {
  const data = snapshot.data()!;
  const status = data.status === "pending" && typeof data.expiresAt === "number" && data.expiresAt < Date.now()
    ? "expired" : data.status as DecisionStatus;
  return {
    id: snapshot.id, title: text(data.title), detail: text(data.detail),
    actor: text(data.actorName), status, ruleRevision: data.ruleRevision,
    createdAt: iso(data.createdAt) ?? "", decidedAt: iso(data.decidedAt),
    outcome: text(data.outcome) || null, href: text(data.href) || null,
    dueAt: data.change?.kind === "task" ? text(data.change.due) || null : null,
  };
}

export async function getAssistantProfile(caller: CrewCaller, includeHistory = true) {
  const orgId = await callerOrg(caller);
  const ref = profileRef(caller);
  const [profile, history] = await Promise.all([
    ref.get(), includeHistory ? ref.collection("decisions").orderBy("createdAt", "desc").limit(40).get() : null,
  ]);
  return {
    profile: readProfile(profile, orgId),
    history: history?.docs.filter((entry) => entry.data().orgId === orgId).map(dto) ?? [],
  };
}

export async function saveAssistantProfile(caller: CrewCaller, raw: unknown, revision: unknown) {
  const next = validateAssistantPreferences(raw);
  if (!next) throw new ApiError(400, "Check the name, rules, and shortcuts. Each shortcut needs a unique phrase.");
  const orgId = await callerOrg(caller);
  const ref = profileRef(caller);
  return adminDb().runTransaction(async (tx) => {
    const previous = readProfile(await tx.get(ref), orgId);
    if (previous.revision !== revision) throw new ApiError(409, "Your settings changed in another window. Reload them before saving.");
    for (const shortcut of next.shortcuts) {
      if (previous.shortcuts.some((entry) => entry.phrase === shortcut.phrase && entry.destination === shortcut.destination)) continue;
      const destination = findDestination(shortcut.destination);
      if (!destination || !canOpenDestination(destination, isAdmin(caller.email))) throw new ApiError(403, "Choose a CRM screen you can access.");
    }
    const profile = { ...next, revision: previous.revision + 1 };
    const changed = [
      previous.name !== next.name && "assistant name",
      previous.memory !== next.memory && "saved memory",
      previous.spokenReplies !== next.spokenReplies && "voice preferences",
      JSON.stringify(previous.actions) !== JSON.stringify(next.actions) && "action rules",
      JSON.stringify(previous.shortcuts) !== JSON.stringify(next.shortcuts) && "shortcuts",
    ].filter(Boolean);
    if (!changed.length) return previous;
    tx.set(ref, { ...profile, orgId, ...stamp(caller) });
    tx.create(ref.collection("decisions").doc(), {
      orgId, title: "Updated assistant settings", detail: changed.join(", "),
      actorName: caller.displayName, actorUid: caller.uid, status: "applied", ruleRevision: profile.revision,
      createdAt: Timestamp.now(), decidedAt: Timestamp.now(), outcome: "Settings saved.",
    });
    return profile;
  });
}

function parseDraft(raw: unknown): AssistantChange | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, title, due, customerId, body, taskId } = raw as Record<string, unknown>;
  if (kind === "task" && typeof title === "string" && title.trim() && title.trim().length <= MAX_TITLE && typeof due === "string") {
    const date = new Date(due);
    if (!Number.isFinite(date.getTime()) || Math.abs(date.getTime() - Date.now()) > 40 * 86_400_000) return null;
    return { kind, title: title.trim(), due: date };
  }
  if (kind === "finish_task" && validId(taskId)) return { kind, taskId };
  if (kind === "note" && validId(customerId) && typeof body === "string" && body.trim() && body.length <= 1600) {
    return { kind, customerId, body: body.trim() };
  }
  return null;
}

async function changeTarget(tx: Transaction, change: AssistantChange, caller: CrewCaller, orgId: string) {
  if (change.kind === "task") return null;
  const ref = change.kind === "note"
    ? adminDb().collection("customers").doc(change.customerId)
    : adminDb().collection("tasks").doc(change.taskId);
  const snapshot = await tx.get(ref);
  const data = snapshot.data();
  if (!data || asOrgId(data.orgId) !== orgId) throw new ApiError(404, "That record is no longer available.");
  if (change.kind === "finish_task" && !isAdmin(caller.email) &&
      data.assignedTo !== caller.uid && (data.assignedTo || data.createdBy !== caller.uid)) {
    throw new ApiError(403, "You can complete only your own follow-ups here.");
  }
  const label = change.kind === "note"
    ? [text(data.firstName), text(data.lastName)].filter(Boolean).join(" ") || "Unnamed client"
    : text(data.title) || "Untitled follow-up";
  return { ref, data, label };
}

function describe(change: AssistantChange, target: Awaited<ReturnType<typeof changeTarget>>) {
  switch (change.kind) {
    case "task": return { title: "Create follow-up", detail: change.title };
    case "finish_task": return { title: "Complete follow-up", detail: target!.label };
    case "note": return { title: `Add note to ${target!.label}`, detail: change.body };
  }
}

export async function proposeAssistantChange(caller: CrewCaller, raw: unknown) {
  const change = parseDraft(raw);
  if (!change) throw new ApiError(400, "That assistant action is unavailable.");
  const orgId = await callerOrg(caller);
  const ref = profileRef(caller);
  const decision = ref.collection("decisions").doc();
  await adminDb().runTransaction(async (tx) => {
    const profile = readProfile(await tx.get(ref), orgId);
    if (!profile.actions[change.kind]) throw new ApiError(403, "Your saved assistant rules block this action.");
    const target = await changeTarget(tx, change, caller, orgId);
    if (change.kind === "finish_task" && target?.data.doneAt) throw new ApiError(409, "That follow-up is already complete.");
    tx.create(decision, {
      ...describe(change, target),
      targetLabel: target?.label ?? null,
      change: change.kind === "task" ? { ...change, due: change.due.toISOString() } : change,
      actorUid: caller.uid, actorName: caller.displayName, orgId, authTime: caller.authTime,
      ruleRevision: profile.revision, status: "pending", createdAt: Timestamp.now(), expiresAt: Date.now() + APPROVAL_TTL,
    });
  });
  return dto(await decision.get());
}

export async function decideAssistantChange(caller: CrewCaller, id: unknown, approve: unknown) {
  if (!validId(id) || typeof approve !== "boolean") throw new ApiError(400, "Select a valid decision.");
  const orgId = await callerOrg(caller);
  const ref = profileRef(caller);
  const decision = ref.collection("decisions").doc(id);
  const newTaskRef = adminDb().collection("tasks").doc();
  await adminDb().runTransaction(async (tx) => {
    const entry = (await tx.get(decision)).data();
    if (!entry || entry.orgId !== orgId || entry.actorUid !== caller.uid) throw new ApiError(404, "Decision not found.");
    if (entry.status !== "pending") return;
    const resolve = (status: DecisionStatus, outcome: string, href: string | null = null) =>
      tx.update(decision, { status, outcome, href, decidedAt: Timestamp.now(), decidedBy: caller.uid });
    if (!approve) return resolve("declined", "You declined the proposed change.");
    if (entry.authTime !== caller.authTime || Number(entry.expiresAt) < Date.now()) {
      return resolve("expired", "This review expired. Ask again to prepare a new one.");
    }
    const profile = readProfile(await tx.get(ref), orgId);
    const change = parseDraft(entry.change);
    if (!change || !profile.actions[change.kind] || profile.revision !== entry.ruleRevision) {
      return resolve("blocked", "Assistant rules changed or blocked this action. Review a new proposal.");
    }
    let target;
    try {
      target = await changeTarget(tx, change, caller, orgId);
    } catch (error) {
      if (error instanceof ApiError) return resolve("blocked", error.message);
      throw error;
    }
    if ((target?.label ?? null) !== entry.targetLabel) {
      return resolve("blocked", "The target changed after review. Ask again to see the current record.");
    }
    switch (change.kind) {
      case "task":
        tx.create(newTaskRef, {
          title: change.title, notes: "", dueAt: Timestamp.fromDate(change.due), assignedTo: caller.uid,
          customerId: null, customerName: null, documentId: null, doneAt: null, doneBy: null,
          remindedAt: null, orgId, createdAt: FieldValue.serverTimestamp(), createdBy: caller.uid,
          createdByName: caller.displayName, ...stamp(caller),
        });
        return resolve("applied", "Follow-up created.", routes.tasks);
      case "finish_task":
        if (!target!.data.doneAt) tx.update(target!.ref, { doneAt: FieldValue.serverTimestamp(), doneBy: caller.uid, ...stamp(caller) });
        return resolve("applied", "Follow-up complete.", routes.tasks);
      case "note":
        tx.update(target!.ref, {
          notes: FieldValue.arrayUnion({
            id, text: change.body, kind: "note", authorUid: caller.uid, authorName: caller.displayName,
            createdAt: Timestamp.now(),
          }),
          lastContactedAt: FieldValue.serverTimestamp(), lastContactedBy: caller.uid,
          lastContactedByName: caller.displayName, ...stamp(caller),
        });
        return resolve("applied", "Note saved to the client timeline.", routes.customer(change.customerId));
    }
  });
  return dto(await decision.get());
}
