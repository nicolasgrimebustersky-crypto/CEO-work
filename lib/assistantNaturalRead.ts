import type { AssistantCommand } from "@/lib/crmAssistant";
import type { CalendarRangeCommand } from "@/lib/assistantSchedule";
import { normalize } from "@/lib/search";

type NaturalRead = Extract<AssistantCommand, {
  kind: "balance" | "document_status" | "open_estimates" | "unpaid_invoices" | "jobs" | "followups" | "work_hours" | "expense_summary";
}> | { kind: "needs_reply" } | CalendarRangeCommand;

// A phrase can describe a question, a subject, and a filter in any order.
// Unknown words are retained: a name, date, or other unsupported qualifier
// must not silently turn a narrow question into an organization-wide answer.
const QUESTION_WORDS = new Set(`
  a all already am an any anyone are as at back be been being bring but by can check could currently did do does
  down even for from get give got had has have help how i if in is it its just list me might mine much many my need needs
  no nobody not now of on once only or our out please pull right see show so some still tell than that
  the their them there these they this those to up us was we were what whatever when where which
  who whose will with would yet you your actually hey today
`.trim().split(/\s+/));

const WRITE_OR_ACCESS = /\b(?:delete|erase|purge|destroy|remove|archive|cancel|void|change|alter|modify|update|edit|rename|disable|bypass|override|export|download|share|send|publish|charge|transfer|refund|withdraw|permission|password|credentials?|secret|tokens?)\b/i;
const OUTGOING_PAYMENT = /\b(?:(?:i|we|business|company) (?:owe|owes|should pay|need to pay|have to pay)|(?:i|we) (?:already )?(?:paid|pay)|pay (?:our|the|those|these|my) bills)\b/;
const AN_ACTION = /^(?:(?:hey|please) )*(?:(?:can|could|would|will) you )?(?:(?:make|mark|record|add|create|book|set|complete|finish|pay|reply|text|call|message|email|follow up|approve|accept|reopen)\b|schedule\b(?! (?:for )?(?:today|tomorrow|(?:(?:the )?next|this|current|last|previous) (?:week|month))\b))/;
const SPECIFIC_TIME = /\b(?:yesterday|last|next|sunday|monday|tuesday|wednesday|thursday|friday|saturday|january|february|march|april|may|june|july|august|september|october|november|december|weekends?|weeks?|months?|years?|morning|afternoon|evening|tonight|midnight|noon|after|before|between)\b|\d/;

const ESTIMATE = /\b(?:estimates?|quotes?|proposals?)\b/;
const ESTIMATE_WORDS = `
  accept accepted answer answered awaiting approval approve approved client clients customer customers decision
  decide estimate estimates hear heard ignoring left never open opened outstanding pending
  proposal proposals quote quotes read response respond responded say seen sitting still unanswered
  unopened unviewed waiting win viewed view yes
`;
const UNOPENED = /\b(?:unopened|unviewed|(?:not|never)(?: yet| even)? (?:been )?(?:opened|viewed|seen|read)|yet to (?:open|view|see|read))\b/;
const OPENED = /\b(?:opened|viewed|seen|read)\b|\bdid (?:anyone|they|(?:the )?(?:clients?|customers?)) (?:open|view|see)\b/;
const PENDING_APPROVAL = /\b(?:(?:not|never)(?: yet)? (?:been )?(?:approved|accepted)|(?:yet|need|needs) to (?:approve|accept))\b/;
const AWAITING_ESTIMATE = /\b(?:open|outstanding|pending|awaiting|waiting|unanswered|need(?:s)? (?:an? )?(?:answer|approval|response)|(?:not|never) (?:answered|heard)|yet to answer)\b/;
const NUMBERED_DOCUMENT = /\b(invoice|estimate|quote)\s+(?:number\s+)?#?([a-z]*-?\d+[a-z0-9-]{0,23})(?![a-z0-9-])/gi;
const DOCUMENT_WORDS = `
  accepted amount approval approve approved balance billed client closed declined due estimate
  invoice left number open opened owed paid pay payment quote rejected remaining settled status
  unpaid viewed void
`;

