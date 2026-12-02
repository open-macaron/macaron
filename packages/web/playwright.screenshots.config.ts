import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

/**
 * Screenshots of the screens a pull request changes, for its review (`pnpm screenshots`): the same
 * topology as the end-to-end tests, the fake controller's data only, written to `screenshots/`.
 */
export default defineConfig({
  ...base,
  testDir: "e2e/screenshots",
  testMatch: "*.shots.ts",
  testIgnore: [],
});
