import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
} from "firebase/firestore";

import { asChecklist, fromSteps, templateSteps, type ChecklistItem } from "@/lib/checklists";
import { isDemoMode } from "@/lib/demo/enabled";
import * as demo from "@/lib/demo/store";
import { COLLECTIONS, getDb } from "@/lib/firebase";
import { asOrgId, DEFAULT_ORG_ID } from "@/lib/org";
import { STEP_BY_FIELD, STEP_FIELD, type JobStep } from "@/lib/jobFlow";
import { JOB_STATUSES, SERVICE_TYPES } from "@/lib/types";
import { asVisitType, type VisitType } from "@/lib/visitTypes";
import { cleanSelection } from "@/lib/subServices";
import type { Author, Job, JobStatus, Photo, ServiceType } from "@/lib/types";

function asPhotos(value: unknown): Photo[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is DocumentData => typeof item === "object" && item !== null)
    .map((item) => ({
      url: typeof item.url === "string" ? item.url : "",
      path: typeof item.path === "string" ? item.path : "",
      takenBy: typeof item.takenBy === "string" ? item.takenBy : "",
      takenByName: typeof item.takenByName === "string" ? item.takenByName : "Unknown",
      takenAt: item.takenAt instanceof Timestamp ? item.takenAt : Timestamp.now(),
    }))
    .filter((photo) => photo.url.length > 0);
}

export function toJob(snap: QueryDocumentSnapshot<DocumentData>): Job {
  const data = snap.data();
  const serviceType = SERVICE_TYPES.includes(data.serviceType as ServiceType)
    ? (data.serviceType as ServiceType)
    : "pressure_washing";
  const status = JOB_STATUSES.includes(data.status as JobStatus)
    ? (data.status as JobStatus)
    : "scheduled";

  return {
    id: snap.id,
    orgId: asOrgId(data.orgId),
    customerId: typeof data.customerId === "string" ? data.customerId : "",
    serviceType,
    ...cleanSelection(data, serviceType),
    visitType: asVisitType(data.visitType),
    scheduledStart:
      data.scheduledStart instanceof Timestamp ? data.scheduledStart : Timestamp.now(),
    scheduledEnd:
      data.scheduledEnd instanceof Timestamp ? data.scheduledEnd : Timestamp.now(),
    status,
    price: typeof data.price === "number" ? data.price : 0,
    assignedTo: Array.isArray(data.assignedTo)
      ? data.assignedTo.filter((uid): uid is string => typeof uid === "string")
      : [],
    beforePhotos: asPhotos(data.beforePhotos),
    afterPhotos: asPhotos(data.afterPhotos),
    jobNotes: typeof data.jobNotes === "string" ? data.jobNotes : "",
    fixedTime: data.fixedTime === true,
    checklist: asChecklist(data.checklist),
    enRouteAt: data.enRouteAt instanceof Timestamp ? data.enRouteAt : null,
    enRouteBy: typeof data.enRouteBy === "string" ? data.enRouteBy : null,
    startedAt: data.startedAt instanceof Timestamp ? data.startedAt : null,
    startedBy: typeof data.startedBy === "string" ? data.startedBy : null,
    finishedAt: data.finishedAt instanceof Timestamp ? data.finishedAt : null,
    finishedBy: typeof data.finishedBy === "string" ? data.finishedBy : null,
    paymentCollected:
      typeof data.paymentCollected === "boolean" ? data.paymentCollected : null,
    completedAt: data.completedAt instanceof Timestamp ? data.completedAt : null,
    completedBy: typeof data.completedBy === "string" ? data.completedBy : null,
    paidAt: data.paidAt instanceof Timestamp ? data.paidAt : null,
    paidBy: typeof data.paidBy === "string" ? data.paidBy : null,
    reviewRequestedAt:
      data.reviewRequestedAt instanceof Timestamp ? data.reviewRequestedAt : null,
    createdAt: data.createdAt instanceof Timestamp ? data.createdAt : Timestamp.now(),
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    createdByName: typeof data.createdByName === "string" ? data.createdByName : "Unknown",
    updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt : null,
    updatedBy: typeof data.updatedBy === "string" ? data.updatedBy : null,
    updatedByName: typeof data.updatedByName === "string" ? data.updatedByName : null,
  };
}

