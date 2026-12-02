import { join } from "node:path";
import type { Page } from "@playwright/test";

/** Where `pnpm screenshots` writes, git-ignored: the reviewer's copy goes to the pull request. */
const DIRECTORY = join(import.meta.dirname, "../../screenshots");

/** The page as a reviewer sees it, once fonts and transitions settled; `full` for the whole page. */
export async function shoot(page: Page, name: string, options: { readonly full?: boolean } = {}): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(DIRECTORY, `${name}.png`), fullPage: options.full ?? false, animations: "disabled" });
}
