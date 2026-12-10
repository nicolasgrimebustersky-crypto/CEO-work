import { addDays, format, startOfDay, startOfWeek } from "date-fns";

import { buildPacket } from "@/lib/cpaPacket";
import type { StoredPayRun } from "@/lib/db/crewPay";
import type { Expense } from "@/lib/db/expenses";
import type { Trip } from "@/lib/db/mileage";
import type { BusinessDocument } from "@/lib/documents";
import { formatMoneyExact } from "@/lib/format";
import { rateFor } from "@/lib/mileage";
import { grossFor } from "@/lib/money/summary";
import { routes } from "@/lib/routes";
import { periodContaining, taxByPeriod } from "@/lib/salesTax";
import { normalize } from "@/lib/search";
import { incomingFeed } from "@/lib/threads";
import type { Customer, Job } from "@/lib/types";

type IncomingPeriod = "today" | "yesterday" | "this_week" | "last_week";
export type IncomingTextsRead = { kind: "incoming_texts"; period: IncomingPeriod };
export type TaxSnapshotRead = { kind: "tax_snapshot"; year: number | "this_year" | "last_year" };
export type AssistantBusinessRead = IncomingTextsRead | TaxSnapshotRead;

const INCOMING_WORDS = new Set([
  "a", "all", "already", "any", "been", "back", "can", "came", "check", "come", "could", "did", "do", "from", "get", "got",
  "has", "have", "i", "in", "incoming", "is", "just", "last", "latest", "list", "look", "many", "me", "message",
  "messages", "much", "new", "our", "please", "read", "receive", "received", "reply", "replies", "s", "see",
  "sent", "show", "sms", "text", "texted", "texts", "that", "the", "there", "this", "to", "today", "us", "we",
  "through", "week", "what", "whats", "which", "who", "yesterday", "you", "are", "were", "anybody", "anyone", "how",
  "arrive", "arrived", "of", "up", "pull", "tell", "clients", "client", "customer", "customers",
]);

const PERIOD_LABELS: Record<IncomingPeriod, string> = {
  today: "today",
  yesterday: "yesterday",
  this_week: "this week",
  last_week: "last week",
};