/**
 * Sorted client-side rather than with orderBy so this needs no composite index —
 * one customer's job history is a handful of documents.
 */
export function subscribeJobsForCustomer(
  customerId: string,
  onChange: (jobs: Job[]) => void,
  onError?: (error: Error) => void,
): () => void {
  const byRecent = (a: Job, b: Job) =>
    b.scheduledStart.toMillis() - a.scheduledStart.toMillis();

  if (isDemoMode) {
    return demo.subscribe<Job>(COLLECTIONS.jobs, (items) =>
      onChange(items.filter((job) => job.customerId === customerId).sort(byRecent)),
    );
  }

  const q = query(
    collection(getDb(), COLLECTIONS.jobs),
    where("customerId", "==", customerId),
  );
  return onSnapshot(
    q,
    (snap) =>
      onChange(snap.docs.map(toJob).sort(byRecent)),
    (error) => onError?.(error),
  );
}

/**
 * Rolling window of jobs for the calendar and dashboard, rather than the whole
 * collection — after a few seasons that would be thousands of documents
 * re-read on every app start. The range and the sort are on the same field, so
 * this needs no composite index. A customer's full history still comes from
 * subscribeJobsForCustomer.
 */
export function subscribeJobsFrom(
  from: Date,
  onChange: (jobs: Job[]) => void,
  onError?: (error: Error) => void,
): () => void {
  if (isDemoMode) {
    const cutoff = from.getTime();
    return demo.subscribe<Job>(COLLECTIONS.jobs, (items) =>
      onChange(
        items
          .filter((job) => job.scheduledStart.toMillis() >= cutoff)
          .sort((a, b) => a.scheduledStart.toMillis() - b.scheduledStart.toMillis()),
      ),
    );
  }

  const q = query(
    collection(getDb(), COLLECTIONS.jobs),
    where("scheduledStart", ">=", Timestamp.fromDate(from)),
    orderBy("scheduledStart", "asc"),
  );
  return onSnapshot(
    q,
    (snap) => onChange(snap.docs.map(toJob)),
    (error) => onError?.(error),
  );
}

/** One-shot read for reporting over an arbitrary range. */
export async function fetchJobsBetween(from: Date, to: Date): Promise<Job[]> {
  if (isDemoMode) {
    return demo
      .rows<Job>(COLLECTIONS.jobs)
      .filter((job) => {
        const at = job.scheduledStart.toMillis();
        return at >= from.getTime() && at <= to.getTime();
      })
      .sort((a, b) => a.scheduledStart.toMillis() - b.scheduledStart.toMillis());
  }

  const q = query(
    collection(getDb(), COLLECTIONS.jobs),
    where("scheduledStart", ">=", Timestamp.fromDate(from)),
    where("scheduledStart", "<=", Timestamp.fromDate(to)),
    orderBy("scheduledStart", "asc"),
  );
  const snap = await getDocs(q);
  return snap.docs.map(toJob);
}

/** Payroll attributes a job to its completion date, even if it was booked much earlier. */
export async function fetchCompletedJobsBetween(from: Date, to: Date, orgId: string, fresh = true): Promise<Job[]> {
  if (isDemoMode) {
    return demo.rows<Job>(COLLECTIONS.jobs).filter((job) => {
      const at = job.completedAt?.toMillis();
      return job.orgId === orgId && at != null && at >= from.getTime() && at < to.getTime();
    });
  }
  const completed = query(
    collection(getDb(), COLLECTIONS.jobs),
    where("completedAt", ">=", Timestamp.fromDate(from)),
    where("completedAt", "<", Timestamp.fromDate(to)),
  );
  const snapshot = await (fresh ? getDocsFromServer(completed) : getDocs(completed));
  return snapshot.docs.map(toJob).filter((job) => job.orgId === orgId);
}

