import {
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  updateDoc,
  writeBatch,
  type DocumentData,
  type QueryDocumentSnapshot,
} from "firebase/firestore";

import { chunkIds } from "@/lib/bulkDelete";
import { phoneKey } from "@/lib/portalMatch";
import { isDemoMode } from "@/lib/demo/enabled";
import * as demo from "@/lib/demo/store";
import { COLLECTIONS, getDb } from "@/lib/firebase";
import {
  advanceOnly,
  isPipelineStage,
  PIPELINE_LABEL,
  stageForStatus,
  syncStatusToStage,
  type PipelineStage,
} from "@/lib/pipeline";
import { asLocations, asPropertyType, propertyFields } from "@/lib/property";
import { asOrgId, DEFAULT_ORG_ID } from "@/lib/org";
import { CONSENT_METHODS, type ConsentMethod, type SmsConsent, type SmsOptOut } from "@/lib/smsConsent";
import { CUSTOMER_STATUSES, LEAD_SOURCES, SERVICE_TYPES } from "@/lib/types";
import type {
  Author,
  Customer,
  CustomerLocation,
  CustomerStatus,
  LeadSource,
  Note,
  NoteKind,
  PropertyType,
  ServiceType,
} from "@/lib/types";

function asStatus(value: unknown): CustomerStatus {
  return CUSTOMER_STATUSES.includes(value as CustomerStatus)
    ? (value as CustomerStatus)
    : "lead";
}

function asServiceTypes(value: unknown): ServiceType[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is ServiceType =>
    SERVICE_TYPES.includes(item as ServiceType),
  );
}

/**
 * The consent record, read back off the document.
 *
 * Needed here rather than inferred anywhere else: `canSendTo` and the consent
 * row on the customer screen both read these two fields, and a mapper that
 * drops them makes every client-side caller see "nobody has asked" for a
 * person who agreed, declined, or replied STOP. Unmapped, the row wrote a
 * consent the crew then watched not appear.
 */
function asSmsConsent(value: unknown): SmsConsent | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const data = value as DocumentData;
  // `granted` and `at` are what every reader keys off. A record missing either
  // is not a consent, and guessing a default would invent an answer nobody
  // gave — so it reads back as no record at all, which is the honest state.
  if (typeof data.granted !== "boolean" || typeof data.at !== "string") return undefined;
  return {
    granted: data.granted,
    method: (CONSENT_METHODS.includes(data.method as ConsentMethod)
      ? data.method
      : "verbal") as ConsentMethod,
    at: data.at,
    byUid: typeof data.byUid === "string" ? data.byUid : "",
    byName: typeof data.byName === "string" ? data.byName : "",
  };
}

/**
 * The opt-out, read back off the document.
 *
 * `at` is required for the same reason as above, with one difference that
 * matters: this field existing at all is the instruction. Anything object-like
 * carrying a timestamp is honoured rather than second-guessed, because the
 * failure directions are not equal — dropping it texts somebody who said stop.
 */
function asSmsOptOut(value: unknown): SmsOptOut | null {
  if (typeof value !== "object" || value === null) return null;
  const data = value as DocumentData;
  if (typeof data.at !== "string") return null;
  return { at: data.at, keyword: typeof data.keyword === "string" ? data.keyword : "" };
}

function asNotes(value: unknown): Note[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is DocumentData => typeof item === "object" && item !== null)
    .map((item, index) => ({
      id: typeof item.id === "string" ? item.id : `note-${index}`,
      text: typeof item.text === "string" ? item.text : "",
      kind: (typeof item.kind === "string" ? item.kind : "note") as NoteKind,
      authorUid: typeof item.authorUid === "string" ? item.authorUid : "",
      authorName: typeof item.authorName === "string" ? item.authorName : "Unknown",
      createdAt: item.createdAt instanceof Timestamp ? item.createdAt : Timestamp.now(),
    }))
    .sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
}

