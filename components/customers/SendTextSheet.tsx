"use client";

import { doc, getDocFromServer } from "firebase/firestore";
import { useEffect, useRef, useState } from "react";

import { useJobs } from "@/components/providers/JobsProvider";
import { useTeam } from "@/components/providers/TeamProvider";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { prepareAssistantReviewRequest } from "@/lib/assistantReview";
import { toCustomer } from "@/lib/db/customers";
import { markReviewRequested, toJob } from "@/lib/db/jobs";
import { isDemoMode } from "@/lib/demo/enabled";
import { COLLECTIONS, getDb, getFirebaseAuth } from "@/lib/firebase";
import { customerName, formatPhone } from "@/lib/format";
import { asOrgId } from "@/lib/org";
import { sendSms, SmsRequestError } from "@/lib/smsClient";
import type { Customer } from "@/lib/types";

/** Single SMS segment; past this Twilio bills per additional segment. */
const SEGMENT_CHARS = 160;
const reviewAttempts = new Map<string, "pending" | "sent">();

function reviewAttempt(key: string): string | null | undefined {
  try {
    return reviewAttempts.get(key) ?? (isDemoMode ? null : window.localStorage.getItem(key));
  } catch {
    return reviewAttempts.get(key);
  }
}

function setReviewAttempt(key: string, state?: "pending" | "sent") {
  if (state) reviewAttempts.set(key, state);
  else reviewAttempts.delete(key);
  try {
    if (isDemoMode) return;
    if (state) window.localStorage.setItem(key, state);
    else window.localStorage.removeItem(key);
  } catch {
    // Private browser settings can disable storage. The open app still remembers the attempt.
  }
}

/**
 * Sends through Twilio rather than handing off to the phone's messaging app,
 * so the message lands in the customer's notes timeline stamped with whoever
 * sent it. A text sent from the phone directly would be invisible to the other
 * crew member.
 */
