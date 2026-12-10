export const ASSISTANT_CAMPAIGN_ID = "assistant_custom";
export const MAX_CAMPAIGN_MESSAGE = 480;

export function parseAssistantCampaign(phrase: string): { message: string } | null {
  const input = phrase.trim().replace(/^(?:(?:please|can you|could you|would you) )+/i, "");
  const campaign = /^(?:(?:send|draft|write|create|start|prepare|make) (?:a |new )?(?:(?:text|sms) campaign|(?:bulk|mass) text|(?:text|sms) blast)(?: (?:for|to) all (?:my |our )?(?:clients|customers))?|(?:send (?:a )?(?:texts?|(?:text )?messages?) to|text|message) all (?:my |our )?(?:clients|customers))(?:\s*(?::|\s+(?:saying|with (?:the )?message|that)\s+)\s*(.*))?[.!?]*$/i.exec(input);
  return campaign ? { message: campaign[1]?.trim() ?? "" } : null;
}

const drafts = new Map<string, { uid: string; message: string }>();

export function stageAssistantCampaign(uid: string, message: string): string {
  if (drafts.size >= 16) drafts.delete(drafts.keys().next().value!);
  const id = crypto.randomUUID();
  drafts.set(id, { uid, message });
  return id;
}

export function readAssistantCampaign(id: string, uid: string): { message: string } | undefined {
  const draft = drafts.get(id);
  return draft?.uid === uid ? { message: draft.message } : undefined;
}