export function toCustomer(snap: QueryDocumentSnapshot<DocumentData>): Customer {
  const data = snap.data();
  const propertyType = asPropertyType(data.propertyType);
  return {
    id: snap.id,
    orgId: asOrgId(data.orgId),
    firstName: typeof data.firstName === "string" ? data.firstName : "",
    lastName: typeof data.lastName === "string" ? data.lastName : "",
    phone: typeof data.phone === "string" ? data.phone : "",
    phoneE164: typeof data.phoneE164 === "string" ? data.phoneE164 : "",
    smsConsent: asSmsConsent(data.smsConsent),
    smsOptOut: asSmsOptOut(data.smsOptOut),
    smsReadThroughAt: data.smsReadThroughAt instanceof Timestamp ? data.smsReadThroughAt : null,
    unseenSince: data.unseenSince instanceof Timestamp ? data.unseenSince : null,
    email: typeof data.email === "string" ? data.email : "",
    address: typeof data.address === "string" ? data.address : "",
    lat: typeof data.lat === "number" ? data.lat : 0,
    lng: typeof data.lng === "number" ? data.lng : 0,
    status: asStatus(data.status),
    notes: asNotes(data.notes),
    tags: Array.isArray(data.tags) ? data.tags.filter((t) => typeof t === "string") : [],
    serviceTypes: asServiceTypes(data.serviceTypes),
    propertyType,
    // A residential record has no extra sites even if a stale document still
    // carries some — the type is what the app shows, so it decides.
    addresses: propertyType === "commercial" ? asLocations(data.addresses) : [],
    createdAt: data.createdAt instanceof Timestamp ? data.createdAt : Timestamp.now(),
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    createdByName: typeof data.createdByName === "string" ? data.createdByName : "Unknown",
    lastContactedAt:
      data.lastContactedAt instanceof Timestamp ? data.lastContactedAt : null,
    lastContactedBy: typeof data.lastContactedBy === "string" ? data.lastContactedBy : null,
    lastContactedByName:
      typeof data.lastContactedByName === "string" ? data.lastContactedByName : null,
    lifetimeValue: typeof data.lifetimeValue === "number" ? data.lifetimeValue : 0,
    // Records created before the pipeline existed default to the first stage.
    pipelineStage: isPipelineStage(data.pipelineStage) ? data.pipelineStage : "new_lead",
    pipelineChangedAt:
      data.pipelineChangedAt instanceof Timestamp ? data.pipelineChangedAt : null,
    pipelineValue: typeof data.pipelineValue === "number" ? data.pipelineValue : 0,
    source: LEAD_SOURCES.includes(data.source as LeadSource)
      ? (data.source as LeadSource)
      : "door_knock",
    sourceLeadId: typeof data.sourceLeadId === "string" ? data.sourceLeadId : null,
    // Absent on every record written before lead nurture existed, which reads
    // back as "none sent" — the truth, and the reading that leaves the age
    // guard in lib/leadNurture.ts to decide whether a sequence may start.
    nurtureStep: typeof data.nurtureStep === "number" ? data.nurtureStep : 0,
    lastNurtureAt: data.lastNurtureAt instanceof Timestamp ? data.lastNurtureAt : null,
    updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt : null,
    updatedBy: typeof data.updatedBy === "string" ? data.updatedBy : null,
    updatedByName: typeof data.updatedByName === "string" ? data.updatedByName : null,
  };
}

export function subscribeCustomers(
  onChange: (customers: Customer[]) => void,
  onError?: (error: Error) => void,
): () => void {
  if (isDemoMode) {
    return demo.subscribe<Customer>(COLLECTIONS.customers, (items) =>
      onChange([...items].sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis())),
    );
  }
  const q = query(collection(getDb(), COLLECTIONS.customers), orderBy("createdAt", "desc"));
  return onSnapshot(
    q,
    (snap) => onChange(snap.docs.map(toCustomer)),
    (error) => onError?.(error),
  );
}

function makeNote(text: string, kind: NoteKind, author: Author): Note {
  return {
    id:
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    text,
    kind,
    authorUid: author.uid,
    authorName: author.displayName,
    // serverTimestamp() is not allowed inside an array element, so the client
    // clock stamps notes. Both phones are on network time; drift is seconds.
    createdAt: Timestamp.now(),
  };
}