/** Receipts belong to the day payment landed, even for a job booked the prior year. */
export async function fetchPaidJobsBetween(from: Date, to: Date, orgId: string): Promise<Job[]> {
  if (isDemoMode) return demo.rows<Job>(COLLECTIONS.jobs).filter((job) => {
    const at = job.paidAt?.toMillis();
    return job.orgId === orgId && at != null && at >= from.getTime() && at < to.getTime();
  });
  const snapshot = await getDocsFromServer(query(collection(getDb(), COLLECTIONS.jobs),
    where("paidAt", ">=", Timestamp.fromDate(from)), where("paidAt", "<", Timestamp.fromDate(to))));
  return snapshot.docs.map(toJob).filter((job) => job.orgId === orgId);
}

/** Revenue actually earned from a customer: completed jobs only. */
export function completedRevenue(jobs: Job[]): number {
  return jobs
    .filter((job) => job.status === "complete")
    .reduce((total, job) => total + job.price, 0);
}

export interface NewJobInput {
  customerId: string;
  serviceType: ServiceType;
  serviceTypes: ServiceType[];
  subServices: string[];
  visitType: VisitType;
  scheduledStart: Date;
  scheduledEnd: Date;
  price: number;
  assignedTo: string[];
  jobNotes: string;
  fixedTime?: boolean;
}

export async function createJob(input: NewJobInput, author: Author): Promise<string> {
  const payload = {
    customerId: input.customerId,
    serviceType: input.serviceType,
    serviceTypes: input.serviceTypes,
    subServices: input.subServices,
    visitType: input.visitType,
    scheduledStart: Timestamp.fromDate(input.scheduledStart),
    scheduledEnd: Timestamp.fromDate(input.scheduledEnd),
    status: "scheduled" satisfies JobStatus,
    price: input.price,
    assignedTo: input.assignedTo,
    beforePhotos: [],
    afterPhotos: [],
    jobNotes: input.jobNotes,
    fixedTime: input.fixedTime === true,
    // Every new job starts with the usual steps for what it is; the crew can
    // add, remove or tick from there.
    checklist: fromSteps(templateSteps(input)),
    orgId: DEFAULT_ORG_ID,
    completedAt: null,
    completedBy: null,
    paidAt: null,
    paidBy: null,
    createdAt: serverTimestamp(),
    createdBy: author.uid,
    createdByName: author.displayName,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };

  if (isDemoMode) return demo.add(COLLECTIONS.jobs, payload);
  const ref = await addDoc(collection(getDb(), COLLECTIONS.jobs), payload);
  return ref.id;
}

/** Single persistence point, so demo mode swaps the write and nothing else. */
async function writeJob(jobId: string, patch: Record<string, unknown>): Promise<void> {
  if (isDemoMode) {
    demo.update(COLLECTIONS.jobs, jobId, patch);
    return;
  }
  await updateDoc(doc(getDb(), COLLECTIONS.jobs, jobId), patch);
}

