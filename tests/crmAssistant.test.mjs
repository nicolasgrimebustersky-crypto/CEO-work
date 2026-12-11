import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import { routes } from "../lib/routes.ts";
import { documentStatusReply, payStatusReply, workHoursPeriod, workHoursReply } from "../lib/assistantRecords.ts";
import { matchClientQuestion, parseClientQuestion, streetSearchText } from "../lib/assistantClientQuestions.ts";
import { parseNaturalAssistantRead } from "../lib/assistantNaturalRead.ts";
import { parseDetailedEstimate } from "../lib/assistantEstimate.ts";
import { parseReceiptText, receiptImageProblem } from "../lib/receiptScan.ts";
import {
  ASSISTANT_DESTINATIONS,
  assistantPublicWords,
  canOpenDestination,
  findDestination,
  parseAssistantCommand,
  validAssistantWords,
} from "../lib/crmAssistant.ts";

test("assistant covers the CRM navigation and respects the Email builder's owner gate", () => {
  const nav = readFileSync(new URL("../components/shell/navItems.ts", import.meta.url), "utf8");
  for (const [, key] of nav.matchAll(/href: routes\.(\w+)/g)) {
    assert.ok(ASSISTANT_DESTINATIONS.some(({ href }) => href === routes[key]), key);
  }
  assert.equal(canOpenDestination(findDestination("emails"), false), false);
  assert.equal(canOpenDestination(findDestination("emails"), true), true);
});

test("assistant keeps private arguments local and sends only known navigation vocabulary", () => {
  const phrase = "Text Marta Reyes saying call 502-555-0199 about her 44 Oak Avenue job, marta@example.com";
  assert.deepEqual(parseAssistantCommand(phrase), {
    kind: "text",
    query: "Marta Reyes",
    body: "call 502-555-0199 about her 44 Oak Avenue job, marta@example.com",
  });
  const words = assistantPublicWords("Where can I review Gmail for Marta Reyes at 44 Oak Avenue?");
  assert.deepEqual(words, ["where", "can", "i", "review", "gmail"]);
  assert.equal(validAssistantWords(words), true);
  assert.equal(validAssistantWords([...words, "marta@example.com"]), false);
  assert.equal(validAssistantWords(new Array(25).fill("jobs")), false);
  assert.equal(validAssistantWords("jobs"), false);
});

test("dictated requests retain the day, the client and the exact proposed change", () => {
  assert.deepEqual(parseAssistantCommand("Show me tomorrow’s jobs"), { kind: "jobs", day: "tomorrow" });
  assert.deepEqual(parseAssistantCommand("Remind me today to Call Marta"), { kind: "new_task", title: "Call Marta", day: "today" });
  assert.deepEqual(parseAssistantCommand("Add note for Marta saying Gate closes at 4"), { kind: "note", query: "Marta", body: "Gate closes at 4" });
  assert.deepEqual(parseAssistantCommand("Record a payment for invoice 1008"), { kind: "payment", query: "invoice 1008" });
  assert.deepEqual(parseAssistantCommand("My overdue follow-ups"), { kind: "followups", filter: "overdue" });
});

test("a vague or destructive request never becomes a write command", () => {
  assert.equal(parseAssistantCommand("Delete all customers"), null);
  assert.equal(parseAssistantCommand("Send everyone a text"), null);
  assert.equal(parseAssistantCommand("Open expenses").destination.href, "/expenses");
});

test("client lookup understands dictated possessives and requests only the named fields", () => {
  const people = [{ id: "one", firstName: "Casey", lastName: "Sample" }];
  for (const prompt of ["What’s casey samples address", "Casey samples address", "Casey sample address", "Where does Casey Sample live?"]) {
    const question = parseClientQuestion(prompt);
    assert.deepEqual(question.facts, ["address"], prompt);
    assert.deepEqual(matchClientQuestion(question, people), { ids: ["one"], needsSelection: false }, prompt);
  }
  assert.deepEqual(parseClientQuestion("What's Casey Sample's email address?").facts, ["email"]);
  assert.deepEqual(parseClientQuestion("Best number to reach Casey Sample?").facts, ["phone"]);
  assert.equal(parseClientQuestion("Update Casey Sample’s address"), null);
  assert.equal(parseClientQuestion("Show everyone's phone numbers"), null);
});

test("partial and misspelled client names cannot silently choose another record", () => {
  const people = [
    { id: "one", firstName: "Casey", lastName: "Sample" },
    { id: "two", firstName: "Casey", lastName: "Testerson" },
  ];
  assert.deepEqual(matchClientQuestion(parseClientQuestion("Casey’s address"), people), { ids: ["one", "two"], needsSelection: true });
  assert.deepEqual(matchClientQuestion(parseClientQuestion("Casey Sampl’s address"), people), { ids: ["one"], needsSelection: true });
  assert.deepEqual(matchClientQuestion(parseClientQuestion("Alicia Jones’s address"), people), { ids: [], needsSelection: false });
  assert.equal(parseClientQuestion("And their phone number?").contextual, true);
  assert.equal(parseClientQuestion("What's Will Best's address?").contextual, false);
});

test("street search treats common abbreviation and spoken suffix spellings alike", () => {
  assert.equal(streetSearchText("8213 Sample Court"), streetSearchText("8213 sample ct."));
  assert.equal(streetSearchText("42 Example Avenue"), streetSearchText("42 example ave"));
});

