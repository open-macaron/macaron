import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const KEY = "sk-ant-api03-e2e-secret-value-1234";
const OTHER = "sk-ant-api03-e2e-secret-value-5678";
const WRONG = "sk-ant-api03-wrong-secret-value-9999";

/** Adds a key through its dialog, and waits for it to be saved. */
async function addKey(page: Page, name: string, key: string): Promise<void> {
  await page.getByRole("button", { name: "Add a key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("API key").fill(key);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByText(`Your key "${name}" is saved`)).toBeVisible();
  await expect(dialog).toHaveCount(0);
}

test("a user saves a key: validation, a refusal from the endpoint, then success; the key never comes back", async ({ signIn }) => {
  const page = await signIn("octocat");
  const bodies: string[] = [];
  page.on("response", (response) => {
    void response.text().then((text) => bodies.push(text), () => undefined);
  });
  await page.goto("/settings/key");
  await expect(page.getByText("No key yet")).toBeVisible();
  await page.getByRole("button", { name: "Add a key" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Endpoint")).toHaveValue(/[0-9a-f-]{36}/);

  await dialog.getByLabel("Name").fill("@octocat");
  await dialog.getByLabel("API key").fill("short");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(dialog.getByText("Letters, digits, spaces, dots, dashes and underscores only.")).toBeVisible();
  await expect(dialog.getByText("Paste the whole key: this is too short.")).toBeVisible();

  await dialog.getByLabel("Name").fill("Personal");
  await dialog.getByLabel("API key").fill(WRONG);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(dialog.getByText("Anthropic API refused this key (HTTP 401).", { exact: false })).toBeVisible();

  await dialog.getByLabel("API key").fill(KEY);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByText(`Your key "Personal" is saved`)).toBeVisible();
  await expect(page.getByText("Anthropic API doesn't list every model the bot uses")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("••••••••1234")).toBeVisible();
  await expect(page.getByText("Valid", { exact: true })).toBeVisible();
  // The first key is the default.
  await expect(page.getByText("Default", { exact: true })).toBeVisible();

  const history = page.getByRole("table");
  await expect(history.getByRole("row", { name: /Saved/ })).toContainText(/Personal\s*…1234/);
  await expect(history.getByRole("row", { name: /Refused by the endpoint/ })).toContainText("…9999");

  // Neither key ever travels back to the browser: not in the form's answers, not in the page.
  await page.reload();
  await expect(page.getByText("••••••••1234")).toBeVisible();
  expect(bodies.join("\n")).not.toContain(KEY);
  expect(bodies.join("\n")).not.toContain(WRONG);
  expect(await page.content()).not.toContain(KEY);
});

test("a user deletes their only key after a warning", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await addKey(page, "Personal", KEY);

  await page.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText(`Delete your key "Personal", ending in 1234?`)).toBeVisible();
  await expect(confirm.getByText("It's your only key")).toBeVisible();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(`Your key "Personal" is deleted`)).toBeVisible();
  await expect(page.getByText("No key yet")).toBeVisible();
  await expect(page.getByRole("table").getByRole("row", { name: /Deleted/ })).toContainText("…1234");
});

test("a second key pays for a repository; deleting it warns that the default takes over", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await addKey(page, "Personal", KEY);
  await addKey(page, "Work", OTHER);
  const work = page.locator("[data-slot=card]", { has: page.getByText("••••••••5678") });
  await expect(work.getByText("Nothing yet")).toBeVisible();

  // An organisation, and a repository of it: lowercase, as GitHub names aren't case-sensitive.
  await page.getByLabel("Organisation or repository").fill("not a repo/");
  await page.getByRole("button", { name: "Set key" }).click();
  await expect(page.getByText("Enter an organisation (podman-desktop) or a repository (podman-desktop/extension-bootc).")).toBeVisible();
  await page.getByLabel("Organisation or repository").fill("Podman-Desktop");
  await page.getByLabel("Key", { exact: true }).selectOption({ label: "Work" });
  await page.getByRole("button", { name: "Set key" }).click();
  await expect(page.getByText("podman-desktop is billed to the key you chose")).toBeVisible();
  await page.getByLabel("Organisation or repository").fill("podman-desktop/extension-bootc");
  await page.getByLabel("Key", { exact: true }).selectOption({ label: "Personal" });
  await page.getByRole("button", { name: "Set key" }).click();
  const targets = page.getByRole("table").first();
  await expect(targets.getByRole("row", { name: /podman-desktop\/extension-bootc/ })).toContainText("Personal");
  await expect(targets.getByRole("row", { name: /^podman-desktop Work/ })).toBeVisible();
  await expect(work.getByText("podman-desktop", { exact: true })).toBeVisible();

  // Removing one sends it back to the default.
  await targets.getByRole("button", { name: "Remove podman-desktop/extension-bootc" }).click();
  await expect(page.getByText(`podman-desktop/extension-bootc is billed to your default key "Personal"`)).toBeVisible();

  await work.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText(`Your default key "Personal" will pay for`)).toBeVisible();
  await expect(confirm.getByText("podman-desktop", { exact: true })).toBeVisible();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(`Your key "Work" is deleted`)).toBeVisible();
  await expect(page.getByRole("table").getByRole("row", { name: /Deleted/ }).first()).toContainText("podman-desktop fall back to the default key");
});

