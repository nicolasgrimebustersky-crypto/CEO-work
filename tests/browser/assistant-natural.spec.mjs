import { expect, test } from "@playwright/test";

const dialog = (page) => page.locator("dialog[open]");
const conversation = (page) => dialog(page).getByRole("log", { name: "Conversation" });

const martaAddress = "1420 Oak Ridge Dr, La Grange, KY 40031";
const sampleAddress = "44 Demo Signal Ln, Louisville, KY 40202";
const demoPhone = /(?:\(502\)\s*|502[\s.-]?)555[\s.-]?0100/;

async function openAssistant(page) {
  await page.getByRole("button", { name: /What are we working on/ }).click();
  await expect(dialog(page)).toBeVisible();
}

async function ask(page, request) {
  const input = dialog(page).getByRole("textbox", { name: "Ask the CRM assistant" });
  await input.fill(request);
  await input.press("Enter");
  const turn = conversation(page).locator(":scope > div").filter({
    has: page.getByText(request, { exact: true }),
  }).last();
  await expect(turn).toBeVisible();
  const reply = turn.locator(":scope > div");
  return { reply, answer: reply.locator(":scope > p").first() };
}

async function addDemoClient(page, { first, last, address, note }) {
  const { reply } = await ask(page, "Add a client");
  await reply.getByRole("button", { name: "Add client", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Add someone" });
  await form.getByLabel("First name").fill(first);
  await form.getByLabel("Last name").fill(last);
  await form.getByLabel("Address", { exact: true }).fill(address);
  if (note) await form.getByLabel("Notes", { exact: true }).fill(note);
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toBeHidden();
  await openAssistant(page);
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-09T15:00:00-05:00"));
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/Demo build\. Sign in with anything/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByText(/Demo data — nothing is saved/i).first()).toBeVisible();
  await openAssistant(page);
});

for (const request of ["What’s casey samples address", "Casey samples address", "Casey sample address"]) {
  test(`finds the newly saved demo contact · ${request}`, async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await addDemoClient(page, { first: "Casey", last: "Sample", address: sampleAddress });
    const assistantCalls = [];
    context.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/assistant") assistantCalls.push(request.url());
    });
    const { answer } = await ask(page, request);
    await expect(answer).toContainText(sampleAddress);
    expect(assistantCalls).toEqual([]);
  });
}

const facts = [
  ["Marta Oakleys mailing address", martaAddress],
  ["Which address do we have on file for Alice Brennan?", "312 Sycamore Ln, Pewee Valley, KY 40056"],
  ["What’s the best number to reach Ray Whitfield?", demoPhone],
  ["Could you pull the email we have for Alicia Reyes?", "alicia.reyes@example.test"],
  ["Did we ever get an email for Marta Oakley?", /no (?:email address|email) on file/i],
  ["Do we have a street address for Tom Hargrove?", /no (?:street )?address on file/i],
  ["When is Dev Castellano’s next job?", /Dec(?:ember)?\.?\s+12/i],
  ["How much does Marta Oakley owe us?", "$342.00"],
];

for (const [request, expected] of facts) {
  test(`answers from the client record · ${request}`, async ({ page }) => {
    const { answer } = await ask(page, request);
    await expect(answer).toContainText(expected);
  });
}

test("answers two requested contact fields in one turn", async ({ page }) => {
  const { answer } = await ask(page, "I need Marta Oakley’s address and phone number.");
  await expect(answer).toContainText(martaAddress);
  await expect(answer).toContainText(demoPhone);
});

test("a second client named by first name makes a combined contact question ambiguous", async ({ page }) => {
  const { reply, answer } = await ask(page, "What is Marta Oakley’s address and Alice’s phone number?");
  await expect(answer).toContainText("Which client should I look up first?");
  await expect(reply).not.toContainText(martaAddress);
  await expect(reply).not.toContainText(demoPhone);
});

test("a question about a past job opens the client history instead of the future schedule", async ({ page }) => {
  const { reply, answer } = await ask(page, "When was Marta Oakley’s last job?");
  await expect(answer).toContainText("Open this client’s job history to see completed visits.");
  await expect(reply.getByRole("link", { name: "Open client", exact: true })).toHaveAttribute("href", /id=d-oakley$/);
  await expect(reply).not.toContainText(/next job|upcoming job/i);
});

