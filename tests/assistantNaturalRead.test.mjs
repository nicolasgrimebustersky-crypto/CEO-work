import assert from "node:assert/strict";
import test from "node:test";
import { naturalAssistantSearchQuery, parseNaturalAssistantRead } from "../lib/assistantNaturalRead.ts";

const readCases = [
  ["Could you tell me which estimates are waiting for a decision?", { kind: "open_estimates", viewed: "any" }],
  ["What proposals are our customers yet to approve?", { kind: "open_estimates", viewed: "any" }],
  ["Could you show me the quotes that customers haven’t even opened?", { kind: "open_estimates", viewed: "unopened" }],
  ["Can I see all proposals clients have already viewed?", { kind: "open_estimates", viewed: "opened" }],
  ["Who hasn't approved a quote yet?", { kind: "open_estimates", viewed: "any" }],
  ["Quotes we’re still waiting to hear back on", { kind: "open_estimates", viewed: "any" }],
  ["Did anyone open a proposal yet?", { kind: "open_estimates", viewed: "opened" }],
  ["Which proposals have customers yet to read?", { kind: "open_estimates", viewed: "unopened" }],
  ["Could you list all of the invoices with a balance still due?", { kind: "unpaid_invoices", overdue: false }],
  ["Show those invoices that customers haven't paid", { kind: "unpaid_invoices", overdue: false }],
  ["Which customer bills are past due right now?", { kind: "unpaid_invoices", overdue: true }],
  ["Who still owes our company money?", { kind: "unpaid_invoices", overdue: false }],
  ["What's our total accounts receivable?", { kind: "unpaid_invoices", overdue: false }],
  ["Can you tell me how much is currently outstanding?", { kind: "balance" }],
  ["Who still owes us?", { kind: "unpaid_invoices", overdue: false }],
  ["How much are we still owed overall?", { kind: "balance" }],
  ["Which invoices are overdue as of today?", { kind: "unpaid_invoices", overdue: true }],
  ["What have we got lined up for today on the docket?", { kind: "jobs", day: "today" }],
  ["How busy are we on the crew schedule tomorrow?", { kind: "jobs", day: "tomorrow" }],
  ["Could you show me tomorrow’s stops?", { kind: "jobs", day: "tomorrow" }],
  ["Which jobs are we doing today?", { kind: "jobs", day: "today" }],
  ["Good morning, please give me today's job schedule.", { kind: "jobs", day: "today" }],
  ["Any appointments booked for tomorrow?", { kind: "jobs", day: "tomorrow" }],
  ["Schedule for tomorrow", { kind: "jobs", day: "tomorrow" }],
  ["Can you see if there are any tasks left on our checklist?", { kind: "followups", filter: "open" }],
  ["How many to-dos haven't been completed yet?", { kind: "followups", filter: "open" }],
  ["Which tasks do I need to finish today?", { kind: "followups", filter: "due" }],
  ["What reminders are behind schedule?", { kind: "followups", filter: "overdue" }],
  ["Can you show me the follow-ups I haven't completed?", { kind: "followups", filter: "open" }],
  ["Are any of my tasks overdue?", { kind: "followups", filter: "overdue" }],
  ["Who did we leave hanging in the inbox?", { kind: "needs_reply" }],
  ["Who haven’t we responded to yet?", { kind: "needs_reply" }],
  ["Have I missed any incoming texts that need a response?", { kind: "needs_reply" }],
  ["Which customers are waiting on us to reply?", { kind: "needs_reply" }],
  ["Can you see who I haven't texted back?", { kind: "needs_reply" }],
  ["Do I have any unread conversations?", { kind: "needs_reply" }],
  ["How much did they pay on invoice number 1070?", { kind: "document_status", documentKind: "invoice", number: "1070" }],
  ["Tell me what is still owed on invoice #INV-100", { kind: "document_status", documentKind: "invoice", number: "INV-100" }],
  ["Could you see if quote 5401 was approved?", { kind: "document_status", documentKind: "estimate", number: "5401" }],
];

for (const [query, expected] of readCases) {
  test("natural read: " + query, () => {
    assert.deepEqual(parseNaturalAssistantRead(query), expected);
  });
}

const unresolved = [
  "Which invoices are not overdue?",
  "Which follow-ups are not overdue?",
  "Which estimates did clients read and approve?",
  "Did we pay invoice 8907?",
  "Could you pay these overdue invoices for me?",
  "Should we pay our outstanding bills?",
  "Do we have any bills to pay?",
  "Which invoices are due today?",
  "Are there any past due invoices for Casey Sample?",
  "How much does Alicia Reyes owe us?",
  "Which proposals are waiting on Alice Carter?",
  "Which invoices did we record last month?",
  "What jobs are on tomorrow and Friday?",
  "What appointments are on tomorrow afternoon?",
  "What jobs are on both today and tomorrow?",
  "Schedule a job today",
  "Cancel all appointments for tomorrow",
  "Which follow-ups are done?",
  "What completed tasks were due today?",
  "Which tasks were due yesterday?",
  "Can you send replies to unread messages?",
  "Export the overdue invoices that are currently open",
  "What is the recipe for apple pie?",
];

for (const query of unresolved) {
  test("no broad or actionable interpretation: " + query, () => {
    assert.equal(parseNaturalAssistantRead(query), null);
  });
}

const searchCases = [
  ["Could you pull up the customer record for Casey Sample?", "Casey Sample"],
  ["Where do I find 89 Cedar Street in the CRM?", "89 Cedar Street"],
  ["Who’s Alicia Reyes?", "Alicia Reyes"],
  ["Do we have anything on Brookfield Commons?", "Brookfield Commons"],
  ["Hi, please locate the file associated with 502-555-0199", "502-555-0199"],
  ["Could you find Álvarez Services?", "Álvarez Services"],
  ["Could you email the record for Casey Sample?", null],
  ["Could you export the record for Casey Sample?", null],
  ["What's the probability of rain?", null],
];

for (const [query, expected] of searchCases) {
  test("local record lookup: " + query, () => {
    assert.equal(naturalAssistantSearchQuery(query), expected);
  });
}
