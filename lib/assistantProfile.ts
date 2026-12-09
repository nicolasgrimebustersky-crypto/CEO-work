
export const ASSISTANT_CHANGE_KINDS = ["task", "finish_task", "note"] as const;
export type AssistantChangeKind = (typeof ASSISTANT_CHANGE_KINDS)[number];
export type AssistantChange =
  | { kind: "task"; title: string; due: Date }
  | { kind: "finish_task"; taskId: string }
  | { kind: "note"; customerId: string; body: string };

export interface AssistantPreferences {
  name: string;
  memory: string;
  spokenReplies: boolean;
  actions: Record<AssistantChangeKind, boolean>;
  shortcuts: { phrase: string; destination: string }[];
}

export interface AssistantProfile extends AssistantPreferences {
  revision: number;
}

export const DEFAULT_ASSISTANT_PROFILE: AssistantProfile = {
  name: "CRM assistant",
  memory: "",
  spokenReplies: false,
  actions: { task: true, finish_task: true, note: true },
  shortcuts: [],
  revision: 0,
};

export const ASSISTANT_ACTION_NAMES: Record<AssistantChangeKind, string> = {
  task: "Create follow-ups",
  finish_task: "Complete follow-ups",
  note: "Add client notes",
};

export const MAX_PROFILE_SHORTCUTS = 10;
export const MAX_PROFILE_MEMORY = 2000;
export const MAX_ASSISTANT_NAME = 36;

export type DecisionStatus = "pending" | "applied" | "declined" | "expired" | "blocked";

export interface AssistantDecision {
  id: string;
  title: string;
  detail: string;
  actor: string;
  status: DecisionStatus;
  ruleRevision: number;
  createdAt: string;
  decidedAt: string | null;
  outcome: string | null;
  href: string | null;
  dueAt?: string | null;
}

export function normalizeShortcut(text: string): string {
  return text.trim().replace(/[.?!]+$/, "").replace(/\s+/g, " ").toLowerCase();
}

export function validateAssistantPreferences(value: unknown): AssistantPreferences | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  if (typeof entry.name !== "string" || !entry.name.trim() || entry.name.trim().length > MAX_ASSISTANT_NAME ||
      typeof entry.memory !== "string" || entry.memory.length > MAX_PROFILE_MEMORY ||
      typeof entry.spokenReplies !== "boolean" || !entry.actions || typeof entry.actions !== "object" ||
      !Array.isArray(entry.shortcuts) || entry.shortcuts.length > MAX_PROFILE_SHORTCUTS) return null;
  const actions = entry.actions as Record<string, unknown>;
  if (!ASSISTANT_CHANGE_KINDS.every((kind) => typeof actions[kind] === "boolean")) return null;

  const shortcuts: AssistantPreferences["shortcuts"] = [];
  const used = new Set<string>();
  for (const shortcut of entry.shortcuts) {
    if (typeof shortcut?.phrase !== "string" || typeof shortcut.destination !== "string" ||
        !/^[a-z_]{1,36}$/.test(shortcut.destination)) return null;
    const phrase = normalizeShortcut(shortcut.phrase);
    // Reserving these phrases keeps memory and history reachable. Other
    // saved shortcuts take precedence over built-in navigation wording.
    if (phrase.length < 2 || phrase.length > 70 || used.has(phrase) ||
        /^what do you remember$|^(?:decision|approval) history$/.test(phrase)) return null;
    used.add(phrase);
    shortcuts.push({ phrase, destination: shortcut.destination });
  }
  return {
    name: entry.name.trim(),
    memory: entry.memory.trim(),
    spokenReplies: entry.spokenReplies,
    actions: {
      task: actions.task as boolean,
      finish_task: actions.finish_task as boolean,
      note: actions.note as boolean,
    },
    shortcuts,
  };
}