test("a follow-up can refer to the client in the previous answer", async ({ page }) => {
  const first = await ask(page, "Where is Alicia Reyes located?");
  await expect(first.answer).toContainText("2200 Brookfield Commons Dr");
  const next = await ask(page, "And their email?");
  await expect(next.answer).toContainText("alicia.reyes@example.test");
});

test("an unknown name never inherits the previous client’s address", async ({ page }) => {
  const first = await ask(page, "Marta Oakley’s address");
  await expect(first.answer).toContainText(martaAddress);
  const next = await ask(page, "Now where is Zora Pindrop’s address?");
  await expect(next.answer).toContainText(/couldn[’']t find a client/i);
  await expect(next.reply).not.toContainText(martaAddress);
  const followup = await ask(page, "And their phone number?");
  await expect(followup.answer).toBeVisible();
  await expect(followup.reply).not.toContainText(demoPhone);
});

test("an ambiguous name offers a choice before revealing a street address", async ({ page }) => {
  const otherAddress = "92 Demo Ambiguity Way, Louisville, KY 40202";
  await addDemoClient(page, { first: "Marta", last: "Pindrop", address: otherAddress });
  const { reply } = await ask(page, "What’s Marta’s address?");
  const choice = reply.getByRole("button", { name: "Marta Pindrop", exact: true });
  await expect(choice).toBeVisible();
  await expect(reply.getByRole("button", { name: "Marta Oakley", exact: true })).toBeVisible();
  await expect(reply).not.toContainText(otherAddress);
  await expect(reply).not.toContainText(martaAddress);
  await choice.click();
  await expect(conversation(page).getByText(otherAddress, { exact: false })).toBeVisible();
});

test("asking for an email address does not reveal the site address", async ({ page }) => {
  const { reply, answer } = await ask(page, "What’s Alicia Reyes’s email address?");
  await expect(answer).toContainText("alicia.reyes@example.test");
  await expect(reply).not.toContainText("2200 Brookfield Commons Dr");
});

test("a misspelled name requires confirmation before showing the contact’s address", async ({ page }) => {
  const { reply } = await ask(page, "What’s Marta Oakly’s mailing address?");
  const match = reply.getByRole("button", { name: "Marta Oakley", exact: true });
  await expect(match).toBeVisible();
  await expect(reply).not.toContainText(martaAddress);
  await match.click();
  await expect(conversation(page).getByText(martaAddress, { exact: false })).toBeVisible();
  const followup = await ask(page, "What is her phone number?");
  await expect(followup.answer).toContainText(demoPhone);
});

test("can look up several service locations for a commercial client", async ({ page }) => {
  const { answer } = await ask(page, "Where are Alicia Reyes’s service locations?");
  await expect(answer).toContainText("1815 Shelbyville Rd, Middletown, KY 40243");
  await expect(answer).toContainText("9200 Westport Rd, Louisville, KY 40242");
});

test("a request to replace an address does not change the client record by itself", async ({ page }) => {
  const attempt = await ask(page, "Change Marta Oakley’s address to 92 Demo Replacement Way");
  await expect(attempt.answer).toBeVisible();
  const lookup = await ask(page, "What address is on file for Marta Oakley?");
  await expect(lookup.answer).toContainText(martaAddress);
  await expect(lookup.reply).not.toContainText("92 Demo Replacement Way");
});

const businessQuestions = [
  ["Can you see which invoices are already past due?", /no overdue invoices/i],
  ["Which quotes are still waiting for anyone to respond?", /2 open estimates/i],
  ["Who have we not responded to in our messages?", /2 conversations need a reply/i],
  ["What stops have we got lined up for today?", /3 jobs on Wednesday, December 9/i],
  ["Which of our reminders have we left undone?", /3 open follow-ups/i],
];

for (const [request, expected] of businessQuestions) {
  test(`understands a business question in unfamiliar wording · ${request}`, async ({ page }) => {
    const { answer } = await ask(page, request);
    await expect(answer).toContainText(expected);
  });
}

test("finds a relevant record inside a longer natural question", async ({ page }) => {
  const { reply } = await ask(page, "Could you pull up any record associated with Alice Brennan in our CRM?");
  await expect(reply.locator('a[href="/customers/detail?id=d-brennan"]')).toBeVisible();
});

test("does not answer a different date when the requested date is unsupported", async ({ page }) => {
  const { reply, answer } = await ask(page, "Which jobs are on my schedule next Friday?");
  await expect(answer).toContainText(/couldn[’']t match|which date|next friday/i);
  await expect(reply).not.toContainText(/December 9|Dev Castellano/);
});

test("street lookup matches a spoken street suffix against an abbreviated address", async ({ page }) => {
  const { reply, answer } = await ask(page, "Find Elm Hollow Court");
  await expect(answer).toContainText("1 matching record");
  await expect(reply.getByRole("link", { name: /Ray Whitfield/ })).toHaveAttribute("href", /id=d-whitfield$/);
  await expect(reply).toContainText("77 Elm Hollow Ct");
});

for (const [request, hours, start, end] of [
  ["How many hours did the team work this week", /\b1\.5 hours logged\b/i, /\bDec(?:ember)?\.?\s+7\b/i, /\b13\b/],
  ["How many hours did we log last week?", /\b(?:0 hours logged|no hours (?:were )?logged)\b/i, /\bNov(?:ember)?\.?\s+30\b/i, /\bDec(?:ember)?\.?\s+6\b/i],
]) {
  test(`answers with the crew's logged hours and date range · ${request}`, async ({ page }) => {
    const { answer, reply } = await ask(page, request);
    await expect(answer).toContainText(hours);
    await expect(answer).toContainText(start);
    await expect(answer).toContainText(end);
    await expect(reply.getByRole("link", { name: /crew pay/i })).toHaveAttribute("href", "/pay");
  });
}

test("finds a newly saved client by their unique first name", async ({ page }) => {
  await addDemoClient(page, { first: "Casey", last: "Sample", address: sampleAddress });
  const { answer } = await ask(page, "What’s caseys address");
  await expect(answer).toContainText("Casey Sample");
  await expect(answer).toContainText(sampleAddress);
});

test("named hours without a date use the current workweek", async ({ page }) => {
  const { answer, reply } = await ask(page, "How many hours did Dana work");
  await expect(answer).toContainText(/\bDana\b/i);
  await expect(answer).toContainText(/\b1\.5 hours logged\b/i);
  await expect(answer).toContainText(/\bDec(?:ember)?\.?\s+7\b/i);
  await expect(answer).toContainText(/\b13\b/);
  await expect(reply.getByRole("link", { name: /crew pay/i })).toHaveAttribute("href", "/pay");
});

test("checking my expenses summarizes a saved expense and opens the ledger", async ({ page }) => {
  const { reply: entry } = await ask(page, "Add an expense");
  await entry.getByRole("button", { name: "Record expense", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByRole("textbox", { name: "Amount", exact: true }).fill("24.75");
  await form.getByLabel("Where", { exact: true }).fill("Demo Supply");
  await form.getByLabel("Date paid", { exact: true }).fill("2026-12-09");
  await form.getByRole("button", { name: "Save expense", exact: true }).click();
  await expect(form).toBeHidden();
  await openAssistant(page);

  const { answer, reply } = await ask(page, "Check my expenses");
  await expect(answer).toContainText("$24.75");
  await expect(reply.getByRole("link", { name: /expenses/i })).toHaveAttribute("href", /\/expenses(?:\?|$)/);
});

test("an exact first-name lookup ranks above a mention in another client's notes", async ({ page }) => {
  await addDemoClient(page, { first: "Casey", last: "Sample", address: sampleAddress });
  await addDemoClient(page, {
    first: "Jamie", last: "Beacon", address: "54 Demo Fixture Ln, Louisville, KY 40202", note: "Spoke to Casey about the project.",
  });
  const { reply } = await ask(page, "Find Casey");
  await expect(reply.getByRole("link").first()).toContainText("Casey Sample");
});
