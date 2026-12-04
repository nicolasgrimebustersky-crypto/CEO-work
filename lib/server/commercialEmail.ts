import "server-only";

import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore";
import {
  COMMERCIAL_EMAIL_SENDER, isSingleEmailAddress, renderCommercialEmail,
  validateEmailContent, type EmailDraft,
} from "@/lib/commercialEmail";
import { DEFAULT_ORG_ID } from "@/lib/org";
import { adminDb } from "./admin";
import { ApiError, type CrewCaller } from "./auth";
import { audit } from "./audit";
import { getGmailStatus, GmailError, sendGmailMessage } from "./gmail";

const COLLECTION = "privateEmailDrafts";
export function emailRecordId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new ApiError(400, "A valid record id is required.");
  }
  return value;
}

/** Bound the actual stream, not just an attacker-controlled Content-Length. */
export async function readEmailJson(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "A JSON request body is required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 96_000) {
        await reader.cancel();
        throw new ApiError(413, "Email request is too large.");
      }
      chunks.push(value);
    }
    const raw: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("object required");
    return raw as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "A valid JSON object is required.");
  } finally {
    reader.releaseLock();
  }
}

function owns(data: DocumentData | undefined, caller: CrewCaller): asserts data is DocumentData {
  if (!data || data.ownerUid !== caller.uid || data.orgId !== DEFAULT_ORG_ID) {
    throw new ApiError(404, "Email draft not found.");
  }
}

function draftView(id: string, data: DocumentData): EmailDraft {
  return {
    id, customerId: data.customerId, subject: data.subject, body: data.body,
    status: data.status, updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : "",
    ...(typeof data.gmailMessageId === "string" ? { gmailMessageId: data.gmailMessageId } : {}),
  };
}

/** Validate again at send time: an edited customer cannot bypass the guard. */
export function commercialRecipient(data: DocumentData | undefined): string {
  if (!data || data.orgId !== DEFAULT_ORG_ID) throw new ApiError(404, "Commercial customer not found.");
  if (data.propertyType !== "commercial") throw new ApiError(400, "Choose a commercial customer.");
  if (data.status === "do_not_knock") throw new ApiError(409, "This customer is marked do not knock.");
  const email = typeof data.email === "string" ? data.email.trim() : "";
  if (!isSingleEmailAddress(email)) throw new ApiError(400, "The customer needs one valid email address on file.");
  return email;
}

/** UTF-8 headers and content are encoded separately; no user text becomes a header. */
export function buildCommercialMime(to: string, subject: string, body: string, draftId: string): string {
  if (!isSingleEmailAddress(to)) throw new ApiError(400, "A single valid recipient is required.");
  const error = validateEmailContent(subject, body);
  if (error) throw new ApiError(400, error);
  emailRecordId(draftId);
  // Keep each encoded-word under RFC 2047's 75-character ceiling, without
  // splitting a Unicode code point. Header continuation starts with a space.
  const words: string[] = [];
  let part = "";
  for (const char of subject.trim()) {
    if (Buffer.byteLength(part + char, "utf8") > 42) {
      words.push(`=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`);
      part = "";
    }
    part += char;
  }
  if (part) words.push(`=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`);
  const encodedBody = Buffer.from(renderCommercialEmail(body), "utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
  const mime = [
    `From: Solid Acre Exteriors <${COMMERCIAL_EMAIL_SENDER}>`,
    `To: ${to}`,
    `Subject: ${words.join("\r\n ")}`,
    `Message-ID: <commercial-${draftId}@solidacreexteriors.gmail.com>`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64", "", encodedBody,
  ].join("\r\n");
  return Buffer.from(mime, "utf8").toString("base64url");
}

export async function listEmailDrafts(caller: CrewCaller): Promise<EmailDraft[]> {
  // A single-field query avoids a deployment-specific composite index.
  const snapshot = await adminDb().collection(COLLECTION).where("ownerUid", "==", caller.uid).get();
  return snapshot.docs.filter((doc) => doc.data().orgId === DEFAULT_ORG_ID)
    .map((doc) => draftView(doc.id, doc.data()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 200);
}

export async function saveEmailDraft(caller: CrewCaller, input: Record<string, unknown>): Promise<EmailDraft> {
  const customerId = emailRecordId(input.customerId);
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  const body = typeof input.body === "string" ? renderCommercialEmail(input.body) : "";
  const contentError = validateEmailContent(subject, body);
  if (contentError) throw new ApiError(400, contentError);
  const ref = input.id ? adminDb().collection(COLLECTION).doc(emailRecordId(input.id)) : adminDb().collection(COLLECTION).doc();
  const customerRef = adminDb().collection("customers").doc(customerId);
  const data = await adminDb().runTransaction(async (tx) => {
    const customer = await tx.get(customerRef);
    commercialRecipient(customer.data());
    if (input.id) {
      const existing = await tx.get(ref);
      owns(existing.data(), caller);
      if (!["draft", "failed"].includes(existing.data()!.status)) throw new ApiError(409, "A sent or pending email cannot be edited. Create a new draft.");
    }
    const draft = {
      ownerUid: caller.uid, orgId: DEFAULT_ORG_ID, customerId, subject, body,
      status: "draft", updatedAt: new Date().toISOString(),
    };
    tx.set(ref, draft);
    return draft;
  });
  return draftView(ref.id, data);
}

export async function deleteEmailDraft(caller: CrewCaller, id: string): Promise<void> {
  const ref = adminDb().collection(COLLECTION).doc(emailRecordId(id));
  await adminDb().runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    owns(snapshot.data(), caller);
    if (!["draft", "failed"].includes(snapshot.data()!.status)) throw new ApiError(409, "Sent or pending email receipts cannot be deleted.");
    tx.delete(ref);
  });
}