test("a user makes another key the default; deleting the default warns that none will be left", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await addKey(page, "Personal", KEY);
  await addKey(page, "Work", OTHER);
  await page.getByRole("button", { name: "Make default" }).click();
  await expect(page.getByText(`"Work" is your default key`)).toBeVisible();
  // The default comes first.
  await expect(page.locator("[data-slot=card-title]").first()).toHaveText(/Work\s*Default/);

  const work = page.locator("[data-slot=card]", { has: page.getByText("••••••••5678") });
  await work.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("alertdialog").getByText("It's your default key")).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("You have no default key")).toBeVisible();
  await page.goto("/");
  await expect(page.getByText("None of your keys is the default", { exact: false })).toBeVisible();
});

test("a user replaces a key's secret; its name, default and caps stay", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await addKey(page, "Personal", KEY);
  await page.getByLabel("Monthly cap of Personal in dollars").fill("25");
  await page.getByRole("button", { name: "Save cap" }).click();
  await expect(page.getByText("of $25.00")).toBeVisible();

  await page.getByRole("button", { name: "Replace" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(`Replace your key "Personal"`)).toBeVisible();
  await dialog.getByLabel("API key").fill(WRONG);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(dialog.getByText("Anthropic API refused this key (HTTP 401).", { exact: false })).toBeVisible();
  await dialog.getByLabel("API key").fill(OTHER);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByText(`Your key "Personal" is replaced`)).toBeVisible();
  await expect(page.getByText("••••••••5678")).toBeVisible();
  await expect(page.getByText("Default", { exact: true })).toBeVisible();
  await expect(page.getByText("of $25.00")).toBeVisible();
  await expect(page.getByRole("table").getByRole("row", { name: /Replaced/ })).toContainText("replaces the key ending in 1234");
});

test("a key saved while there's no default says it becomes the default", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await addKey(page, "Personal", KEY);
  await addKey(page, "Work", OTHER);
  const personal = page.locator("[data-slot=card]", { has: page.getByText("••••••••1234") });
  await personal.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("You have no default key")).toBeVisible();
  await page.getByRole("button", { name: "Add a key" }).click();
  await expect(page.getByRole("dialog").getByText("You have no default key, so this one becomes it", { exact: false })).toBeVisible();
});

