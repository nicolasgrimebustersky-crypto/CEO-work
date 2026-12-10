import { isDemoMode } from "@/lib/demo/enabled";
import { greetingFor, reviewRequestText } from "@/lib/messages";
import { normalizeReviewUrl, shouldAskForReview } from "@/lib/reviewRequest";
import { canSendTo } from "@/lib/smsConsent";
import type { Customer, Job } from "@/lib/types";

const DEMO_REVIEW_URL = "https://example.test/google-review";

export function parseAssistantReviewRequest(request: string): string | null {
  const text = request.trim().replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, "");
  const match =
    /^(?:send|text|draft|prepare) (?:a |the )?(?:google )?review (?:request|link) (?:to|for)\s+(.+?)\s*[.?!]*$/i.exec(text) ??
    /^(?:ask|request) (?:a |the )?(?:google )?review (?:from|for)\s+(.+?)\s*[.?!]*$/i.exec(text) ??
    /^ask\s+(.+?)\s+(?:for|to leave) (?:a |the )?(?:google )?review\s*[.?!]*$/i.exec(text) ??
    /^(?:send|text)\s+(.+?)\s+(?:a |the )?(?:google )?review (?:request|link)\s*[.?!]*$/i.exec(text);
  const recipient = match?.[1].trim();
  if (!recipient || /[;\r\n]|\b(?:all (?:of )?(?:my |our )?(?:clients|customers)|everyone|every (?:client|customer)|bulk|and then|also)\b/i.test(recipient)) return null;
  return recipient;
}

function completionTime(job: Job): number {
  return job.completedAt?.toMillis() ?? job.scheduledStart.toMillis();
}

// The existing sign-off and assistant use one template. The timeline itself
// can confirm the ask when sending worked but marking the job failed.
const reviewProof = reviewRequestText("", DEMO_REVIEW_URL).split("\n\n", 1)[0].slice(greetingFor("").length);

function timelineHasReviewRequest(customer: Customer, job: Job): boolean {
  return customer.notes.some((note) => note.kind === "sms_out" &&
    note.createdAt.toMillis() >= completionTime(job) &&
    note.text.startsWith("Hi ") &&
    note.text.split("\n\n", 1)[0].endsWith(reviewProof));
}

export type AssistantReviewDraft =
  | { ready: true; reviewJobId: string; body: string }
  | { ready: false; reason: string };

export function prepareAssistantReviewRequest(
  customer: Customer,
  visibleJobs: readonly Job[],
  reviewUrl = process.env.NEXT_PUBLIC_GOOGLE_REVIEW_URL,
): AssistantReviewDraft {
  const job = visibleJobs
    .filter((entry) => entry.customerId === customer.id && entry.orgId === customer.orgId && entry.status === "complete")
    .sort((a, b) => completionTime(b) - completionTime(a))[0];
  if (!job) return { ready: false, reason: "I couldn’t find a completed job for this client on your calendar." };

  if (timelineHasReviewRequest(customer, job)) {
    return { ready: false, reason: "A Google review request is already recorded in this client’s timeline for the completed job." };
  }

  const link = normalizeReviewUrl(reviewUrl) || (isDemoMode ? DEMO_REVIEW_URL : "");
  const verdict = shouldAskForReview({
    paymentCollected: job.paymentCollected,
    reviewRequestedAt: job.reviewRequestedAt,
    reviewUrl: link,
    customerPhone: customer.phone,
  });
  if (!verdict.ask) return { ready: false, reason: "Can’t prepare the review request because " + verdict.reason + "." };
  const consent = canSendTo(customer);
  if (!consent.allowed) return { ready: false, reason: consent.reason };
  return { ready: true, reviewJobId: job.id, body: reviewRequestText(customer.firstName, link) };
}
