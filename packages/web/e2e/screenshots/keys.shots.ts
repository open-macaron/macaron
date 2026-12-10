import { expect, test } from "../fixtures.ts";
import { shoot } from "./shoot.ts";

// The key page: each key's models, and replacing a key on its own endpoint.

test("key models", async ({ signIn }) => {
  const page = await signIn("defunkt");
  await page.goto("/settings/key");
  await expect(page.getByLabel("Model", { exact: true })).toBeVisible();
  await shoot(page, "key-page", { full: true });
  await page.getByLabel("plan", { exact: true }).selectOption({ label: "claude-opus-5-5" });
  await page.getByLabel("implement", { exact: true }).selectOption({ label: "claude-opus-5-5" });
  await page.getByLabel("review", { exact: true }).selectOption({ label: "rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4 (free, capped by tokens)" });
  await page.getByLabel("verify", { exact: true }).selectOption({ label: "rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4 (free, capped by tokens)" });
  await page.getByRole("button", { name: "Save models" }).click();
  await expect(page.getByText(`The models of "Personal" are saved`)).toBeVisible();
  await shoot(page, "key-models-saved");
});

test("key replace", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await page.getByRole("button", { name: "Add a key" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Work");
  await page.getByRole("dialog").getByLabel("API key").fill("sk-ant-api03-e2e-secret-value-1234");
  await page.getByRole("dialog").getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByText("••••••••1234")).toBeVisible();
  await page.getByRole("button", { name: "Replace" }).click();
  await shoot(page, "key-replace-dialog");
});

test("endpoint defaults", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/admin/endpoints");
  await page.getByRole("link", { name: "Anthropic API" }).click();
  await expect(page.getByLabel("Default model")).toBeVisible();
  await shoot(page, "endpoint-defaults", { full: true });
});
