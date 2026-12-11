import type { DocumentKind } from "@/lib/documents";
import type { ServiceType } from "@/lib/types";

export interface AssistantContact {
  firstName: string;
  lastName: string;
  phone: string;
  address: string;
}

export interface EstimateDetails {
  total: number;
  service: ServiceType;
  lines: string[];
}

export interface AssistantDraftRequest {
  documentKind: DocumentKind;
  query: string;
  contact?: AssistantContact;
  details?: EstimateDetails;
}

function contactDetails(value: string): { query: string; contact: AssistantContact } | null {
  const phone = /(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}\b/.exec(value);
  const query = (phone ? value.slice(0, phone.index) : value).replace(/[,;:]+$/, "").trim();
  const [firstName, ...last] = query.split(/\s+/);
  if (!firstName || query.length > 100 || !/^[\p{L}\p{M}][\p{L}\p{M} .'-]+$/u.test(query)) return null;
  const address = phone ? value.slice(phone.index + phone[0].length).replace(/^[ ,;:]+/, "").trim() : "";
  return { query, contact: { firstName, lastName: last.join(" "), phone: phone?.[0] ?? "", address } };
}

/** Parse a price the operator supplied and the scope they actually described. */
export function parseDetailedEstimate(phrase: string): AssistantDraftRequest | null {
  const input = phrase.trim().replace(/^(?:(?:please|can you|could you) )+/i, "")
    .replace(/\b(?:estiamte|estimtae|estimte|estmate)\b/gi, "estimate");
  const action = /^(?:create|draft|make|write|prepare|build) (?:an? )?(?:new )?(.+)$/i.exec(input)?.[1];
  if (!action) return null;
  const priced = /^\$?([\d,]+(?:\.\d{1,2})?)\s+(?:(.*?)\s+)?(?:estimate|quote)\s+(?:for\s+)?(.+)$/i.exec(action);
  const clientFirst = /^(?:estimate|quote)\s+(?:for|to)\s+(.+?)(?:\s+(?:(?:it['’]?s|this is|service is)\s+)?|[,;]\s*)(?:an?\s+)?(pressure washing|landscaping|snow removal)(?:\s+job)?\s+(?:(?:for|at|total(?:\s+of)?|price is)\s+)?\$?([\d,]+(?:\.\d{1,2})?)(?:\s*[,;:]\s*|\s+)(?:for\s+)?(.+)$/i.exec(action);
  const price = priced?.[1] ?? clientFirst?.[3];
  if (!price) return null;
  const total = Number(price.replace(/,/g, ""));
  if (!Number.isFinite(total) || total <= 0 || total > 1_000_000) return null;

  const scope = priced?.[3] ?? clientFirst![4];
  const recipient = /\b(?:(?:it['’]?s|this is|this will be) for|(?:customer|client)(?: is|:))\s+(.+)$/i.exec(scope);
  const target = clientFirst ? contactDetails(clientFirst[1]) : recipient ? contactDetails(recipient[1]) : null;
  const work = recipient ? scope.slice(0, recipient.index).trim() : scope;
  const even = /\b(?:split (?:(?:it|that|(?:the )?price|(?:the )?total) )?(?:down the middle|evenly|in half)|half and half)(?: for (?:the )?line items?(?: price| prices)?)?\b/i;
  const split = even.test(work);
  const description = work.replace(even, "").replace(/\bside\s+walks?\b/gi, "sidewalks").trim().replace(/[,;:.!?\\]+$/, "").trim();
  const lines = (split ? description.split(/\s+and\s+|\s*,\s*/i) : [description])
    .map((line) => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 8 || lines.some((line) => line.length > 120)) return null;

  const serviceName = (priced?.[2] ?? clientFirst?.[2] ?? "").toLowerCase();
  const service = /\b(?:snow|salting)\b/.test(serviceName) ? "snow_removal"
    : /\b(?:landscap|lawn|mulch)/.test(serviceName) ? "landscaping" : "pressure_washing";
  return { documentKind: "estimate", query: target?.query ?? "", contact: target?.contact, details: { total, service, lines } };
}

export function draftRecipientFollowUp(phrase: string, previous: AssistantDraftRequest): AssistantDraftRequest | null {
  const recipient = /^(?:(?:it['’]?s|this is) )?for (.+?)[.!?]*$/i.exec(phrase.trim());
  const target = recipient ? contactDetails(recipient[1]) : null;
  return target ? { ...previous, ...target } : null;
}

const seeds = new Map<string, { uid: string; customerId: string; estimate: EstimateDetails }>();

/** A route carries an opaque handle. Work details and customer fields stay in this tab. */
export function stageAssistantEstimate(uid: string, customerId: string, estimate: EstimateDetails): string {
  if (seeds.size >= 16) seeds.delete(seeds.keys().next().value!);
  const id = crypto.randomUUID();
  seeds.set(id, { uid, customerId, estimate });
  return id;
}

export function readAssistantEstimate(id: string, uid: string, customerId: string): EstimateDetails | undefined {
  const seed = seeds.get(id);
  return seed?.uid === uid && seed.customerId === customerId ? seed.estimate : undefined;
}
