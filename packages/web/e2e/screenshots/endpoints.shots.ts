import { expect, test } from "../fixtures.ts";
import { shoot } from "./shoot.ts";

// The admin's endpoint screens: the list, approving one with its pricing, an endpoint's catalog.

const PRICING = {
  name: "pricing.json",
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      "claude-sonnet-5-5": { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5, cache_read_input_token_cost: 3e-7, supports_vision: true },
      "claude-haiku-5-5": { input_cost_per_token: 1e-6, output_cost_per_token: 5e-6, supports_vision: true },
      "internal-free": { free: true, max_run_tokens: 50_000_000, input_cost_per_token: 0, output_cost_per_token: 0 },
      forgotten: { input_cost_per_token: 0, output_cost_per_token: 0 },
    }),
  ),
};

test("endpoints", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/admin/endpoints");
  await expect(page.getByRole("link", { name: "Anthropic API" })).toBeVisible();
  await shoot(page, "endpoints-list");

  await page.getByRole("button", { name: "Approve endpoint" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Company gateway");
  await dialog.getByLabel("Base URL").fill("https://gateway.example.com");
  await dialog.getByLabel(/Pricing note/).fill("Billed by the company at a negotiated rate.");
  await dialog.getByLabel("Models and prices").setInputFiles(PRICING);
  await shoot(page, "endpoints-approve-dialog");
  await dialog.getByLabel("Models and prices").setInputFiles({ name: "pricing.json", mimeType: "application/json", buffer: Buffer.from("not json") });
  await dialog.getByRole("button", { name: "Approve" }).click();
  await expect(dialog.getByText("This file isn't JSON", { exact: false })).toBeVisible();
  await shoot(page, "endpoints-approve-refused");
  await dialog.getByLabel("Models and prices").setInputFiles(PRICING);
  await dialog.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Company gateway is approved")).toBeVisible();

  await page.getByRole("link", { name: "Company gateway" }).click();
  await expect(page.getByRole("row", { name: /forgotten/ })).toBeVisible();
  await shoot(page, "endpoint-catalog-new", { full: true });

  await page.goto("/admin/endpoints");
  await page.getByRole("link", { name: "Anthropic API" }).click();
  await expect(page.getByRole("row", { name: /claude-sonnet-5-5/ })).toBeVisible();
  await shoot(page, "endpoint-catalog-seeded", { full: true });
  await page.getByRole("button", { name: "Upload pricing" }).click();
  await page.getByRole("dialog").getByLabel("pricing.json").setInputFiles(PRICING);
  await shoot(page, "endpoint-upload-dialog");
  await page.getByRole("dialog").getByRole("button", { name: "Upload" }).click();
  await expect(page.getByText("Anthropic API's prices are updated")).toBeVisible();
  await shoot(page, "endpoint-catalog-after-upload", { full: true });
});
