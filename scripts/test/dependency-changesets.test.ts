import { describe, expect, it } from "vitest";
import { describeBumps, parseLockfile, renderChangeset, type PackageState } from "../dependency-changesets.ts";

interface Versions {
  readonly auth?: string;
  readonly jose?: string;
  readonly vitest?: string;
  readonly msw?: string;
  readonly image?: string;
}

/** A controller with a runtime dependency, its transitive one, a peer from the root, and a development one. */
function controller({ auth = "1.0.0", jose = "6.0.0", vitest = "5.0.0", msw = "3.0.0", image = "aa" }: Versions = {}): PackageState {
  const lockfile = parseLockfile(`---
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm: { specifier: 12.0.0, version: 12.0.0 }
---
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      vitest: { specifier: 'catalog:', version: ${vitest} }
  packages/controller:
    dependencies:
      '@open-macaron/contracts': { specifier: 'workspace:*', version: link:../contracts }
      better-auth: { specifier: 'catalog:', version: ${auth}(vitest@${vitest}) }
    devDependencies:
      msw: { specifier: 'catalog:', version: ${msw} }
packages:
  better-auth@${auth}: { peerDependencies: { vitest: '*' } }
  jose@${jose}: {}
  msw@${msw}: {}
  vitest@${vitest}: {}
snapshots:
  better-auth@${auth}(vitest@${vitest}):
    dependencies: { jose: ${jose} }
    optionalDependencies: { vitest: ${vitest} }
  jose@${jose}: {}
  msw@${msw}: {}
  vitest@${vitest}: {}
`);
  const containerfile = `FROM quay.io/node:24-builder@sha256:${image} AS build\nRUN true\nFROM quay.io/node:24@sha256:${image}\n`;
  return { lockfile, directory: "packages/controller", containerfile };
}

describe("describeBumps", () => {
  it("finds nothing when nothing moved", () => {
    expect(describeBumps(controller(), controller())).toBeUndefined();
  });

  it("names every direct bump, development ones included", () => {
    expect(describeBumps(controller(), controller({ auth: "1.0.1", msw: "3.0.1" }))).toBe("Bump `better-auth` (1.0.0 → 1.0.1), `msw` (3.0.0 → 3.0.1).");
  });

  it("leaves a direct bump's own dependencies out", () => {
    expect(describeBumps(controller(), controller({ auth: "1.0.1", jose: "6.0.1" }))).toBe("Bump `better-auth` (1.0.0 → 1.0.1).");
  });

  it("finds a transitive bump, which only the lockfile shows", () => {
    expect(describeBumps(controller(), controller({ jose: "6.0.1" }))).toBe("Bump `jose` (transitive, 6.0.1).");
  });

  it("ignores the root's tooling, even as a dependency's peer", () => {
    expect(describeBumps(controller(), controller({ vitest: "5.0.1" }))).toBeUndefined();
  });

  it("names a base image once per tag", () => {
    expect(describeBumps(controller(), controller({ image: "bb" }))).toBe("Bump `quay.io/node:24-builder` (new digest), `quay.io/node:24` (new digest).");
  });

  it("follows the development dependencies of a package that declares no other", () => {
    const web = (cookie: string): PackageState => ({
      directory: "packages/web",
      lockfile: parseLockfile(`
importers:
  packages/web:
    devDependencies:
      kit: { specifier: 'catalog:', version: 3.0.0 }
snapshots:
  kit@3.0.0: { dependencies: { cookie: ${cookie} } }
  cookie@${cookie}: {}
`),
    });
    expect(describeBumps(web("1.0.0"), web("1.0.1"))).toBe("Bump `cookie` (transitive, 1.0.1).");
  });

  it("refuses a package the lockfile doesn't know", () => {
    expect(() => describeBumps(controller(), { ...controller(), directory: "packages/unknown" })).toThrow("packages/unknown is not in pnpm-lock.yaml");
  });
});

describe("renderChangeset", () => {
  it("releases a patch", () => {
    expect(renderChangeset("@open-macaron/web", "Bump `vite` (8.0.0 → 8.0.1).")).toBe('---\n"@open-macaron/web": patch\n---\n\nBump `vite` (8.0.0 → 8.0.1).\n');
  });
});
