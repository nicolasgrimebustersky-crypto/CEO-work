import type { Role } from "@/lib/auth/roles";
import type { Timestamp } from "firebase/firestore";

import type { ChecklistItem } from "./checklists";
import type { PipelineStage } from "./pipeline";
import type { SmsConsent, SmsOptOut } from "./smsConsent";
import type { VisitType } from "./visitTypes";

/**
 * What a door is, in the order the picker shows them: the open ones first,
 * warmest last, then the two closed ones. Every status is a pin colour and a
 * pin mark (lib/status.ts, components/map/pinGlyphs.tsx), and the list is
 * mirrored in firestore.rules — add here, add there.
 */
export const CUSTOMER_STATUSES = [
  "lead",
  "not_home",
  "callback",
  "interested",
  "quoted",
  "customer",
  "not_interested",
  "do_not_knock",
] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export const SERVICE_TYPES = [
  "pressure_washing",
  "landscaping",
  "snow_removal",
] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

/**
 * A house or a business. The distinction earns its place by changing what a
 * record can hold: a house is one front door, and a commercial customer is
 * often one contact, one bill and several sites — the apartment company with
 * four properties, the restaurant group with three patios. Those were being
 * entered as separate customers that nothing tied together.
 *
 * Mirrored in firestore.rules — add here, add there.
 */