export interface NewCustomerInput {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  address: string;
  lat: number;
  lng: number;
  status: CustomerStatus;
  serviceTypes: ServiceType[];
  tags: string[];
  note: string;
  propertyType?: PropertyType;
  /** Extra sites, commercial only. Ignored for a residential record. */
  addresses?: CustomerLocation[];
  source?: LeadSource;
  sourceLeadId?: string | null;
}

export async function createCustomer(
  input: NewCustomerInput,
  author: Author,
): Promise<string> {
  const notes = input.note.trim() ? [makeNote(input.note.trim(), "note", author)] : [];
  const payload = {
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    phone: input.phone.trim(),
    // The same number in the one form it can be looked up by. Customers type
    // "(502) 555-0100" and Firebase hands the portal "+15025550100", so without
    // a normalised copy there is nothing for a phone sign-in to query against.
    // Empty string rather than absent when the number is unusable: a missing
    // field and a blank one must both fail to match, and an equality query on
    // a field that does not exist silently matches nothing anyway.
    phoneE164: phoneKey(input.phone) ?? "",
    email: input.email.trim().toLowerCase(),
    address: input.address.trim(),
    lat: input.lat,
    lng: input.lng,
    status: input.status,
    notes,
    tags: input.tags,
    serviceTypes: input.serviceTypes,
    ...propertyFields(input.propertyType ?? "residential", input.addresses ?? []),
    orgId: DEFAULT_ORG_ID,
    createdAt: serverTimestamp(),
    createdBy: author.uid,
    createdByName: author.displayName,
    lastContactedAt: serverTimestamp(),
    lastContactedBy: author.uid,
    lastContactedByName: author.displayName,
    lifetimeValue: 0,
    pipelineStage: "new_lead" satisfies PipelineStage,
    pipelineChangedAt: serverTimestamp(),
    pipelineValue: 0,
    source: input.source ?? "door_knock",
    sourceLeadId: input.sourceLeadId ?? null,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };

  if (isDemoMode) return demo.add(COLLECTIONS.customers, payload);
  const ref = await addDoc(collection(getDb(), COLLECTIONS.customers), payload);
  return ref.id;
}

/**
 * Every write goes through here so demo mode only has to replace the
 * persistence step, not the logic that decides what to persist.
 */
async function writeCustomer(id: string, patch: Record<string, unknown>): Promise<void> {
  if (isDemoMode) {
    demo.update(COLLECTIONS.customers, id, patch);
    return;
  }
  await updateDoc(doc(getDb(), COLLECTIONS.customers, id), patch);
}

/**
 * Moves a lead to a stage, records it on the timeline, and keeps the map pin in
 * step. This is the only way the stage should ever change — writing the field
 * directly skips the note and the pin sync.
 */
export async function setPipelineStage(
  customer: Customer,
  stage: PipelineStage,
  author: Author,
  options: { value?: number; reason?: string } = {},
): Promise<void> {
  if (customer.pipelineStage === stage && options.value === undefined) return;

  const patch: Record<string, unknown> = {
    pipelineStage: stage,
    pipelineChangedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };

  if (options.value !== undefined) patch.pipelineValue = options.value;

  if (customer.pipelineStage !== stage) {
    const note = makeNote(
      options.reason ??
        `Moved from ${PIPELINE_LABEL[customer.pipelineStage]} to ${PIPELINE_LABEL[stage]}`,
      "stage_change",
      author,
    );
    patch.notes = appendNote(customer, note);

    const nextStatus = syncStatusToStage(stage, customer.status);
    if (nextStatus) patch.status = nextStatus;
  }

  await writeCustomer(customer.id, patch);
}

/**
 * Advances a lead in response to something that happened — a quote going out,
 * a job being booked. Never drags it backwards; see advanceOnly().
 */
export async function advancePipeline(
  customer: Customer,
  candidate: PipelineStage,
  author: Author,
  options: { value?: number; reason?: string } = {},
): Promise<void> {
  const target = advanceOnly(customer.pipelineStage, candidate);
  if (target === customer.pipelineStage && options.value === undefined) return;
  await setPipelineStage(customer, target, author, options);
}

