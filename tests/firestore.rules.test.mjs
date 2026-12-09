/**
 * Security-rules tests for firestore.rules, run against the Firestore emulator.
 *
 *   npm run test:rules
 *
 * The allowlist in firestore.rules ships with placeholder uids; this harness
 * swaps them for 'alice' and 'bob' so the rules can be exercised without
 * anyone's real uid being committed. That means the tests keep working after
 * you fill in the real uids, and they will catch it if a future edit widens
 * access beyond the two crew accounts.
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { test, before, after, beforeEach, describe } from "node:test";

import { rulesWithTestCrew } from "./rulesSource.mjs";

import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  Timestamp,
  setDoc,
  updateDoc,
  deleteField,
  where,
} from "firebase/firestore";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

let testEnv;
/**
 * A sign-in that has entered its code: auth_time is in the otpAuths claim.
 * Every crew context below carries this, because without it the rules refuse
 * them everything — which tests/firestore.rules.test.mjs proves further down,
 * in "the sign-in code". Outsiders and pending accounts deliberately do not.
 */
const SIGNED_IN_AT = 1_700_000_000;
const VERIFIED = { auth_time: SIGNED_IN_AT, otpAuths: [SIGNED_IN_AT] };
let alice;
let bob;
let mallory;
let aliceNoCode;
let dana;
let newbie;
let admin;
let anon;

/* ---------------------------------------------------------------- fixtures */

// Every helper below stamps the one org this suite tests: exactly what
// lib/db/*.ts sends today, and what DEFAULT_ORG_ID in lib/org.ts resolves to.
// createsInMyOrg() in firestore.rules requires a real orgId on every create —
// deliberately stricter than the legacy-default read path — so a create
// fixture with none would fail for a reason that has nothing to do with what
// the test is checking. Cross-org denial itself is
// tests/orgIsolation.rules.test.mjs, not here: this file is still the
// single-org suite it always was, proving that ordinary crew data with one
// business keeps working exactly as it did before orgId existed.
const ORG_ID = "grime-busters";

function customerDoc(uid, overrides = {}) {
  return {
    orgId: ORG_ID,
    firstName: "Test",
    lastName: "House",
    status: "lead",
    pipelineStage: "new_lead",
    lat: 38.4,
    lng: -85.4,
    notes: [],
    createdBy: uid,
    updatedBy: uid,
    ...overrides,
  };
}

function jobDoc(uid, overrides = {}) {
  return {
    orgId: ORG_ID,
    customerId: "c1",
    serviceType: "pressure_washing",
    status: "scheduled",
    price: 250,
    assignedTo: [uid],
    beforePhotos: [],
    afterPhotos: [],
    jobNotes: "",
    createdBy: uid,
    updatedBy: uid,
    ...overrides,
  };
}

function quoteDoc(uid, overrides = {}) {
  return {
    orgId: ORG_ID,
    customerId: "c1",
    serviceType: "landscaping",
    amount: 400,
    status: "sent",
    sentBy: uid,
    sentByName: "Test",
    followUpCount: 0,
    ...overrides,
  };
}

function businessDoc(uid, overrides = {}) {
  return {
    orgId: ORG_ID,
    number: "8904",
    kind: "estimate",
    status: "draft",
    customerId: "c1",
    customerName: "Test House",
    serviceType: "pressure_washing",
    lineItems: [
      { id: "li-1", description: "House wash", quantity: 1, unitPrice: 450, taxable: true },
    ],
    payments: [],
    discount: 0,
    taxRatePct: 6,
    subtotal: 450,
    taxAmount: 27,
    total: 477,
    amountPaid: 0,
    balanceDue: 477,
    notes: "",
    createdBy: uid,
    updatedBy: uid,
    ...overrides,
  };
}

function serviceDoc(uid, overrides = {}) {
  return {
    orgId: ORG_ID,
    name: "House wash",
    description: "Soft wash, two storey, includes gutter faces",
    unitPrice: 450,
    serviceType: "pressure_washing",
    taxable: true,
    timesUsed: 3,
    createdBy: uid,
    ...overrides,
  };
}

function notificationDoc(actorUid, forUid, overrides = {}) {
  return {
    orgId: ORG_ID,
    forUid,
    actorUid,
    actorName: "Test",
    type: "job_created",
    title: "Job scheduled",
    body: "somewhere",
    customerId: "c1",
    jobId: "j1",
    readAt: null,
    ...overrides,
  };
}

/** A write shaped exactly like what lib/db/* sends, stamps included. */
function stampedUpdate(uid, fields) {
  return { ...fields, updatedBy: uid, updatedAt: serverTimestamp() };
}

before(async () => {
  const rules = rulesWithTestCrew(join(repoRoot, "firestore.rules"));

  testEnv = await initializeTestEnvironment({
    // Its own project, not the storage suite's: the two files run at the
    // same time, and this one clears Firestore before every test. Sharing an
    // id wiped the crew profiles the storage suite seeds for its
    // cross-service approved-hire checks, mid-run.
    projectId: "gb-rules-test-firestore",
    firestore: { rules, host: "127.0.0.1", port: 8080 },
  });

  alice = testEnv.authenticatedContext("alice", VERIFIED).firestore();
  bob = testEnv.authenticatedContext("bob", VERIFIED).firestore();
  mallory = testEnv.authenticatedContext("mallory").firestore();
  // Alice again, signed in with her password and nothing else: approved crew,
  // no otpAuths claim. "Entered the password, never entered the code."
  aliceNoCode = testEnv.authenticatedContext("alice").firestore();
  // Registered and approved — crew by role rather than by uid.
  dana = testEnv.authenticatedContext("dana", VERIFIED).firestore();
  // Signed in with no profile document at all: the instant after registering.
  newbie = testEnv.authenticatedContext("newbie").firestore();
  // The one account that can grant access. Identified by the email on its
  // token, which is what the rules check — not by uid, and not by anything
  // stored in the database.
  admin = testEnv
    .authenticatedContext("nicolas", { email: "solidacreexteriorsllc@gmail.com", ...VERIFIED })
    .firestore();
  anon = testEnv.unauthenticatedContext().firestore();
});

/**
 * Reset between tests. Without this, one test's writes change what the next
 * one is asserting against — which cost real debugging time when a status
 * change in an earlier run made a later expectation look broken.
 */
beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "customers/c1"), customerDoc("alice"));
    await setDoc(doc(db, "jobs/j1"), jobDoc("alice"));
    await setDoc(doc(db, "quotes/q1"), quoteDoc("alice"));
    await setDoc(doc(db, "notifications/n1"), notificationDoc("alice", "bob"));
    await setDoc(doc(db, "documents/d1"), businessDoc("alice"));
    await setDoc(doc(db, "services/s1"), serviceDoc("alice"));
    // Alice and Bob deliberately have NO role field. They are the bootstrap
    // uids, and the rules must treat them as crew regardless — that is what
    // stops a profile mishap locking the owners out of their own business.
    await setDoc(doc(db, "users/alice"), { displayName: "Alice" });
    await setDoc(doc(db, "users/bob"), { displayName: "Bob" });
    await setDoc(doc(db, "users/mallory"), { displayName: "Mallory", role: "pending" });
    await setDoc(doc(db, "users/dana"), { displayName: "Dana", role: "crew" });
    await setDoc(doc(db, "knockRoutes/r1"), {
      name: "Ridgemoor sweep",
      status: "planned",
      assignedTo: ["bob"],
      stopIds: ["c1"],
      knockedIds: [],
      createdBy: "alice",
      createdByName: "Alice",
      updatedBy: "alice",
    });
    await setDoc(doc(db, "conversations/conv1"), {
      title: "",
      memberUids: ["alice", "bob"],
      createdBy: "alice",
      createdByName: "Alice",
      lastMessageAt: null,
      lastMessageText: "",
      lastMessageBy: "",
    });
    await setDoc(doc(db, "conversations/conv1/messages/m1"), {
      text: "on my way",
      authorUid: "alice",
      authorName: "Alice",
    });
    // A thread a since-revoked account is still named in. Without this, the
    // pending-account cases below pass for the wrong reason — mallory is not
    // in conv1, so she was refused for membership and her ROLE was never
    // what the test proved.
    await setDoc(doc(db, "conversations/conv2"), {
      title: "",
      memberUids: ["alice", "mallory"],
      createdBy: "alice",
      createdByName: "Alice",
      lastMessageAt: null,
      lastMessageText: "",
      lastMessageBy: "",
    });
    await setDoc(doc(db, "conversations/conv2/messages/m2"), {
      text: "before the access was pulled",
      authorUid: "alice",
      authorName: "Alice",
    });
    await setDoc(doc(db, "territories/t1"), {
      name: "Ridgemoor",
      boundary: [
        { lat: 38.4, lng: -85.38 },
        { lat: 38.41, lng: -85.38 },
        { lat: 38.41, lng: -85.37 },
      ],
      assignedTo: ["alice"],
      active: true,
      createdBy: "alice",
      createdByName: "Alice",
      updatedBy: "alice",
    });
    await setDoc(doc(db, "tasks/k1"), {
      title: "Call Marta back",
      notes: "",
      dueAt: Timestamp.fromDate(new Date("2026-11-04T14:00:00Z")),
      customerId: "c1",
      customerName: "Marta Oakley",
      documentId: null,
      assignedTo: "bob",
      doneAt: null,
      doneBy: null,
      remindedAt: Timestamp.fromDate(new Date("2026-11-04T13:00:00Z")),
      createdBy: "alice",
      createdByName: "Alice",
      updatedBy: "alice",
    });
    await setDoc(doc(db, "pushTokens/t-alice"), {
      uid: "alice",
      token: "alice-device-token",
      label: "iPhone · Safari",
    });
  });
});

after(async () => {
  await testEnv?.cleanup();
});

/* ------------------------------------------------------------- the gateway */

describe("the two-account allowlist", () => {
  test("a crew account can read and write customers", async () => {
    await assertSucceeds(addDoc(collection(alice, "customers"), customerDoc("alice")));
    await assertSucceeds(getDocs(collection(bob, "customers")));
  });

  test("a signed-in account that is not on the allowlist gets nothing", async () => {
    await assertFails(getDocs(collection(mallory, "customers")));
    await assertFails(addDoc(collection(mallory, "customers"), customerDoc("mallory")));
    await assertFails(getDocs(collection(mallory, "users")));
    await assertFails(getDocs(collection(mallory, "jobs")));
    await assertFails(addDoc(collection(mallory, "jobs"), jobDoc("mallory")));
    await assertFails(getDocs(collection(mallory, "quotes")));
    await assertFails(addDoc(collection(mallory, "quotes"), quoteDoc("mallory")));
    await assertFails(getDocs(collection(mallory, "notifications")));
    await assertFails(getDocs(collection(mallory, "documents")));
    await assertFails(addDoc(collection(mallory, "documents"), businessDoc("mallory")));
    await assertFails(getDocs(collection(mallory, "services")));
    await assertFails(addDoc(collection(mallory, "services"), serviceDoc("mallory")));
    await assertFails(getDocs(collection(mallory, "knockRoutes")));
    await assertFails(getDocs(collection(mallory, "territories")));
    await assertFails(getDocs(collection(mallory, "pushTokens")));
    await assertFails(
      addDoc(collection(mallory, "pushTokens"), { uid: "mallory", token: "t" }),
    );
  });

  test("an unauthenticated caller gets nothing", async () => {
    await assertFails(getDocs(collection(anon, "customers")));
    await assertFails(addDoc(collection(anon, "customers"), customerDoc("alice")));
    await assertFails(getDocs(collection(anon, "jobs")));
  });

  test("collections that are not listed in the rules are denied outright", async () => {
    await assertFails(addDoc(collection(alice, "secrets"), { x: 1 }));
  });
});

/* --------------------------------------------------------------- customers */

describe("customer author stamps", () => {
  test("a customer cannot be created under someone else's name", async () => {
    await assertFails(addDoc(collection(alice, "customers"), customerDoc("bob")));
  });

  test("an update must be stamped by the caller", async () => {
    await assertSucceeds(
      updateDoc(doc(bob, "customers/c1"), stampedUpdate("bob", { status: "quoted" })),
    );
    await assertFails(
      updateDoc(doc(bob, "customers/c1"), stampedUpdate("alice", { status: "quoted" })),
    );
  });

  test("an update that does not refresh the stamp is rejected", async () => {
    // `request.resource.data` is the merged document on an update, so a payload
    // that omits `updatedBy` inherits the stored value. The rules require
    // `updatedAt` in the diff specifically to close that path.
    await assertFails(updateDoc(doc(alice, "customers/c1"), { status: "customer" }));
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), { status: "customer", updatedBy: "alice" }),
    );
  });

  test("every property type the picker offers is accepted", async () => {
    // The rules mirror PROPERTY_TYPES in lib/types.ts by hand, same as the
    // statuses below. A type added to the app and not here would let a phone
    // save a customer the database then refuses.
    for (const propertyType of ["residential", "commercial"]) {
      await assertSucceeds(
        addDoc(collection(alice, "customers"), customerDoc("alice", { propertyType })),
      );
    }
  });

  test("a customer with a bogus property type is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { propertyType: "industrial" })),
    );
  });

  test("a customer written before property types existed is still editable", async () => {
    // The guard is deliberately optional. Every record in the book predates
    // the field, and a rule that required it would freeze all of them.
    await assertSucceeds(addDoc(collection(alice, "customers"), customerDoc("alice")));
    await assertSucceeds(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { status: "interested" })),
    );
  });

  test("the extra sites of a commercial customer must be a list", async () => {
    await assertSucceeds(
      addDoc(
        collection(alice, "customers"),
        customerDoc("alice", {
          propertyType: "commercial",
          addresses: [{ address: "410 Herr Ln", lat: 38.2718, lng: -85.6156 }],
        }),
      ),
    );
    await assertFails(
      addDoc(
        collection(alice, "customers"),
        customerDoc("alice", { propertyType: "commercial", addresses: "410 Herr Ln" }),
      ),
    );
  });

  test("a customer with a bogus pipeline stage is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { pipelineStage: "won" })),
    );
  });

  test("every status the picker offers is accepted", async () => {
    // The rules mirror CUSTOMER_STATUSES by hand. A status added to the app
    // and not here would let a phone save a pin the database then refuses.
    for (const status of [
      "lead",
      "not_home",
      "callback",
      "interested",
      "quoted",
      "customer",
      "not_interested",
      "do_not_knock",
    ]) {
      await assertSucceeds(
        setDoc(doc(alice, "customers", `status-${status}`), customerDoc("alice", { status })),
      );
    }
  });

  test("a customer with a bogus status or coordinates is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { status: "vip" })),
    );
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { lat: "38.4" })),
    );
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { notes: "none" })),
    );
  });
});

/* -------------------------------------------------------------------- jobs */

