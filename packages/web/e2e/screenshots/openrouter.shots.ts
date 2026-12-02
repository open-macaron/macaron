import { expect, test } from "../fixtures.ts";
import { shoot } from "./shoot.ts";

// OpenRouter: approving it, its catalog from the public list, offering models through the filter, a sync's report.

test("openrouter", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/admin/endpoints");
  await page.getByRole("button", { name: "Approve endpoint" }).click();
  const dialog = page.getByRole("dialog");
  await shoot(page, "approve-generic-tab");
  await dialog.getByRole("tab", { name: "OpenRouter" }).click();
  await dialog.getByLabel("Name").fill("OpenRouter");
  await dialog.getByLabel(/Pricing note/).fill("Billed by OpenRouter to each user's own account.");
  await shoot(page, "approve-openrouter-tab");
  await dialog.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("OpenRouter is approved")).toBeVisible();
  await shoot(page, "endpoints-list-with-openrouter");

  await page.getByRole("link", { name: "OpenRouter" }).click();
  await expect(page.getByText("0 of 14 offered")).toBeVisible();
  await shoot(page, "openrouter-catalog-new", { full: true });

  await page.getByRole("checkbox", { name: "Offer anthropic:claude-sonnet-5.5" }).click();
  await page.getByRole("checkbox", { name: "Offer anthropic:claude-opus-5.5" }).click();
  await page.getByLabel("Filter models").fill("deepseek");
  await page.getByRole("checkbox", { name: "Offer deepseek:deepseek-v4-flash" }).click();
  await shoot(page, "openrouter-catalog-filtered", { full: true });
  await page.getByRole("button", { name: "Save offered models" }).click();
  await expect(page.getByText("OpenRouter offers 3 models")).toBeVisible();

  await page.getByLabel("Filter models").fill("");
  await page.getByRole("button", { name: "Sync now" }).click();
  await page.getByRole("button", { name: "Why some models have no price" }).click();
  await expect(page.getByText("it charges for image, which the gateway can't bill")).toBeVisible();
  await shoot(page, "openrouter-sync-report", { full: true });
});