export type CustomerPatch = Partial<
  Pick<
    Customer,
    | "firstName"
    | "lastName"
    | "phone"
    | "email"
    | "address"
    | "lat"
    | "lng"
    | "status"
    | "tags"
    | "serviceTypes"
    | "lifetimeValue"
    | "propertyType"
    | "addresses"
    // Recorded from the customer screen when a crew member asks. smsOptOut is
    // deliberately absent: that one is written by the inbound webhook alone,
    // because it represents the customer's own instruction and nobody in the
    // office gets to edit it away from a screen.
    | "smsConsent"
  >
>;

/**
 * Every mutation stamps updatedBy/updatedAt. Conflicts resolve last-write-wins
 * (Firestore's default) and the stamp is what the UI shows so the other person
 * can see their edit was replaced and by whom.
 */
export async function updateCustomer(
  id: string,
  patch: CustomerPatch,
  author: Author,
): Promise<void> {
  await writeCustomer(id, {
    ...patch,
    // Stored lowercase so the account portal's exact-match lookup finds it.
    ...(typeof patch.email === "string" ? { email: patch.email.trim().toLowerCase() } : {}),
    // And kept in step with the typed number, for the same reason. A patch that
    // changes the phone without this would leave the portal matching the old
    // one — so the customer signs in and sees nothing, or worse, somebody who
    // inherited the number signs in and sees them.
    ...(typeof patch.phone === "string" ? { phoneE164: phoneKey(patch.phone) ?? "" } : {}),
    // Only when the type is part of this edit: a patch that touches neither
    // field must not reach in and clear the sites of a commercial customer.
    ...(patch.propertyType
      ? propertyFields(patch.propertyType, patch.addresses ?? [])
      : {}),
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

/**
 * One note, appended without rewriting the array.
 *
 * This replaces a rewrite — `notes: [...customer.notes, note]` — and the
 * comment that justified it, which said arrayUnion "de-duplicates by deep
 * equality and cannot express newest-first ordering". Neither objection
 * survives contact with the rest of the file:
 *
 *   dedup cannot bite, because makeNote stamps every note with a
 *   crypto.randomUUID(), so no two notes are ever deeply equal;
 *
 *   ordering is a read concern already solved — asNotes sorts by createdAt
 *   descending on the way in, so the stored order never mattered.
 *
 * What the rewrite did cost was real. lib/server/customerNotes.ts appends with
 * FieldValue.arrayUnion from nine places, including the inbound-SMS webhook,
 * the nurture cron and the blast. Any note the server added between this
 * client's last snapshot and its write was silently erased — and the one that
 * matters most is the inbound reply, the only record that a customer wrote
 * back. On a phone on a porch with one bar, that window is not milliseconds.
 *
 * Demo mode keeps the array form: it has no Firestore to interpret a sentinel,
 * and lib/demo/store would persist the FieldValue object itself.
 */
function appendNote(customer: Customer, note: Note): unknown {
  return isDemoMode ? [...customer.notes, note] : arrayUnion(note);
}

/**
 * serverTimestamp() is still not allowed inside an array element, which is why
 * makeNote stamps with the client clock. The server does exactly the same in
 * its own arrayUnion, so both sides agree.
 */
export async function addNote(
  customer: Customer,
  text: string,
  kind: NoteKind,
  author: Author,
): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  const note = makeNote(trimmed, kind, author);
  await writeCustomer(customer.id, {
    notes: appendNote(customer, note),
    lastContactedAt: serverTimestamp(),
    lastContactedBy: author.uid,
    lastContactedByName: author.displayName,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

export async function changeStatus(
  customer: Customer,
  status: CustomerStatus,
  author: Author,
): Promise<void> {
  if (customer.status === status) return;
  const note = makeNote(
    `Status changed from ${customer.status.replace(/_/g, " ")} to ${status.replace(/_/g, " ")}`,
    "status_change",
    author,
  );
  const patch: Record<string, unknown> = {
    status,
    notes: appendNote(customer, note),
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };

  // Marking a pin "not interested" or "do not knock" closes the deal too —
  // otherwise it sits in an open column forever asking to be chased.
  const closedStage = stageForStatus(status);
  if (closedStage && customer.pipelineStage !== closedStage) {
    patch.pipelineStage = closedStage;
    patch.pipelineChangedAt = serverTimestamp();
  }

  await writeCustomer(customer.id, patch);
}

/**
 * Places a record that arrived without coordinates — an import, a lead form
 * with an address but no pin, or a commercial customer typed in at a desk with
 * four addresses and no map in sight.
 *
 * Deliberately narrower than updateCustomer: a bulk backfill running over the
 * whole book should not be able to write anything except positions. The pin
 * and the other sites move together or not at all, in one write, because a
 * record with four addresses should cost one save rather than four.
 */
export async function placeCustomer(
  id: string,
  place: { lat?: number; lng?: number; addresses?: CustomerLocation[] },
  author: Author,
): Promise<void> {
  // The stamps are not optional: firestore.rules refuses any update that does
  // not carry a fresh updatedBy/updatedAt from the caller.
  await writeCustomer(id, {
    ...(typeof place.lat === "number" && typeof place.lng === "number"
      ? { lat: place.lat, lng: place.lng }
      : {}),
    ...(place.addresses ? { addresses: asLocations(place.addresses) } : {}),
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

export async function markContacted(customer: Customer, author: Author): Promise<void> {
  await writeCustomer(customer.id, {
    lastContactedAt: serverTimestamp(),
    lastContactedBy: author.uid,
    lastContactedByName: author.displayName,
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  });
}

/**
 * Clears the blue "new" dot once somebody has opened the profile.
 *
 * Writes that one field and nothing else — not even the author stamp. Opening
 * a client is not editing them, and stamping "last edited by" on every view
 * would bury the edits that matter. firestore.rules allows exactly this write
 * (unseenSince to null, no other field) without the stamp, and nothing more.
 */
export async function markCustomerSeen(id: string): Promise<void> {
  await writeCustomer(id, { unseenSince: null });
}

/** Mark only the messages actually displayed, never a newer reply arriving concurrently. */
export async function markSmsThreadRead(
  customerId: string,
  throughMillis: number,
  author: Author,
): Promise<void> {
  if (!Number.isFinite(throughMillis) || throughMillis < 0) return;
  const patch = {
    smsReadThroughAt: Timestamp.fromMillis(throughMillis),
    updatedAt: serverTimestamp(),
    updatedBy: author.uid,
    updatedByName: author.displayName,
  };
  if (isDemoMode) {
    const customer = demo.get<Customer>(COLLECTIONS.customers, customerId);
    if (!customer || (customer.smsReadThroughAt?.toMillis() ?? -1) >= throughMillis) return;
    await writeCustomer(customerId, patch);
    return;
  }
  const ref = doc(getDb(), COLLECTIONS.customers, customerId);
  await runTransaction(getDb(), async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) return;
    const previous = snapshot.data().smsReadThroughAt;
    if (previous instanceof Timestamp && previous.toMillis() >= throughMillis) return;
    transaction.update(ref, patch);
  });
}

export async function deleteCustomer(id: string): Promise<void> {
  if (isDemoMode) {
    demo.remove(COLLECTIONS.customers, id);
    return;
  }
  await deleteDoc(doc(getDb(), COLLECTIONS.customers, id));
}

/**
 * Delete several clients at once, from the list's select mode.
 *
 * Their estimates and invoices are deliberately left alone. Every document
 * stores the customer's name on itself, so the paperwork still reads correctly
 * with the client gone, and — the reason this is the right default — deleting
 * the documents would silently rewrite past revenue on the dashboard, the Money
 * screen and Reports. Tidying up the client list should never move last
 * quarter's numbers.
 *
 * Batched and chunked for the same reasons as deleteDocuments.
 */
export async function deleteCustomers(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  if (isDemoMode) {
    for (const id of ids) demo.remove(COLLECTIONS.customers, id);
    return;
  }
  const db = getDb();
  for (const chunk of chunkIds(ids)) {
    const batch = writeBatch(db);
    for (const id of chunk) batch.delete(doc(db, COLLECTIONS.customers, id));
    await batch.commit();
  }
}