describe("a new lead starts the nurture sequence at the beginning", () => {
  // Codex review on #60: keepsNurtureCounters() guarded changes and left
  // create open, so a record could be born at step -1. Until the pure code was
  // hardened that threw inside the nightly run and abandoned every other lead.
  test("a negative step cannot be created", async () => {
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { nurtureStep: -1 })),
    );
  });

  test("nor a fractional one", async () => {
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { nurtureStep: 0.5 })),
    );
  });

  test("nor one part-way through the sequence", async () => {
    await assertFails(
      addDoc(collection(alice, "customers"), customerDoc("alice", { nurtureStep: 2 })),
    );
  });

  test("nor a last-sent stamp on a lead nothing has been sent to", async () => {
    await assertFails(
      addDoc(
        collection(alice, "customers"),
        customerDoc("alice", { lastNurtureAt: serverTimestamp() }),
      ),
    );
  });

  test("zero is fine, and so is leaving them out entirely", async () => {
    await assertSucceeds(
      addDoc(collection(alice, "customers"), customerDoc("alice", { nurtureStep: 0 })),
    );
    await assertSucceeds(addDoc(collection(alice, "customers"), customerDoc("alice")));
  });
});

describe("the lead-nurture counters belong to the cron", () => {
  test("a crew member cannot reset the step counter", async () => {
    // Resetting to 0 would let step 1 go out again to a lead who already had
    // it — a second "still want a price?" to somebody who never answered the
    // first.
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { nurtureStep: 0 })),
    );
  });

  test("nor advance it", async () => {
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { nurtureStep: 2 })),
    );
  });

  test("nor backdate the last-sent stamp", async () => {
    // Backdating is how somebody would step around the minimum gap between
    // messages without touching the step counter at all.
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { lastNurtureAt: null })),
    );
  });

  test("everything else about that lead stays editable", async () => {
    // A rule that locked the whole record would be its own bug: the crew still
    // needs to fix a phone number on a lead mid-sequence.
    await assertSucceeds(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { phone: "(502) 555-0199" })),
    );
  });
});

describe("several services on one job", () => {
  test("a job can carry several main services and specific ones", async () => {
    await assertSucceeds(
      updateDoc(
        doc(alice, "jobs/j1"),
        stampedUpdate("alice", {
          serviceTypes: ["pressure_washing", "landscaping"],
          subServices: ["house_wash", "mulching"],
        }),
      ),
    );
  });

  test("an unknown main service is refused", async () => {
    await assertFails(
      updateDoc(doc(alice, "jobs/j1"), stampedUpdate("alice", { serviceTypes: ["pressure_washing", "car_wash"] })),
    );
  });

  test("an empty or oversized list is refused", async () => {
    await assertFails(updateDoc(doc(alice, "jobs/j1"), stampedUpdate("alice", { serviceTypes: [] })));
    await assertFails(
      updateDoc(doc(alice, "jobs/j1"), stampedUpdate("alice", { subServices: Array.from({ length: 41 }, (_, i) => `s${i}`) })),
    );
  });
});

describe("a job's visit type", () => {
  test("each visit type can be saved", async () => {
    for (const visitType of ["service", "estimate", "walkthrough", "follow_up", "touch_up"]) {
      await assertSucceeds(
        updateDoc(doc(alice, "jobs/j1"), stampedUpdate("alice", { visitType, price: 0 })),
      );
    }
  });

  test("a job with no visit type, as every old one is, still saves", async () => {
    await assertSucceeds(updateDoc(doc(alice, "jobs/j1"), stampedUpdate("alice", { jobNotes: "gate code 4417" })));
  });

  test("an invented visit type is refused", async () => {
    await assertFails(updateDoc(doc(alice, "jobs/j1"), stampedUpdate("alice", { visitType: "free_job" })));
    await assertFails(updateDoc(doc(alice, "jobs/j1"), stampedUpdate("alice", { visitType: 3 })));
  });
});

describe("the blue new-client dot from a website form", () => {
  /** Mark c1 unseen, the way app/api/leads/website does (Admin SDK, no rules). */
  async function markUnseen() {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "customers/c1"), {
        unseenSince: Timestamp.fromMillis(Date.now()),
      });
    });
  }

  test("opening the profile clears it without an author stamp", async () => {
    await markUnseen();
    await assertSucceeds(updateDoc(doc(alice, "customers/c1"), { unseenSince: null }));
  });

  test("the unstamped path can only clear it, never set it", async () => {
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), { unseenSince: Timestamp.fromMillis(Date.now()) }),
    );
  });

  test("the unstamped path cannot carry any other change with it", async () => {
    await markUnseen();
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), { unseenSince: null, phone: "(502) 555-0199" }),
    );
    await assertFails(updateDoc(doc(alice, "customers/c1"), { unseenSince: null, status: "customer" }));
  });

  test("a stray value is refused on a normal edit", async () => {
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { unseenSince: "yes" })),
    );
  });

  test("someone outside the business cannot clear it", async () => {
    await markUnseen();
    await assertFails(updateDoc(doc(mallory, "customers/c1"), { unseenSince: null }));
  });
});

describe("an opt-out is the customer's own instruction", () => {
  /** Put a STOP on c1, the way the inbound webhook does (Admin SDK, no rules). */
  async function withOptOut() {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "customers/c1"), {
        smsOptOut: { at: "2026-02-01T10:00:00.000Z", keyword: "STOP" },
      });
    });
  }

  test("a crew member cannot delete it", async () => {
    // The whole point. A type in lib/db/customers.ts kept the app from doing
    // this; it did nothing about anybody talking to Firestore directly.
    await withOptOut();
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { smsOptOut: deleteField() })),
    );
  });

  test("a crew member cannot overwrite it with null", async () => {
    await withOptOut();
    await assertFails(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { smsOptOut: null })),
    );
  });

  test("a crew member cannot forge one either", async () => {
    // The other direction matters as much: a planted opt-out silently stops a
    // paying customer hearing from the business again.
    await assertFails(
      updateDoc(
        doc(alice, "customers/c1"),
        stampedUpdate("alice", { smsOptOut: { at: "2026-02-01T10:00:00.000Z", keyword: "STOP" } }),
      ),
    );
  });

  test("everything else about that customer stays editable", async () => {
    // A rule that locked the record once somebody replied STOP would be its own
    // bug — the crew still needs to change an address and record a payment.
    await withOptOut();
    await assertSucceeds(
      updateDoc(doc(alice, "customers/c1"), stampedUpdate("alice", { status: "customer" })),
    );
  });

  test("recording a consent is still allowed, and does not clear the opt-out", async () => {
    // canSendTo puts the opt-out ahead of a later consent on purpose, so this
    // write is permitted and changes nothing about whether we may text them.
    await withOptOut();
    await assertSucceeds(
      updateDoc(
        doc(alice, "customers/c1"),
        stampedUpdate("alice", {
          smsConsent: {
            granted: true,
            method: "verbal",
            at: "2026-02-02T10:00:00.000Z",
            byUid: "alice",
            byName: "Alice",
          },
        }),
      ),
    );
  });
});

describe("jobs", () => {
  test("a promised time is a true/false flag", async () => {
    await assertSucceeds(addDoc(collection(alice, "jobs"), jobDoc("alice", { fixedTime: true })));
    await assertFails(addDoc(collection(alice, "jobs"), jobDoc("alice", { fixedTime: "9am" })));
  });

  test("a rain-day note must say when it rained and what happened", async () => {
    const ok = { rainedOn: "2026-11-10", from: "2026-11-10", action: "moved" };
    await assertSucceeds(addDoc(collection(alice, "jobs"), jobDoc("alice", { rainDelay: ok })));
    await assertSucceeds(addDoc(collection(alice, "jobs"), jobDoc("alice", { rainDelay: { ...ok, action: "skipped" } })));
    await assertFails(addDoc(collection(alice, "jobs"), jobDoc("alice", { rainDelay: { ...ok, action: "vanished" } })));
    await assertFails(addDoc(collection(alice, "jobs"), jobDoc("alice", { rainDelay: "rained" })));
  });

  test("a crew member can schedule, edit and delete a job", async () => {
    const ref = await assertSucceeds(
      addDoc(collection(alice, "jobs"), jobDoc("alice")),
    );
    await assertSucceeds(
      updateDoc(doc(alice, `jobs/${ref.id}`), stampedUpdate("alice", { price: 300 })),
    );
    await assertSucceeds(deleteDoc(doc(alice, `jobs/${ref.id}`)));
  });

  test("a checklist must be a list, and not a runaway one", async () => {
    const step = (i) => ({ id: `s${i}`, text: `Step ${i}`, done: false, doneBy: null, doneAt: null });
    await assertSucceeds(
      addDoc(collection(alice, "jobs"), jobDoc("alice", { checklist: [step(1), step(2)] })),
    );
    await assertFails(
      addDoc(collection(alice, "jobs"), jobDoc("alice", { checklist: "walk it, wash it" })),
    );
    await assertFails(
      addDoc(
        collection(alice, "jobs"),
        jobDoc("alice", { checklist: Array.from({ length: 61 }, (_, i) => step(i)) }),
      ),
    );
  });

  test("a job with no orgId at all is denied", async () => {
    // The bug behind "Missing or insufficient permissions." on the Schedule
    // the job sheet. createsInMyOrg asks that orgId `is string` before it
    // compares anything, so a payload that simply omits the field fails at
    // that first clause — and lib/db/documents.ts built exactly such a payload
    // when turning an estimate into a job.
    //
    // Every other fixture here hard-codes orgId, which is why the whole suite
    // stayed green while the real write was denied on every attempt.
    const noOrg = jobDoc("alice");
    delete noOrg.orgId;
    await assertFails(addDoc(collection(alice, "jobs"), noOrg));
  });

  test("a job with an empty orgId is denied", async () => {
    await assertFails(addDoc(collection(alice, "jobs"), jobDoc("alice", { orgId: "" })));
  });

  test("a job cannot be created under someone else's name", async () => {
    await assertFails(addDoc(collection(alice, "jobs"), jobDoc("bob")));
  });

  test("editing a job must refresh the author stamp", async () => {
    await assertSucceeds(
      updateDoc(doc(bob, "jobs/j1"), stampedUpdate("bob", { status: "complete" })),
    );
    // No stamp at all, and a stamp naming the other person, both rejected.
    await assertFails(updateDoc(doc(bob, "jobs/j1"), { status: "complete" }));
    await assertFails(
      updateDoc(doc(bob, "jobs/j1"), stampedUpdate("alice", { status: "complete" })),
    );
  });

  test("a job with an invalid status, service or price is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "jobs"), jobDoc("alice", { status: "pending" })),
    );
    await assertFails(
      addDoc(collection(alice, "jobs"), jobDoc("alice", { serviceType: "gutters" })),
    );
    await assertFails(
      addDoc(collection(alice, "jobs"), jobDoc("alice", { price: -50 })),
    );
    await assertFails(
      addDoc(collection(alice, "jobs"), jobDoc("alice", { price: "250" })),
    );
  });
});

describe("venmo payments", () => {
  test("the owner can read what came in; the rest of the crew cannot; nobody writes from a phone", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "venmoPayments/e1"), { orgId: "grime-busters", payerName: "Pat", amount: 45, status: "needs_match" });
    });
    await assertSucceeds(getDoc(doc(admin, "venmoPayments/e1")));
    await assertFails(getDoc(doc(alice, "venmoPayments/e1")));
    await assertFails(getDoc(doc(bob, "venmoPayments/e1")));
    await assertFails(getDoc(doc(mallory, "venmoPayments/e1")));
    await assertFails(updateDoc(doc(alice, "venmoPayments/e1"), { status: "applied" }));
    await assertFails(setDoc(doc(alice, "venmoPayments/e2"), { orgId: "grime-busters", status: "applied" }));
  });
});

describe("expenses", () => {
  const RECEIPT = { url: "https://example.test/r.jpg", path: "expenses/alice/x1/receipt-1.jpg", contentType: "image/jpeg" };
  const expenseDoc = (uid, over = {}) => ({
    orgId: ORG_ID,
    date: "2026-05-04",
    amount: 62.4,
    category: "fuel",
    vendor: "Shell",
    forWhat: "Truck",
    paymentMethod: "card",
    proof: "in_person",
    notes: "",
    receipt: null,
    createdAt: serverTimestamp(),
    createdBy: uid,
    createdByName: uid,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
    updatedByName: uid,
    ...over,
  });
  const stamp = (uid) => ({ updatedAt: serverTimestamp(), updatedBy: uid, updatedByName: uid });

  test("a crew member can log, read, edit and delete their own expense", async () => {
    await assertSucceeds(setDoc(doc(alice, "expenses/x1"), expenseDoc("alice")));
    await assertSucceeds(getDoc(doc(alice, "expenses/x1")));
    await assertSucceeds(updateDoc(doc(alice, "expenses/x1"), { proof: "receipt", receipt: RECEIPT, ...stamp("alice") }));
    await assertSucceeds(deleteDoc(doc(alice, "expenses/x1")));
  });

  test("another crew member cannot read, change or delete it", async () => {
    await assertSucceeds(setDoc(doc(alice, "expenses/x1"), expenseDoc("alice")));
    await assertFails(getDoc(doc(bob, "expenses/x1")));
    await assertFails(updateDoc(doc(bob, "expenses/x1"), { amount: 1, ...stamp("bob") }));
    await assertFails(deleteDoc(doc(bob, "expenses/x1")));
  });

  test("the owner sees and can correct everyone's expenses", async () => {
    await assertSucceeds(setDoc(doc(alice, "expenses/x1"), expenseDoc("alice")));
    await assertSucceeds(getDoc(doc(admin, "expenses/x1")));
    await assertSucceeds(updateDoc(doc(admin, "expenses/x1"), { amount: 60, ...stamp("nicolas") }));
    await assertSucceeds(getDocs(collection(admin, "expenses")));
    await assertSucceeds(deleteDoc(doc(admin, "expenses/x1")));
  });

  test("a crew member's list must ask for their own — the whole collection is refused", async () => {
    await assertSucceeds(setDoc(doc(alice, "expenses/x1"), expenseDoc("alice")));
    await assertSucceeds(getDocs(query(collection(bob, "expenses"), where("createdBy", "==", "bob"))));
    await assertFails(getDocs(collection(bob, "expenses")));
    await assertFails(getDocs(query(collection(bob, "expenses"), where("createdBy", "==", "alice"))));
  });

  test("outsiders get nothing", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "expenses/x2"), { ...expenseDoc("alice"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
    });
    await assertFails(getDoc(doc(mallory, "expenses/x2")));
    await assertFails(setDoc(doc(mallory, "expenses/x3"), expenseDoc("mallory")));
    await assertFails(deleteDoc(doc(mallory, "expenses/x2")));
  });

  test("the amount, date, kind and proof must be real", async () => {
    for (const bad of [
      { amount: 0 },
      { amount: -5 },
      { amount: "62.40" },
      { amount: 1000000 },
      { date: "May 4" },
      { category: "vacation" },
      { paymentMethod: "crypto" },
      { proof: "pinky_swear" },
    ]) {
      await assertFails(setDoc(doc(alice, "expenses/bad"), expenseDoc("alice", bad)));
    }
  });

  test("sales tax paid to the state can be logged like a tax payment", async () => {
    await assertSucceeds(setDoc(doc(alice, "expenses/st1"), expenseDoc("alice", { category: "sales_tax_remitted", vendor: "Kentucky DOR" })));
  });

  test("'receipt on file' must carry a receipt, filed under the expense's owner", async () => {
    await assertFails(setDoc(doc(alice, "expenses/r1"), expenseDoc("alice", { proof: "receipt" })));
    await assertFails(
      setDoc(doc(alice, "expenses/r1"), expenseDoc("alice", { proof: "receipt", receipt: { ...RECEIPT, path: "jobs/j1/x.jpg" } })),
    );
    // Pointing at somebody else's receipt folder is refused too.
    await assertFails(
      setDoc(doc(alice, "expenses/r1"), expenseDoc("alice", { proof: "receipt", receipt: { ...RECEIPT, path: "expenses/bob/x9/r.jpg" } })),
    );
    await assertSucceeds(setDoc(doc(alice, "expenses/r1"), expenseDoc("alice", { proof: "receipt", receipt: RECEIPT })));
  });

  test("an expense cannot be logged under someone else's name, or re-attributed later", async () => {
    await assertFails(setDoc(doc(alice, "expenses/n1"), expenseDoc("bob")));
    await assertSucceeds(setDoc(doc(alice, "expenses/n1"), expenseDoc("alice")));
    await assertFails(updateDoc(doc(alice, "expenses/n1"), { createdBy: "bob", ...stamp("alice") }));
    await assertFails(updateDoc(doc(admin, "expenses/n1"), { createdBy: "nicolas", ...stamp("nicolas") }));
  });
});

