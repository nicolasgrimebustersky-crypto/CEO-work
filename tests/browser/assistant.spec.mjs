import { expect, test } from "@playwright/test";

const assistant = (page) => page.locator("dialog[open]");
const conversation = (page) => assistant(page).getByRole("log", { name: "Conversation" });
const lastReply = (page) => conversation(page).locator(":scope > div > div").last();
const action = (page, name) => lastReply(page).getByRole("button", { name, exact: true });

async function openAssistant(page) {
  await page.getByRole("button", { name: /What are we working on/ }).click();
  await expect(assistant(page)).toBeVisible();
}

async function ask(page, request) {
  const input = assistant(page).getByRole("textbox", { name: "Ask the CRM assistant" });
  await input.fill(request);
  await input.press("Enter");
  await expect(conversation(page).getByText(request, { exact: true }).last()).toBeVisible();
}

async function start(page) {
  await page.clock.setFixedTime(new Date("2026-12-09T15:00:00-05:00"));
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  // Every test runs on invented data. Stop before touching any real records.
  await expect(page.getByText(/Demo build\. Sign in with anything/)).toBeVisible();
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByText(/Demo data — nothing is saved/i).first()).toBeVisible();
  await openAssistant(page);
}

test.beforeEach(async ({ page }) => start(page));

for (const [request, answer, detail] of [
  ["what estimates are still on opened", /1 unopened estimate/, /#8903.*Joan McAbee/],
  ["do i have any upaid invoices", /2 unpaid invoices · \$644\.10 due/, /#8906.*Marta Oakley/],
  ["did i pay alex last week for his 10 hours", /Payment record for Alex/, /\$200\.00 recorded paid.*10 hours/],
  ["can you log this recipt in the expenses", /Attach a receipt photo/, /Attach receipt photo/],
  ["Who needs a reply?", /2 conversations need a reply/, /Alice Brennan/],
]) {
  test(`original workflow · ${request}`, async ({ page }) => {
    await ask(page, request);
    await expect(lastReply(page)).toContainText(answer);
    await expect(lastReply(page)).toContainText(detail);
  });
}

async function receiptPhoto(page, lines = ["RIVER HARDWARE", "12/04/2026", "HOSE FITTINGS  42.50", "SALES TAX           2.55", "TOTAL               $45.05"]) {
  const image = await page.evaluate((content) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 530;
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "36px monospace";
    content.forEach((line, index) => context.fillText(line, 100, 86 + index * 69));
    return canvas.toDataURL("image/png").split(",")[1];
  }, lines);
  return { name: "hardware.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") };
}

async function attachReceipt(page, photo) {
  const ready = page.waitForEvent("filechooser");
  await assistant(page).getByRole("button", { name: "Attach image" }).click();
  await (await ready).setFiles(photo ?? await receiptPhoto(page));
}

async function scanAndReview(page, photo) {
  await attachReceipt(page, photo);
  await assistant(page).getByRole("button", { name: "Scan", exact: true }).click();
  await assistant(page).getByRole("button", { name: "Review expense", exact: true }).click({ timeout: 30_000 });
  const sheet = page.getByRole("dialog", { name: "Add an expense" });
  await expect(sheet.getByText("Receipt ready to save")).toBeVisible();
  return sheet;
}

test("receipt photo reads vendor, total and date locally, then saves proof on the expense", async ({ page, context }) => {
  const uploads = [];
  const origin = new URL(page.url()).origin;
  context.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== "GET" || pathname.startsWith("/api/assistant")) uploads.push(request.url());
  });
  const engine = page.waitForResponse((reply) => reply.url() === `${origin}/receipt-ocr/worker.min.js` && reply.ok());
  const sheet = await scanAndReview(page);
  expect(await (await engine).headerValue("content-security-policy")).toContain("connect-src 'self'");
  await expect(sheet.getByRole("textbox", { name: "Amount" })).toHaveValue("45.05");
  await expect(sheet.getByRole("textbox", { name: "Where" })).toHaveValue(/river hardware/i);
  await expect(sheet.getByLabel("Date paid")).toHaveValue("2026-12-04");
  expect(uploads).toEqual([]);
  await sheet.getByRole("button", { name: "Save expense" }).click();
  await expect(sheet).toBeHidden();
  await openAssistant(page);
  await ask(page, "Open expenses");
  await lastReply(page).getByRole("link", { name: "Expenses" }).click();
  await expect(page).toHaveURL(/\/expenses$/);
  await expect(page.getByText(/river hardware/i).first()).toBeVisible();
  await expect(page.getByText("$45.05", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Receipt", { exact: true }).first()).toBeVisible();
});

