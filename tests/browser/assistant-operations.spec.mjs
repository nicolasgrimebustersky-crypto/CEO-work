import { expect, test } from "@playwright/test";

const chat = (page) => page.getByRole("dialog", { name: "CRM assistant" });

async function ask(page, question) {
  const field = chat(page).getByRole("textbox", { name: "Ask the CRM assistant" });
  await field.fill(question);
  await field.press("Enter");
  const log = chat(page).getByRole("log", { name: "Conversation" });
  await expect(log.getByText(question, { exact: true }).last()).toBeVisible();
  return log.locator(":scope > div > div").last();
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-09T15:00:00-05:00"));
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/Demo build\. Sign in with anything/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByText(/Demo data — nothing is saved/i).first()).toBeVisible();
  await page.getByRole("button", { name: /What are we working on/ }).click();
});

for (const [question, result, link] of [
  ["what jobs do i have for the next month", /5 jobs on the calendar from Dec 9, 2026–Jan 8, 2027/, "Open calendar"],
  ["what jobs are lined up next week", /No jobs on the calendar from Dec 13–Dec 19, 2026/, "Open calendar"],
  ["how many days are we busy this week", /3 busy days.*5 jobs on the calendar/, "Open calendar"],
  ["whats my tax return looking like", /2026 tax-year bookkeeping.*Money received/s, "Open Year-end packet"],
  ["what texts have come in today", /2 incoming texts today/, "Open Messages"],
]) {
  test("reported question · " + question, async ({ page }) => {
    const reply = await ask(page, question);
    await expect(reply).toContainText(result);
    await expect(reply.getByRole("link", { name: link, exact: true })).toBeVisible();
  });
}

test("carry the estimate intent into a separate client-name reply", async ({ page }) => {
  const first = await ask(page, "create an estimate");
  await expect(first).toContainText("Who is the estimate for?");
  const second = await ask(page, "for Alice");
  await expect(second.getByRole("link", { name: "Alice Brennan" })).toHaveAttribute("href", /new=estimate&customer=d-brennan/);
});

test("accept a natural new-estimate command for an existing client", async ({ page }) => {
  const reply = await ask(page, "create a new estimate for Alice Brennan");
  await reply.getByRole("link", { name: "Alice Brennan" }).click();
  await expect(page.getByRole("heading", { name: "New estimate" })).toBeVisible();
  await expect(page.getByText("Alice Brennan", { exact: true }).first()).toBeVisible();
});

test("review a prefilled new contact, then open the two-line estimate at the requested total", async ({ page }) => {
  const phone = "502 5550189";
  const address = "111 Example Court";
  const phrase = "create a 450 pressure washing estimate for side walks and driveway split it down the middle its for Casey Example " + phone + " " + address;
  const reply = await ask(page, phrase);
  await reply.getByRole("button", { name: "Review new client" }).click();
  const client = page.getByRole("dialog", { name: "Add someone" });
  await expect(client.getByLabel("First name")).toHaveValue("Casey");
  await expect(client.getByLabel("Last name")).toHaveValue("Example");
  await expect(client.getByLabel("Phone")).toHaveValue(phone);
  await expect(client.getByLabel("Address", { exact: true })).toHaveValue(address);
  await client.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "New estimate" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Line 1 service" })).toHaveValue("sidewalks");
  await expect(page.getByRole("textbox", { name: "Line 2 service" })).toHaveValue("driveway");
  const first = await page.getByRole("textbox", { name: "Line 1 price" }).inputValue();
  const second = await page.getByRole("textbox", { name: "Line 2 price" }).inputValue();
  expect(Math.abs(Math.round(Number(first) * 100) - Math.round(Number(second) * 100))).toBeLessThanOrEqual(1);
  await expect(page.getByText("$450.00", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Save estimate/ })).toBeEnabled();
});

test("a misspelled client-first estimate still uses the later price and equal line items", async ({ page }) => {
  const reply = await ask(page, "create an estiamte for Alice Brennan its pressure washing for 345 driveway and sidewalk split price down the middle for line item price");
  await reply.getByRole("button", { name: "Alice Brennan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "New estimate" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Line 1 service" })).toHaveValue("driveway");
  await expect(page.getByRole("textbox", { name: "Line 2 service" })).toHaveValue("sidewalk");
  const first = await page.getByRole("textbox", { name: "Line 1 price" }).inputValue();
  const second = await page.getByRole("textbox", { name: "Line 2 price" }).inputValue();
  expect(Math.abs(Math.round(Number(first) * 100) - Math.round(Number(second) * 100))).toBeLessThanOrEqual(1);
  await expect(page.getByText("$345.00", { exact: true }).first()).toBeVisible();
});

test("a dictated text opens the right recipient and message for review", async ({ page }) => {
  const reply = await ask(page, "send a text to Ray Whitfield saying We’ll be there at 9");
  await reply.getByRole("button", { name: /Ray Whitfield/ }).click();
  const sheet = page.getByRole("dialog", { name: "Text Ray Whitfield" });
  await expect(sheet.getByRole("textbox")).toHaveValue("We’ll be there at 9");
  await expect(sheet.getByRole("button", { name: "Send text" })).toBeEnabled();
});

test("a Google review request opens confirmation and records only a demo text", async ({ page }) => {
  const reply = await ask(page, "send a google review request to Marta Oakley");
  await reply.getByRole("button", { name: "Review text for Marta Oakley" }).click();
  const sheet = page.getByRole("dialog", { name: "Google review for Marta Oakley" });
  await expect(sheet.getByRole("textbox")).toHaveValue(/quick Google review/);
  await expect(sheet.getByText(/Demo review request recorded/)).toHaveCount(0);
  await sheet.getByRole("button", { name: "Send review request" }).click();
  await expect(sheet.getByText(/Demo review request recorded/)).toBeVisible();
});

test("a review request for an unknown name explains the missing client without contacting anyone", async ({ page }) => {
  const reply = await ask(page, "send a google review request to Casey Example");
  await expect(reply).toContainText(/couldn’t find that client for a Google review request/);
  await expect(reply.getByRole("button")).toHaveCount(0);
});

test("all-client text opens a custom consent-filtered campaign draft without sending", async ({ page, context }) => {
  const sends = [];
  context.on("request", (request) => {
    if (/\/api\/sms\/(?:send|blast)$/.test(new URL(request.url()).pathname)) sends.push(request.url());
  });
  const reply = await ask(page, "send texts to all clients saying We’re booking spring cleanups");
  await reply.getByRole("button", { name: "Review text campaign" }).click();
  await expect(page.getByRole("heading", { name: "Custom text campaign" })).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("We’re booking spring cleanups");
  await expect(page.getByText(/clients with recorded consent/)).toBeVisible();
  expect(sends).toEqual([]);
});

test("an eligible synthetic recipient is recorded when the owner confirms the campaign", async ({ page }) => {
  const client = await ask(page, "find Ray Whitfield");
  await client.getByRole("link", { name: "Ray Whitfield", exact: true }).click();
  await page.getByRole("button", { name: "They said yes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Change to yes", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Dashboard", exact: true }).first().click();
  await page.getByRole("button", { name: /What are we working on/ }).click();
  const draft = await ask(page, "text all clients: We’re booking spring cleanups");
  await draft.getByRole("button", { name: "Review text campaign" }).click();
  await expect(page.getByText("Goes to 1 customer", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send to 1", exact: true }).click();
  await expect(page.getByText("Sent to 1 customer.", { exact: true })).toBeVisible();
});
