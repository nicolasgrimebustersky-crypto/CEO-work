export const COMMERCIAL_EMAIL_SENDER = "solidacreexteriorsllc@gmail.com";
export const COMMERCIAL_EMAIL_SIGNATURE = "Solid Acre Exteriors\nsolidacreexteriorsllc@gmail.com";

export const EMAIL_TEMPLATES = [
  { id: "introduction", label: "Commercial introduction" },
  { id: "proposal_followup", label: "Proposal follow-up" },
  { id: "seasonal_maintenance", label: "Seasonal maintenance" },
  { id: "blank", label: "Blank email" },
] as const;
export type CommercialEmailTemplateId = (typeof EMAIL_TEMPLATES)[number]["id"];
export type EmailDraftStatus = "draft" | "sending" | "sent" | "failed" | "uncertain";
export interface EmailDraft {
  id: string;
  customerId: string;
  subject: string;
  body: string;
  status: EmailDraftStatus;
  updatedAt: string;
  gmailMessageId?: string;
}

export function renderCommercialEmail(body: string): string {
  return body.trim();
}

export function buildCommercialEmail(
  templateId: CommercialEmailTemplateId,
  customer: { firstName?: string; lastName?: string },
): { subject: string; body: string } {
  const name = customer.firstName?.trim();
  const hello = name ? `Hi ${name},` : "Hello,";
  const templates = {
    introduction: {
      subject: "Exterior maintenance for your property",
      body: `${hello}\n\nI'm reaching out from Solid Acre Exteriors about exterior maintenance for your commercial property. We provide pressure washing, landscaping, and snow removal.\n\nWould a brief conversation about your property's needs be helpful? Reply with a convenient time, or let me know if someone else handles maintenance.`,
    },
    proposal_followup: {
      subject: "Following up on your exterior maintenance proposal",
      body: `${hello}\n\nI'm following up on the exterior maintenance proposal from Solid Acre Exteriors. Do you have any questions about the scope, timing, or next steps?\n\nReply with any changes you'd like us to consider, and we can work through them together.`,
    },
    seasonal_maintenance: {
      subject: "Planning your seasonal exterior maintenance",
      body: `${hello}\n\nAs you plan the next season's property maintenance, Solid Acre Exteriors can help with pressure washing, landscaping, and snow removal.\n\nWould you like us to review your property's priorities and prepare a maintenance plan?`,
    },
    blank: { subject: "", body: "" },
  };
  const template = templates[templateId];
  return {
    subject: template.subject,
    body: `${template.body}${template.body ? "\n\n" : ""}${COMMERCIAL_EMAIL_SIGNATURE}`,
  };
}

/** One mailbox only: display names, commas and header controls are refused. */
export function isSingleEmailAddress(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254
    && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(value);
}

export function validateEmailContent(subject: unknown, body: unknown): string | null {
  if (typeof subject !== "string" || !subject.trim()) return "Subject is required.";
  if (subject.length > 200 || /[\r\n\x00-\x1f\x7f]/.test(subject)) return "Subject must be one line, at most 200 characters.";
  if (typeof body !== "string" || !body.trim()) return "Message is required.";
  if (body.length > 20_000 || /\x00/.test(body)) return "Message must be at most 20,000 characters and contain no null characters.";
  return null;
}