describe("business settings (sales tax)", () => {
  const settings = (uid, over = {}) => ({
    orgId: ORG_ID,
    salesTax: { enabled: true, permitNumber: "123456", filingFrequency: "monthly", defaultRatePct: 6, ...over },
    updatedAt: serverTimestamp(),
    updatedBy: uid,
    updatedByName: uid,
  });

  test("only the owner can save them", async () => {
    await assertFails(setDoc(doc(alice, "settings/business"), settings("alice")));
    await assertSucceeds(setDoc(doc(admin, "settings/business"), settings("nicolas")));
    await assertFails(setDoc(doc(bob, "settings/business"), settings("bob", { enabled: false })));
    await assertSucceeds(setDoc(doc(admin, "settings/business"), settings("nicolas", { filingFrequency: "quarterly" })));
  });

  test("every crew member can read them — a new invoice needs the rate and permit", async () => {
    await assertSucceeds(getDoc(doc(alice, "settings/business")));
    await assertSucceeds(setDoc(doc(admin, "settings/business"), settings("nicolas")));
    await assertSucceeds(getDoc(doc(bob, "settings/business")));
    await assertFails(getDoc(doc(mallory, "settings/business")));
  });

  test("bad values and other document ids are refused, and nobody deletes them", async () => {
    for (const bad of [{ filingFrequency: "weekly" }, { defaultRatePct: 50 }, { defaultRatePct: "6" }, { enabled: "yes" }]) {
      await assertFails(setDoc(doc(admin, "settings/business"), settings("nicolas", bad)));
    }
    await assertFails(setDoc(doc(admin, "settings/other"), settings("nicolas")));
    await assertSucceeds(setDoc(doc(admin, "settings/business"), settings("nicolas")));
    await assertFails(deleteDoc(doc(admin, "settings/business")));
  });
});

describe("mileage", () => {
  const trip = (uid, over = {}) => ({
    orgId: ORG_ID,
    date: "2026-05-04",
    miles: 7.4,
    reason: "Job: Smith → Jones",
    source: "job_to_job",
    estimated: false,
    from: { lat: 38.4, lng: -85.4, label: "Smith" },
    to: { lat: 38.41, lng: -85.4, label: "Jones" },
    jobIds: ["j1", "j2"],
    suggestionKey: "2026-05-04:j1:j2",
    createdAt: serverTimestamp(),
    createdBy: uid,
    createdByName: uid,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
    updatedByName: uid,
    ...over,
  });

  test("a crew member logs and reads their own trips; another crew member cannot; the owner can", async () => {
    await assertSucceeds(setDoc(doc(alice, "mileage/t1"), trip("alice")));
    await assertSucceeds(getDoc(doc(alice, "mileage/t1")));
    await assertFails(getDoc(doc(bob, "mileage/t1")));
    await assertFails(deleteDoc(doc(bob, "mileage/t1")));
    await assertSucceeds(getDoc(doc(admin, "mileage/t1")));
    await assertSucceeds(getDocs(query(collection(bob, "mileage"), where("createdBy", "==", "bob"))));
    await assertFails(getDocs(collection(bob, "mileage")));
    await assertSucceeds(deleteDoc(doc(alice, "mileage/t1")));
  });

  test("miles, date, reason and source must be real; nobody logs for someone else", async () => {
    for (const bad of [{ miles: 0 }, { miles: 5000 }, { miles: "7" }, { date: "May 4" }, { reason: "" }, { source: "teleport" }, { estimated: "no" }]) {
      await assertFails(setDoc(doc(alice, "mileage/bad"), trip("alice", bad)));
    }
    await assertFails(setDoc(doc(alice, "mileage/t2"), trip("bob")));
    await assertFails(setDoc(doc(mallory, "mileage/t3"), trip("mallory")));
  });

  test("an automatic trip from \"En route\" logs, and a second tap rewrites the same trip", async () => {
    const auto = (over = {}) =>
      trip("alice", { source: "en_route", reason: "After Smith → Job: Jones", jobIds: ["j1", "j2"], suggestionKey: "auto:j2", ...over });
    await assertSucceeds(setDoc(doc(alice, "mileage/alice_auto_j2"), auto()));
    await assertSucceeds(setDoc(doc(alice, "mileage/alice_auto_j2"), auto({ miles: 8.1 })));
    // Not someone else's trip, though.
    await assertFails(setDoc(doc(bob, "mileage/alice_auto_j2"), trip("bob", { source: "en_route" })));
  });

  test("a home location is private to the person and the owner", async () => {
    const home = { orgId: ORG_ID, lat: 38.39, lng: -85.41, label: "Home" };
    await assertSucceeds(setDoc(doc(alice, "mileageHomes/alice"), home));
    await assertSucceeds(getDoc(doc(alice, "mileageHomes/alice")));
    await assertSucceeds(getDoc(doc(admin, "mileageHomes/alice")));
    await assertFails(getDoc(doc(bob, "mileageHomes/alice")));
    await assertFails(setDoc(doc(bob, "mileageHomes/alice"), home));
  });

  test("the mileage method is the owner's to set", async () => {
    const settings = (uid, mileage) => ({ orgId: ORG_ID, mileage, updatedAt: serverTimestamp(), updatedBy: uid, updatedByName: uid });
    await assertFails(setDoc(doc(alice, "settings/business"), settings("alice", { method: "standard", homeIsMainOffice: true })));
    await assertSucceeds(setDoc(doc(admin, "settings/business"), settings("nicolas", { method: "actual", homeIsMainOffice: false })));
    await assertFails(setDoc(doc(admin, "settings/business"), settings("nicolas", { method: "both", homeIsMainOffice: false })));
  });
});

describe("owner-only settings (labour rates)", () => {
  const profit = (uid, over = {}) => ({
    orgId: ORG_ID,
    laborRatePerHour: 25,
    ratesByUid: { alice: 22 },
    costPerMile: 0.25,
    targetMarginPct: 30,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
    updatedByName: uid,
    ...over,
  });

  test("the owner reads and writes them; crew cannot even read them", async () => {
    await assertSucceeds(setDoc(doc(admin, "ownerSettings/profit"), profit("nicolas")));
    await assertSucceeds(getDoc(doc(admin, "ownerSettings/profit")));
    await assertFails(getDoc(doc(alice, "ownerSettings/profit")));
    await assertFails(getDoc(doc(bob, "ownerSettings/profit")));
    await assertFails(setDoc(doc(alice, "ownerSettings/profit"), profit("alice")));
    await assertFails(getDoc(doc(mallory, "ownerSettings/profit")));
  });

  test("rates must be sane numbers", async () => {
    for (const bad of [{ laborRatePerHour: -1 }, { laborRatePerHour: "25" }, { costPerMile: 10 }, { targetMarginPct: 95 }, { ratesByUid: [] }]) {
      await assertFails(setDoc(doc(admin, "ownerSettings/profit"), profit("nicolas", bad)));
    }
  });
});

/* ------------------------------------------------------------------ quotes */

describe("equipment maintenance", () => {
  const equipment = (uid, over = {}) => ({
    orgId: ORG_ID,
    name: "Zero-turn",
    meter: "hours",
    tasks: [{ id: "oil", what: "Oil change", everyDays: null, everyUnits: 50 }],
    createdAt: serverTimestamp(),
    createdBy: uid,
    createdByName: uid,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
    updatedByName: uid,
    ...over,
  });
  const entry = (uid, over = {}) => ({
    orgId: ORG_ID,
    equipmentId: "m1",
    date: "2026-11-03",
    taskIds: ["oil"],
    reading: 250,
    note: "",
    expenseId: null,
    createdAt: serverTimestamp(),
    createdBy: uid,
    createdByName: uid,
    ...over,
  });

  test("crew add and adjust equipment; only the owner deletes it; nobody but the cron touches reminders", async () => {
    await assertSucceeds(setDoc(doc(alice, "equipment/m1"), equipment("alice")));
    await assertSucceeds(getDoc(doc(bob, "equipment/m1")));
    await assertSucceeds(updateDoc(doc(bob, "equipment/m1"), { meter: "none", updatedAt: serverTimestamp(), updatedBy: "bob" }));
    await assertFails(updateDoc(doc(bob, "equipment/m1"), { notified: { oil: "overdue:" }, updatedAt: serverTimestamp(), updatedBy: "bob" }));
    await assertFails(setDoc(doc(alice, "equipment/m2"), equipment("alice", { notified: {} })));
    await assertFails(setDoc(doc(alice, "equipment/m3"), equipment("alice", { name: "" })));
    await assertFails(setDoc(doc(alice, "equipment/m4"), equipment("alice", { meter: "furlongs" })));
    await assertFails(deleteDoc(doc(alice, "equipment/m1")));
    await assertSucceeds(deleteDoc(doc(admin, "equipment/m1")));
    await assertFails(setDoc(doc(mallory, "equipment/m5"), equipment("mallory")));
  });

  test("whoever did the work logs it; they or the owner correct it; nobody else", async () => {
    await assertSucceeds(setDoc(doc(alice, "maintenanceLog/l1"), entry("alice")));
    await assertSucceeds(getDoc(doc(bob, "maintenanceLog/l1")));
    await assertFails(setDoc(doc(bob, "maintenanceLog/l1"), entry("bob")));
    await assertFails(deleteDoc(doc(bob, "maintenanceLog/l1")));
    await assertSucceeds(setDoc(doc(alice, "maintenanceLog/l1"), entry("alice", { reading: 251 })));
    await assertSucceeds(setDoc(doc(admin, "maintenanceLog/l1"), entry("nicolas", { reading: 252 })));
    await assertSucceeds(deleteDoc(doc(admin, "maintenanceLog/l1")));
    await assertFails(setDoc(doc(alice, "maintenanceLog/l2"), entry("bob")));
  });

  test("an entry is a task done or a reading, with a real date", async () => {
    for (const bad of [{ taskIds: [], reading: null }, { date: "today" }, { reading: -1 }, { reading: "250" }, { note: "x".repeat(201) }]) {
      await assertFails(setDoc(doc(alice, "maintenanceLog/bad"), entry("alice", bad)));
    }
    await assertSucceeds(setDoc(doc(alice, "maintenanceLog/reading"), entry("alice", { taskIds: [] })));
  });
});

describe("seasonal campaigns", () => {
  const campaign = (uid, over = {}) => ({
    orgId: ORG_ID,
    templateId: "fall_aeration",
    name: "Fall aeration & overseeding",
    service: "aeration",
    message: "Fall is the best time to aerate. Reply STOP to opt out.",
    recipients: ["c1", "c2"],
    excluded: 3,
    sentAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    createdBy: uid,
    createdByName: uid,
    ...over,
  });

  test("only the owner records a campaign; crew read it; nobody edits it", async () => {
    await assertFails(setDoc(doc(alice, "campaigns/c1"), campaign("alice")));
    await assertSucceeds(setDoc(doc(admin, "campaigns/c1"), campaign("nicolas")));
    await assertSucceeds(getDoc(doc(alice, "campaigns/c1")));
    await assertFails(getDoc(doc(mallory, "campaigns/c1")));
    await assertFails(updateDoc(doc(admin, "campaigns/c1"), { recipients: ["c9"] }));
    await assertFails(deleteDoc(doc(alice, "campaigns/c1")));
    await assertSucceeds(deleteDoc(doc(admin, "campaigns/c1")));
  });

  test("a campaign record must be whole", async () => {
    for (const bad of [{ message: "" }, { recipients: "c1" }, { excluded: -1 }, { sentAt: "today" }, { name: "" }]) {
      await assertFails(setDoc(doc(admin, "campaigns/bad"), campaign("nicolas", bad)));
    }
  });
});

