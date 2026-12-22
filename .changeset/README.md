# Changesets

Every package is versioned with [Changesets](https://changesets.dev). A pull request that changes a package adds a changeset with `pnpm changeset`: a small markdown file under this folder, naming the packages, the bump (patch, minor or major) and a summary for the changelog. A change with nothing to release says so with `pnpm changeset --empty`. CI (`changeset status`) fails a PR that changes a package without either.

On `main`, `release.yml` collects the changesets into one "Version Packages" pull request: it bumps the versions, writes each package's `CHANGELOG.md`, and bumps the packages that depend on a released one. That pull request merges itself once CI is green (auto-merge), and that merge is the release: a merged changeset ships within minutes. To hold a release, disable auto-merge on it.

- Every package is private: changesets tags each released version (`@open-macaron/<package>@<version>`) and writes its GitHub release. npm is untouched.
- `release.yml` then builds what was released: the controller image, the agent-cli, knowledge-cli and config-cli bundles, and `@open-macaron/review` on npm (once the repository variable `NPM_PUBLISH` is `true`).

Dependabot's PRs carry no changeset, and need none. On each push to `main`, `release.yml` runs `scripts/write-dependency-changesets.ts`, which compares `pnpm-lock.yaml` and the Containerfiles with each package's last release tag. It writes a patch changeset for every package that names a bumped dependency, that ships a bumped transitive one, or whose Containerfile has a new base image. Actions and root-only bumps give nothing. The files are never committed: the bumps show in the "Version Packages" pull request.

- To see what is pending, run the script locally (`git fetch --tags` first), and don't commit what it writes.
- When a bump deserves more than a patch, or a better changelog entry, add a changeset by hand on its PR: the highest bump wins. Pushing to a Dependabot PR stops its rebases; `@dependabot recreate` starts over.
- An empty changeset doesn't hold a dependency bump back.
- Nothing is written on the push that releases: a changeset there would open the next release instead of publishing this one (#92). A bump merged at that very moment is picked up by the next push to `main`.
- It isn't done on the PR because that takes `pull_request_target` with the release app's key in reach, which GitHub blocks by default on public repositories (#315).

See docs/DEPLOYMENT.md §1.