/** Replaces the whole list: it is small, and a merge of arrays is not a thing Firestore does. */
export async function setJobChecklist(
  jobId: string,
  checklist: ChecklistItem[],
  author: Author,
): Promise<void> {
  await writeJob(jobId, {
    checklist,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

export type JobPatch = Partial<{
  serviceType: ServiceType;
  serviceTypes: ServiceType[];
  subServices: string[];
  visitType: VisitType;
  scheduledStart: Date;
  scheduledEnd: Date;
  price: number;
  assignedTo: string[];
  jobNotes: string;
  status: JobStatus;
  fixedTime: boolean;
}>;

export async function updateJob(
  jobId: string,
  patch: JobPatch,
  author: Author,
): Promise<void> {
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    payload[key] = value instanceof Date ? Timestamp.fromDate(value) : value;
  }

  await writeJob(jobId, payload);
}

/**
 * Moves a job, preserving its duration. Dragging a block on the calendar only
 * ever expresses a new start time — the length of the visit doesn't change
 * because it landed on a different day.
 */
export async function rescheduleJob(
  job: Job,
  newStart: Date,
  author: Author,
): Promise<{ start: Date; end: Date }> {
  const durationMs = job.scheduledEnd.toMillis() - job.scheduledStart.toMillis();
  const end = new Date(newStart.getTime() + Math.max(durationMs, 0));
  await updateJob(job.id, { scheduledStart: newStart, scheduledEnd: end }, author);
  return { start: newStart, end };
}

/**
 * Records that the customer has been told the crew is on the way, has started,
 * or has finished.
 *
 * Called only after the text has actually left, which is the point: the stamp
 * is what the screen shows as "Sent 9:14 AM", and stamping a step whose text
 * bounced would tell the crew a customer was warned when they were not.
 *
 * "Starting job" also moves the job itself to in_progress. That is the same
 * fact said twice — somebody is at the house with the machine running — and
 * keeping the calendar in step with it costs nothing here and means the day
 * view does not quietly disagree with the buttons.
 */
export async function stampJobStep(
  jobId: string,
  step: JobStep,
  author: Author,
): Promise<void> {
  const patch: Record<string, unknown> = {
    [STEP_FIELD[step]]: serverTimestamp(),
    [STEP_BY_FIELD[step]]: author.uid,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };
  if (step === "started") patch.status = "in_progress" satisfies JobStatus;
  await writeJob(jobId, patch);
}

/**
 * Signs a job off, recording whether the money was actually in hand.
 *
 * One write rather than a complete-then-pay pair: a job that is marked done and
 * then fails to record its payment reads as an unpaid job in the pipeline, and
 * chasing somebody who already paid you is the expensive kind of wrong.
 */
export async function signOffJob(
  jobId: string,
  collected: boolean,
  author: Author,
): Promise<void> {
  await writeJob(jobId, {
    status: "complete" satisfies JobStatus,
    completedAt: serverTimestamp(),
    completedBy: author.uid,
    paymentCollected: collected,
    ...(collected ? { paidAt: serverTimestamp(), paidBy: author.uid } : {}),
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

/**
 * Signs off a visit that is not paid work — an estimate, walkthrough,
 * follow-up or touch-up.
 *
 * Complete, with no payment answer recorded: paymentCollected stays null,
 * which already means "nobody was asked" rather than "no". Nothing is paid,
 * so nothing joins the money-owed list.
 */
export async function completeVisit(jobId: string, author: Author): Promise<void> {
  await writeJob(jobId, {
    status: "complete" satisfies JobStatus,
    completedAt: serverTimestamp(),
    completedBy: author.uid,
    paymentCollected: null,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

/**
 * Stamps that the review request went out.
 *
 * Written after the text is actually sent rather than before, so a send that
 * fails leaves the job eligible to ask again next time somebody opens it. The
 * opposite order would spend the one ask on a message nobody received.
 */
export async function markReviewRequested(jobId: string, author: Author): Promise<void> {
  await writeJob(jobId, {
    reviewRequestedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

/** Records payment. This is what moves a lead out of "awaiting payment". */
export async function markJobPaid(jobId: string, author: Author): Promise<void> {
  await writeJob(jobId, {
    paidAt: serverTimestamp(),
    paidBy: author.uid,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

export async function markJobUnpaid(jobId: string, author: Author): Promise<void> {
  await writeJob(jobId, {
    paidAt: null,
    paidBy: null,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

export async function deleteJob(jobId: string): Promise<void> {
  if (isDemoMode) {
    demo.remove(COLLECTIONS.jobs, jobId);
    return;
  }
  await deleteDoc(doc(getDb(), COLLECTIONS.jobs, jobId));
}

/**
 * Rain day (lib/rainDay.ts): moves a job to a new start keeping its length,
 * or skips a plan visit, and notes on the job that rain was why — so the
 * schedule and the customer's timeline can say so.
 */
export async function rainDelayJob(
  job: Job,
  change: { newStart: Date } | { skip: true },
  rainedOn: string,
  author: Author,
): Promise<void> {
  const start = job.scheduledStart.toDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  const from = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };
  if ("newStart" in change) {
    const duration = Math.max(0, job.scheduledEnd.toMillis() - job.scheduledStart.toMillis());
    payload.scheduledStart = Timestamp.fromDate(change.newStart);
    payload.scheduledEnd = Timestamp.fromDate(new Date(change.newStart.getTime() + duration));
    payload.rainDelay = { rainedOn, from, action: "moved" };
  } else {
    payload.status = "cancelled" satisfies JobStatus;
    payload.rainDelay = { rainedOn, from, action: "skipped" };
  }
  await writeJob(job.id, payload);
}