describe("crew pay", () => {
  const edit = (createdBy, over = {}) => ({
    orgId: ORG_ID,
    uid: createdBy,
    date: "2026-11-03",
    minutes: 45,
    reason: "Forgot to tap Finish at the Miller job",
    jobId: null,
    approved: false,
    approvedBy: null,
    approvedByName: null,
    createdAt: serverTimestamp(),
    createdBy,
    createdByName: createdBy,
    ...over,
  });
  const run = (over = {}) => ({
    orgId: ORG_ID,
    uid: "alice",
    name: "Alice",
    periodStart: "2026-11-02",
    periodEnd: "2026-11-09",
    hours: 31.5,
    jobs: 12,
    basis: "hourly",
    rate: 20,
    gross: 630,
    classification: "1099",
    paidOn: "2026-11-10",
    method: "venmo",
    notes: "",
    createdAt: serverTimestamp(),
    createdBy: "nicolas",
    createdByName: "Owner",
    updatedAt: serverTimestamp(),
    updatedBy: "nicolas",
    updatedByName: "Owner",
    ...over,
  });

  test("a crew member logs a correction for themselves, unapproved; only the owner approves it", async () => {
    await assertSucceeds(setDoc(doc(alice, "timeEdits/e1"), edit("alice")));
    await assertSucceeds(getDoc(doc(alice, "timeEdits/e1")));
    await assertFails(getDoc(doc(bob, "timeEdits/e1")));
    await assertSucceeds(getDoc(doc(admin, "timeEdits/e1")));
    // Can't approve your own, or claim it approved when logging it.
    await assertFails(updateDoc(doc(alice, "timeEdits/e1"), { approved: true, approvedBy: "alice", approvedByName: "alice", approvedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(alice, "timeEdits/e2"), edit("alice", { approved: true })));
    await assertFails(setDoc(doc(alice, "timeEdits/e3"), edit("alice", { approvedBy: "alice" })));
    // The owner approves; that is the only change anyone can make.
    await assertFails(updateDoc(doc(admin, "timeEdits/e1"), { minutes: 600, approved: true, approvedBy: "nicolas", approvedByName: "Owner", approvedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(admin, "timeEdits/e1"), { approved: true, approvedBy: "nicolas", approvedByName: "Owner", approvedAt: serverTimestamp() }));
    // Once approved, the crew member can no longer withdraw it.
    await assertFails(deleteDoc(doc(alice, "timeEdits/e1")));
    await assertSucceeds(deleteDoc(doc(admin, "timeEdits/e1")));
  });

  test("nobody on the crew logs hours for someone else; the owner can, approved", async () => {
    await assertFails(setDoc(doc(alice, "timeEdits/x1"), edit("alice", { uid: "bob" })));
    await assertSucceeds(setDoc(doc(admin, "timeEdits/x2"), edit("nicolas", { uid: "bob", approved: true, approvedBy: "nicolas", approvedByName: "Owner" })));
    await assertSucceeds(getDoc(doc(bob, "timeEdits/x2")));
    await assertFails(getDoc(doc(alice, "timeEdits/x2")));
    await assertSucceeds(getDocs(query(collection(bob, "timeEdits"), where("uid", "==", "bob"))));
    await assertFails(getDocs(collection(bob, "timeEdits")));
    await assertFails(setDoc(doc(mallory, "timeEdits/x3"), edit("mallory")));
  });

  test("a correction is whole minutes, at most 16 hours, with a reason", async () => {
    for (const bad of [{ minutes: 0 }, { minutes: 1.5 }, { minutes: 961 }, { minutes: -961 }, { reason: "" }, { date: "yesterday" }]) {
      await assertFails(setDoc(doc(alice, "timeEdits/bad"), edit("alice", bad)));
    }
    await assertSucceeds(setDoc(doc(alice, "timeEdits/neg"), edit("alice", { minutes: -30 })));
    await assertSucceeds(deleteDoc(doc(alice, "timeEdits/neg"))); // withdrawn while waiting
  });

  test("only the owner records pay; the person paid reads their own, nobody else does", async () => {
    await assertFails(setDoc(doc(alice, "payRuns/alice_2026-11-02"), run({ createdBy: "alice", updatedBy: "alice" })));
    await assertSucceeds(setDoc(doc(admin, "payRuns/alice_2026-11-02"), run()));
    await assertSucceeds(getDoc(doc(alice, "payRuns/alice_2026-11-02")));
    await assertFails(getDoc(doc(bob, "payRuns/alice_2026-11-02")));
    await assertSucceeds(getDocs(query(collection(alice, "payRuns"), where("uid", "==", "alice"))));
    await assertFails(getDocs(collection(alice, "payRuns")));
    await assertFails(updateDoc(doc(alice, "payRuns/alice_2026-11-02"), { gross: 6300, updatedAt: serverTimestamp(), updatedBy: "alice" }));
    await assertFails(deleteDoc(doc(alice, "payRuns/alice_2026-11-02")));
    // The owner corrects it, but can't move it to another person.
    await assertSucceeds(setDoc(doc(admin, "payRuns/alice_2026-11-02"), run({ gross: 640 })));
    await assertFails(setDoc(doc(admin, "payRuns/alice_2026-11-02"), run({ uid: "bob" })));
    await assertSucceeds(deleteDoc(doc(admin, "payRuns/alice_2026-11-02")));
  });

  test("a pay record must be sane", async () => {
    for (const bad of [{ gross: -1 }, { gross: "630" }, { classification: "cash" }, { basis: "vibes" }, { periodEnd: "2026-11-01" }, { paidOn: "soon" }, { jobs: 1.5 }, { name: "" }]) {
      await assertFails(setDoc(doc(admin, "payRuns/bad"), run(bad)));
    }
  });

  test("pay rates are the owner's alone; the pay schedule is shared but the owner's to set", async () => {
    const pay = (uid) => ({ orgId: ORG_ID, people: { alice: { classification: "1099", basis: "hourly", rate: 20, w9: null } }, updatedAt: serverTimestamp(), updatedBy: uid, updatedByName: uid });
    await assertSucceeds(setDoc(doc(admin, "ownerSettings/pay"), pay("nicolas")));
    await assertFails(getDoc(doc(alice, "ownerSettings/pay")));
    await assertFails(setDoc(doc(alice, "ownerSettings/pay"), pay("alice")));
    await assertFails(setDoc(doc(admin, "ownerSettings/pay"), { ...pay("nicolas"), people: [] }));

    const schedule = (uid, paySchedule) => ({ orgId: ORG_ID, paySchedule, updatedAt: serverTimestamp(), updatedBy: uid, updatedByName: uid });
    await assertFails(setDoc(doc(alice, "settings/business"), schedule("alice", { frequency: "weekly", startsOn: 1 })));
    await assertSucceeds(setDoc(doc(admin, "settings/business"), schedule("nicolas", { frequency: "biweekly", startsOn: 1 })));
    await assertSucceeds(getDoc(doc(alice, "settings/business")));
    await assertFails(setDoc(doc(admin, "settings/business"), schedule("nicolas", { frequency: "daily", startsOn: 1 })));
    await assertFails(setDoc(doc(admin, "settings/business"), schedule("nicolas", { frequency: "weekly", startsOn: 7 })));
  });
});

describe("quotes", () => {
  test("a crew member can record a quote and change its status", async () => {
    const ref = await assertSucceeds(
      addDoc(collection(alice, "quotes"), quoteDoc("alice")),
    );
    // Only the status changes here — that is exactly what setQuoteStatus sends.
    await assertSucceeds(
      updateDoc(doc(bob, `quotes/${ref.id}`), { status: "no_response" }),
    );
  });

  test("a quote cannot be created under someone else's name", async () => {
    await assertFails(addDoc(collection(alice, "quotes"), quoteDoc("bob")));
  });

  test("a quote cannot be reassigned to the other crew member after the fact", async () => {
    await assertFails(updateDoc(doc(bob, "quotes/q1"), { sentBy: "bob" }));
  });

  test("a quote cannot be moved to a different customer", async () => {
    await assertFails(updateDoc(doc(bob, "quotes/q1"), { customerId: "c2" }));
  });

  test("a quote with an invalid status or a negative amount is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "quotes"), quoteDoc("alice", { status: "maybe" })),
    );
    await assertFails(
      addDoc(collection(alice, "quotes"), quoteDoc("alice", { amount: -1 })),
    );
  });
});

/* ------------------------------------------------- estimates and invoices */

describe("estimates and invoices", () => {
  test("a crew member can raise a document, edit it and delete it", async () => {
    const ref = await assertSucceeds(
      addDoc(collection(alice, "documents"), businessDoc("alice")),
    );
    await assertSucceeds(
      updateDoc(
        doc(bob, `documents/${ref.id}`),
        stampedUpdate("bob", { subtotal: 500, total: 530, balanceDue: 530 }),
      ),
    );
    await assertSucceeds(deleteDoc(doc(alice, `documents/${ref.id}`)));
  });

  test("attached files are a list, when there are any", async () => {
    await assertSucceeds(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", { attachments: [] })),
    );
    await assertFails(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", { attachments: "scope.pdf" })),
    );
  });

  test("a document cannot be created under someone else's name", async () => {
    await assertFails(addDoc(collection(alice, "documents"), businessDoc("bob")));
  });

  test("editing a document must refresh the author stamp", async () => {
    await assertFails(updateDoc(doc(bob, "documents/d1"), { status: "sent" }));
    await assertFails(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("alice", { status: "sent" })),
    );
  });

  test("minting a share token has to refresh the stamp like any other edit", async () => {
    // The Copy customer link button writes one field. The first version of it
    // wrote only that field, which the rules refused — correctly, and silently
    // from the crew's side: the button simply did nothing. Nothing in the test
    // suite covered the write, because the customer-facing tests seeded tokens
    // straight into Firestore instead of pressing the button.
    await assertFails(
      updateDoc(doc(bob, "documents/d1"), { shareToken: "a".repeat(32) }),
    );
    await assertSucceeds(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", { shareToken: "a".repeat(32) })),
    );
  });

  test("a document cannot be created already stamped as opened", async () => {
    // The gap behind keepsViewStamps: guarding the update and forgetting the
    // create. A document that arrives pre-stamped reads Opened from the
    // moment it is made, about a customer who has never seen it.
    for (const forged of [
      { firstViewedAt: serverTimestamp() },
      { lastViewedAt: serverTimestamp() },
      { viewCount: 7 },
    ]) {
      await assertFails(
        addDoc(collection(alice, "documents"), businessDoc("alice", forged)),
        `creating with ${Object.keys(forged)[0]} must be refused`,
      );
    }
  });

  test("an ordinary create, and the app's own explicit nulls, still work", async () => {
    // The rule must refuse a forged stamp without refusing the client that
    // initialises the fields honestly — lib/db/documents.ts writes null and 0.
    await assertSucceeds(addDoc(collection(alice, "documents"), businessDoc("alice")));
    await assertSucceeds(
      addDoc(
        collection(alice, "documents"),
        businessDoc("alice", { firstViewedAt: null, lastViewedAt: null, viewCount: 0 }),
      ),
    );
  });

  test("a crew client cannot write the view stamps", async () => {
    // They are evidence, and evidence a crew account can edit from a Firebase
    // console is not evidence. Only the Admin SDK — writing from a customer's
    // own browser opening their link — sets these.
    for (const patch of [
      { firstViewedAt: serverTimestamp() },
      { lastViewedAt: serverTimestamp() },
      { viewCount: 99 },
    ]) {
      await assertFails(
        updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", patch)),
        `a crew write of ${Object.keys(patch)[0]} must be refused`,
      );
    }
  });

  test("clearing a view stamp is refused too", async () => {
    // Marking a quote unopened would be as much a lie as marking it opened.
    //
    // The stamp has to be seeded first, and finding that out is the reason
    // this test is worth its lines: deleting a field that was never set is a
    // no-op, so it does not appear in affectedKeys and the rule has nothing to
    // refuse. The guard is sound; a test that skipped the seed would have
    // passed for a reason that had nothing to do with it.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "documents/d1"), {
        firstViewedAt: serverTimestamp(),
        lastViewedAt: serverTimestamp(),
        viewCount: 2,
      });
    });

    await assertFails(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", { firstViewedAt: deleteField() })),
    );
    await assertFails(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", { viewCount: 0 })),
    );
  });

  test("an ordinary edit that leaves the stamps alone still works", async () => {
    // The guard must pin the three fields, not freeze the document.
    await assertSucceeds(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", { status: "accepted" })),
    );
  });

  test("revoking a share token is an edit too", async () => {
    await assertFails(updateDoc(doc(bob, "documents/d1"), { shareToken: deleteField() }));
    await assertSucceeds(
      updateDoc(doc(bob, "documents/d1"), stampedUpdate("bob", { shareToken: deleteField() })),
    );
  });

  test("an invoice cannot be renumbered or moved to another customer", async () => {
    // Both would rewrite the financial record without leaving a trace of what
    // it used to say, which is why the rules pin them rather than the client.
    await assertFails(
      updateDoc(doc(alice, "documents/d1"), stampedUpdate("alice", { number: "1" })),
    );
    await assertFails(
      updateDoc(doc(alice, "documents/d1"), stampedUpdate("alice", { customerId: "c2" })),
    );
  });

  test("a document with a bogus kind, status or service is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { kind: "receipt" })),
    );
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { status: "overdue" })),
    );
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { serviceType: "gutters" })),
    );
  });

  test("a document with money in the wrong shape is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { total: "477" })),
    );
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { total: -1 })),
    );
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { discount: -25 })),
    );
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { lineItems: "House wash" })),
    );
    await assertFails(
      addDoc(collection(alice, "documents"), businessDoc("alice", { number: 8904 })),
    );
  });
});

/* ---------------------------------------------------------- the price book */

describe("saved services", () => {
  test("using a service records it and bumps its count", async () => {
    const ref = await assertSucceeds(
      addDoc(collection(alice, "services"), serviceDoc("alice")),
    );
    // No author stamp to refresh: the price book is reference data, and this
    // write happens automatically when an estimate is saved.
    await assertSucceeds(
      updateDoc(doc(bob, `services/${ref.id}`), { timesUsed: 4, unitPrice: 475 }),
    );
    await assertSucceeds(deleteDoc(doc(alice, `services/${ref.id}`)));
  });

  test("a service cannot be created under someone else's name", async () => {
    await assertFails(addDoc(collection(alice, "services"), serviceDoc("bob")));
  });

  test("a nameless service is rejected — it could never be found again", async () => {
    await assertFails(
      addDoc(collection(alice, "services"), serviceDoc("alice", { name: "" })),
    );
    await assertFails(
      addDoc(collection(alice, "services"), serviceDoc("alice", { name: 42 })),
    );
  });

  test("a bad price is rejected, here and on update", async () => {
    // A wrong price in the book quietly propagates onto every future quote,
    // which is why this is stricter than the text fields.
    await assertFails(
      addDoc(collection(alice, "services"), serviceDoc("alice", { unitPrice: -1 })),
    );
    await assertFails(
      addDoc(collection(alice, "services"), serviceDoc("alice", { unitPrice: "450" })),
    );
    await assertFails(updateDoc(doc(alice, "services/s1"), { unitPrice: -5 }));
  });

  test("a bogus service type is rejected", async () => {
    await assertFails(
      addDoc(collection(alice, "services"), serviceDoc("alice", { serviceType: "gutters" })),
    );
  });
});

/* ----------------------------------------------------------- notifications */

describe("notifications", () => {
  test("a crew member can notify the other and mark one read", async () => {
    await assertSucceeds(
      addDoc(collection(alice, "notifications"), notificationDoc("alice", "bob")),
    );
    await assertSucceeds(updateDoc(doc(bob, "notifications/n1"), { readAt: serverTimestamp() }));
  });

  test("a notification cannot be attributed to the other crew member", async () => {
    await assertFails(
      addDoc(collection(alice, "notifications"), notificationDoc("bob", "alice")),
    );
  });

  test("a notification cannot be created already-read", async () => {
    await assertFails(
      addDoc(
        collection(alice, "notifications"),
        notificationDoc("alice", "bob", { readAt: serverTimestamp() }),
      ),
    );
  });

  test("marking read may not rewrite what the notification says", async () => {
    await assertFails(
      updateDoc(doc(bob, "notifications/n1"), {
        readAt: serverTimestamp(),
        title: "something else",
      }),
    );
    await assertFails(updateDoc(doc(bob, "notifications/n1"), { actorUid: "bob" }));
  });

  test("only the addressee can read one", async () => {
    // n1 is addressed to bob. Alice raised it and still may not read it back.
    //
    // This matters far more since team chat: a chat notification carries the
    // first sixty characters of a private message in its body, so a crew-wide
    // read would hand every thread's content to exactly the people the
    // conversation rules exclude.
    await assertSucceeds(getDoc(doc(bob, "notifications/n1")));
    await assertFails(getDoc(doc(alice, "notifications/n1")));
    await assertFails(getDoc(doc(dana, "notifications/n1")));
    await assertFails(getDoc(doc(admin, "notifications/n1")));
  });

  test("you cannot list somebody else's bell", async () => {
    await assertFails(
      getDocs(query(collection(alice, "notifications"), where("forUid", "==", "bob"))),
    );
    await assertSucceeds(
      getDocs(query(collection(bob, "notifications"), where("forUid", "==", "bob"))),
    );
  });

  test("you cannot mark or delete somebody else's", async () => {
    await assertFails(
      updateDoc(doc(alice, "notifications/n1"), { readAt: serverTimestamp() }),
    );
    await assertFails(deleteDoc(doc(alice, "notifications/n1")));
    await assertSucceeds(deleteDoc(doc(bob, "notifications/n1")));
  });

  test("a chat notification does not leak the message to outsiders", async () => {
    // The end-to-end version of the same thing, in the shape the leak would
    // actually have taken.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "notifications/chat1"), {
        forUid: "bob",
        actorUid: "alice",
        actorName: "Alice",
        type: "chat_message",
        title: "New message",
        body: "Alice: the customer is refusing to pay",
        conversationId: "conv1",
        readAt: null,
      });
    });
    await assertSucceeds(getDoc(doc(bob, "notifications/chat1")));
    await assertFails(getDoc(doc(dana, "notifications/chat1")));
  });
});

