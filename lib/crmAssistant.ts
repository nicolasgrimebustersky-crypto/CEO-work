import { routes } from "@/lib/routes";
import type { CalendarRangeCommand } from "@/lib/assistantSchedule";

export const FREE_GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-4-hydrogen"] as const;
export const DEFAULT_GEMINI_MODEL = FREE_GEMINI_MODELS[0];

export const ASSISTANT_DESTINATIONS = [
  { id: "dashboard", label: "Dashboard", href: routes.dashboard, aliases: ["home", "overview"] },
  { id: "jobs", label: "Jobs", href: routes.schedule, aliases: ["calendar", "schedule", "appointments"] },
  { id: "map", label: "Map", href: routes.map, aliases: ["territory", "pins"] },
  { id: "routes", label: "Routes", href: routes.knockRoutes, aliases: ["driving order", "door knocking"] },
  { id: "clients", label: "Clients", href: routes.customers, aliases: ["customers", "contacts", "client list"] },
  { id: "leads", label: "Leads", href: routes.pipeline, aliases: ["pipeline", "prospects"] },
  { id: "tasks", label: "Follow-ups", href: routes.tasks, aliases: ["follow ups", "followups", "tasks", "reminders"] },
  { id: "messages", label: "Messages", href: routes.messages, aliases: ["text messages", "texts", "sms", "inbox", "replies"] },
  { id: "emails", label: "Email builder", href: routes.emails, aliases: ["email", "emails", "gmail", "commercial email"], owner: true },
  { id: "campaigns", label: "Campaigns", href: routes.campaigns, aliases: ["marketing", "bulk messages"] },
  { id: "money", label: "Money", href: routes.invoices, aliases: ["estimates", "quotes", "invoices", "billing", "payments"] },
  { id: "reports", label: "Reports", href: routes.reports, aliases: ["analytics", "revenue", "sales report", "taxes"] },
  { id: "year_end", label: "Year-end packet", href: routes.yearEndPacket, aliases: ["tax packet", "cpa packet"], owner: true },
  { id: "expenses", label: "Expenses", href: routes.expenses, aliases: ["receipts", "costs"] },
  { id: "mileage", label: "Mileage", href: routes.mileage, aliases: ["trips", "odometer"] },
  { id: "pay", label: "Crew pay", href: routes.crewPay, aliases: ["payroll", "timesheets"] },
  { id: "chat", label: "Team chat", href: routes.chat, aliases: ["crew chat", "team conversation"] },
  { id: "automations", label: "Automations", href: routes.automations, aliases: ["rules", "workflows"] },
  { id: "services", label: "Services", href: routes.services, aliases: ["price book", "pricing", "service catalog"] },
  { id: "equipment", label: "Equipment", href: routes.equipment, aliases: ["maintenance", "equipment maintenance", "tools", "truck service"] },
  { id: "search", label: "Search", href: routes.search, aliases: ["global search"] },
  { id: "account", label: "Account", href: routes.account, aliases: ["settings", "profile", "preferences"] },
  { id: "privacy", label: "Privacy", href: routes.privacy, aliases: ["privacy policy"] },
] as const;

export type AssistantDestination = (typeof ASSISTANT_DESTINATIONS)[number];

export type AssistantCommand =
  | CalendarRangeCommand
  | { kind: "open"; destination: AssistantDestination }
  | { kind: "search"; query: string }
  | { kind: "jobs"; day: "today" | "tomorrow" }
  | { kind: "followups"; filter: "open" | "due" | "overdue" }
  | { kind: "balance" }
  | { kind: "receipt" | "needs_reply" }
  | { kind: "open_estimates"; viewed: "any" | "opened" | "unopened" }
  | { kind: "unpaid_invoices"; overdue: boolean }
  | { kind: "document_status"; number: string; documentKind: "invoice" | "estimate" }
  | { kind: "pay_status"; person: string; week: "last" | "this"; dateBasis: "payment" | "work"; hours?: number }
  | { kind: "work_hours"; scope: "team" | "self" | "person"; person?: string; period: "week" | "pay_period"; previous: boolean }
  | { kind: "expense_summary"; own: boolean; period: "week" | "month"; previous: boolean }
  | { kind: "new_task"; title: string; day: "today" | "tomorrow" }
  | { kind: "finish_task"; query: string }
  | { kind: "new_client" }
  | { kind: "new_expense" }
  | { kind: "new_route" | "new_chat" | "draw_territory" }
  | { kind: "payment"; query: string }
  | { kind: "note" | "text"; query: string; body: string }
  | { kind: "schedule" | "edit_client" | "lead_stage" | "email" | "estimate" | "invoice"; query: string }
  | { kind: "help" };