test("a sign-in older than 10 minutes must be renewed before saving a key", async ({ signIn }) => {
  const page = await signIn("defunkt");
  await page.goto("/settings/key");
  await page.getByRole("button", { name: "Add a key" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Confirm it's you")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Sign in again" })).toBeVisible();
  await expect(dialog.getByLabel("API key")).toHaveCount(0);
});

test("the overview says the bot can't run without a key, until one is saved", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/");
  await expect(page.getByText("The bot can't run for you yet")).toBeVisible();
  await page.getByRole("link", { name: "Set up your keys" }).click();
  await expect(page).toHaveURL(/\/settings\/key$/);
  await addKey(page, "Personal", KEY);
  await page.goto("/");
  await expect(page.getByText("Spend this month")).toBeVisible();
  await expect(page.getByText("The bot can't run for you yet")).toHaveCount(0);
});

test("a user sets a key's monthly cap, sees how much of it is used, and clears it", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await addKey(page, "Personal", KEY);
  const cap = page.getByLabel("Monthly cap of Personal in dollars");
  await expect(page.getByText("No cap", { exact: true })).toBeVisible();

  await cap.fill("0");
  await page.getByRole("button", { name: "Save cap" }).click();
  await expect(page.getByText("A cap is above $0: clear the field for no cap.")).toBeVisible();

  await cap.fill("50");
  await page.getByRole("button", { name: "Save cap" }).click();
  await expect(page.getByText(`The monthly cap of "Personal" is $50.00`)).toBeVisible();
  await expect(page.getByText("of $50.00")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Share of the monthly cap of Personal used" })).toBeVisible();

  await page.goto("/");
  await expect(page.getByText(`The bar is your default key "Personal" against its $50.00 monthly cap.`, { exact: false })).toBeVisible();

  await page.goto("/settings/key");
  await page.getByLabel("Monthly cap of Personal in dollars").fill("");
  await page.getByRole("button", { name: "Save cap" }).click();
  await expect(page.getByText(`The monthly cap of "Personal" is cleared`)).toBeVisible();
  await expect(page.getByText("No cap", { exact: true })).toBeVisible();
});

test("a key starts with a token cap for free models, which its owner changes and clears", async ({ signIn }) => {
  const page = await signIn("octocat");
  await page.goto("/settings/key");
  await addKey(page, "Personal", KEY);
  const cap = page.getByLabel("Monthly token cap of Personal in millions of tokens");
  // Every key starts at the default, in millions of tokens.
  await expect(page.getByText("of 500M")).toBeVisible();
  await expect(cap).toHaveValue("500");
  await expect(page.getByRole("progressbar", { name: "Share of the monthly token cap of Personal used" })).toBeVisible();

  await cap.fill("0");
  await page.getByRole("button", { name: "Save token cap" }).click();
  await expect(page.getByText("A cap is above 0 tokens: clear the field for no cap.")).toBeVisible();

  await cap.fill("200");
  await page.getByRole("button", { name: "Save token cap" }).click();
  await expect(page.getByText(`The monthly token cap of "Personal" is 200M tokens`)).toBeVisible();
  await expect(page.getByText("of 200M")).toBeVisible();

  await cap.fill("");
  await page.getByRole("button", { name: "Save token cap" }).click();
  await expect(page.getByText(`The monthly token cap of "Personal" is cleared`)).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Share of the monthly token cap of Personal used" })).toBeHidden();
});

test("a user picks the models a key's runs use, per command too, blank keeping the endpoint's defaults", async ({ signIn }) => {
  const page = await signIn("defunkt");
  await page.goto("/settings/key");
  const model = page.getByLabel("Model", { exact: true });
  const fast = page.getByLabel("Fast model");
  const command = (name: string) => page.getByLabel(name, { exact: true });
  // What the key's endpoint offers, beside its defaults.
  await expect(model.locator("option")).toHaveText([
    "Endpoint default (claude-sonnet-5-5)",
    "claude-haiku-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4 (free, capped by tokens)",
  ]);
  await expect(fast.locator("option").first()).toHaveText("Endpoint default (claude-haiku-5-5)");
  await expect(command("review").locator("option").first()).toHaveText("Same as the model");

  await command("plan").selectOption({ label: "claude-opus-5-5" });
  await command("implement").selectOption({ label: "claude-opus-5-5" });
  await command("review").selectOption({ label: "rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4 (free, capped by tokens)" });
  await command("verify").selectOption({ label: "rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4 (free, capped by tokens)" });
  await page.getByRole("button", { name: "Save models" }).click();
  await expect(page.getByText(`The models of "Personal" are saved`)).toBeVisible();
  await page.reload();
  await expect(model).toHaveValue("");
  await expect(command("implement").locator("option:checked")).toHaveText("claude-opus-5-5");
  await expect(command("verify").locator("option:checked")).toHaveText("rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4 (free, capped by tokens)");
  await expect(command("triage")).toHaveValue("");

  // Blank again: the key's model.
  for (const name of ["plan", "implement", "review", "verify"]) await command(name).selectOption("");
  await page.getByRole("button", { name: "Save models" }).click();
  await expect(page.getByText(`The models of "Personal" are saved`)).toBeVisible();
  await page.reload();
  await expect(command("review")).toHaveValue("");
});
