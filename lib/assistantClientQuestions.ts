import { editDistance, normalize } from "@/lib/search";
import type { Customer } from "@/lib/types";

export type ClientFact = "address" | "sites" | "phone" | "email" | "job_history" | "next_job" | "balance" | "stage" | "last_contact";
export type ClientFactSelection = { customerId: string; facts: ClientFact[]; overdue?: boolean };

const fields: { facts: ClientFact[]; pattern: RegExp }[] = [
  { facts: ["address", "phone", "email"], pattern: /\bcontact (?:info(?:rmation)?|details)\b/g },
  { facts: ["email"], pattern: /\b(?:e mail|email)(?: address(?:es)?)?\b/g },
  { facts: ["sites"], pattern: /\b(?:job sites?|service (?:sites?|locations?)|site addresses|other (?:sites?|addresses|locations)|addresses|properties)\b/g },
  { facts: ["address"], pattern: /\b(?:(?:street|home|primary|mailing|physical|service|billing|job site) )?address\b|\b(?:live|lives|located|location)\b/g },
  { facts: ["phone"], pattern: /\b(?:phone|telephone|mobile|cell)(?: number)?\b|\b(?:(?:best|contact|callback) number(?: to (?:reach|call))?|number to (?:reach|call))\b/g },
  { facts: ["job_history"], pattern: /\b(?:(?:last|previous|most recent)(?: completed)?|completed|past) (?:jobs?|visits?|appointments?)\b/g },
  { facts: ["next_job"], pattern: /\b(?:(?:the )?(?:next|upcoming) (?:job|visit|appointment)|(?:job|visit|appointment) (?:is )?(?:scheduled|booked)|scheduled (?:job|visit|appointment))\b/g },
  { facts: ["balance"], pattern: /\b(?:balance(?: due)?|outstanding(?: balance| invoices?)?|unpaid(?: invoices?)?|owes?|owing)\b/g },
  { facts: ["stage"], pattern: /\b(?:lead status|lead stage|pipeline stage|pipeline status|stage|status in the pipeline)\b/g },
  { facts: ["last_contact"], pattern: /\b(?:last (?:contact(?:ed)?|spoke|called|talked)(?: (?:to|with))?|last time (?:we|i) (?:contacted|spoke to|called|talked to))\b/g },
];

const filler = new Set(("a an and about again am any are at be been best can client clients could customer customers did do does for from " +
  "get give have has he her hers him his how i in info is it just know me my of on one or our out please pull record records saved " +
  "see she show tell the their theirs them they this to up want was we were what whats when where which will with would you your " +
  "listed file right now currently need find look lookup").split(" "));

const streetType: Record<string, string> = { avenue: "ave", boulevard: "blvd", circle: "cir", court: "ct", drive: "dr", lane: "ln", parkway: "pkwy", place: "pl", road: "rd", street: "st", terrace: "ter" };

export function streetSearchText(text: string): string {
  return normalize(text).split(" ").map((word) => Object.hasOwn(streetType, word) ? streetType[word] : word).join(" ");
}

function reference(text: string): string {
  return text.trim().split(/\s+/).filter((word) => !filler.has(word)).join(" ");
}