test("natural estimate requests can put the client or the price first", () => {
  const priced = parseDetailedEstimate("create a 450 pressure washing estimate for side walks and driveway split it down the middle its for Casey Example");
  assert.deepEqual(priced?.details, { total: 450, service: "pressure_washing", lines: ["sidewalks", "driveway"] });
  const clientFirst = parseDetailedEstimate("create an estiamte for Casey Example its pressure washing for 345 driveway and sidewalk split price down the middle for line item price");
  assert.equal(clientFirst?.query, "Casey Example");
  assert.deepEqual(clientFirst?.details, { total: 345, service: "pressure_washing", lines: ["driveway", "sidewalk"] });
});

test("crew hours count finished jobs and approved corrections in the requested week", () => {
  const stamp = (day, hour) => ({ toMillis: () => new Date(2026, 11, day, hour).getTime() });
  const complete = { status: "complete", price: 100, completedAt: stamp(8, 10), startedAt: stamp(8, 8), finishedAt: stamp(8, 10), scheduledStart: stamp(1, 8), scheduledEnd: stamp(1, 12), assignedTo: ["one", "two", "owner"] };
  const jobs = [complete, { ...complete, status: "scheduled" }, { ...complete, completedAt: stamp(6, 12) }];
  const edits = [
    { uid: "one", date: "2026-12-08", minutes: 30, approved: true },
    { uid: "one", date: "2026-12-08", minutes: 540, approved: false },
    { uid: "one", date: "2026-12-14", minutes: 540, approved: true },
    { uid: "two", date: "2026-12-08", minutes: -180, approved: true },
  ];
  const command = parseNaturalAssistantRead("What is the total hours for the team this week?");
  assert.equal(command.scope, "team");
  const period = workHoursPeriod(command, { frequency: "biweekly", startsOn: 1 }, new Date(2026, 11, 10));
  assert.match(workHoursReply("the crew", ["one", "two"], jobs, edits, period).text, /^2\.5 hours logged for the crew, Dec 7–Dec 13/);
  assert.deepEqual(parseNaturalAssistantRead("How many hours did Dana work?"), { kind: "work_hours", scope: "person", person: "dana", period: "week", previous: false });
  assert.deepEqual(parseNaturalAssistantRead("Check my expenses"), { kind: "expense_summary", own: true, period: "month", previous: false });
  assert.equal(parseNaturalAssistantRead("Check my expenses this week and last month"), null);
});

test("an overdue balance excludes invoices due today, paid invoices, and drafts", () => {
  const stamp = (day) => ({ toDate: () => new Date(2026, 11, day), toMillis: () => new Date(2026, 11, day).getTime() });
  const invoice = { kind: "invoice", status: "sent", balanceDue: 100, customerName: "Sample client", issuedAt: stamp(1) };
  const docs = [
    { ...invoice, id: "a", number: "01", status: "partial", balanceDue: 24.50, dueAt: stamp(8) },
    { ...invoice, id: "b", number: "02", dueAt: stamp(9) },
    { ...invoice, id: "c", number: "03", status: "paid", dueAt: stamp(1), balanceDue: 0 },
    { ...invoice, id: "d", number: "04", status: "draft", dueAt: stamp(1) },
  ];
  const result = documentStatusReply(parseAssistantCommand("Show overdue invoices"), docs, new Date(2026, 11, 9, 15));
  assert.equal(result.text, "1 overdue invoice · $24.50 due.");
  assert.equal(result.choices[0].href, routes.document("a"));
});

test("crew pay applies the privacy boundary again even when handed an unfiltered ledger", () => {
  const alex = { uid: "alex", displayName: "Alex Rider", isOwner: false };
  const dana = { uid: "dana", displayName: "Dana Doe", isOwner: false };
  const runs = [{ uid: "alex", name: "Alex Rider", paidOn: "2026-12-05", periodStart: "2026-11-30", periodEnd: "2026-12-07", gross: 200, hours: 10 }];
  const now = new Date(2026, 11, 9, 15);
  const denied = payStatusReply(parseAssistantCommand("Was Alex paid last week?"), [alex, dana], runs, dana, now);
  assert.equal(denied.text, "You can check your own pay records here.");
  const own = payStatusReply(parseAssistantCommand("Was I paid last week?"), [alex, dana], runs, alex, now);
  assert.match(own.text, /Alex Rider.*\n\$200\.00 recorded paid/);
});

test("work-period pay and the date money was paid can fall in different weeks", () => {
  const owner = { uid: "owner", displayName: "Nick", isOwner: true };
  const runs = [{ uid: "alex", name: "Alex Rivera", paidOn: "2026-12-08", periodStart: "2026-11-30", periodEnd: "2026-12-07", gross: 200, hours: 10 }];
  const now = new Date(2026, 11, 9, 15);
  assert.match(payStatusReply(parseAssistantCommand("Was Alex paid last week?"), [], runs, owner, now).text, /^No payment recorded/);
  assert.match(payStatusReply(parseAssistantCommand("Was Alex paid for last week?"), [], runs, owner, now).text, /\$200\.00 recorded paid on 2026-12-08/);
});

test("receipt suggestions prefer a labeled total and require an unambiguous date and amount", () => {
  assert.deepEqual(parseReceiptText("Hardware Supply\n12/04/2026\nSUBTOTAL $40.00\nTAX $2.40\nGRAND TOTAL\n$42.40\nCASH $50.00\nCHANGE $7.60"), {
    vendor: "Hardware Supply", amount: "42.40", date: "2026-12-04",
  });
  const ambiguous = parseReceiptText("Subtotal $2.00\nTotal 3.00\nTotal 4.00\n2026-12-04\n12/05/2026");
  assert.equal(ambiguous.amount, undefined);
  assert.equal(ambiguous.date, undefined);
  assert.ok(receiptImageProblem({ type: "image/svg+xml", size: 100 }));
  assert.ok(receiptImageProblem({ type: "image/png", size: 13 * 1024 * 1024 }));
});