const INVOICE = /\b(?:invoices?|receivables?|receivable balance|amount owed|outstanding balance|unpaid balance)\b/;
const INVOICE_WORDS = `
  account accounts amount amounts balance balances behind bill bills business client clients collection
  collectible company customer customers due invoice invoices late left money open outstanding overdue owe
  overall owed owes paid past pay payment payments pending receivable receivables remains remaining settled
  settle still total unpaid waiting worth
`;
const OVERDUE = /\b(?:overdue|past due|late|behind on (?:an? |the )?payments?)\b/;
const MONEY_OWED_TO_US = /\b(?:owes? (?:us|me|our (?:company|business))|owed to (?:us|me)|(?:am i|are we) (?:still )?owed|how much (?:is )?(?:currently |still )?outstanding)\b/;
const UNPAID = /\b(?:unpaid|open|outstanding|overdue|due|late|still owed|(?:not|never)(?: yet)? (?:been )?(?:paid|settled)|yet to be (?:paid|settled)|waiting (?:for|on) (?:a )?payment|receivables?)\b/;
const NEGATED_FILTER = /\b(?:not|never) (?:yet )?(?:open|outstanding|overdue|past due|due|late|pending|unopened|unviewed|unpaid|need|waiting)\b/;

const JOB = /\b(?:jobs?|appointments?|bookings?|stops?|visits?|callouts?|schedule|calendar|agenda|docket|slate|booked|busy|work)\b/;
const JOB_WORDS = `
  agenda appointment appointments book booked booking bookings busy calendar callout callouts coming
  crew docket doing job jobs lined looking open scheduled schedule service services site slate stacked
  start starting stop stops tomorrow visit visits work working
`;
const CALENDAR_PERIOD = /\b(?:(the next month)|(this|current|next|last|previous) (week|month))\b/g;
const CALENDAR_RANGE_WORDS = JOB_WORDS + " day days number over plan planned total";
const HOURS_WORDS = `
  actual clock clocked crew far hour hours hrs last log logged pay period previous spent team
  time timesheet timesheets total track tracked week work worked working
`;
const EXPENSE_WORDS = `business costs expense expenses incurred last log logged month previous recent receipts spend spending spent total week`;

const FOLLOWUP = /\b(?:follow ups?|followups?|tasks?|reminders?|to dos?|todos?|checklists?)\b/;
const FOLLOWUP_WORDS = `
  behind checklist checklists complete completed did done dos due finish follow followup followups finished
  handled late left missed open outstanding overdue past pending reminder reminders schedule task tasks
  todo todos undone unfinished ups
`;
const COMPLETED_TASK = /\b(?:completed|finished|handled|done)\b/;
const PENDING_TASK = /\b(?:(?:not|never)(?: yet)? (?:been )?(?:completed|finished|handled|done)|to be done)\b/;

const INBOX = /\b(?:inbox|messages?|conversations?|repl(?:y|ies|ied)|respond(?:ed|ing)?|text(?:s|ed)?|sms)\b/;
const INBOX_WORDS = `
  acknowledge acknowledged answer answered awaiting client clients conversation conversations
  customer customers hanging hear heard inbox incoming leave left messages message missed need needed
  needs owe owes replied replies reply respond responded responding response responses sms text texted texts unanswered
  unread unreplied waiting
`;
const NEEDS_REPLY = /\b(?:unanswered|unread|unreplied|awaiting (?:an? )?(?:answer|reply|response)|(?:need(?:s)?|waiting|owe)(?: (?:to|for|on))?(?: (?:an?|the|my|our|us to|me to))? (?:reply|answer|response|respond)|(?:leave|left) hanging|to get back to|(?:not|never) (?:(?:we|i) )?(?:replied|responded|answered|texted back)|(?:need(?:s)?|missed) (?:acknowledgment|acknowledgement))\b/;