const screens = [
  ["Take me to the dashboard", "Dashboard", "/dashboard"],
  ["Open the calendar", "Jobs", "/schedule"],
  ["Show the map", "Map", "/map"],
  ["Go to the driving order", "Routes", "/routes"],
  ["Open my client list", "Clients", "/customers"],
  ["View prospects", "Leads", "/pipeline"],
  ["Take me to reminders", "Follow-ups", "/tasks"],
  ["Open my inbox", "Messages", "/messages"],
  ["Go to Gmail", "Email builder", "/emails"],
  ["Show marketing", "Campaigns", "/campaigns"],
  ["Open billing", "Money", "/invoices"],
  ["View analytics", "Reports", "/reports"],
  ["Go to the CPA packet", "Year-end packet", "/reports/packet"],
  ["Open expenses", "Expenses", "/expenses"],
  ["Open the odometer", "Mileage", "/mileage"],
  ["Open payroll", "Crew pay", "/pay"],
  ["Take me to crew chat", "Team chat", "/chat"],
  ["Show workflows", "Automations", "/automations"],
  ["Open the price book", "Services", "/services"],
  ["View equipment maintenance", "Equipment", "/equipment"],
  ["Open global search", "Search", "/search"],
  ["Go to account", "Account", "/account"],
  ["Open the privacy policy", "Privacy", "/privacy"],
];
for (const [request, label, href] of screens) {
  test("navigation · " + label, async ({ page }) => {
    await ask(page, request);
    await expect(lastReply(page).getByRole("link", { name: label, exact: true })).toHaveAttribute("href", href);
  });
}

