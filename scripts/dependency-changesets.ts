import { parseAllDocuments } from "yaml";
import { z } from "zod";

const Edges = z.record(z.string(), z.string()).default({});
const Resolved = z.record(z.string(), z.object({ version: z.string() })).default({});

const Lockfile = z.object({
  importers: z.record(
    z.string(),
    z.object({ dependencies: Resolved, devDependencies: Resolved, optionalDependencies: Resolved }),
  ),
  packages: z.record(z.string(), z.object({ peerDependencies: Edges })).default({}),
  snapshots: z.record(z.string(), z.object({ dependencies: Edges, optionalDependencies: Edges })).default({}),
});
export type Lockfile = z.infer<typeof Lockfile>;

/** pnpm writes its own dependencies as a first YAML document: the workspace's lockfile is the last. */
export function parseLockfile(text: string): Lockfile {
  const document: unknown = parseAllDocuments(text).at(-1)?.toJS();
  return Lockfile.parse(document);
}

/** What a package is built from, at one commit. */
export interface PackageState {
  readonly lockfile: Lockfile;
  /** Its folder, as the lockfile names it: `packages/controller`. */
  readonly directory: string;
  /** Its Containerfile, for a package that ships as an image. */
  readonly containerfile?: string | undefined;
}

/** `1.7.31(zod@4.6.7)` → `1.7.31`: a peer's bump alone isn't one of the package that names it. */
function withoutPeers(version: string): string {
  const peers = version.indexOf("(");
  return peers === -1 ? version : version.slice(0, peers);
}

/** Workspace packages are left out: changesets bumps the dependents of a released package itself. */
function external(dependencies: z.infer<typeof Resolved>): Map<string, string> {
  return new Map(
    Object.entries(dependencies)
      .filter(([, { version }]) => !version.startsWith("link:"))
      .map(([name, { version }]) => [name, version]),
  );
}

function importer({ lockfile, directory }: PackageState): Lockfile["importers"][string] {
  const found = lockfile.importers[directory];
  if (found === undefined) throw new Error(`${directory} is not in pnpm-lock.yaml`);
  return found;
}

/** Every dependency a package names, development ones included: they bundle or generate what it ships. */
function direct(state: PackageState): Map<string, string> {
  const { dependencies, devDependencies, optionalDependencies } = importer(state);
  return new Map([...external(devDependencies), ...external(optionalDependencies), ...external(dependencies)]);
}

/**
 * Every `name@version` a package ships. The web app bundles its dependencies and declares them all
 * as development ones, so a package without any other is taken to ship those. Peers aren't
 * followed: they'd reach the root's tooling (better-auth names vitest as one).
 */
function shipped(state: PackageState): Set<string> {
  const { lockfile } = state;
  const { dependencies, devDependencies, optionalDependencies } = importer(state);
  const runtime = new Map([...external(dependencies), ...external(optionalDependencies)]);
  const pending = [...(runtime.size > 0 ? runtime : external(devDependencies))];
  const seen = new Set<string>();
  const found = new Set<string>();
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [name, version] = next;
    // An aliased dependency's version is the real package's key.
    const key = `${name}@${version}` in lockfile.snapshots ? `${name}@${version}` : version;
    if (seen.has(key)) continue;
    seen.add(key);
    const snapshot = lockfile.snapshots[key];
    if (snapshot === undefined) throw new Error(`${name}@${version} is not in pnpm-lock.yaml's snapshots`);
    const id = withoutPeers(key);
    found.add(id);
    const peers = lockfile.packages[id]?.peerDependencies ?? {};
    for (const edge of Object.entries({ ...snapshot.dependencies, ...snapshot.optionalDependencies })) {
      if (!(edge[0] in peers) && !edge[1].startsWith("link:")) pending.push(edge);
    }
  }
  return found;
}

function baseImages(containerfile = ""): Set<string> {
  return new Set([...containerfile.matchAll(/^FROM\s+(\S+@sha256:[0-9a-f]+)/gm)].map(([, image = ""]) => image));
}

/**
 * The changelog's entry for the dependencies that moved between two commits, or undefined when none
 * did. One added or removed is left out: that takes an edit of package.json, whose PR carries its
 * own changeset.
 */
export function describeBumps(before: PackageState, after: PackageState): string | undefined {
  const bumps: string[] = [];

  const previousVersions = direct(before);
  for (const [name, resolved] of direct(after)) {
    const previous = previousVersions.get(name);
    if (previous === undefined) continue;
    const [from, to] = [withoutPeers(previous), withoutPeers(resolved)];
    if (from !== to) bumps.push(`\`${name}\` (${from} → ${to})`);
  }

  // Named only when nothing else explains them: a direct bump brings its own along.
  if (bumps.length === 0) {
    const previous = shipped(before);
    const name = (id: string): string => id.slice(0, id.lastIndexOf("@"));
    const previousNames = new Set([...previous].map(name));
    for (const id of shipped(after)) {
      if (!previous.has(id) && previousNames.has(name(id))) bumps.push(`\`${name(id)}\` (transitive, ${id.slice(id.lastIndexOf("@") + 1)})`);
    }
  }

  const previousImages = baseImages(before.containerfile);
  const images = [...baseImages(after.containerfile)].filter((image) => !previousImages.has(image));
  for (const image of new Set(images.map((reference) => reference.slice(0, reference.indexOf("@"))))) {
    bumps.push(`\`${image}\` (new digest)`);
  }

  return bumps.length === 0 ? undefined : `Bump ${bumps.sort().join(", ")}.`;
}

/** A changeset file releasing a patch of one package. */
export function renderChangeset(packageName: string, summary: string): string {
  return `---\n${JSON.stringify(packageName)}: patch\n---\n\n${summary}\n`;
}