function questionText(request: string): string {
  return normalize(request
    .replace(/^(?:hey|hi|hello|good (?:morning|afternoon|evening))[,!\s]+/i, "")
    .replace(/\b(what|where|when|how|who|that|there)['’]s\b/gi, "$1 is")
    .replace(/\b(today|tomorrow)['’]s\b/gi, "$1")
    .replace(/\b(we|you|they)['’]re\b/gi, "$1 are")
    .replace(/\b(we|you|they|i)['’]ve\b/gi, "$1 have")
    .replace(/\bcan't\b/gi, "cannot")
    .replace(/\bwon['’]t\b/gi, "will not")
    .replace(/n['’]t\b/gi, " not"))
    .replace(/\bas of today\b/g, "currently");
}

function onlyKnownWords(question: string, vocabulary: string): boolean {
  const domain = new Set(vocabulary.trim().split(/\s+/));
  return question.split(" ").every((word) => QUESTION_WORDS.has(word) || domain.has(word));
}

/** Recognizes paraphrases of existing read operations. The caller enforces record permissions. */
export function parseNaturalAssistantRead(request: string): NaturalRead | null {
  const question = questionText(request);
  if (!question || WRITE_OR_ACCESS.test(question) || AN_ACTION.test(question) || NEGATED_FILTER.test(question)) return null;

  const numbered = [...request.matchAll(NUMBERED_DOCUMENT)];
  if (numbered.length === 1) {
    const [{ 0: reference, 1: kind, 2: number, index }] = numbered;
    const surrounding = questionText(request.slice(0, index) + kind + request.slice(index + reference.length));
    if (number.length <= 30 && onlyKnownWords(surrounding, DOCUMENT_WORDS) && !OUTGOING_PAYMENT.test(surrounding)) {
      return { kind: "document_status", documentKind: kind.toLowerCase() === "invoice" ? "invoice" : "estimate", number };
    }
  }

  const today = /\btoday\b/.test(question);
  const tomorrow = /\btomorrow\b/.test(question);
  const hourPeriods = [...question.matchAll(/\b(this|last|previous) (week|pay period)\b/g)];
  const namedHours = /^(?:how many (?:hours|hrs) did|what were the hours for) (.+?)(?: (?:work|log|clock))?(?: (?:this|last|previous) (?:week|pay period))?$/.exec(question);
  if (hourPeriods.length <= 1 && /\b(?:hours|hrs)\b/.test(question) && !OUTGOING_PAYMENT.test(question) &&
      !today && !tomorrow && !/\b(?:no|not|never|unpaid|yesterday|next|month|year|excluding|except)\b|\d/.test(question) &&
      (onlyKnownWords(question, HOURS_WORDS) || (namedHours && /^[a-z]+(?: [a-z]+){0,2}$/.test(namedHours[1])))) {
    const [, relative, period] = hourPeriods[0] ?? [];
    const common = onlyKnownWords(question, HOURS_WORDS);
    const scope = !common ? "person" : !/\b(?:team|crew|we|our|us)\b/.test(question) && /\b(?:i|my|mine)\b/.test(question) ? "self" : "team";
    return { kind: "work_hours", scope, ...(scope === "person" ? { person: namedHours?.[1] } : {}), period: period === "pay period" ? "pay_period" : "week", previous: relative === "last" || relative === "previous" };
  }
  const expensePeriods = [...question.matchAll(/\b(this|last|previous) (week|month)\b/g)];
  if (expensePeriods.length <= 1 && /\b(?:expenses?|spending|spend|spent)\b/.test(question) && onlyKnownWords(question, EXPENSE_WORDS) &&
      !today && !tomorrow && !/\b(?:no|not|unpaid|without|excluding)\b/.test(question) &&
      /^(?:check|review|show|list|what|how|do (?:i|we)|could (?:you|i)|(?:my|our) )\b/.test(question)) {
    return { kind: "expense_summary", own: /\b(?:my|i|mine)\b/.test(question) && !/\b(?:we|our|business)\b/.test(question),
      period: expensePeriods[0]?.[2] === "week" ? "week" : "month", previous: /^(?:last|previous)$/.test(expensePeriods[0]?.[1] ?? "") };
  }

  if (ESTIMATE.test(question) && onlyKnownWords(question, ESTIMATE_WORDS) && !today && !SPECIFIC_TIME.test(question)) {
    const pendingApproval = PENDING_APPROVAL.test(question);
    if (/\b(?:accepted|approved|accept|approve)\b/.test(question) && !pendingApproval) return null;
    if (/\b(?:opened|viewed|seen|read) or (?:unopened|unviewed)\b|\b(?:unopened|unviewed) or (?:opened|viewed|seen|read)\b/.test(question)) {
      return { kind: "open_estimates", viewed: "any" };
    }
    if (UNOPENED.test(question)) return { kind: "open_estimates", viewed: "unopened" };
    if (OPENED.test(question)) return { kind: "open_estimates", viewed: "opened" };
    if (pendingApproval || AWAITING_ESTIMATE.test(question)) return { kind: "open_estimates", viewed: "any" };
  }

  if (!OUTGOING_PAYMENT.test(question) && onlyKnownWords(question, INVOICE_WORDS) &&
      !SPECIFIC_TIME.test(question) && !today) {
    const customerBills = /\bbills?\b/.test(question) && /\b(?:clients?|customers?)\b/.test(question);
    if ((INVOICE.test(question) || customerBills) && (UNPAID.test(question) || MONEY_OWED_TO_US.test(question))) {
      return { kind: "unpaid_invoices", overdue: OVERDUE.test(question) };
    }
    if (MONEY_OWED_TO_US.test(question)) {
      return /\bwho\b/.test(question) ? { kind: "unpaid_invoices", overdue: false } : { kind: "balance" };
    }
  }

  const calendarPeriods = [...question.matchAll(CALENDAR_PERIOD)];
  if (!today && !tomorrow && calendarPeriods.length === 1 && JOB.test(question)) {
    const [[periodText, rollingMonth, relative, unit]] = calendarPeriods;
    const surrounding = question.replace(periodText, " ").trim().replace(/\s+/g, " ");
    if (!SPECIFIC_TIME.test(surrounding) && onlyKnownWords(surrounding, CALENDAR_RANGE_WORDS)) {
      const offset = relative === "next" ? "next" : relative === "last" || relative === "previous" ? "last" : "this";
      const period: CalendarRangeCommand["period"] = rollingMonth ? "rolling_month" : `${offset}_${unit === "week" ? "week" : "month"}`;
      return { kind: "calendar_range", period, measure: /\bdays?\b/.test(surrounding) ? "busy_days" : "jobs" };
    }
  }

  if (today !== tomorrow && JOB.test(question) && !SPECIFIC_TIME.test(question) && onlyKnownWords(question, JOB_WORDS)) {
    return { kind: "jobs", day: tomorrow ? "tomorrow" : "today" };
  }

  if (FOLLOWUP.test(question) && !SPECIFIC_TIME.test(question) && onlyKnownWords(question, FOLLOWUP_WORDS)) {
    if (COMPLETED_TASK.test(question) && !PENDING_TASK.test(question)) return null;
    if (OVERDUE.test(question) || /\bmissed\b|\bbehind\b/.test(question)) return { kind: "followups", filter: "overdue" };
    if (/\b(?:due|today)\b/.test(question)) return { kind: "followups", filter: "due" };
    return { kind: "followups", filter: "open" };
  }

  if (INBOX.test(question) && NEEDS_REPLY.test(question) && !today && !SPECIFIC_TIME.test(question) && onlyKnownWords(question, INBOX_WORDS)) {
    return { kind: "needs_reply" };
  }
  return null;
}

const FIND_PREFIX = /^(?:(?:(?:hey|hi|hello)[, ]+|please\s+))*(?:(?:(?:can|could|would|will) (?:you|i|we) )?(?:pull up|bring up|look up|find|show|locate|display|search for|retrieve)(?: me)?\s+|(?:where (?:can|do) i (?:find|see)|who(?:['’]s| is)|do (?:we|i) (?:have on file|have))\s+)/i;
const RECORD_PREFIX = /^(?:any |an? |the )?(?:(?:client|customer|contact) )?(?:records?|profile|entry|file|information|info|details|anything|something)\s+(?:for|on|about|associated with)\s+/i;

/** Removes a read request's framing and keeps its original search arguments. */
export function naturalAssistantSearchQuery(request: string): string | null {
  const question = questionText(request);
  if (!question || WRITE_OR_ACCESS.test(question) || AN_ACTION.test(question)) return null;
  const prefix = FIND_PREFIX.exec(request.trim());
  if (!prefix) return null;
  const query = request.trim().slice(prefix[0].length)
    .replace(RECORD_PREFIX, "")
    .replace(/\s+(?:on file|in (?:(?:the|this|our) )?crm|please)[.?!]*$/i, "")
    .replace(/[?.!]+$/, "")
    .trim();
  return query || null;
}