/* --------------------------------------------------------------- user docs */

describe("user profiles", () => {
  test("crew can read each other's profile, which is what draws the map dots", async () => {
    const snap = await assertSucceeds(getDoc(doc(alice, "users/bob")));
    assert.equal(snap.data().displayName, "Bob");
  });

  test("an account may only write its own profile and location", async () => {
    await assertSucceeds(updateDoc(doc(alice, "users/alice"), { currentLat: 38.4 }));
    await assertFails(updateDoc(doc(alice, "users/bob"), { currentLat: 0 }));
  });

  test("menu switches are your own: you hide screens in your menu, not someone else's", async () => {
    await assertSucceeds(updateDoc(doc(alice, "users/alice"), { hiddenMenu: ["/mileage", "/campaigns"] }));
    await assertFails(updateDoc(doc(alice, "users/bob"), { hiddenMenu: ["/invoices"] }));
  });

  test("an account may delete its own profile but not the other's", async () => {
    // In-app account deletion (App Store Guideline 5.1.1v) needs the owner to
    // be able to remove their own profile — but one crew member must never be
    // able to erase the other on the way out.
    await assertFails(deleteDoc(doc(alice, "users/bob")));
    await assertSucceeds(deleteDoc(doc(alice, "users/alice")));
  });
});

/* ------------------------------------------------------------- push tokens */

describe("push tokens", () => {
  test("a device may file itself", async () => {
    await assertSucceeds(
      addDoc(collection(alice, "pushTokens"), {
        orgId: ORG_ID,
        uid: "alice",
        token: "a-fresh-token",
        label: "iPhone · Safari",
      }),
    );
  });

  test("a token may not be filed against the other account", async () => {
    // The whole point of the rule: a push token is a capability to interrupt a
    // specific handset, so registering one in somebody else's name would mean
    // receiving their notifications.
    await assertFails(
      addDoc(collection(alice, "pushTokens"), { uid: "bob", token: "stolen" }),
    );
    // Rewriting an existing row's uid to yourself would satisfy a naive
    // "uid == request.auth.uid" check and quietly point your notifications at
    // the other person's phone. Both identifying fields are pinned on update.
    await assertFails(updateDoc(doc(bob, "pushTokens/t-alice"), { uid: "bob" }));
    await assertFails(
      updateDoc(doc(alice, "pushTokens/t-alice"), { token: "a-different-token" }),
    );
  });

  test("a token has to actually be a token", async () => {
    await assertFails(
      addDoc(collection(alice, "pushTokens"), { uid: "alice", token: "" }),
    );
    await assertFails(
      addDoc(collection(alice, "pushTokens"), { uid: "alice", token: 12345 }),
    );
    await assertFails(
      addDoc(collection(alice, "pushTokens"), {
        uid: "alice",
        token: "x".repeat(1200),
      }),
    );
  });

  test("crew can read the collection, and clean up a stale device", async () => {
    await assertSucceeds(getDocs(collection(alice, "pushTokens")));
    await assertSucceeds(deleteDoc(doc(alice, "pushTokens/t-alice")));
  });

  test("an unauthenticated caller can neither read nor register", async () => {
    await assertFails(getDocs(collection(anon, "pushTokens")));
    await assertFails(
      addDoc(collection(anon, "pushTokens"), { uid: "alice", token: "t" }),
    );
  });
});

/* ------------------------------------------------------ door-knock routes */

describe("door-knocking routes", () => {
  const routeDoc = (by, over = {}) => ({
    orgId: ORG_ID,
    name: "Elm Hollow",
    status: "planned",
    assignedTo: [],
    stopIds: ["c1"],
    knockedIds: [],
    createdBy: by,
    createdByName: by,
    updatedBy: by,
    updatedAt: serverTimestamp(),
    ...over,
  });

  test("a crew member can plan a route and hand it to the other", async () => {
    await assertSucceeds(addDoc(collection(alice, "knockRoutes"), routeDoc("alice")));
    // Either of you can pick up the other's afternoon, so reassigning is allowed.
    await assertSucceeds(
      updateDoc(doc(bob, "knockRoutes/r1"), {
        assignedTo: ["alice"],
        updatedBy: "bob",
        updatedAt: serverTimestamp(),
      }),
    );
  });

  test("a route cannot be attributed to somebody else", async () => {
    await assertFails(addDoc(collection(alice, "knockRoutes"), routeDoc("bob")));
  });

  test("an edit has to say who made it", async () => {
    // Without the refreshed stamp, "last changed by" on the screen is a lie.
    await assertFails(updateDoc(doc(bob, "knockRoutes/r1"), { name: "Renamed" }));
    await assertFails(
      updateDoc(doc(bob, "knockRoutes/r1"), { name: "Renamed", updatedBy: "alice" }),
    );
  });

  test("the shape has to be one the other phone can render", async () => {
    await assertFails(
      addDoc(collection(alice, "knockRoutes"), routeDoc("alice", { status: "wandering" })),
    );
    await assertFails(
      addDoc(collection(alice, "knockRoutes"), routeDoc("alice", { stopIds: "c1" })),
    );
    await assertFails(
      addDoc(collection(alice, "knockRoutes"), routeDoc("alice", { name: 42 })),
    );
  });

  test("a route cannot grow past what fits in a document", async () => {
    const tooMany = Array.from({ length: 401 }, (_, i) => `c${i}`);
    await assertFails(
      addDoc(collection(alice, "knockRoutes"), routeDoc("alice", { stopIds: tooMany })),
    );
  });

  test("an unauthenticated caller gets nothing", async () => {
    await assertFails(getDocs(collection(anon, "knockRoutes")));
    await assertFails(addDoc(collection(anon, "knockRoutes"), routeDoc("alice")));
  });
});

/* --------------------------------------------------------------- territory */

describe("territories", () => {
  const square = [
    { lat: 38.4, lng: -85.38 },
    { lat: 38.41, lng: -85.38 },
    { lat: 38.41, lng: -85.37 },
    { lat: 38.4, lng: -85.37 },
  ];
  const territoryDoc = (by, over = {}) => ({
    orgId: ORG_ID,
    name: "Oak Ridge",
    boundary: square,
    assignedTo: [],
    active: true,
    notes: "",
    createdBy: by,
    createdByName: by,
    updatedBy: by,
    updatedAt: serverTimestamp(),
    ...over,
  });

  test("a crew member can draw one and claim it", async () => {
    await assertSucceeds(addDoc(collection(alice, "territories"), territoryDoc("alice")));
    await assertSucceeds(
      updateDoc(doc(bob, "territories/t1"), {
        assignedTo: ["bob"],
        updatedBy: "bob",
        updatedAt: serverTimestamp(),
      }),
    );
  });

  test("a shape that encloses nothing is refused", async () => {
    // Two points is a line. Saved, it would draw as nothing and silently own
    // no ground while looking like a territory in the list.
    await assertFails(
      addDoc(collection(alice, "territories"), territoryDoc("alice", { boundary: square.slice(0, 2) })),
    );
    await assertFails(
      addDoc(collection(alice, "territories"), territoryDoc("alice", { boundary: [] })),
    );
    await assertFails(
      addDoc(collection(alice, "territories"), territoryDoc("alice", { boundary: "square" })),
    );
  });

  test("a runaway outline cannot be written", async () => {
    const tooMany = Array.from({ length: 201 }, (_, i) => ({ lat: 38 + i / 1000, lng: -85 }));
    await assertFails(
      addDoc(collection(alice, "territories"), territoryDoc("alice", { boundary: tooMany })),
    );
  });

  test("it cannot be attributed to somebody else", async () => {
    await assertFails(addDoc(collection(alice, "territories"), territoryDoc("bob")));
  });

  test("redrawing a boundary has to say who did it", async () => {
    await assertFails(updateDoc(doc(bob, "territories/t1"), { boundary: square }));
  });

  test("an unauthenticated caller gets nothing", async () => {
    await assertFails(getDocs(collection(anon, "territories")));
    await assertFails(addDoc(collection(anon, "territories"), territoryDoc("alice")));
  });
});


/* ------------------------------------------------------------------ tasks */

describe("tasks", () => {
  const taskDoc = (by, over = {}) => ({
    orgId: ORG_ID,
    title: "Follow up on the gutter quote",
    notes: "",
    dueAt: Timestamp.fromDate(new Date("2026-11-05T14:00:00Z")),
    customerId: "c1",
    customerName: "Marta Oakley",
    documentId: null,
    assignedTo: null,
    doneAt: null,
    doneBy: null,
    remindedAt: null,
    createdAt: serverTimestamp(),
    createdBy: by,
    createdByName: by,
    updatedAt: serverTimestamp(),
    updatedBy: by,
    updatedByName: by,
    ...over,
  });
  const edit = (by, over = {}) => ({ updatedBy: by, updatedAt: serverTimestamp(), ...over });

  test("crew can write one, hand it over and tick it off", async () => {
    await assertSucceeds(addDoc(collection(alice, "tasks"), taskDoc("alice")));
    await assertSucceeds(getDoc(doc(bob, "tasks/k1")));
    await assertSucceeds(updateDoc(doc(bob, "tasks/k1"), edit("bob", { assignedTo: "alice" })));
    await assertSucceeds(
      updateDoc(doc(bob, "tasks/k1"), edit("bob", { doneAt: serverTimestamp(), doneBy: "bob" })),
    );
    await assertSucceeds(deleteDoc(doc(alice, "tasks/k1")));
  });

  test("it cannot be written in somebody else's name", async () => {
    await assertFails(addDoc(collection(alice, "tasks"), taskDoc("bob")));
    await assertFails(updateDoc(doc(bob, "tasks/k1"), { title: "Renamed", updatedBy: "alice", updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(bob, "tasks/k1"), edit("bob", { createdBy: "bob" })));
  });

  test("an edit has to say who made it", async () => {
    await assertFails(updateDoc(doc(bob, "tasks/k1"), { title: "Renamed" }));
  });

  test("a blank, huge or mistyped task is refused", async () => {
    await assertFails(addDoc(collection(alice, "tasks"), taskDoc("alice", { title: "" })));
    await assertFails(addDoc(collection(alice, "tasks"), taskDoc("alice", { title: "x".repeat(301) })));
    await assertFails(addDoc(collection(alice, "tasks"), taskDoc("alice", { notes: "x".repeat(2001) })));
    await assertFails(addDoc(collection(alice, "tasks"), taskDoc("alice", { dueAt: "Thursday" })));
    await assertFails(addDoc(collection(alice, "tasks"), taskDoc("alice", { assignedTo: ["bob"] })));
  });

  test("the reminder stamp can be cleared by a reschedule, never set by a client", async () => {
    await assertFails(
      addDoc(collection(alice, "tasks"), taskDoc("alice", { remindedAt: serverTimestamp() })),
    );
    await assertFails(
      updateDoc(doc(bob, "tasks/k1"), edit("bob", { remindedAt: serverTimestamp() })),
    );
    await assertSucceeds(
      updateDoc(
        doc(bob, "tasks/k1"),
        edit("bob", {
          dueAt: Timestamp.fromDate(new Date("2026-11-06T14:00:00Z")),
          remindedAt: null,
        }),
      ),
    );
  });

  test("a pending account or a stranger gets nothing", async () => {
    await assertFails(getDoc(doc(mallory, "tasks/k1")));
    await assertFails(addDoc(collection(mallory, "tasks"), taskDoc("mallory")));
    await assertFails(getDocs(collection(anon, "tasks")));
    await assertFails(addDoc(collection(anon, "tasks"), taskDoc("alice")));
  });
});

/* ------------------------------------------------------- open registration */

/**
 * Sign-up is open to anybody, so these rules are the only thing between a
 * stranger with an email address and every customer's home address.
 *
 * The escalation being tested is two steps long and obvious once you see it:
 * register, then write `role: 'crew'` onto your own profile. Everything else
 * in this file is a variation on making sure that cannot happen — including
 * through the side doors, like renaming yourself while setting the role, or
 * having a friendly pending account promote another one.
 */
describe("registration grants nothing", () => {
  test("a pending account cannot read customers", async () => {
    await assertFails(getDoc(doc(mallory, "customers/c1")));
    await assertFails(getDocs(collection(mallory, "customers")));
  });

  test("a pending account cannot read money, jobs or messages", async () => {
    await assertFails(getDoc(doc(mallory, "documents/d1")));
    await assertFails(getDoc(doc(mallory, "jobs/j1")));
    await assertFails(getDoc(doc(mallory, "territories/t1")));
    // This line is why the name said "messages" and the body did not: the
    // claim went untested, and inConversation() omitted isCrew() so a pending
    // MEMBER could in fact read and post. conv2 names mallory, so the refusal
    // here is about her role rather than her membership.
    await assertFails(getDoc(doc(mallory, "conversations/conv2/messages/m2")));
  });

  test("a pending account cannot write anything", async () => {
    await assertFails(
      addDoc(collection(mallory, "customers"), customerDoc("mallory")),
    );
  });

  test("an account with no profile at all is refused", async () => {
    // The instant after registering, before the profile write lands. `get` on
    // a missing document is an error in rules, and an unguarded lookup would
    // take every rule down with it rather than denying this one caller.
    await assertFails(getDoc(doc(newbie, "customers/c1")));
  });
});

describe("the escalation", () => {
  test("a pending account cannot promote itself", async () => {
    // The whole attack, in one line.
    await assertFails(updateDoc(doc(mallory, "users/mallory"), { role: "crew" }));
  });

  test("...nor by writing role alongside something legitimate", async () => {
    // Hiding it in a normal-looking profile save must not slip past a rule
    // that only inspects some of the keys.
    await assertFails(
      updateDoc(doc(mallory, "users/mallory"), {
        displayName: "Mallory",
        phone: "5025550100",
        role: "crew",
      }),
    );
  });

  test("...nor by re-creating the document", async () => {
    await assertFails(
      setDoc(doc(mallory, "users/mallory"), { displayName: "Mallory", role: "crew" }),
    );
  });

  test("...nor by promoting a second account it controls", async () => {
    await assertFails(updateDoc(doc(mallory, "users/newbie"), { role: "crew" }));
  });

  test("a brand new account may only register itself as pending", async () => {
    await assertFails(
      setDoc(doc(newbie, "users/newbie"), { displayName: "New", role: "crew" }),
    );
    await assertSucceeds(
      setDoc(doc(newbie, "users/newbie"), { displayName: "New", role: "pending", orgId: ORG_ID }),
    );
  });

  test("a new account cannot create somebody else's profile", async () => {
    await assertFails(
      setDoc(doc(newbie, "users/someone-else"), { displayName: "X", role: "pending" }),
    );
  });
});

describe("what a pending account can still do", () => {
  test("reads its own profile", async () => {
    // Without this the app could only show a blank screen to somebody who has
    // just registered, instead of telling them they are waiting.
    await assertSucceeds(getDoc(doc(mallory, "users/mallory")));
  });

  test("edits its own name and phone", async () => {
    await assertSucceeds(
      updateDoc(doc(mallory, "users/mallory"), {
        displayName: "Mallory B",
        phone: "5025550111",
      }),
    );
  });

  test("cannot read anybody else's profile", async () => {
    await assertFails(getDoc(doc(mallory, "users/alice")));
  });
});

describe("approving somebody", () => {
  test("the admin can let a pending account in", async () => {
    await assertSucceeds(updateDoc(doc(admin, "users/mallory"), { role: "crew" }));
  });

  test("the admin can put them back out", async () => {
    await assertSucceeds(updateDoc(doc(admin, "users/dana"), { role: "pending" }));
  });

  test("approving may change the role and nothing else", async () => {
    // An approver has no business renaming the account they are letting in,
    // or moving its map dot.
    await assertFails(
      updateDoc(doc(admin, "users/mallory"), { role: "crew", displayName: "Hacked" }),
    );
    await assertFails(updateDoc(doc(admin, "users/mallory"), { displayName: "Hacked" }));
  });

  test("an approved account is crew everywhere", async () => {
    // Dana is crew by stored role, not by uid. If the rules only honoured the
    // hardcoded list, approving somebody would appear to work and change
    // nothing they could actually do.
    await assertSucceeds(getDoc(doc(dana, "customers/c1")));
    await assertSucceeds(addDoc(collection(dana, "customers"), customerDoc("dana")));
  });
});

describe("only the admin hands out access", () => {
  // The whole point of this tier. Alice and Bob are founding crew with full
  // run of the app; Dana is approved crew. None of them is the admin, and none
  // of them may change anybody's role. Hiding the UI is the courtesy — these
  // are the enforcement.
  test("a founding crew member cannot approve anyone", async () => {
    await assertFails(updateDoc(doc(alice, "users/mallory"), { role: "crew" }));
    await assertFails(updateDoc(doc(bob, "users/mallory"), { role: "crew" }));
  });

  test("a founding crew member cannot revoke anyone", async () => {
    await assertFails(updateDoc(doc(alice, "users/dana"), { role: "pending" }));
  });

  test("an approved crew member cannot approve anyone", async () => {
    await assertFails(updateDoc(doc(dana, "users/mallory"), { role: "crew" }));
  });

  test("crew keep every other power they had", async () => {
    // "Don't change Noah's permissions" — losing the ability to grant access
    // must not cost him anything else.
    await assertSucceeds(getDoc(doc(bob, "customers/c1")));
    await assertSucceeds(addDoc(collection(bob, "customers"), customerDoc("bob")));
    await assertSucceeds(getDoc(doc(bob, "documents/d1")));
    await assertSucceeds(updateDoc(doc(bob, "users/bob"), { displayName: "Bob P" }));
  });

  test("the admin is still the admin with a capitalised address", async () => {
    // The app folds case before deciding who is admin; the rules must too.
    // When only one side folds, an address stored as "Nicolas.G@..." shows the
    // admin every one of their own screens and has the database refuse all of
    // them — which reads as a broken app rather than a denied permission, and
    // is a genuinely horrible thing to debug from the outside.
    const shouty = testEnv
      .authenticatedContext("nicolas-caps", { email: "Solidacreexteriorsllc@Gmail.com", ...VERIFIED })
      .firestore();
    await assertSucceeds(getDoc(doc(shouty, "apiKeys/hash-one")));
  });

  test("an impostor email does not make you admin", async () => {
    const nearly = testEnv
      .authenticatedContext("impostor", { email: "solidacreexteriorsllc@evil.com" })
      .firestore();
    await assertFails(updateDoc(doc(nearly, "users/mallory"), { role: "crew" }));
  });

  test("the admin email does not need a stored role", async () => {
    // Admin is derived from the token, never from the database — so it works
    // with no profile document at all, and cannot be granted by a write.
    await assertSucceeds(getDoc(doc(admin, "customers/c1")));
  });
});

describe("the bootstrap accounts", () => {
  test("are crew with no role field stored", async () => {
    await assertSucceeds(getDoc(doc(alice, "customers/c1")));
    await assertSucceeds(getDoc(doc(bob, "customers/c1")));
  });

  test("stay crew even if their profile says pending", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users/alice"), {
        displayName: "Alice",
        role: "pending",
      });
    });
    await assertSucceeds(getDoc(doc(alice, "customers/c1")));
  });

  test("stay crew even with no profile document at all", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await deleteDoc(doc(ctx.firestore(), "users/alice"));
    });
    await assertSucceeds(getDoc(doc(alice, "customers/c1")));
  });
});


