/**
 * Writes a patch changeset for every package whose dependencies or base images moved since its last
 * release (.changeset/README.md). release.yml runs it on main just before changesets/action, which
 * turns the files into the Version Packages PR: they're never committed.
 */
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { describeBumps, parseLockfile, renderChangeset, type Lockfile } from "./dependency-changesets.ts";

const LOCKFILE = "pnpm-lock.yaml";
const Manifest = z.object({ name: z.string(), version: z.string() });

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

process.chdir(join(import.meta.dirname, ".."));

const tags = new Set(git("tag", "--list").split("\n"));
const packages = globSync("packages/*/package.json")
  .sort()
  .map((path) => {
    const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
    const { name, version } = Manifest.parse(manifest);
    return { name, directory: dirname(path), tag: `${name}@${version}` };
  });

// The push that merged the Version Packages PR: with a changeset pending, changesets/action would
// open the next PR instead of publishing this release (#92). What the release already ships needs
// none, and the next push to main finds the rest.
const unreleased = packages.filter(({ tag }) => !tags.has(tag));
if (unreleased.length > 0) {
  console.log(`about to be released: ${unreleased.map(({ tag }) => tag).join(", ")}; no changeset written`);
} else {
  const current = parseLockfile(readFileSync(LOCKFILE, "utf8"));
  const released = new Map<string, Lockfile>();
  for (const { name, directory, tag } of packages) {
    const commit = git("rev-parse", `refs/tags/${tag}^{commit}`).trim();
    const previous = released.get(commit) ?? parseLockfile(git("show", `${commit}:${LOCKFILE}`));
    released.set(commit, previous);

    const path = `${directory}/Containerfile`;
    const wasThere = git("ls-tree", "--name-only", commit, "--", path) !== "";
    const summary = describeBumps(
      { lockfile: previous, directory, containerfile: wasThere ? git("show", `${commit}:${path}`) : undefined },
      { lockfile: current, directory, containerfile: existsSync(path) ? readFileSync(path, "utf8") : undefined },
    );
    console.log(`${tag}: ${summary ?? "no dependency moved"}`);
    if (summary !== undefined) writeFileSync(`.changeset/dependencies-${basename(directory)}.md`, renderChangeset(name, summary));
  }
}