export function parseClientQuestion(request: string): { facts: ClientFact[]; reference: string; text: string; contextual: boolean } | null {
  const text = normalize(request.replace(/(['’])s\b/gi, ""));
  // These are lookup intents. Drafting, data changes, transfers and bulk exports use other entry points.
  const intent = text.replace(/^(?:(?:please|can you|could you|would you) )+/, "");
  if (/^(?:call|text|sms|delete|hide|remove|add|change|update|replace|set|export|download|send|share|import|close|merge|pay|buy|charge|draft|write|compose|prepare|put together)\b/.test(intent) ||
      /^email (?!for\b|of\b|address\b)/.test(intent) ||
      /\b(?:api key|password|access token|credentials|gate code|everyone|every client|all customers|all clients)\b/.test(text)) return null;

  const hits = new Set<ClientFact>();
  let subject = text;
  for (const { facts, pattern } of fields) {
    const remainder = subject.replace(pattern, " ");
    if (remainder !== subject) facts.forEach((fact) => hits.add(fact));
    subject = remainder;
  }
  if (hits.has("address") && /\b(?:and|or) (?:their |his |her )?number\b/.test(subject)) {
    hits.add("phone");
    subject = subject.replace(/\b(?:and|or) (?:their |his |her )?number\b/g, " ");
  }
  if (!hits.size && /^when\b/.test(text) && /\b(?:job|visit|appointment|scheduled|booked)\b/.test(text)) {
    hits.add(/^when (?:was|were|did)\b/.test(text) ? "job_history" : "next_job");
    subject = subject.replace(/\b(?:job|visit|appointment|scheduled|booked|book)\b/g, " ");
  }
  if (!hits.size && /\b(?:how (?:can|do) (?:i|we) )?(?:get in touch with|reach)\b/.test(text)) {
    hits.add("phone");
    hits.add("email");
    subject = subject.replace(/\b(?:get in touch with|reach)\b/g, " ");
  }
  const name = reference(subject);
  const contextWords = subject.trim().replace(/\s+/g, " ");
  const contextual = /^(?:(?:and|what about|what is|what|show me|tell me|do we have|can i see)\b\s*)?(?:(?:the|their|his|her|that|it)\b\s*)?(?:on file|again)?$/.test(contextWords);
  const contact = [...hits].some((fact) => fact === "address" || fact === "sites" || fact === "phone" || fact === "email");
  if (hits.has("balance") && !contact && /^(?:bill|bills|invoice|invoices|money|total|amount|payments?)$/.test(name)) return null;
  return hits.size ? { facts: [...hits], reference: name, text, contextual } : null;
}

function nameTokens(name: string, query: string) {
  const terms = query.split(" ");
  const parts = name.split(" ");
  if (terms.length !== parts.length || terms.length < 2) return false;
  return terms.every((term, index) => term === parts[index] || term === parts[index] + "s" ||
    (term.length >= 4 && parts[index].length >= 4 && editDistance(term, parts[index], 1) <= 1));
}

export function matchClientQuestion(
  question: Pick<NonNullable<ReturnType<typeof parseClientQuestion>>, "reference" | "text">,
  customers: readonly Pick<Customer, "id" | "firstName" | "lastName">[],
): { ids: string[]; needsSelection: boolean; multipleSubjects?: boolean } {
  const names = customers.map(({ id, firstName, lastName }) => ({
    id, full: normalize(firstName + " " + lastName), first: normalize(firstName), last: normalize(lastName),
  })).filter(({ full }) => full);
  const query = question.reference;
  const sentence = " " + question.text + " ";
  const exact = names.filter(({ full }) => full === query || full + "s" === query);
  const mentioned = names.filter(({ full }) => full.includes(" ") &&
    (sentence.includes(" " + full + " ") || sentence.includes(" " + full + "s ")));
  if (!exact.length && mentioned.length) {
    const fullNames = new Set(mentioned.map(({ full }) => full));
    let remaining = ` ${query} `;
    for (const full of fullNames) {
      remaining = remaining.replaceAll(` ${full}s `, " ").replaceAll(` ${full} `, " ");
    }
    const hasPartialSubject = names.some(({ full, first, last }) => !fullNames.has(full) &&
      [first, last].some((part) => part && (remaining.includes(` ${part} `) || remaining.includes(` ${part}s `))));
    if (fullNames.size > 1 || hasPartialSubject) return { ids: [], needsSelection: false, multipleSubjects: true };
  }
  const partial = names.filter(({ first, last }) => query && [first, last, first + "s", last + "s"].includes(query));
  const matches = exact.length ? exact : mentioned.length ? mentioned : partial;
  if (matches.length) return { ids: matches.map(({ id }) => id), needsSelection: matches.length > 1 };
  const close = names.filter(({ full }) => nameTokens(full, query));
  return { ids: close.map(({ id }) => id), needsSelection: close.length > 0 };
}