export const PROPERTY_TYPES = ["residential", "commercial"] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const JOB_STATUSES = [
  "scheduled",
  "in_progress",
  "complete",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const QUOTE_STATUSES = [
  "sent",
  "accepted",
  "declined",
  "no_response",
] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

/**
 * Note kinds share one timeline per customer. SMS entries are written by the
 * SMS API routes; everything else is written from the client.
 */
export const NOTE_KINDS = [
  "note",
  "status_change",
  "sms_out",
  "sms_in",
  "email_out",
  "quote",
  "job",
  "stage_change",
  "lead_import",
] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export interface Note {
  id: string;
  text: string;
  kind: NoteKind;
  authorUid: string;
  /** Denormalised so the timeline renders without a second read. */
  authorName: string;
  createdAt: Timestamp;
}

export interface AppUser {
  uid: string;
  /**
   * Which business this account belongs to. Absent on every profile written
   * before this field existed, which is why every read goes through
   * lib/db/users.ts rather than testing this field directly — a missing
   * value has to default to the one org that existed at the time, exactly as
   * firestore.rules' myOrgId() does. See lib/org.ts.
   */
  orgId?: string;
  displayName: string;
  /**
   * "crew" can use the app; "pending" has registered and can see nothing until
   * somebody already inside approves them. Absent on profiles written before
   * sign-up existed, which is why every read goes through
   * lib/auth/roles.ts rather than testing this field directly — a missing
   * value has to mean pending, not crew.
   */
  role?: Role;
  phone: string;
  currentLat: number | null;
  currentLng: number | null;
  lastLocationUpdate: Timestamp | null;
  isActive: boolean;
  /** Optional override; otherwise assigned deterministically. See lib/userColor.ts */
  color?: string | null;
  /**
   * Notification categories this person has switched OFF. Stored as the
   * exceptions rather than the selections, so an event type added later reaches
   * everyone by default instead of nobody. See lib/notifications/events.ts.
   */
  mutedNotifications: string[];
  /**
   * Which notification categories the admin has granted this person. Absent
   * means all of them — a profile written before scopes existed must not
   * silently stop hearing about the job it was just assigned, so restricting
   * is always an explicit act. See lib/notifications/events.ts.
   */
  notificationScopes?: string[] | null;
  /**
   * Hold push overnight. The bell and the badge are unaffected — only the
   * interruption is. See lib/notifications/quietHours.ts.
   */
  quietHours: boolean;
  /**
   * Screens this person switched off in their menu, by path. Hiding a screen
   * is a tidier menu, not a permission. See lib/menuVisibility.ts.
   */
  hiddenMenu: string[];
}

/**
 * One more site belonging to a commercial customer.
 *
 * Coordinates are 0,0 when the address could not be geocoded, which is the
 * same thing an un-geocoded import looks like and is handled the same way:
 * lib/maps.ts treats 0,0 as no fix and navigates to the written address
 * instead. A site that could not be placed on the map is still a site somebody
 * has to drive to, so it is kept rather than refused.
 */
export interface CustomerLocation {
  address: string;
  lat: number;
  lng: number;
}

export interface Customer {
  id: string;
  /** Which business this record belongs to. See lib/org.ts. */
  orgId: string;
  firstName: string;
  lastName: string;
  phone: string;
  /**
   * The phone in E.164 ("+15025550100"), written alongside the typed one.
   *
   * Exists so the customer portal can look somebody up by the number Firebase
   * verified — the typed field holds whatever was tapped in on a porch and
   * cannot be matched against it. Optional because records written before this
   * field existed do not have it; scripts/backfill-phone-e164.mjs fills them.
   */
  phoneE164?: string;
  /**
   * Whether this person agreed to be texted, who asked and when.
   *
   * Absent on every record written before consent was tracked, which reads as
   * "nobody has asked" rather than "they said no" — see lib/smsConsent.ts,
   * which permits sending in that case and tells the crew to ask.
   */
  smsConsent?: SmsConsent;
  /**
   * Set when this person replied STOP. Outranks smsConsent, including one
   * recorded afterwards. Cleared only by them texting START.
   */
  smsOptOut?: SmsOptOut | null;
  /** Newest SMS timestamp viewed by the crew; newer replies return to Needs reply. */
  smsReadThroughAt?: Timestamp | null;
  /**
   * The blue "new" dot. Set when somebody submits a website form (a new client,
   * or an existing one asking again) and cleared the first time anyone opens
   * the profile — an unread marker, not a status. Absent or null means seen.
   */
  unseenSince?: Timestamp | null;
  email: string;
  address: string;
  lat: number;
  lng: number;
  status: CustomerStatus;
  notes: Note[];
  tags: string[];
  /** Service types this customer has been quoted for or bought. Drives map filtering. */
  serviceTypes: ServiceType[];
  /**
   * A house or a business. Absent on every record written before this existed,
   * which reads back as 'residential' — the overwhelming majority, and the
   * reading that changes nothing about how those records behave.
   */
  propertyType: PropertyType;
  /**
   * The *other* sites, for a commercial customer. `address`/`lat`/`lng` above
   * stay the primary one, so every existing screen, the map pin and the
   * directions link keep working without knowing this field exists.
   *
   * Always empty for a residential customer: one house, one address. See
   * lib/db/customers.ts, which enforces that on write rather than trusting a
   * caller to have cleared it.
   */
  addresses: CustomerLocation[];
  createdAt: Timestamp;
  createdBy: string;
  createdByName: string;
  lastContactedAt: Timestamp | null;
  lastContactedBy: string | null;
  lastContactedByName: string | null;
  lifetimeValue: number;
  /** Where this lead sits in the pipeline. See lib/pipeline.ts. */
  pipelineStage: PipelineStage;
  /** When it last moved, for the "sitting untouched" warning on the board. */
  pipelineChangedAt: Timestamp | null;
  /** Value of the open opportunity — the latest quote, until a job prices it. */
  pipelineValue: number;
  /** Set when the lead came from a Meta Lead Ad rather than a door knock. */
  source: LeadSource;
  /** Meta's leadgen id, kept so the same lead can never be imported twice. */
  sourceLeadId: string | null;
  /**
   * How many lead-nurture texts have gone out. See lib/leadNurture.ts.
   *
   * Absent on every record written before this existed, which reads back as 0
   * — the right reading, because none of them has had one. The sequence will
   * not start for an old lead regardless: MAX_AGE_TO_START_DAYS stops the day
   * this shipped from being a mass text to everybody ever entered.
   */
  nurtureStep: number;
  /** When the last one went, for the minimum gap between touches. */
  lastNurtureAt: Timestamp | null;
  /** Last-write-wins conflict stamp, surfaced in the UI. */
  updatedAt: Timestamp | null;
  updatedBy: string | null;
  updatedByName: string | null;
}

export interface Photo {
  url: string;
  /** Storage path, kept so the file can be deleted with the job. */
  path: string;
  takenBy: string;
  takenByName: string;
  takenAt: Timestamp;
}

export interface Job {
  id: string;
  /** Which business this record belongs to. See lib/org.ts. */
  orgId: string;
  customerId: string;
  serviceType: ServiceType;
  /**
   * Every main service this job covers, first one = `serviceType`, and the
   * specific services under them (lib/subServices.ts). A job saved before
   * these existed reads as just its `serviceType`, with nothing specific.
   */
  serviceTypes: ServiceType[];
  subServices: string[];
  /**
   * What the trip is for — paid work, or an estimate, walkthrough, follow-up
   * or touch-up. "service" on every job saved before this existed. Only a
   * service job is billable; see lib/visitTypes.ts.
   */
  visitType: VisitType;
  /**
   * The customer was promised this time. Optimize Route never moves it, and
   * "Update today's times" leaves it alone (lib/dayRoute.ts). False on every
   * job saved before this existed.
   */
  fixedTime: boolean;
  scheduledStart: Timestamp;
  scheduledEnd: Timestamp;
  status: JobStatus;
  price: number;
  assignedTo: string[];
  beforePhotos: Photo[];
  afterPhotos: Photo[];
  jobNotes: string;
  /** The steps the visit is not finished without. See lib/checklists.ts. */
  checklist: ChecklistItem[];
  /**
   * The on-site sequence: pulling up, starting, finishing. Each is stamped only
   * once the customer's text has actually gone out, so a stamp is evidence the
   * customer was told rather than evidence somebody pressed a button. See
   * lib/jobFlow.ts.
   */
  enRouteAt: Timestamp | null;
  enRouteBy: string | null;
  startedAt: Timestamp | null;
  startedBy: string | null;
  finishedAt: Timestamp | null;
  finishedBy: string | null;
  completedAt: Timestamp | null;
  completedBy: string | null;
  /**
   * What the person signing the job off answered when asked whether they had
   * the money in hand. Null on a job completed before the question existed, or
   * through any path that does not ask — which is not the same as "no".
   */
  paymentCollected: boolean | null;
  /** Null until the money actually lands. Drives the awaiting-payment stage. */
  paidAt: Timestamp | null;
  paidBy: string | null;
  /**
   * When the Google review request went out, so it goes out once and no more.
   * Null on every job signed off before this existed, and on every one where
   * the money was not collected — see lib/reviewRequest.ts.
   */
  reviewRequestedAt: Timestamp | null;
  createdAt: Timestamp;
  createdBy: string;
  createdByName: string;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
  updatedByName: string | null;
}

export interface Quote {
  id: string;
  /** Which business this record belongs to. See lib/org.ts. */
  orgId: string;
  customerId: string;
  serviceType: ServiceType;
  amount: number;
  sentAt: Timestamp;
  sentBy: string;
  sentByName: string;
  status: QuoteStatus;
  followUpCount: number;
  lastFollowUpAt: Timestamp | null;
}

/**
 * A door-knocking route: a named, ordered list of doors somebody is going to
 * walk. See lib/knock/plan.ts for the ordering and lib/db/knockRoutes.ts for
 * the writes.
 */
export const ROUTE_STATUSES = ["planned", "walking", "done"] as const;
export type RouteStatus = (typeof ROUTE_STATUSES)[number];

export const ROUTE_STATUS_LABEL: Record<RouteStatus, string> = {
  planned: "Planned",
  walking: "Out walking",
  done: "Finished",
};

export interface KnockRoute {
  id: string;
  /** Which business this record belongs to. See lib/org.ts. */
  orgId: string;
  name: string;
  /** The day it is meant to be walked. Null for "whenever there's a gap". */
  walkDate: Timestamp | null;
  /** Crew uids. Empty means nobody has picked it up yet. */
  assignedTo: string[];
  /** Customer ids, in the order they are to be walked. Order is the point. */
  stopIds: string[];
  /**
   * Which of those doors have been knocked. A separate list rather than a flag
   * on the customer, because knocking a door on Tuesday's route says nothing
   * about whether it was knocked on last month's.
   */
  knockedIds: string[];
  status: RouteStatus;
  notes: string;
  createdAt: Timestamp;
  createdBy: string;
  createdByName: string;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
  updatedByName: string | null;
}

/**
 * A territory: an area of streets somebody owns, drawn on the map.
 *
 * The complement of a route. A route is doors you already have pins for; a
 * territory is the ground you have not knocked yet, which cannot be a list of
 * ids because the pins do not exist. See lib/knock/territory.ts.
 */
export interface Territory {
  id: string;
  /** Which business this record belongs to. See lib/org.ts. */
  orgId: string;
  name: string;
  /**
   * The outline, in the order it was drawn. Stored as an array of maps because
   * Firestore cannot hold an array of arrays.
   */
  boundary: LatLng[];
  /** Crew uids. Empty means it is unclaimed ground. */
  assignedTo: string[];
  notes: string;
  /** Retired territories stay for the record but come off the map. */
  active: boolean;
  createdAt: Timestamp;
  createdBy: string;
  createdByName: string;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
  updatedByName: string | null;
}

export const LEAD_SOURCES = [
  "door_knock",
  "meta_lead_ad",
  "website_quote",
  "website_booking",
  "referral",
  "manual",
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const LEAD_SOURCE_LABEL: Record<LeadSource, string> = {
  door_knock: "Door knock",
  meta_lead_ad: "Facebook / Instagram",
  // Written by app/api/leads/website. Until these were listed, the mapper
  // dropped them as unknown and the profile read "Door knock".
  website_quote: "Website — instant quote",
  website_booking: "Website — booking form",
  referral: "Referral",
  manual: "Added by hand",
};

export interface LatLng {
  lat: number;
  lng: number;
}

/** Whoever is signed in on this device. Every write is stamped with one. */
/**
 * A follow-up: something somebody has to do, by a day, usually about a client.
 * The rules for due days and reminders are in lib/tasks.ts.
 */
export interface Task {
  id: string;
  /** Which business this record belongs to. See lib/org.ts. */
  orgId: string;
  title: string;
  notes: string;
  /** A day, stored at 9:00 local. Null is "no date": on the list, never nags. */
  dueAt: Timestamp | null;
  customerId: string | null;
  /** Copied at save time so the list reads without loading every client. */
  customerName: string | null;
  /** The estimate or invoice it is about, if any. */
  documentId: string | null;
  /** Crew uid. Null means it is on the list of whoever wrote it. */
  assignedTo: string | null;
  doneAt: Timestamp | null;
  doneBy: string | null;
  /** Set by the morning reminder so each task buzzes once; cleared on reschedule. */
  remindedAt: Timestamp | null;
  createdAt: Timestamp;
  createdBy: string;
  createdByName: string;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
  updatedByName: string | null;
}

export interface Author {
  uid: string;
  displayName: string;
}


/** A team chat thread: a direct message or a group. */
export interface Conversation {
  id: string;
  /** Which business this thread belongs to. See lib/org.ts. */
  orgId: string;
  /** Groups only. A direct chat is named after the other person at render. */
  title: string;
  memberUids: string[];
  createdAt: Timestamp | null;
  createdBy: string;
  /** Denormalised from the newest message, so the list needs no subquery. */
  lastMessageAt: Timestamp | null;
  lastMessageText: string;
  lastMessageBy: string;
}

export interface ChatMessage {
  id: string;
  text: string;
  authorUid: string;
  authorName: string;
  createdAt: Timestamp | null;
}
