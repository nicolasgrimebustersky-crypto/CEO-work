import { expect, test } from "@playwright/test";

const dialog = (page) => page.locator("dialog[open]");
const launcher = (page) => page.getByRole("button", { name: /What are we working on/ });

async function ask(page, request) {
  const input = dialog(page).getByRole("textbox", { name: "Ask the CRM assistant" });
  await input.fill(request);
  await input.press("Enter");
  const log = dialog(page).getByRole("log", { name: "Conversation" });
  const turn = log.locator(":scope > div").filter({ has: page.getByText(request, { exact: true }) }).last();
  await expect(turn).toBeVisible();
  const reply = turn.locator(":scope > div");
  return { reply, answer: reply.locator(":scope > p").first() };
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-09T15:00:00-05:00"));
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/Demo build\. Sign in with anything/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByText(/Demo data — nothing is saved/i).first()).toBeVisible();
  await launcher(page).click();
});

test("honestly answers a misspelled checkout question and links to equipment", async ({ page }) => {
  const { answer, reply } = await ask(page, "what tools are checke out right now");
  await expect(answer).toContainText(/checkout log|checkout tracking/i);
  await expect(answer).toContainText(/can.t verify|isn.t tracked|no checkout log/i);
  await expect(reply.getByRole("link", { name: /equipment/i })).toHaveAttribute("href", "/equipment");
});

test("answers mileage for this week using dates and trips saved on the ledger", async ({ page }) => {
  const { reply: navigation } = await ask(page, "Open mileage");
  await navigation.getByRole("link", { name: "Mileage", exact: true }).click();
  await expect(page).toHaveURL(/\/mileage$/);
  for (const [date, miles, reason] of [
    ["2026-12-09", "12.4", "Demo hardware trip this week"],
    ["2026-12-06", "75.6", "Demo supply trip last week"],
  ]) {
    await page.getByLabel("Miles", { exact: true }).fill(miles);
    await page.getByLabel("Date", { exact: true }).fill(date);
    await page.getByLabel("What for", { exact: true }).fill(reason);
    await page.getByRole("button", { name: "Log drive", exact: true }).click();
    await expect(page.getByText(reason, { exact: true })).toBeVisible();
  }
  await page.getByRole("link", { name: "Dashboard", exact: true }).first().click();
  await launcher(page).click();
  const { answer, reply } = await ask(page, "how many miles were logged this week");
  await expect(answer).toContainText(/12\.4 miles logged/);
  await expect(answer).toContainText(/1 trip, Dec 7–Dec 13, 2026/);
  await expect(answer).not.toContainText(/75\.6|88 miles/);
  await expect(reply.getByRole("link", { name: /mileage/i })).toHaveAttribute("href", "/mileage");
});
