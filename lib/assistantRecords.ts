import { addDays, format, startOfWeek } from "date-fns";
import type { AssistantCommand } from "@/lib/crmAssistant";
import { dateKey, editMinutes, hoursWithCorrections, type TimeEdit } from "@/lib/crewPay";
import type { StoredPayRun } from "@/lib/db/crewPay";
import { isOutstanding, STATUS_LABEL, type BusinessDocument } from "@/lib/documents";
import { formatMoneyExact } from "@/lib/format";
import { periodContaining, periodSummary, shiftPeriod, type PayJob, type PaySchedule, type Period } from "@/lib/payPeriods";
import { routes } from "@/lib/routes";
import { normalize } from "@/lib/search";
import { buildThreads } from "@/lib/threads";

type DocumentCommand = Extract<AssistantCommand, { kind: "open_estimates" | "unpaid_invoices" }>;
type PayCommand = Extract<AssistantCommand, { kind: "pay_status" }>;
type HoursCommand = Extract<AssistantCommand, { kind: "work_hours" }>;
type CrewMember = { uid: string; displayName: string };

export function documentStatusReply(command: DocumentCommand, documents: BusinessDocument[], now = new Date()) {
  const cutOff = dateKey(now);
  const estimates = command.kind === "open_estimates";
  const qualifying = documents.filter((doc) => {
    if (command.kind === "unpaid_invoices") {
      return isOutstanding(doc) && (!command.overdue || (doc.dueAt && dateKey(doc.dueAt.toDate()) < cutOff));
    }
    if (doc.kind !== "estimate" || doc.status !== "sent") return false;
    const opened = Boolean(doc.firstViewedAt || doc.viewCount > 0);
    return command.viewed === "any" || opened === (command.viewed === "opened");
  }).sort((a, b) => {
    if (!estimates) return (a.dueAt?.toMillis() ?? Infinity) - (b.dueAt?.toMillis() ?? Infinity);
    return (a.sentAt ?? a.issuedAt).toMillis() - (b.sentAt ?? b.issuedAt).toMillis();
  });
  const label = command.kind === "open_estimates"
    ? command.viewed === "any" ? "open estimate" : command.viewed === "opened" ? "opened estimate awaiting a response" : "unopened estimate awaiting a response"
    : command.overdue ? "overdue invoice" : "unpaid invoice";
  const plural = label.replace(/estimate|invoice/, "$&s");
  const total = qualifying.reduce((sum, doc) => sum + Math.round(doc.balanceDue * 100), 0) / 100;
  const summary = qualifying.length ? `${qualifying.length} ${qualifying.length === 1 ? label : plural}` : `No ${plural}`;
  const choices = qualifying.slice(0, 10).map((doc) => ({
    label: `#${doc.number} · ${doc.customerName}`,
    detail: estimates
      ? `${formatMoneyExact(doc.total)} · ${doc.firstViewedAt || doc.viewCount > 0 ? "Opened" : "No opening recorded"}`
      : `${formatMoneyExact(doc.balanceDue)} due${doc.dueAt ? ` · ${format(doc.dueAt.toDate(), "MMM d, yyyy")}` : ""}`,
    href: routes.document(doc.id),
  }));
  return {
    text: `${summary}${!estimates && qualifying.length ? ` · ${formatMoneyExact(total)} due` : ""}.${qualifying.length > choices.length ? ` Showing the first ${choices.length}.` : ""}`,
    choices: [...choices, { label: "Open Money", detail: "Estimates and invoices", href: routes.invoices }],
  };
}

export function numberedDocumentReply(command: Extract<AssistantCommand, { kind: "document_status" }>, documents: BusinessDocument[]) {
  const matches = documents.filter((doc) => doc.kind === command.documentKind && doc.number.toLowerCase() === command.number.toLowerCase());
  const { documentKind, number } = command;
  const label = documentKind === "invoice" ? "Invoice" : "Estimate";
  if (!matches.length) return { text: `I couldn’t find ${documentKind} #${number}.` };
  const choices = matches.map((doc) => ({
    label: `${label} #${doc.number} · ${doc.customerName}`,
    detail: doc.kind === "invoice"
      ? `${STATUS_LABEL[doc.status]} · ${formatMoneyExact(doc.amountPaid)} paid · ${formatMoneyExact(doc.balanceDue)} balance`
      : `${STATUS_LABEL[doc.status]} · ${doc.firstViewedAt || doc.viewCount > 0 ? "Opened" : "No opening recorded"}`,
    href: routes.document(doc.id),
  }));
  return { text: matches.length === 1 ? `${choices[0].label} · ${choices[0].detail}.` : `I found ${matches.length} records with that number. Check the client before choosing one.`, choices };
}