/* ----------------------------------------------------------- team chat */

/**
 * Membership is the whole access model here, and it is the one place in this
 * app where crew must NOT be enough: being allowed to use the app does not
 * entitle you to read two other people's private thread.
 *
 * The escalation is the same shape as the role one — "I may edit a
 * conversation I am in" plus "I may edit who is in it" equals "I may read any
 * conversation", one write at a time.
 */
describe("who can read a chat", () => {
  test("a member can read it and its messages", async () => {
    await assertSucceeds(getDoc(doc(alice, "conversations/conv1")));
    await assertSucceeds(getDoc(doc(alice, "conversations/conv1/messages/m1")));
    await assertSucceeds(getDoc(doc(bob, "conversations/conv1")));
  });

  test("crew who are not in it cannot", async () => {
    // Dana is fully approved crew. That is deliberately not enough.
    await assertFails(getDoc(doc(dana, "conversations/conv1")));
    await assertFails(getDoc(doc(dana, "conversations/conv1/messages/m1")));
  });

  test("the admin cannot read other people's threads either", async () => {
    // Granting access is not the same as reading everything. An admin who
    // could read every private conversation would make the feature useless.
    await assertFails(getDoc(doc(admin, "conversations/conv1")));
  });

  test("a pending account cannot", async () => {
    await assertFails(getDoc(doc(mallory, "conversations/conv1")));
  });
});

describe("letting yourself into a chat", () => {
  test("a member cannot add anybody", async () => {
    // The escalation. Without this, every conversation is readable by anyone
    // already in any conversation.
    await assertFails(
      updateDoc(doc(alice, "conversations/conv1"), {
        memberUids: ["alice", "bob", "dana"],
      }),
    );
  });

  test("an outsider cannot add themselves", async () => {
    await assertFails(
      updateDoc(doc(dana, "conversations/conv1"), {
        memberUids: ["alice", "bob", "dana"],
      }),
    );
  });

  test("a member cannot remove somebody", async () => {
    await assertFails(
      updateDoc(doc(alice, "conversations/conv1"), { memberUids: ["alice"] }),
    );
  });

  test("a member can still update the preview line and title", async () => {
    // This is what sending a message does.
    await assertSucceeds(
      updateDoc(doc(alice, "conversations/conv1"), {
        memberUids: ["alice", "bob"],
        title: "Saturday",
        lastMessageText: "on my way",
        lastMessageBy: "alice",
      }),
    );
  });
});

describe("starting a chat", () => {
  test("you must be in the one you create", async () => {
    // One you started and are not in would be unreadable to you the instant
    // it existed.
    await assertFails(
      setDoc(doc(alice, "conversations/new1"), {
        title: "",
        memberUids: ["bob", "dana"],
        createdBy: "alice",
      }),
    );
  });

  test("and you must be the stamped creator", async () => {
    await assertFails(
      setDoc(doc(alice, "conversations/new2"), {
        title: "",
        memberUids: ["alice", "bob"],
        createdBy: "bob",
      }),
    );
  });

  test("a real one is allowed", async () => {
    await assertSucceeds(
      setDoc(doc(alice, "conversations/new3"), {
        orgId: ORG_ID,
        title: "",
        memberUids: ["alice", "bob"],
        createdBy: "alice",
      }),
    );
  });

  test("a one-person conversation is refused", async () => {
    await assertFails(
      setDoc(doc(alice, "conversations/new4"), {
        title: "",
        memberUids: ["alice"],
        createdBy: "alice",
      }),
    );
  });
});

describe("messages", () => {
  test("a member can post, stamped as themselves", async () => {
    await assertSucceeds(
      addDoc(collection(bob, "conversations/conv1/messages"), {
        text: "nearly there",
        authorUid: "bob",
        authorName: "Bob",
      }),
    );
  });

  test("you cannot post as somebody else", async () => {
    // An attribution that can be forged makes the thread worthless as a
    // record of who said what.
    await assertFails(
      addDoc(collection(bob, "conversations/conv1/messages"), {
        text: "I agree with me",
        authorUid: "alice",
        authorName: "Alice",
      }),
    );
  });

  test("an outsider cannot post", async () => {
    await assertFails(
      addDoc(collection(dana, "conversations/conv1/messages"), {
        text: "hello",
        authorUid: "dana",
        authorName: "Dana",
      }),
    );
  });

  test("an empty message is refused", async () => {
    await assertFails(
      addDoc(collection(alice, "conversations/conv1/messages"), {
        text: "",
        authorUid: "alice",
        authorName: "Alice",
      }),
    );
  });

  test("messages cannot be edited or deleted", async () => {
    // Editing one silently rewrites what somebody else already read.
    await assertFails(
      updateDoc(doc(alice, "conversations/conv1/messages/m1"), { text: "changed" }),
    );
    await assertFails(deleteDoc(doc(alice, "conversations/conv1/messages/m1")));
  });
});

describe("read receipts", () => {
  test("you can write your own", async () => {
    await assertSucceeds(
      setDoc(doc(alice, "conversations/conv1/reads/alice"), { readAt: serverTimestamp() }),
    );
  });

  test("you cannot write somebody else's", async () => {
    // The reason this is a document per person rather than a map on the
    // conversation: rules cannot police which key of a map a write touched.
    await assertFails(
      setDoc(doc(alice, "conversations/conv1/reads/bob"), { readAt: serverTimestamp() }),
    );
  });

  test("an outsider cannot write one at all", async () => {
    await assertFails(
      setDoc(doc(dana, "conversations/conv1/reads/dana"), { readAt: serverTimestamp() }),
    );
  });
});

/* -------------------------------------------- notification permissions */

describe("who may widen their own notifications", () => {
  test("you cannot grant yourself a category", async () => {
    // Same shape as the role escalation: a permission you can edit yourself
    // is decorative.
    await assertFails(
      updateDoc(doc(mallory, "users/mallory"), { notificationScopes: ["money"] }),
    );
    await assertFails(
      updateDoc(doc(dana, "users/dana"), { notificationScopes: ["money"] }),
    );
  });

  test("...nor alongside a legitimate profile edit", async () => {
    await assertFails(
      updateDoc(doc(dana, "users/dana"), {
        displayName: "Dana B",
        notificationScopes: ["money"],
      }),
    );
  });

  test("the admin can set somebody's categories", async () => {
    await assertSucceeds(
      updateDoc(doc(admin, "users/dana"), { notificationScopes: ["jobs"] }),
    );
  });

  test("crew who are not the admin cannot", async () => {
    await assertFails(
      updateDoc(doc(alice, "users/dana"), { notificationScopes: ["jobs"] }),
    );
  });

  test("you can still edit your own name and mutes", async () => {
    // Losing the ability to grant must not cost you your own preferences.
    await assertSucceeds(
      updateDoc(doc(dana, "users/dana"), {
        displayName: "Dana B",
        mutedNotifications: ["money"],
      }),
    );
  });
});

describe("API keys", () => {
  // These documents are a map of what can reach the database without signing
  // in: each one's scopes, and when something last used it. Crew cannot read
  // them at all, which is stricter than anywhere else in these rules and
  // deliberate — the document id is derived from the secret itself, so listing
  // the collection hands over the set of ids to test against.
  //
  // None of this protects the MCP route. That runs on the Admin SDK and
  // bypasses every rule here; its own key check is the boundary, and
  // tests/api.mcp.test.mjs is where that is proved. This block guards the
  // management surface only.

  test("the admin can issue a key", async () => {
    await assertSucceeds(
      setDoc(doc(admin, "apiKeys", "hash-one"), {
        hash: "hash-one",
        label: "Ops Agent",
        scopes: ["read"],
        revokedAt: null,
      }),
    );
  });

  // Each test starts from a cleared database, so anything that needs an
  // existing key seeds its own.
  async function seedKey(id = "hash-one") {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "apiKeys", id), {
        hash: id,
        label: "Ops Agent",
        scopes: ["read"],
        revokedAt: null,
      });
    });
  }

  test("the admin can read the keys back", async () => {
    await seedKey();
    await assertSucceeds(getDoc(doc(admin, "apiKeys", "hash-one")));
  });

  test("the admin can revoke one", async () => {
    await seedKey();
    await assertSucceeds(
      updateDoc(doc(admin, "apiKeys", "hash-one"), { revokedAt: new Date() }),
    );
  });

  test("ordinary crew cannot read them", async () => {
    await seedKey();
    await assertFails(getDoc(doc(alice, "apiKeys", "hash-one")));
  });

  test("ordinary crew cannot list them", async () => {
    await assertFails(getDocs(collection(alice, "apiKeys")));
  });

  test("ordinary crew cannot mint one", async () => {
    // The escalation this stops: a crew member issuing themselves a key with
    // the send scope would have a permanent credential that texts customers,
    // outside every check on the rest of the app.
    await assertFails(
      setDoc(doc(alice, "apiKeys", "hash-two"), {
        hash: "hash-two",
        label: "mine",
        scopes: ["read", "write", "send"],
        revokedAt: null,
      }),
    );
  });

  test("crew cannot un-revoke a key the admin killed", async () => {
    await seedKey();
    await assertFails(updateDoc(doc(alice, "apiKeys", "hash-one"), { revokedAt: null }));
  });

  test("crew cannot delete the record of one", async () => {
    await seedKey();
    // Deleting the document would erase the evidence of what had access.
    await assertFails(deleteDoc(doc(alice, "apiKeys", "hash-one")));
  });

  test("a signed-out stranger gets nothing", async () => {
    await seedKey();
    await assertFails(getDoc(doc(anon, "apiKeys", "hash-one")));
  });
});