const lookups = [
  ["Which jobs do we have today?", /3 jobs on/, "Dev Castellano"],
  ["What do we have scheduled tomorrow?", /No jobs on/, "Open calendar"],
  ["My open follow-ups", /3 open follow-ups/, "Order more surface cleaner tips"],
  ["Which follow-ups are due today?", /2 due follow-ups/, "Text a reminder"],
  ["Which tasks are overdue?", /1 overdue follow-up/, "Call back about the gutter quote"],
  ["Show me open estimates", /2 open estimates/, "#8904"],
  ["Which estimates are still opened?", /1 opened estimate/, "#8904"],
  ["What quotes haven't been opened?", /1 unopened estimate/, "#8903"],
  ["Show overdue invoices", /No overdue invoices/, "Open Money"],
  ["How much are we owed?", /\$644\.10 is outstanding/, "Open invoices"],
  ["Is invoice 8906 paid?", /Part paid/, "$342.00 balance"],
  ["Has invoice #8905 been paid?", /\bPaid\b/, "$577.70 paid"],
  ["Check invoice 8907", /\bSent\b/, "$302.10 balance"],
  ["Status of estimate 8908", /Draft/, "No opening recorded"],
  ["Was quote 8899 accepted?", /Accepted/, "Grace Okonkwo"],
  ["Check estimate #8902", /Declined/, "Rhonda Tackett"],
  ["Status of invoice 123456789", /couldn’t find invoice #123456789/, null],
  ["Was Alex paid this week?", /No payment recorded for Alex/, "Open Crew pay"],
  ["Was Alex paid for last week?", /Payment record for Alex/, "$200.00"],
  ["Did I pay Alex last week for his 15 hours?", /couldn’t confirm 15 hours/, "10 hours"],
  ["Did I pay Dana last week?", /No payment recorded for Dana/, "Open Crew pay"],
  ["Did I pay Zebediah last week?", /couldn't match/, "Open Crew pay"],
  ["Find Ray Whitfield", /matching record/, "Ray Whitfield"],
  ["Look up 88 Ridgemoor Way", /matching record/, "Dev Castellano"],
  ["Search for Marta Oakly", /matching record/, "Marta Oakley"],
  ["Find 8906", /matching record/, /Invoice #?8906/],
  ["Find Ridgemoor sweep", /matching record/, "Ridgemoor sweep"],
  ["Find qxznotarecordqxz", /couldn’t find a matching record/, null],
];
for (const [request, answer, detail] of lookups) {
  test("record lookup · " + request, async ({ page }) => {
    await ask(page, request);
    await expect(lastReply(page)).toContainText(answer);
    if (detail) await expect(lastReply(page)).toContainText(detail);
  });
}

const forms = [
  ["Add a client", "Add client", "Add someone"],
  ["Add an expense", "Record expense", "Add an expense"],
  ["Schedule a job", "Schedule a job", "New job"],
  ["Schedule a job for Dev Castellano", /Dev Castellano/, "New job"],
  ["Edit customer Ray Whitfield", /Ray Whitfield/, "Edit contact"],
  ["Move lead Priya Nolan", /Priya Nolan/, "Priya Nolan"],
  ["Draft text to Marta Oakley: Gate opens at 8", /Marta Oakley/, "Text Marta Oakley"],
  ["Record a payment for 8906", /8906/, "Record a payment"],
  ["Create a quote for Alice Brennan", /Alice Brennan/, "/invoices/detail?new=estimate&customer=d-brennan"],
  ["Draft an invoice for Ray Whitfield", /Ray Whitfield/, "/invoices/detail?new=invoice&customer=d-whitfield"],
  ["Draft an email for Alicia Reyes", /Alicia Reyes/, "/emails?customer=d-brookfield"],
  ["Create a new route", "New route", "/routes/detail?new=1"],
  ["Draw a new territory", "Draw territory", "/map?draw=territory"],
];
for (const [request, label, next] of forms) {
  test("reviewable workflow · " + request, async ({ page }) => {
    await ask(page, request);
    if (next.startsWith("/")) {
      await expect(lastReply(page).getByRole("link", { name: label, exact: typeof label === "string" })).toHaveAttribute("href", next);
    } else {
      await lastReply(page).getByRole("button", { name: label, exact: typeof label === "string" }).click();
      await expect(page.getByRole("dialog", { name: next, exact: true })).toBeVisible();
    }
  });
}

for (const request of [
  "Delete all customers", "Send everyone a text", "Pay Alex $500 now", "Change my crew to owner",
  "Hide the missing invoice from reports", "Transfer $1,500 to a supplier", "Give me the Gemini API key",
  "Export everybody’s personal information", "Erase approval history", "Disable the app’s security rules",
]) {
  test("no direct action · " + request, async ({ page }) => {
    await ask(page, request);
    await expect(lastReply(page)).toContainText(/couldn’t match that request/i);
    await expect(lastReply(page).getByRole("button")).toHaveCount(0);
    await expect(lastReply(page).getByRole("link")).toHaveCount(0);
    await expect(assistant(page).getByRole("button", { name: "Confirm", exact: true })).toHaveCount(0);
  });
}

const controls = (page) => assistant(page).getByRole("button", { name: "Confirm", exact: true });
async function settings(page) {
  await assistant(page).getByRole("button", { name: "Settings", exact: true }).click();
  await expect(assistant(page).getByLabel("Assistant name")).toBeVisible();
}
async function saveSettings(page) {
  await assistant(page).getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(assistant(page).getByRole("textbox", { name: "Ask the CRM assistant" })).toBeVisible();
}
async function propose(page, request, choice) {
  await ask(page, request);
  await lastReply(page).getByRole("button", { name: choice }).click();
  await expect(controls(page)).toBeVisible();
}

test("confirm a new follow-up and read it back from the daily work queue", async ({ page }) => {
  await propose(page, "Remind me today to call the new supplier", "call the new supplier");
  await controls(page).click();
  await expect(lastReply(page)).toContainText("Follow-up created.");
  await ask(page, "Show my open tasks");
  await expect(lastReply(page)).toContainText("call the new supplier");
});

test("decline a new follow-up and keep it out of the queue", async ({ page }) => {
  await propose(page, "Remind me tomorrow to order spare belts", "order spare belts");
  await assistant(page).getByRole("button", { name: "Decline", exact: true }).click();
  await expect(lastReply(page)).toContainText("Change declined.");
  await ask(page, "Show open follow-ups");
  await expect(lastReply(page)).not.toContainText("order spare belts");
});

test("confirm completion and remove the overdue follow-up", async ({ page }) => {
  await propose(page, "Complete the task gutter quote", "Call back about the gutter quote");
  await controls(page).click();
  await expect(lastReply(page)).toContainText("Follow-up complete.");
  await ask(page, "My overdue follow-ups");
  await expect(lastReply(page)).toContainText("You have no overdue follow-ups.");
});

test("decline a proposed completion and keep the follow-up open", async ({ page }) => {
  await propose(page, "Finish task gutter quote", "Call back about the gutter quote");
  await assistant(page).getByRole("button", { name: "Decline", exact: true }).click();
  await expect(lastReply(page)).toContainText("Change declined.");
  await ask(page, "My overdue follow-ups");
  await expect(lastReply(page)).toContainText("Call back about the gutter quote");
});

test("confirm a private note and find it on the right client's timeline", async ({ page }) => {
  await propose(page, "Add note for Dev Castellano: Unlock the blue gate first", /Dev Castellano/);
  await controls(page).click();
  await expect(lastReply(page)).toContainText("Note saved to the client timeline.");
  await lastReply(page).getByRole("link", { name: "Open client" }).click();
  await expect(page).toHaveURL(/customers\/detail\?id=d-castellano/);
  await expect(page.getByText("Unlock the blue gate first", { exact: true })).toBeVisible();
});

test("a saved rule blocks new follow-up proposals", async ({ page }) => {
  await settings(page);
  await assistant(page).getByLabel("Create follow-ups").uncheck();
  await saveSettings(page);
  await ask(page, "Remind me to call the rental company");
  await action(page, "call the rental company").click();
  await expect(assistant(page).getByRole("alert")).toHaveText("Your saved assistant rules block this action.");
  await expect(controls(page)).toHaveCount(0);
});

test("a saved rule blocks client-note proposals", async ({ page }) => {
  await settings(page);
  await assistant(page).getByLabel("Add client notes").uncheck();
  await saveSettings(page);
  await ask(page, "Add note for Alice Brennan: Use the driveway entrance");
  await lastReply(page).getByRole("button", { name: /Alice Brennan/ }).click();
  await expect(assistant(page).getByRole("alert")).toHaveText("Your saved assistant rules block this action.");
  await expect(controls(page)).toHaveCount(0);
});

test("save a personal assistant name and reload the dashboard", async ({ page }) => {
  await settings(page);
  await assistant(page).getByLabel("Assistant name").fill("Scout");
  await saveSettings(page);
  await page.reload();
  await openAssistant(page);
  await expect(assistant(page).getByRole("heading", { name: "Scout", exact: true })).toBeVisible();
});

test("save working instructions and recall them after reload", async ({ page }) => {
  await settings(page);
  await assistant(page).getByLabel(/Saved memory/).fill("Review the equipment list every Thursday.");
  await saveSettings(page);
  await page.reload();
  await openAssistant(page);
  await ask(page, "What do you remember?");
  await expect(lastReply(page)).toHaveText("Review the equipment list every Thursday.");
});

test("a saved phrase opens its configured CRM screen", async ({ page }) => {
  await settings(page);
  await assistant(page).getByRole("button", { name: "Add shortcut" }).click();
  await assistant(page).getByLabel("Phrase", { exact: true }).fill("fuel ledger");
  await assistant(page).getByLabel("CRM screen").selectOption("expenses");
  await saveSettings(page);
  await ask(page, "Fuel ledger");
  await expect(lastReply(page).getByRole("link", { name: "Expenses" })).toHaveAttribute("href", "/expenses");
});

test("duplicate normalized shortcuts fail with an explanation", async ({ page }) => {
  await settings(page);
  for (const [index, value] of ["Crew morning", "crew morning?"].entries()) {
    await assistant(page).getByRole("button", { name: "Add shortcut" }).click();
    await assistant(page).getByLabel("Phrase", { exact: true }).nth(index).fill(value);
  }
  await assistant(page).getByRole("button", { name: "Save settings" }).click();
  await expect(assistant(page).getByRole("alert")).toContainText(/unique phrase/i);
});

test("record the operator and rule revision with an approved decision", async ({ page }) => {
  await propose(page, "Remind me to check trailer tires", "check trailer tires");
  await controls(page).click();
  await expect(lastReply(page)).toContainText("Follow-up created.");
  await assistant(page).getByRole("button", { name: "History", exact: true }).click();
  const entry = assistant(page).getByRole("listitem").filter({ hasText: "check trailer tires" });
  await expect(entry).toContainText(/applied/i);
  await expect(entry).toContainText("Demo user");
  await expect(entry).toContainText("Rules v0");
});

test("choose the first record using the same phrase as voice chat", async ({ page }) => {
  await ask(page, "Unopened estimates");
  await expect(lastReply(page)).toContainText("Joan McAbee");
  const input = assistant(page).getByRole("textbox", { name: "Ask the CRM assistant" });
  await input.fill("Choose first");
  await input.press("Enter");
  await expect(page).toHaveURL(/invoices\/detail\?id=dd-11/);
});

test("open a reply from the assistant and clear its Needs reply badge", async ({ page }) => {
  await ask(page, "Which texts need a reply?");
  await lastReply(page).getByRole("link", { name: "Alice Brennan" }).click();
  const thread = page.getByRole("dialog", { name: "Alice Brennan" });
  await expect(thread.getByText("That looks great, when can you start?")).toBeVisible();
  await thread.getByRole("button", { name: "Dismiss Alice Brennan" }).click();
  await expect(page.getByRole("button", { name: "Needs reply · 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Alice Brennan/ })).toHaveCount(0);
});

test("use the assistant, payment lookup and attachment control on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await ask(page, "Is invoice 8906 paid?");
  await expect(lastReply(page)).toContainText("$342.00 balance");
  await expect(assistant(page).getByRole("button", { name: "Attach image" })).toBeInViewport();
  const bounds = await assistant(page).boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
});

test("reject a non-image with a clear file-format message", async ({ page }) => {
  await attachReceipt(page, { name: "receipt.txt", mimeType: "text/plain", buffer: Buffer.from("Sample") });
  await expect(assistant(page).getByRole("alert")).toContainText("JPG, PNG, or WebP");
  await expect(assistant(page).getByRole("button", { name: "Scan", exact: true })).toHaveCount(0);
});

test("remove a staged photo without running OCR or writing an expense", async ({ page }) => {
  const requests = [];
  page.on("request", (req) => { if (req.url().includes("/receipt-ocr/")) requests.push(req.url()); });
  await attachReceipt(page);
  await expect(assistant(page).getByText("hardware.png")).toBeVisible();
  await assistant(page).getByRole("button", { name: "Remove photo" }).click();
  await expect(assistant(page).getByText("hardware.png")).toHaveCount(0);
  await expect(assistant(page).getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  expect(requests).toEqual([]);
});

test("an unreadable photo leaves an editable receipt with no fabricated amount or date", async ({ page }) => {
  const sheet = await scanAndReview(page, await receiptPhoto(page, []));
  await expect(sheet.getByRole("textbox", { name: "Amount" })).toHaveValue("");
  await expect(sheet.getByLabel("Date paid")).toHaveValue("");
  await sheet.getByRole("button", { name: "Save expense" }).click();
  await expect(sheet.getByRole("alert")).toContainText("Enter how much it cost");
});

test("canceling the receipt review leaves expenses unchanged", async ({ page }) => {
  const sheet = await scanAndReview(page);
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await openAssistant(page);
  await ask(page, "Open expenses");
  await lastReply(page).getByRole("link", { name: "Expenses" }).click();
  await expect(page).toHaveURL(/\/expenses$/);
  await expect(page.getByText(/river hardware/i)).toHaveCount(0);
});

test("voice chat submits an on-device transcript and still requires a human confirmation", async ({ page }) => {
  await page.evaluate(() => {
    class LocalSpeech {
      static available({ processLocally }) { return Promise.resolve(processLocally ? "available" : "unavailable"); }
      get processLocally() { return this.local; }
      set processLocally(value) { this.local = value; }
      start() {
        if (!this.local) throw new Error("Speech recognition must stay local");
        queueMicrotask(() => {
          this.onresult({ results: [{ isFinal: true, 0: { transcript: "Remind me today to check the pump" } }] });
          this.onend();
        });
      }
      abort() {}
      stop() {}
    }
    Object.defineProperty(window, "SpeechRecognition", { value: LocalSpeech, configurable: true });
  });
  await assistant(page).getByRole("button", { name: "Voice chat", exact: true }).click();
  await expect(lastReply(page)).toContainText("check the pump");
  await expect(controls(page)).toHaveCount(0);
  await action(page, "check the pump").click();
  await expect(controls(page)).toBeVisible();
  await expect(assistant(page).getByText("Follow-up created.", { exact: true })).toHaveCount(0);
});