export function parseAssistantBusinessRead(request: string): AssistantBusinessRead | null {
  const question = normalize(request.replace(/\bwhat['’]s\b/gi, "what is"));
  const ask = question.replace(/^(?:(?:please|can you|could you|would you) )+/, "");
  if (/^(?:add|delete|edit|change|modify|hide|export|download|file|submit|send|forward|share|pay|transfer|mark)\b/.test(ask) ||
      /^text (?!messages?\b)/.test(ask)) return null;

  const taxTopic = /\b(?:tax (?:returns?|refund|snapshot|summary|season|estimate|numbers)|schedule c|taxable profit|tax filing)\b/.test(question) ||
    (/\b(?:taxes|income tax)\b/.test(question) && /\b(?:looking|look|stand|summary|numbers|this year|last year|year to date)\b/.test(question));
  if (taxTopic) {
    if (/\b(?:sales tax|payroll tax|amend|submit|file for|file my|send|export|compare|next year)\b/.test(question)) return null;
    if (/\b(?:personal|spouse|joint) (?:tax|return)|\b(?:speed|processing|rejected|irs status|accepted|approved|filed yet|where is|deadline|when|how (?:do|can|should) (?:i|we) file)\b/.test(question)) return null;
    if (/\b(?:texts?|messages?|sms|emails?)\b/.test(question)) return null;
    const years = [...new Set(question.match(/\b(?:19|20)\d{2}\b/g))];
    if (years.length > 1) return null;
    return {
      kind: "tax_snapshot",
      year: years.length ? Number(years[0]) : /\b(?:last|previous|prior) (?:tax )?year\b/.test(question) ? "last_year" : "this_year",
    };
  }

  if (!/\b(?:texts?|texted|messages?|sms|repl(?:y|ies))\b/.test(question) ||
      !question.split(" ").every((word) => INCOMING_WORDS.has(word))) return null;
  const periods = (Object.entries(PERIOD_LABELS) as [IncomingPeriod, string][]).filter(([, label]) =>
    (" " + question + " ").includes(" " + label + " "));
  const incoming = /\b(?:incoming|(?:come|came) (?:in|through)|receive|received|arrive|arrived|texted (?:us|me)|(?:text|sent) (?:back|to (?:us|me))|text (?:us|me)(?: back)?|new (?:texts|messages|replies))\b/.test(question);
  const outgoing = /\b(?:(?:we|i) (?:(?:just|already) )?(?:sent|send|texted)|sent out|going out)\b/.test(question);
  const bareInbox = /^(?:any|what|which|show|list|how many|new|latest|read|pull)\b/.test(ask);
  if (outgoing || periods.length > 1 || (!incoming && !(periods.length && bareInbox))) return null;
  return { kind: "incoming_texts", period: periods[0]?.[0] ?? "today" };
}

type IncomingCustomer = Parameters<typeof incomingFeed>[0][number] & Pick<Customer, "firstName" | "lastName">;
type Unmatched = Parameters<typeof incomingFeed>[1];

export function incomingTextsReply(
  { period }: IncomingTextsRead,
  customers: readonly IncomingCustomer[],
  unmatched: Unmatched | undefined,
  now = new Date(),
) {
  const midnight = startOfDay(now);
  const monday = startOfWeek(now, { weekStartsOn: 1 });
  const weekly = period === "this_week" || period === "last_week";
  const start = weekly ? addDays(monday, period === "last_week" ? -7 : 0) : addDays(midnight, period === "yesterday" ? -1 : 0);
  const startMs = start.getTime();
  const end = Math.min(addDays(start, weekly ? 7 : 1).getTime(), now.getTime() + 1);
  const inRange = (ms: number) => ms >= startMs && ms < end;
  const messages = incomingFeed(
    customers.map((customer) => ({
      id: customer.id,
      notes: customer.notes.filter((note) => note.kind === "sms_in" && inRange(note.createdAt.toMillis())),
    })),
    unmatched?.filter((item) => inRange(item.receivedAt.toMillis())) ?? [],
    Number.MAX_SAFE_INTEGER,
  );
  const names = new Map(customers.map(({ id, firstName, lastName }) => [id, [firstName, lastName].filter(Boolean).join(" ").trim()]));
  const visible = messages.slice(0, 6).map(({ customerId, from, text, at }) => {
    const body = text.replace(/\s+/g, " ").trim();
    const preview = body.length > 110 ? body.slice(0, 109).trimEnd() + "…" : body;
    const phoneSuffix = from.replace(/\D/g, "").slice(-4);
    const label = customerId ? names.get(customerId) || "Client"
      : phoneSuffix.length === 4 ? "Unknown number ending in " + phoneSuffix : "Unknown number";
    return {
      label,
      detail: [format(at.toMillis(), weekly ? "EEE, h:mm a" : "h:mm a"), preview].filter(Boolean).join(" · "),
      href: customerId ? routes.messageThread(customerId) : routes.messages,
    };
  });
  const noun = messages.length === 1 ? "incoming text" : "incoming texts";
  const count = messages.length ? String(messages.length) : "No";
  const scope = unmatched === undefined ? " linked to client records" : "";
  const lines = [count + " " + noun + scope + " " + PERIOD_LABELS[period] + "."];
  if (messages.length > visible.length) lines.push("Showing the " + visible.length + " most recent.");
  if (unmatched === undefined) lines.push("Texts from unknown numbers couldn’t be checked.");
  return { text: lines.join("\n"), choices: [...visible, { label: "Open Messages", href: routes.messages }] };
}

export function taxSnapshotYear({ year }: TaxSnapshotRead, now = new Date()): number {
  return typeof year === "number" ? year : now.getFullYear() - (year === "last_year" ? 1 : 0);
}

type TaxSnapshotSources = {
  jobs: readonly Pick<Job, "id" | "paidAt" | "price">[];
  documents: readonly BusinessDocument[];
  expenses: readonly Expense[];
  mileage?: { method: "standard" | "actual"; trips: readonly Trip[] };
  payRuns?: readonly StoredPayRun[];
};

export function taxSnapshotReply(command: TaxSnapshotRead, sources: TaxSnapshotSources, now = new Date()) {
  const year = taxSnapshotYear(command, now);
  const choices = [{ label: "Open Year-end packet", href: routes.yearEndPacket }];
  if (year > now.getFullYear()) return { text: "The " + year + " tax year hasn’t started yet.", choices };
  const grossReceipts = grossFor(year, sources.jobs, sources.documents).total;
  const [salesTax] = taxByPeriod(sources.documents, [periodContaining(new Date(year, 6, 1), "annual")]);
  const expenses = sources.expenses.map((expense) => ({
    id: expense.id,
    date: expense.date,
    amount: expense.amount,
    category: expense.category,
    vendor: expense.vendor,
    forWhat: expense.forWhat,
    paymentMethod: expense.paymentMethod,
    proof: expense.proof,
    notes: expense.notes,
    createdByName: expense.createdByName,
    receiptUrl: expense.receipt?.url ?? null,
  }));
  const packet = buildPacket({
    year,
    grossReceipts,
    expenses,
    trips: sources.mileage?.trips.map((trip) => ({ ...trip, value: trip.miles * rateFor(trip.date) / 100 })) ?? [],
    mileageMethod: sources.mileage?.method ?? "actual",
    salesTax: { charged: salesTax.charged, collected: salesTax.collected },
    payRuns: sources.payRuns,
  });
  const spending = packet.expenses.filter(({ category }) => category !== "tax_payment" && category !== "sales_tax_remitted")
    .reduce((total, expense) => total + Math.round(expense.amount * 100), 0) / 100;
  const hasProfit = sources.mileage !== undefined && sources.payRuns !== undefined;
  const lines = [
    year + " tax-year bookkeeping",
    "Money received — " + formatMoneyExact(grossReceipts),
    "Business expenses logged before tax payments — " + formatMoneyExact(spending),
    ...(hasProfit ? [
      "Year-end packet expenses — " + formatMoneyExact(packet.totalExpenses),
      "Year-end packet net " + (packet.netProfit < 0 ? "loss" : "profit") + " — " + formatMoneyExact(Math.abs(packet.netProfit)),
    ] : ["The Year-end packet includes mileage and recorded crew pay when available."]),
    "Estimated tax payments logged — " + formatMoneyExact(packet.estimatedPaid),
  ];
  if (packet.salesTax.collected || packet.salesTax.remitted) {
    lines.push("Sales tax collected — " + formatMoneyExact(packet.salesTax.collected) + ". Paid to the state — " + formatMoneyExact(packet.salesTax.remitted) + ".");
  }
  lines.push("These figures come from your CRM records. Your refund or final tax bill depends on your full return.");
  return { text: lines.join("\n"), choices };
}