export async function sendEmailDraft(
  caller: CrewCaller,
  id: string,
  request?: Request,
  send: typeof sendGmailMessage = sendGmailMessage,
  connectionReady: () => Promise<boolean> = async () => {
    const status = await getGmailStatus();
    return status.configured && status.connected;
  },
): Promise<{ ok: boolean; id: string; status: string; warning?: string }> {
  const ref = adminDb().collection(COLLECTION).doc(emailRecordId(id));
  const before = await ref.get();
  const initial = before.data();
  owns(initial, caller);
  if (initial.status === "draft" && !await connectionReady()) {
    throw new ApiError(503, "Connect the business Gmail account before sending email.");
  }
  // The durable claim happens before any external send. Every subsequent
  // request sees sending/sent/uncertain and cannot call Gmail a second time.
  const claim = await adminDb().runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const data = snapshot.data();
    owns(data, caller);
    if (data.status === "sent") return { alreadySent: true as const, data, to: "", raw: "" };
    if (data.status !== "draft") throw new ApiError(409, "This draft was already submitted. Check its status before composing another email.");
    const customer = await tx.get(adminDb().collection("customers").doc(emailRecordId(data.customerId)));
    const to = commercialRecipient(customer.data());
    const raw = buildCommercialMime(to, data.subject, data.body, id);
    tx.update(ref, { status: "sending", updatedAt: new Date().toISOString(), recipient: to, attemptId: randomUUID() });
    return { alreadySent: false as const, data, to, raw };
  });
  if (claim.alreadySent) return { ok: true, id: claim.data.gmailMessageId ?? id, status: "sent" };

  let receipt: { id: string; threadId?: string };
  try {
    receipt = await send(claim.raw);
  } catch (error) {
    const beforeSend = error instanceof GmailError && [
      "not_configured", "not_connected", "reconnect_required", "google_failed", "google_unavailable",
    ].includes(error.code);
    if (beforeSend) {
      // These codes are raised while loading credentials or refreshing the
      // access token, before Gmail's messages/send endpoint is invoked.
      await ref.update({ status: "failed", updatedAt: new Date().toISOString() }).catch(() => {});
      await audit({ action: "email.sent", actorUid: caller.uid, actorName: caller.displayName, target: id, ok: false, detail: "Gmail connection failed before send.", request });
      throw new ApiError(503, "Gmail needs to be reconnected before sending. This email was not sent.");
    }
    // A timeout can mean Gmail accepted the email. Never release the claim.
    await ref.update({ status: "uncertain", updatedAt: new Date().toISOString() }).catch(() => {});
    await audit({ action: "email.sent", actorUid: caller.uid, actorName: caller.displayName, target: id, ok: false, detail: "Delivery unconfirmed; automatic retry blocked.", request });
    throw new ApiError(502, "Email delivery could not be confirmed. Do not resend until you check Gmail Sent. This draft is locked to prevent duplicates.");
  }
  let warning: string | undefined;
  try {
    // Store the receipt before secondary timeline work. If that work fails,
    // the successful send still cannot be retried.
    await ref.update({ status: "sent", gmailMessageId: receipt.id, updatedAt: new Date().toISOString() });
  } catch {
    warning = "Email was sent, but its local receipt could not be saved. Check Gmail Sent; do not resend.";
    await ref.update({ status: "uncertain", gmailMessageId: receipt.id, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  try {
    await adminDb().collection("customers").doc(claim.data.customerId).update({
      notes: FieldValue.arrayUnion({
        id: `email-${id}`, kind: "email_out", text: `To: ${claim.to}\nSubject: ${claim.data.subject}\n\n${claim.data.body}`,
        authorUid: caller.uid, authorName: caller.displayName, createdAt: Timestamp.now(),
      }),
      lastContactedAt: Timestamp.now(), lastContactedBy: caller.uid, lastContactedByName: caller.displayName,
      updatedAt: Timestamp.now(), updatedBy: caller.uid, updatedByName: caller.displayName,
    });
  } catch {
    warning = warning ?? "Email was sent, but the customer timeline could not be updated.";
  }
  await audit({ action: "email.sent", actorUid: caller.uid, actorName: caller.displayName, target: id, ok: true, detail: warning ? "Gmail accepted; local logging incomplete." : "Gmail accepted email.", request });
  return { ok: true, id: receipt.id, status: warning?.includes("receipt") ? "uncertain" : "sent", ...(warning ? { warning } : {}) };
}