export function payStatusReply(
  command: PayCommand,
  people: CrewMember[],
  runs: StoredPayRun[],
  viewer: CrewMember & { isOwner: boolean },
  now = new Date(),
  startsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 1,
) {
  const query = normalize(command.person);
  const own = /^(?:i|me|myself)$/.test(query) || normalize(viewer.displayName) === query;
  const choices = [{ label: "Open Crew pay", href: routes.crewPay }];
  if (!viewer.isOwner && !own) return { text: "You can check your own pay records here.", choices };
  const visibleRuns = runs.filter((run) => viewer.isOwner || run.uid === viewer.uid);
  const roster = viewer.isOwner ? [...people, viewer] : [viewer];
  const aliases = [...roster, ...visibleRuns.map(({ uid, name }) => ({ uid, displayName: name }))];
  const exact = aliases.filter((person) => normalize(person.displayName) === query);
  const matches = new Set((exact.length ? exact : aliases.filter((person) => normalize(person.displayName).startsWith(`${query} `))).map(({ uid }) => uid));
  if (!own && matches.size > 1) return { text: "More than one crew member matches. Use their full name.", choices };
  if (!own && !matches.size) return { text: `I couldn't match “${command.person}” to the crew roster or pay history.`, choices };
  const uid = own ? viewer.uid : [...matches][0];
  const name = aliases.find((person) => person.uid === uid)?.displayName ?? "Crew member";
  const start = addDays(startOfWeek(now, { weekStartsOn: startsOn }), command.week === "last" ? -7 : 0);
  const end = addDays(start, 7);
  const startKey = dateKey(start);
  const endKey = dateKey(end);
  const span = `${format(start, "MMM d")}–${format(addDays(end, -1), "MMM d, yyyy")}`;
  const found = visibleRuns.filter((run) => run.uid === uid && run.paidOn &&
    (command.dateBasis === "payment" ? run.paidOn >= startKey && run.paidOn < endKey : run.periodStart < endKey && run.periodEnd > startKey));
  if (!found.length) {
    return { text: `No payment recorded for ${name} ${command.dateBasis === "payment" ? "during" : "for work in"} ${span}.`, choices };
  }
  const exactHours = found.filter((run) => run.hours === command.hours &&
    (command.dateBasis === "payment" || (run.periodStart >= startKey && run.periodEnd <= endKey)));
  const relevant = command.hours != null && exactHours.length ? exactHours : found;
  const summary = relevant.slice(0, 5).map((run) => `${formatMoneyExact(run.gross)} recorded paid on ${run.paidOn} · ${run.hours} hours for ${run.periodStart} through ${dateKey(addDays(new Date(`${run.periodEnd}T12:00:00`), -1))}`);
  const intro = command.hours != null && !exactHours.length
    ? `I found payment records for ${name} for ${span}, but couldn’t confirm ${command.hours} hours for that request.`
    : `Payment ${relevant.length === 1 ? "record" : "records"} for ${name} · ${span}.`;
  return { text: [intro, ...summary, ...(relevant.length > summary.length ? ["Open Crew pay for the full list."] : [])].join("\n"), choices };
}

export function replyQueue(customers: Parameters<typeof buildThreads>[0]) {
  return buildThreads(customers).filter(({ needsReply }) => needsReply);
}

export function workHoursPeriod(command: HoursCommand, schedule: PaySchedule, now = new Date()): Period {
  const calendar: PaySchedule = command.period === "week"
    ? { frequency: "weekly", startsOn: schedule.frequency === "weekly" || schedule.frequency === "biweekly" ? schedule.startsOn : 0 }
    : schedule;
  return shiftPeriod(periodContaining(now, calendar), command.previous ? -1 : 0, calendar);
}

export function workHoursReply(subject: string, uids: string[], jobs: PayJob[], edits: TimeEdit[], period: Period) {
  const start = dateKey(period.start);
  const end = dateKey(period.end);
  const span = `${format(period.start, "MMM d")}–${format(addDays(period.end, -1), "MMM d, yyyy")}`;
  const hundredths = periodSummary(uids, jobs, [], period).reduce((sum, row) => {
    const minutes = editMinutes(edits, row.uid, start, end).approved;
    return sum + Math.round(hoursWithCorrections(row.hours, minutes) * 100);
  }, 0);
  const total = hundredths / 100;
  return {
    text: `${total} ${total === 1 ? "hour" : "hours"} logged for ${subject}, ${span}.\nIncludes completed jobs and approved time corrections.`,
    choices: [{ label: "Open Crew pay", href: routes.crewPay }],
  };
}