export function SendTextSheet({
  customer,
  open,
  onClose,
  /** Prefilled text, e.g. the "here is your estimate" line. Still editable. */
  initialBody = "",
  reviewJobId,
}: {
  customer: Customer;
  open: boolean;
  onClose: () => void;
  initialBody?: string;
  reviewJobId?: string;
}) {
  const { author, isAdmin, me } = useTeam();
  const { byId: jobsById } = useJobs();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewResult, setReviewResult] = useState<"sent" | "recorded" | "unknown" | null>(null);
  const sendingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setBody(initialBody);
    setError(null);
    setReviewResult(null);
  }, [open, initialBody, reviewJobId]);

  async function confirmReview(jobId: string) {
    const key = `ceo-work:review-request:${encodeURIComponent(customer.orgId)}:${encodeURIComponent(jobId)}`;
    async function sendReview() {
      if (!author || !me || asOrgId(me.orgId) !== customer.orgId) {
        throw new Error("Your CRM access changed. Open the review request again.");
      }
      const previous = reviewAttempt(key);
      if (previous) {
        throw new Error(previous === "sent"
          ? "The review request has already been sent. Check the client’s timeline."
          : "Delivery from an earlier attempt is unverified. Check the client’s timeline before taking any other action.");
      }

      let job = jobsById.get(jobId);
      let recipient = customer;
      if (!isDemoMode) {
        const db = getDb();
        const [jobSnapshot, customerSnapshot] = await Promise.all([
          getDocFromServer(doc(db, COLLECTIONS.jobs, jobId)),
          getDocFromServer(doc(db, COLLECTIONS.customers, customer.id)),
        ]);
        if (!jobSnapshot.exists() || !customerSnapshot.exists()) throw new Error("The job or client is unavailable.");
        job = toJob(jobSnapshot);
        recipient = toCustomer(customerSnapshot);
      }

      if (!job || job.customerId !== customer.id || job.orgId !== customer.orgId || recipient.orgId !== customer.orgId ||
          (!isAdmin && !job.assignedTo.includes(author.uid))) {
        throw new Error("The job is unavailable. Open the review request again.");
      }
      const draft = prepareAssistantReviewRequest(recipient, [job]);
      if (!draft.ready) throw new Error(draft.reason);
      if (recipient.phone !== customer.phone || draft.body !== initialBody ||
          (!isDemoMode && getFirebaseAuth().currentUser?.uid !== author.uid)) {
        throw new Error("The recipient or sign-in changed. Open the review request again to review it.");
      }
      if (reviewAttempt(key)) throw new Error("A review request was already started for this job.");

      setReviewAttempt(key, "pending");
      try {
        await sendSms(customer.id, draft.body, "review_request");
      } catch (sendError) {
        // These API responses are sent before the provider is called. With a
        // network or provider failure the outcome can be ambiguous, so keep the guard.
        if (sendError instanceof SmsRequestError && [400, 401, 403, 404, 409, 429, 503].includes(sendError.status)) {
          setReviewAttempt(key);
          throw sendError;
        }
        setReviewResult("unknown");
        throw new Error("Couldn’t verify SMS delivery. Check the client’s timeline before sending another request.");
      }

      setReviewAttempt(key, "sent");
      setReviewResult("sent");
      try {
        await markReviewRequested(jobId, author);
        setReviewResult("recorded");
      } catch {
        setError("The review request was sent. The job update failed. The client’s timeline has the request.");
      }
    }

    // Serialize confirmations for this job across tabs when the browser supports it.
    if (navigator.locks) {
      await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (!lock) throw new Error("A review request for this job is already being sent.");
        await sendReview();
      });
    } else {
      await sendReview();
    }
  }

  async function send() {
    if (!body.trim() || reviewResult || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      if (reviewJobId) await confirmReview(reviewJobId);
      else {
        await sendSms(customer.id, body.trim());
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send that text.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const segments = Math.max(1, Math.ceil(body.length / SEGMENT_CHARS));

  return (
    <Sheet
      open={open}
      title={reviewJobId ? `Google review for ${customerName(customer)}` : `Text ${customerName(customer)}`}
      onClose={() => { if (!sendingRef.current || reviewResult === "sent") onClose(); }}
      footer={
        <div className="flex gap-3">
          <Button variant="secondary" onClick={onClose} disabled={sending && reviewResult !== "sent"}>
            {reviewResult ? "Done" : "Cancel"}
          </Button>
          {!reviewResult && (
            <Button full onClick={() => void send()} disabled={sending || !body.trim()}>
              {sending ? "Sending…" : reviewJobId ? "Send review request" : "Send text"}
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-base font-semibold text-muted">
          To {formatPhone(customer.phone)}
        </p>

        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          readOnly={Boolean(reviewJobId)}
          aria-label={reviewJobId ? "Review request message" : undefined}
          rows={5}
          maxLength={1600}
          placeholder="Hey, we're running about 20 minutes behind…"
          className="w-full rounded-xl border border-line bg-surface-2 px-3 py-3 text-base text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
        />

        <p className="text-sm font-semibold text-muted">
          {body.length} characters · {segments} {segments === 1 ? "segment" : "segments"}
        </p>

        {reviewResult === "recorded" && (
          <p role="status" className="text-base font-semibold text-ink">
            {isDemoMode ? "Demo review request recorded in the client’s timeline." : "Review request sent and recorded on this job."}
          </p>
        )}

        {reviewResult === "sent" && !error && (
          <p role="status" className="text-base font-semibold text-ink">Review request sent. Updating the job…</p>
        )}

        {error ? (
          <p
            role="alert"
            className="rounded-xl border border-danger/60 bg-danger/15 px-3 py-2.5 text-base font-semibold text-ink"
          >
            {error}
          </p>
        ) : null}

        <p className="text-sm font-semibold text-muted">
          Sent messages are logged to this customer&apos;s timeline with your name.
        </p>
      </div>
    </Sheet>
  );
}
