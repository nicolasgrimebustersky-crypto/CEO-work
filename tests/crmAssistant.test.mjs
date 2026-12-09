import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import { routes } from "../lib/routes.ts";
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