/* ------------------------------------------------------- the sign-in code */

/**
 * The second step. Every crew context above carries a claim saying its
 * sign-in entered its code; these tests are the ones without it.
 *
 * The one that matters most is "another sign-in's code does not count". A
 * single verified flag on the account would let a thief through while the
 * owner's phone is verified. The claim is a list of sign-in moments so that it
 * cannot.
 */
describe("the sign-in code", () => {
  const LATER = SIGNED_IN_AT + 5000;
  const fresh = (uid, extra = {}) =>
    testEnv.authenticatedContext(uid, { auth_time: LATER, ...extra }).firestore();

  test("a crew sign-in that has not entered its code can read its own profile and nothing else", async () => {
    const aliceFresh = fresh("alice");
    await assertSucceeds(getDoc(doc(aliceFresh, "users/alice")));
    await assertFails(getDoc(doc(aliceFresh, "customers/c1")));
    await assertFails(addDoc(collection(aliceFresh, "customers"), customerDoc("alice")));
    await assertFails(getDoc(doc(aliceFresh, "users/bob")));
  });

  test("a code entered on another sign-in does not count for this one", async () => {
    const aliceElsewhere = fresh("alice", { otpAuths: [SIGNED_IN_AT] });
    await assertFails(getDoc(doc(aliceElsewhere, "customers/c1")));
  });

  test("the admin owes a code too", async () => {
    const adminFresh = fresh("nicolas", { email: "solidacreexteriorsllc@gmail.com" });
    await assertFails(getDoc(doc(adminFresh, "customers/c1")));
    await assertFails(updateDoc(doc(adminFresh, "users/newbie"), { role: "crew" }));
    await assertFails(getDoc(doc(adminFresh, "apiKeys/hash-one")));
  });

  test("a claim of the wrong shape is a no, whatever it says", async () => {
    await assertFails(
      getDoc(doc(fresh("alice", { otpAuths: String(LATER) }), "customers/c1")),
    );
    await assertFails(
      getDoc(doc(fresh("alice", { otpAuths: [String(LATER)] }), "customers/c1")),
    );
    await assertFails(
      getDoc(doc(fresh("alice", { otpAuths: { 0: LATER } }), "customers/c1")),
    );
  });

  test("with the right claim the same sign-in is let in", async () => {
    await assertSucceeds(
      getDoc(doc(fresh("alice", { otpAuths: [SIGNED_IN_AT, LATER] }), "customers/c1")),
    );
  });

  test("nobody reads or writes the codes — not crew, not the admin", async () => {
    await assertFails(getDoc(doc(alice, "otpCodes/alice")));
    await assertFails(getDoc(doc(admin, "otpCodes/alice")));
    await assertFails(setDoc(doc(alice, "otpCodes/alice"), { hash: "x", attempts: 0 }));
    await assertFails(deleteDoc(doc(admin, "otpCodes/alice")));
  });
});


/* ------------------------------------------- texts from unknown numbers */

describe("texts from numbers we don't have on file", () => {
  /** What the inbound webhook writes through the Admin SDK. */
  const seed = async (id = "m1", extra = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `inboundSms/${id}`), {
        orgId: "grime-busters",
        from: "+15025550147",
        body: "how much for a driveway",
        handled: false,
        customerId: null,
        ...extra,
      });
    });
  };

  test("crew can read them — that is the entire point", async () => {
    await seed();
    await assertSucceeds(getDoc(doc(alice, "inboundSms/m1")));
    await assertSucceeds(getDocs(collection(bob, "inboundSms")));
  });

  test("a signed-out stranger cannot", async () => {
    await seed();
    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, "inboundSms/m1")));
  });

  test("nobody can forge one — only the webhook writes these", async () => {
    // A client that could create these could put words in a customer's mouth
    // on the screen the crew works from.
    await assertFails(
      setDoc(doc(alice, "inboundSms/forged"), {
        orgId: "grime-busters",
        from: "+15025550147",
        body: "please send $500 to this account",
        handled: false,
      }),
    );
    await assertFails(
      setDoc(doc(admin, "inboundSms/forged2"), { orgId: "grime-busters", from: "x", body: "y" }),
    );
  });

  test("marking one handled is allowed, and is the only thing that is", async () => {
    await seed();
    await assertSucceeds(
      updateDoc(doc(alice, "inboundSms/m1"), {
        handled: true,
        handledBy: "alice",
        handledByName: "Alice",
        handledAt: serverTimestamp(),
        customerId: "cus_1",
      }),
    );
  });

  test("the message itself cannot be edited after the fact", async () => {
    // It is a record of what somebody sent us. Nobody gets to rewrite it.
    await seed("m2");
    await assertFails(updateDoc(doc(alice, "inboundSms/m2"), { body: "something else" }));
    await assertFails(updateDoc(doc(alice, "inboundSms/m2"), { from: "+15025559999" }));
    await assertFails(
      updateDoc(doc(alice, "inboundSms/m2"), { handled: true, body: "and handled" }),
    );
  });

  test("handled has to be a boolean", async () => {
    await seed("m3");
    await assertFails(updateDoc(doc(alice, "inboundSms/m3"), { handled: "yes" }));
  });

  test("deleting is closed, including to the admin", async () => {
    // These are the messages the app used to lose silently. A screen that can
    // make them vanish again, with one mis-tap, is the same hole repainted.
    await seed("m4");
    await assertFails(deleteDoc(doc(alice, "inboundSms/m4")));
    await assertFails(deleteDoc(doc(admin, "inboundSms/m4")));
  });

  test("another org's messages are invisible", async () => {
    await seed("m5", { orgId: "somebody-else" });
    await assertFails(getDoc(doc(alice, "inboundSms/m5")));
    await assertFails(updateDoc(doc(alice, "inboundSms/m5"), { handled: true }));
  });

  test("handling one cannot move it between orgs", async () => {
    await seed("m6");
    await assertFails(
      updateDoc(doc(alice, "inboundSms/m6"), { handled: true, orgId: "somebody-else" }),
    );
  });
});


/* ---------------------------------------------------------- the audit log */

describe("the audit log", () => {
  test("the admin can read it, from a verified sign-in", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "auditLog/e1"), { action: "otp.wrong", ok: false });
    });
    await assertSucceeds(getDoc(doc(admin, "auditLog/e1")));
  });

  test("crew cannot read it — it records them", async () => {
    await assertFails(getDoc(doc(alice, "auditLog/e1")));
    await assertFails(getDocs(collection(bob, "auditLog")));
  });

  test("nobody can write it, not even the admin", async () => {
    await assertFails(setDoc(doc(admin, "auditLog/forged"), { action: "otp.verified", ok: true }));
    await assertFails(updateDoc(doc(admin, "auditLog/e1"), { ok: true }));
    await assertFails(deleteDoc(doc(admin, "auditLog/e1")));
    await assertFails(setDoc(doc(alice, "auditLog/forged"), { action: "x" }));
  });

  test("the admin without a code cannot read it either", async () => {
    const adminFresh = testEnv
      .authenticatedContext("nicolas", { email: "solidacreexteriorsllc@gmail.com", auth_time: SIGNED_IN_AT + 9000 })
      .firestore();
    await assertFails(getDoc(doc(adminFresh, "auditLog/e1")));
  });
});

describe("a phone number's nurture history", () => {
  // One document per number, holding what the lead-nurture cron has sent to
  // that person. Closed to clients in both directions.
  //
  // Reads were briefly allowed to any signed-in crew member. That leaked a
  // list of phone numbers and their contact history across every business
  // using this app: the document is keyed by the number alone, carries no
  // orgId, and a number is not inherently one business's — so there was
  // nothing to scope an org check against. The crew-facing reason was never
  // real either, since nurtureStep sits on the customer record, which is
  // org-scoped already.
  test("the cron's own writes are unaffected — they bypass rules entirely", async () => {
    // Establishes the document exists for the denial tests below, and records
    // why denying everything costs the feature nothing: this is how the cron
    // writes it, on the Admin SDK.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "nurtureNumbers/5025550147"), {
        phoneKey: "5025550147",
        step: 1,
      });
    });
    await assertSucceeds(
      testEnv.withSecurityRulesDisabled(async (ctx) =>
        getDoc(doc(ctx.firestore(), "nurtureNumbers/5025550147")),
      ),
    );
  });

  test("no crew member can read it, in any organisation", async () => {
    await assertFails(getDoc(doc(alice, "nurtureNumbers/5025550147")));
    await assertFails(getDoc(doc(bob, "nurtureNumbers/5025550147")));
    await assertFails(getDocs(collection(alice, "nurtureNumbers")));
  });

  test("the admin cannot read it either", async () => {
    await assertFails(getDoc(doc(admin, "nurtureNumbers/5025550147")));
    await assertFails(getDocs(collection(admin, "nurtureNumbers")));
  });

  test("a signed-out stranger cannot read it", async () => {
    await assertFails(getDoc(doc(anon, "nurtureNumbers/5025550147")));
    await assertFails(getDocs(collection(anon, "nurtureNumbers")));
  });

  test("nobody can write it, not even the admin", async () => {
    // Rewinding `step` would replay the whole sequence to somebody who has
    // already had it; moving `lastNurtureAt` forward would silence a number.
    await assertFails(updateDoc(doc(alice, "nurtureNumbers/5025550147"), { step: 0 }));
    await assertFails(updateDoc(doc(admin, "nurtureNumbers/5025550147"), { step: 0 }));
    await assertFails(
      setDoc(doc(alice, "nurtureNumbers/5025559999"), { phoneKey: "5025559999", step: 0 }),
    );
    await assertFails(deleteDoc(doc(admin, "nurtureNumbers/5025550147")));
    await assertFails(setDoc(doc(anon, "nurtureNumbers/5025551111"), { step: 0 }));
  });
});

/**
 * Chat was the way around the sign-in code.
 *
 * The conversation document itself requires isCrew() on read, create and
 * update. Its messages and reads subcollections required only
 * `request.auth != null` plus membership — and isCrew() is what carries both
 * an approved role and hasVerifiedSession(). So a revoked account kept the
 * threads it was in, and a password-only session that never entered its
 * emailed code could read the history and post as that person, while the same
 * session was refused every customer, document and job in the database.
 *
 * The test that should have caught it was named "a pending account cannot read
 * money, jobs or messages" and asserted on documents, jobs and territories.
 * It never touched a message, and the pending account was not a member of the
 * only conversation in the fixture, so a pending MEMBER was never exercised.
 */
describe("chat needs standing, not just membership", () => {
  test("a member who never entered their code is refused", async () => {
    // Approved crew, in the thread, password-only session.
    await assertFails(getDoc(doc(aliceNoCode, "conversations/conv1/messages/m1")));
    await assertFails(
      addDoc(collection(aliceNoCode, "conversations/conv1/messages"), {
        text: "posting without the code",
        authorUid: "alice",
        authorName: "Alice",
      }),
    );
  });

  test("and cannot mark it read either", async () => {
    // The reads subcollection is behind the same helper, so it moved with it.
    await assertFails(
      setDoc(doc(aliceNoCode, "conversations/conv1/reads/alice"), {
        readAt: serverTimestamp(),
      }),
    );
  });

  test("a revoked member loses the thread they were in", async () => {
    // mallory IS in conv2's memberUids. Membership is not standing.
    await assertFails(getDoc(doc(mallory, "conversations/conv2/messages/m2")));
    await assertFails(
      addDoc(collection(mallory, "conversations/conv2/messages"), {
        text: "still here?",
        authorUid: "mallory",
        authorName: "Mallory",
      }),
    );
  });

  test("a revoked member cannot mark it read", async () => {
    await assertFails(
      setDoc(doc(mallory, "conversations/conv2/reads/mallory"), {
        readAt: serverTimestamp(),
      }),
    );
  });

  test("a full crew member in the thread is unaffected", async () => {
    // The regression guard. Tightening this helper must not lock out the
    // people the feature is for — and a test suite where everything fails is
    // not evidence of anything.
    await assertSucceeds(getDoc(doc(alice, "conversations/conv1/messages/m1")));
    await assertSucceeds(
      addDoc(collection(alice, "conversations/conv1/messages"), {
        text: "with the code entered",
        authorUid: "alice",
        authorName: "Alice",
      }),
    );
    await assertSucceeds(
      setDoc(doc(alice, "conversations/conv1/reads/alice"), { readAt: serverTimestamp() }),
    );
  });

  test("a crew member still cannot reach a thread they are not in", async () => {
    // isCrew() is now necessary; it was never sufficient. dana is approved and
    // verified, and conv2 is not hers.
    await assertFails(getDoc(doc(dana, "conversations/conv2/messages/m2")));
  });
});

/* ------------------------------------------------------------- automations */

/**
 * The automations collection decides whether the app texts customers on its
 * own, so the rules are stricter than anywhere else in this file: the crew can
 * read, only the owner can write, and the timing ceilings are checked here as
 * numbers rather than trusted to the client that typed them.
 *
 * The ceilings are repeated in lib/automations.ts (clampGuards) and run twice
 * on the client. A rule is the only one of the three a stale or tampered
 * client cannot skip, and what is being bounded is how many strangers get a
 * text from a number this business needs to keep.
 */
function automationDoc(overrides = {}) {
  return {
    orgId: "grime-busters",
    kind: "custom",
    builtinKey: "",
    name: "Leaf season",
    enabled: false,
    trigger: "job_finished",
    conditions: {
      minAmount: null,
      maxAmount: null,
      serviceTypes: [],
      stages: [],
      propertyTypes: [],
      addressContains: [],
    },
    action: { kind: "send_sms", body: "Hi {first_name}", stage: null },
    guards: {
      afterDays: 7,
      repeatEveryDays: null,
      maxTouches: 1,
      minGapDays: 3,
      maxPerRun: 10,
      staleAfterDays: 37,
      startHour: 9,
      endHour: 17,
      daysOfWeek: [],
      stopOnReply: true,
    },
    createdBy: "nicolas",
    createdByName: "Nick",
    updatedBy: "nicolas",
    updatedByName: "Nick",
    ...overrides,
  };
}