function words(value: string): string {
  return value.toLowerCase().replace(/['’]/g, "").replace(/[^a-z\s]/g, " ").trim().replace(/\s+/g, " ");
}

export function findDestination(id: string): AssistantDestination | undefined {
  return ASSISTANT_DESTINATIONS.find((destination) => destination.id === id);
}

export function canOpenDestination(destination: AssistantDestination, isOwner: boolean): boolean {
  return !("owner" in destination && destination.owner) || isOwner;
}

/** Only navigation vocabulary is allowed through to the unpaid model. */
const publicWords = new Set([
  ...ASSISTANT_DESTINATIONS.flatMap(({ label, aliases }) => [label, ...aliases].flatMap((term) => words(term).split(" "))),
  "where", "how", "can", "i", "see", "open", "find", "go", "show", "need", "view",
  "manage", "my", "latest", "the", "to", "check", "review", "track", "record",
  "look", "log", "book", "create", "add", "edit", "send", "draft", "today", "tomorrow",
  "overdue", "due", "follow", "ups", "reply", "received", "outstanding", "owed",
]);

export const MAX_ASSISTANT_WORDS = 24;

export function assistantPublicWords(request: string): string[] {
  return words(request).split(" ").filter((word) => publicWords.has(word)).slice(0, MAX_ASSISTANT_WORDS);
}

export function validAssistantWords(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_ASSISTANT_WORDS &&
    value.every((word) => typeof word === "string" && publicWords.has(word));
}

/** Direct commands keep record names, dates and draft contents in the CRM. */
export function parseAssistantCommand(request: string): AssistantCommand | null {
  const input = request.trim().replace(/^(?:please\s+|can you\s+|could you\s+)+/i, "");
  const normalized = words(input);
  const statement = normalized.replace(/\bupaid\b/g, "unpaid").replace(/\brecipts?\b/g, "receipt");
  if (/^(?:help|what can you do|show commands)$/.test(normalized)) return { kind: "help" };
  if (/^(?:(?:show|list|check)(?: me)? |(?:which|what) |(?:do we|do i) have |are there )?(?:(?:my|our|any|the) )?(?:(?:open|pending|outstanding|unopened) (?:estimates|quotes)|(?:estimates|quotes) (?:(?:are|that are|havent been) )?(?:still )?(?:open|pending|unopened|on opened|opened|awaiting (?:a )?(?:response|approval)))$/.test(statement)) {
    const viewed = /\b(?:unopened|on opened|havent been opened)\b/.test(statement)
      ? "unopened" : /\bopened\b/.test(statement) ? "opened" : "any";
    return { kind: "open_estimates", viewed };
  }
  if (/^(?:(?:show|list|check)(?: me)? |(?:which|what) |(?:do we|do i) have |are there )?(?:(?:my|our|any|the) )?(?:(?:unpaid|open|overdue) invoices|invoices (?:(?:are|that are) )?(?:still )?unpaid)$/.test(statement)) {
    return { kind: "unpaid_invoices", overdue: statement.includes("overdue") };
  }
  if (/^(?:(?:log|scan|attach|upload|save|record|add) (?:this |a |an |the |my )?(?:receipt|expense (?:photo|image))(?: (?:in|to|under|as|for) (?:the |an? )?expenses?)?|(?:this |my |the )?receipt)$/.test(statement)) return { kind: "receipt" };
  if (/^(?:who (?:needs a reply|do i need to reply to)|(?:which |what |show(?: me)? |list )?(?:messages|texts|conversations) (?:still )?(?:need(?:s)? (?:a )?repl(?:y|ies)|are waiting for (?:a )?reply)|(?:show(?: me)? )?(?:my )?unanswered (?:messages|texts))$/.test(statement)) return { kind: "needs_reply" };

  const pay = /^(?:did (?:i|we) pay (.+?)|was (.+?) paid|has (.+?) been paid|check (?:the )?(?:pay|payment) for (.+?))\s+(?:(for)\s+)?(last|this) week(?:\s+for\s+(?:(?:his|her|their|the)\s+)?(\d+(?:\.\d{1,2})?)\s*(?:hours?|hrs?))?[?!.]*$/i.exec(input);
  if (pay) {
    const [, direct, passive, completed, check, forWork, week, hours] = pay;
    return { kind: "pay_status", person: (direct ?? passive ?? completed ?? check).trim(), week: week.toLowerCase() === "last" ? "last" : "this", dateBasis: forWork ? "work" : "payment", ...(hours ? { hours: Number(hours) } : {}) };
  }
  const document = /^(?:(?:what(?:['’]s| is) the )?status (?:of|for) |check |(?:is|was) |(?:has) )(?:the )?(invoice|estimate|quote)\s+#?([\w-]{1,30})(?: been)?(?: (?:paid|accepted|opened|sent|approved))?[?!.]*$/i.exec(input);
  if (document) {
    return { kind: "document_status", number: document[2], documentKind: document[1].toLowerCase() === "invoice" ? "invoice" : "estimate" };
  }
  if (/^(?:(?:what(?:s| is) (?:on )?(?:my )?(?:schedule|calendar)|(?:(?:show|list) (?:me )?|(?:what|which) )?(?:my |our )?(?:(?:today|tomorrow)s? )?(?:jobs|appointments|visits)(?: (?:do (?:i|we) have|are scheduled))?)(?: (?:for )?(?:today|tomorrow))?|what (?:do i|do we) have (?:scheduled )?(?:today|tomorrow))$/.test(normalized) && /\b(?:todays?|tomorrows?|schedule|calendar)\b/.test(normalized)) {
    return { kind: "jobs", day: normalized.includes("tomorrow") ? "tomorrow" : "today" };
  }
  if (/^(?:(?:show|list)(?: me)? |what are |what |which )?(?:my )?(?:(?:open|due|overdue) (?:follow ups|followups|tasks|reminders)|(?:follow ups|followups|tasks|reminders) (?:are )?(?:due(?: today)?|overdue|still open))$/.test(normalized)) {
    return { kind: "followups", filter: normalized.includes("overdue") ? "overdue" : normalized.includes("due") ? "due" : "open" };
  }
  if (/^(?:how much (?:am i|are we) owed|(?:show )?(?:my )?(?:outstanding invoices|outstanding balance|money owed))$/.test(normalized)) {
    return { kind: "balance" };
  }
  if (/^(?:add|create|new) (?:a )?(?:client|customer|lead)$/.test(normalized)) return { kind: "new_client" };
  if (/^(?:add|create|new|log|record) (?:a |an )?expense$/.test(normalized)) return { kind: "new_expense" };
  if (/^(?:add|create|new|plan) (?:a )?(?:new )?(?:knock |driving )?route$/.test(normalized)) return { kind: "new_route" };
  if (/^(?:start|new|write|compose) (?:a )?(?:team |crew )?(?:chat|team message)$/.test(normalized)) return { kind: "new_chat" };
  if (/^(?:draw|add|create) (?:a )?(?:new )?territory$/.test(normalized)) return { kind: "draw_territory" };

  const reminder = /^(?:remind me\s+(?:(today|tomorrow)\s+)?to\s+|(?:create|add) (?:a )?(?:task|follow[- ]?up)[:\s]+)(.+)$/i.exec(input);
  if (reminder) return { kind: "new_task", title: reminder[2].trim(), day: reminder[1]?.toLowerCase() === "today" ? "today" : "tomorrow" };

  const done = /^(?:finish|complete|mark done) (?:the )?(?:task|follow[- ]?up)\s+(.+)$/i.exec(input);
  if (done) return { kind: "finish_task", query: done[1].trim() };

  const payment = /^(?:record|log|add) (?:a )?payment (?:for|on)\s+(.+)$/i.exec(input);
  if (payment) return { kind: "payment", query: payment[1].trim() };

  const note = /^add (?:a )?note (?:for|to)\s+(.+?)(?::|\s+saying\s+)\s*(.+)$/i.exec(input);
  if (note) return { kind: "note", query: note[1].trim(), body: note[2].trim() };

  const message = /^(?:draft (?:a )?|send (?:a )?)?(?:text|sms)(?: (?:for|to))?\s+(.+?)(?::|\s+saying\s+)\s*(.+)$/i.exec(input);
  if (message) return { kind: "text", query: message[1].trim(), body: message[2].trim() };
  const textDraft = /^(?:(?:send|draft|write) (?:a )?)?(?:text message|text|sms)(?: to)?\s+(.+?)\s*[.?!]*$/i.exec(input);
  if (textDraft) return { kind: "text", query: textDraft[1].trim(), body: "" };

  const clientActions = [
    { kind: "schedule", pattern: /^(?:schedule|book|add) (?:a )?(?:new )?job(?:\s+for\s+(.+))?[.!]?$/i },
    { kind: "edit_client", pattern: /^edit (?:client |customer )?(.+)$/i },
    { kind: "lead_stage", pattern: /^(?:move|update) lead\s+(.+)$/i },
    { kind: "email", pattern: /^(?:draft|write|new) (?:an? )?email(?:\s+(?:for|to)\s+(.+))?[.!]?$/i },
    { kind: "estimate", pattern: /^(?:draft|create|new|write|make|prepare) (?:an? )?(?:new )?(?:estimate|quote)(?:\s+(?:for|to)\s+(.+?))?[.!]?$/i },
    { kind: "invoice", pattern: /^(?:draft|create|new|write|make|prepare) (?:an? )?(?:new )?invoice(?:\s+(?:for|to)\s+(.+?))?[.!]?$/i },
  ] as const;
  for (const { kind, pattern } of clientActions) {
    const match = pattern.exec(input);
    if (match) return { kind, query: match[1]?.trim() ?? "" };
  }

  const name = normalized.replace(/^(?:(?:open|show|view|go to|take me to) (?:me )?(?:the |my )?)/, "");
  const destination = ASSISTANT_DESTINATIONS.find((entry) =>
    [entry.label, ...entry.aliases].some((alias) => words(alias) === name),
  );
  if (destination) return { kind: "open", destination };

  const search = /^(?:find|search(?: for)?|look up|open (?:client|customer|invoice|estimate))\s+(.+)$/i.exec(input);
  return search ? { kind: "search", query: search[1].trim() } : null;
}