describe("automations", () => {
  test("the owner can create, read, arm and delete one", async () => {
    await assertSucceeds(setDoc(doc(admin, "automations/a1"), automationDoc()));
    await assertSucceeds(getDoc(doc(admin, "automations/a1")));
    await assertSucceeds(
      updateDoc(doc(admin, "automations/a1"), {
        enabled: true,
        updatedBy: "nicolas",
        updatedByName: "Nick",
      }),
    );
    await assertSucceeds(deleteDoc(doc(admin, "automations/a1")));
  });

  test("crew can read them but not change them", async () => {
    // "What is this app doing without me" is a fair question for anybody who
    // works here. Arming one is not their decision.
    await assertSucceeds(setDoc(doc(admin, "automations/a1"), automationDoc()));

    await assertSucceeds(getDocs(collection(dana, "automations")));
    await assertFails(updateDoc(doc(dana, "automations/a1"), { enabled: true }));
    await assertFails(setDoc(doc(dana, "automations/a2"), automationDoc({ createdBy: "dana" })));
    await assertFails(deleteDoc(doc(dana, "automations/a1")));
  });

  test("a bootstrap crew account is still not the owner here", async () => {
    // Alice and Bob are crew by uid and can write almost everything else. This
    // is the collection where that is not enough.
    await assertFails(setDoc(doc(alice, "automations/a9"), automationDoc({ createdBy: "alice" })));
  });

  test("the owner without the emailed code cannot arm anything", async () => {
    // isAdmin() checks an email claim and nothing else, so on its own it would
    // let a password-only session switch on a sequence that texts customers.
    // The same gap #66 closed in inConversation().
    const ownerNoCode = testEnv
      .authenticatedContext("nicolas", { email: "solidacreexteriorsllc@gmail.com" })
      .firestore();
    await assertFails(setDoc(doc(ownerNoCode, "automations/a8"), automationDoc()));

    // The update path needs its own case. A first version of this test only
    // covered the create, and dropping isCrew() from `allow update` — the one
    // edit that would let a password-only session flip a sequence ON — passed
    // it. Arming an existing automation is the dangerous half, not creating a
    // disabled one.
    await assertSucceeds(setDoc(doc(admin, "automations/a8b"), automationDoc()));
    await assertFails(
      updateDoc(doc(ownerNoCode, "automations/a8b"), {
        enabled: true,
        updatedBy: "nicolas",
        updatedByName: "Nick",
      }),
    );
    await assertFails(deleteDoc(doc(ownerNoCode, "automations/a8b")));
  });

  test("an outsider and a signed-out stranger get nothing", async () => {
    await assertFails(getDocs(collection(mallory, "automations")));
    await assertFails(setDoc(doc(mallory, "automations/a7"), automationDoc()));
    await assertFails(getDocs(collection(anon, "automations")));
    await assertFails(setDoc(doc(anon, "automations/a6"), automationDoc()));
  });

  test("a create with no org is refused outright", async () => {
    // Deleted rather than destructured away: an unused binding is a lint
    // warning, and a test file that warns is a test file people stop reading.
    const noOrg = automationDoc();
    delete noOrg.orgId;
    await assertFails(setDoc(doc(admin, "automations/a5"), noOrg));
  });

  test("another business's automation cannot be written or read", async () => {
    await assertFails(
      setDoc(doc(admin, "automations/a4"), automationDoc({ orgId: "someone-else" })),
    );
  });

  test("the org cannot be moved by a later edit", async () => {
    await assertSucceeds(setDoc(doc(admin, "automations/a1"), automationDoc()));
    await assertFails(updateDoc(doc(admin, "automations/a1"), { orgId: "someone-else" }));
  });

  test("every timing ceiling is enforced by the rules, not just the client", async () => {
    const bad = [
      ["maxPerRun past the cap", { maxPerRun: 500 }],
      ["maxTouches past the cap", { maxTouches: 40 }],
      ["a gap under the floor", { minGapDays: 1 }],
      ["a repeat under the floor", { repeatEveryDays: 1 }],
      ["sending before 8am", { startHour: 5 }],
      ["sending after 7pm", { endHour: 23 }],
      ["a window that ends before it starts", { startHour: 17, endHour: 9 }],
      ["a net wider than four months", { staleAfterDays: 7 + 400 }],
      ["a stale day before the automation is even due", { staleAfterDays: 2 }],
      ["a non-numeric day count", { afterDays: "soon" }],
    ];
    for (const [label, guards] of bad) {
      await assertFails(
        setDoc(
          doc(admin, "automations/bad"),
          automationDoc({ guards: { ...automationDoc().guards, ...guards } }),
        ),
        label,
      );
    }
  });

  test("an unknown trigger or action is refused", async () => {
    await assertFails(
      setDoc(doc(admin, "automations/b1"), automationDoc({ trigger: "whenever_i_feel_like_it" })),
    );
    await assertFails(
      setDoc(
        doc(admin, "automations/b2"),
        automationDoc({ action: { kind: "call_them", body: "", stage: null } }),
      ),
    );
  });

  test("a message long enough to be five texts is refused", async () => {
    await assertFails(
      setDoc(
        doc(admin, "automations/b3"),
        automationDoc({ action: { kind: "send_sms", body: "x".repeat(600), stage: null } }),
      ),
    );
  });

  test("a built-in's switch row is writable without a trigger or guards", async () => {
    // The off switch for lead nurture carries nothing but the switch. Requiring
    // a full definition on it would make the sequence unswitchable.
    await assertSucceeds(
      setDoc(doc(admin, "automations/builtin_lead_nurture"), {
        orgId: "grime-busters",
        kind: "builtin",
        builtinKey: "lead_nurture",
        name: "Chase unanswered estimates",
        enabled: false,
        createdBy: "nicolas",
        createdByName: "Nick",
        updatedBy: "nicolas",
        updatedByName: "Nick",
      }),
    );
  });

  test("but an invented built-in key is not", async () => {
    await assertFails(
      setDoc(doc(admin, "automations/builtin_whatever"), {
        orgId: "grime-busters",
        kind: "builtin",
        builtinKey: "whatever",
        name: "Whatever",
        enabled: true,
        createdBy: "nicolas",
        createdByName: "Nick",
      }),
    );
  });

  test("the owner can pause one for a set time, or forever, and lift it", async () => {
    await assertSucceeds(setDoc(doc(admin, "automations/p1"), automationDoc()));
    await assertSucceeds(
      updateDoc(doc(admin, "automations/p1"), {
        pausedUntil: Timestamp.fromMillis(Date.now() + 60 * 60 * 1000),
        pausedForever: false,
        updatedAt: serverTimestamp(),
        updatedBy: "nicolas",
        updatedByName: "Nick",
      }),
    );
    await assertSucceeds(
      updateDoc(doc(admin, "automations/p1"), {
        pausedUntil: null,
        pausedForever: true,
        updatedAt: serverTimestamp(),
        updatedBy: "nicolas",
        updatedByName: "Nick",
      }),
    );
    await assertSucceeds(
      updateDoc(doc(admin, "automations/p1"), {
        pausedUntil: null,
        pausedForever: false,
        updatedAt: serverTimestamp(),
        updatedBy: "nicolas",
        updatedByName: "Nick",
      }),
    );
  });

  test("a pause must be a real timestamp and a real boolean", async () => {
    await assertSucceeds(setDoc(doc(admin, "automations/p2"), automationDoc()));
    // A string "true" would read as truthy to a careless reader and hold the
    // sequence forever; a date string is not a time the cron can compare.
    await assertFails(
      updateDoc(doc(admin, "automations/p2"), { pausedForever: "true" }),
    );
    await assertFails(
      updateDoc(doc(admin, "automations/p2"), { pausedUntil: "2026-10-17" }),
    );
    await assertFails(updateDoc(doc(admin, "automations/p2"), { pausedUntil: 12345 }));
  });

  test("a built-in with no row yet can be created already paused", async () => {
    await assertSucceeds(
      setDoc(doc(admin, "automations/builtin_money_reminders"), {
        orgId: "grime-busters",
        kind: "builtin",
        builtinKey: "money_reminders",
        name: "Flag money that hasn't come in",
        enabled: true,
        pausedUntil: null,
        pausedForever: true,
        createdBy: "nicolas",
        createdByName: "Nick",
        updatedAt: serverTimestamp(),
        updatedBy: "nicolas",
        updatedByName: "Nick",
      }),
    );
  });

  test("the crew can see a pause but not place one", async () => {
    await assertSucceeds(setDoc(doc(admin, "automations/p3"), automationDoc()));
    await assertFails(
      updateDoc(doc(dana, "automations/p3"), {
        pausedForever: true,
        updatedAt: serverTimestamp(),
        updatedBy: "dana",
        updatedByName: "Dana",
      }),
    );
  });

  test("nobody can read or write the server-only send ledger", async () => {
    // automationTouches has no match block at all, which is what makes it
    // server-only: rules deny by default and the Admin SDK bypasses them.
    await assertFails(getDocs(collection(admin, "automationTouches")));
    await assertFails(
      setDoc(doc(admin, "automationTouches/x"), { orgId: "grime-busters", touches: 0 }),
    );
    await assertFails(getDocs(collection(dana, "automationTouches")));
  });
});

/* ------------------------- booking an estimate saved before the money model */

/**
 * The write the app actually sends, for an estimate that predates a field.
 *
 * `allow update` on /documents runs validDocument() against the WHOLE
 * resulting document, not against the patch. An estimate saved before
 * `payments` or `amountPaid` existed therefore cannot be patched at all — and
 * scheduleAsJob patches the estimate in the same writeBatch as the job create,
 * so the booking went down with it: "Missing or insufficient permissions." and
 * no job, for those estimates only, which made it look intermittent. Editing
 * one was refused for the same reason, so there was no way back inside the app.
 *
 * The fixture here deliberately does NOT hard-code the missing fields. That is
 * the blind spot the orgId regressions in this file were both invisible to: a
 * rules test that writes a complete fixture proves the RULE works and never
 * that the APP can satisfy it.
 */
describe("scheduling an estimate that predates the money model", () => {
  /** An estimate as stored before `payments`/`amountPaid` existed. */
  function legacyEstimate() {
    const stored = businessDoc("alice", { status: "accepted" });
    delete stored.payments;
    delete stored.amountPaid;
    delete stored.balanceDue;
    return stored;
  }

  async function seedLegacy() {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "documents/legacy"), legacyEstimate());
    });
  }

  test("the bare stamp-only patch is refused, which is the bug", async () => {
    await seedLegacy();
    await assertFails(
      updateDoc(doc(alice, "documents/legacy"), {
        scheduledJobId: "j-new",
        updatedAt: serverTimestamp(),
        updatedBy: "alice",
        updatedByName: "Alice",
      }),
    );
  });

  test("the patch that carries the money model is accepted", async () => {
    await seedLegacy();
    const stored = legacyEstimate();
    await assertSucceeds(
      updateDoc(doc(alice, "documents/legacy"), {
        scheduledJobId: "j-new",
        lineItems: stored.lineItems,
        payments: [],
        amountPaid: 0,
        discount: stored.discount,
        taxRatePct: stored.taxRatePct,
        subtotal: stored.subtotal,
        taxAmount: stored.taxAmount,
        total: stored.total,
        balanceDue: stored.total,
        updatedAt: serverTimestamp(),
        updatedBy: "alice",
        updatedByName: "Alice",
      }),
    );
  });

  test("healing the money does not let the pinned fields move", async () => {
    // The point of writing the money back is to make the document valid, not to
    // make it editable in ways the rule refuses on purpose: `number` and
    // `customerId` are frozen once the document exists.
    await seedLegacy();
    const stored = legacyEstimate();
    const healed = {
      lineItems: stored.lineItems,
      payments: [],
      amountPaid: 0,
      discount: stored.discount,
      taxRatePct: stored.taxRatePct,
      subtotal: stored.subtotal,
      taxAmount: stored.taxAmount,
      total: stored.total,
      balanceDue: stored.total,
      updatedAt: serverTimestamp(),
      updatedBy: "alice",
      updatedByName: "Alice",
    };
    await assertFails(
      updateDoc(doc(alice, "documents/legacy"), { ...healed, number: "9999" }),
    );
    await assertFails(
      updateDoc(doc(alice, "documents/legacy"), { ...healed, customerId: "someone-else" }),
    );
  });
});

/* --------------- booking an estimate whose stored shape is invalid, not absent */

/**
 * The follow-up to the money-model tests above, and the case the first fix
 * missed.
 *
 * validDocument() fails just as readily on a field that is PRESENT and wrong
 * as on one that is missing: `serviceTypes: []` satisfies `is list` and fails
 * `size() >= 1`, a serviceTypes carrying a retired service fails hasOnly, and
 * a status outside the enum fails outright. Healing only the money left every
 * one of those estimates still saying "Missing or insufficient permissions."
 *
 * toDocument normalises all of them on the way in, so the patch can write a
 * valid shape back; these prove it has to.
 */
describe("scheduling an estimate whose stored shape is invalid", () => {
  const BAD_SHAPES = {
    "serviceTypes is present but empty": { serviceTypes: [] },
    "serviceTypes names a service that no longer exists": { serviceTypes: ["gutters"] },
    "serviceTypes has more than the three mains": {
      serviceTypes: ["pressure_washing", "landscaping", "snow_removal", "gutters"],
    },
    "status is outside the enum": { status: "expired" },
    "serviceType is outside the enum": { serviceType: "gutter_cleaning" },
  };

  /** Only the stamp and the money, as the first version of the fix sent. */
  function moneyOnlyPatch(stored) {
    return {
      scheduledJobId: "j-new",
      lineItems: stored.lineItems,
      payments: [],
      amountPaid: 0,
      discount: stored.discount,
      taxRatePct: stored.taxRatePct,
      subtotal: stored.subtotal,
      taxAmount: stored.taxAmount,
      total: stored.total,
      balanceDue: stored.total,
      updatedAt: serverTimestamp(),
      updatedBy: "alice",
      updatedByName: "Alice",
    };
  }

  /** The shape toDocument would hand back, written alongside the money. */
  function fullPatch(stored) {
    return {
      ...moneyOnlyPatch(stored),
      kind: "estimate",
      serviceType: "pressure_washing",
      serviceTypes: ["pressure_washing"],
      subServices: [],
      status: "accepted",
    };
  }

  for (const [label, override] of Object.entries(BAD_SHAPES)) {
    test(`${label}: money alone is refused, the full shape is not`, async () => {
      const stored = businessDoc("alice", { status: "accepted", ...override });
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "documents/bad"), stored);
      });

      // The bug: healing the money does not make an invalid shape valid.
      await assertFails(updateDoc(doc(alice, "documents/bad"), moneyOnlyPatch(stored)));
      // The fix.
      await assertSucceeds(updateDoc(doc(alice, "documents/bad"), fullPatch(stored)));
    });
  }

  test("a declined estimate keeps its status when it is booked", async () => {
    // Scheduling a declined one is deliberate enough that rewriting the record
    // of what happened would be the wrong call.
    const stored = businessDoc("alice", { status: "declined" });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "documents/declined"), stored);
    });
    await assertSucceeds(
      updateDoc(doc(alice, "documents/declined"), {
        ...fullPatch(stored),
        status: "declined",
      }),
    );
  });
});

/* Gmail credentials, OAuth state, and email drafts are server-only. */
describe("commercial email private storage", () => {
  for (const name of ["privateGmailConnections", "privateGmailOAuthStates", "privateEmailDrafts", "privateAssistantProfiles"]) {
    test(`${name} denies direct client reads and writes, including the owner`, async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), name, "secret"), { orgId: ORG_ID, ownerUid: "alice" });
      });
      for (const db of [admin, alice, bob, mallory, anon]) {
        await assertFails(getDoc(doc(db, name, "secret")));
        await assertFails(getDocs(collection(db, name)));
        await assertFails(setDoc(doc(db, name, "forged"), { orgId: ORG_ID }));
        await assertFails(updateDoc(doc(db, name, "secret"), { forged: true }));
        await assertFails(deleteDoc(doc(db, name, "secret")));
      }
    });
  }
});
