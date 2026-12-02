# macaron-bot — supply chain and deployment

Everything here is public: the repo, the images and the manifests. So no secret ever lives in git or in GitHub. Production runs in an OpenShift namespace. An operator applies a clean checkout of `main` from their machine with `oc`, and GitHub never gets a credential to the cluster.

```mermaid
flowchart LR
  subgraph GH["GitHub (open-macaron/macaron)"]
    CI["ci.yml<br/>typecheck, lint, tests, drift"] --> MAIN["main"]
    MAIN --> VP["Version Packages PR<br/>(changesets, merges itself once CI is green)"]
    VP --> REL["release.yml<br/>tags, releases, controller and web images :version and :latest<br/>build provenance attestation"]
  end
  REL -->|"ghcr.io/open-macaron/controller:latest"| IS
  REL -->|"ghcr.io/open-macaron/web:latest"| ISW
  DEP["operator machine<br/>deploy.sh: manifests, Bifrost, nginx, Postgres"] -.->|oc| NS
  CFG["open-macaron/config<br/>owner-approved merge → Pages v1/config.json"] -->|"deployment_status webhook, then fetch"| Ctl
  GHW[GitHub webhooks] -->|443| Route
  R[Actions runners] -->|443| Route
  U[Users' browsers] -->|443| Route
  subgraph NS["OpenShift namespace (restricted-v2, default-deny NetworkPolicies)"]
    IS["ImageStream macaron-controller:latest<br/>scheduled import"] -->|image trigger| Ctl
    ISW["ImageStream macaron-web:latest<br/>scheduled import"] -->|image trigger| Web
    Route["Route macaron<br/>edge TLS, HTTP → HTTPS"] --> Edge["macaron-edge (nginx)<br/>exact routes, body limits, 404 otherwise"]
    Edge --> Ctl["macaron-controller"]
    Edge --> Bf["macaron-bifrost<br/>three LLM routes only"]
    Edge -->|"every other path"| Web["macaron-web<br/>SvelteKit, no credential"]
    Web -->|Service| Ctl
    Ctl -->|admin API| Bf
    Ctl -->|TLS verify-full| PG[("macaron-postgres<br/>StatefulSet")]
    Bf -->|TLS| PG
    Dump["CronJob macaron-pg-dump<br/>nightly, 30 days"] -->|TLS verify-full| PG
  end
```

Until 2026-10-21 production ran on a Fedora VPS with rootful Podman quadlets. It was migrated (#24): the databases were streamed over, the webhook was repointed, and the VPS was wiped and decommissioned. Its files are in git history before that date.

## 1. Image build (`release.yml`, `packages/controller/Containerfile`, `packages/web/Containerfile`)

- **Containerfile.** It builds on `quay.io/hummingbird/nodejs:24-builder` and runs on `quay.io/hummingbird/nodejs:24`, both pinned by digest: Red Hat's hardened images, non-root (UID 65532), which got the fix for CVE-2026-111497 (Node2Shell) before UBI's `nodejs-24` did.
- **What the build does:** `pnpm install --frozen-lockfile`, `pnpm build`, then `pnpm deploy --prod` into `/opt/app`. The runtime image only gets that folder and runs as a non-root user, which also works with OpenShift's random UIDs (group 0).
- **Release:** versions and changelogs are managed with [Changesets](https://changesets.dev) (.changeset/README.md). Merging the "Version Packages" PR that `release.yml` keeps up to date releases every package it bumps. changesets tags it (`@open-macaron/<package>@<version>`) and writes its GitHub release, then `release.yml` builds what was released:
  - **Controller:** buildah pushes `ghcr.io/open-macaron/controller:<version>`, `:sha-<commit>` and `:latest`.
  - **agent-cli, knowledge-cli and config-cli:** the bundles are attached to their release.
  - **`@open-macaron/review`:** published to npm.
  
  `actions/attest-build-provenance` attaches SLSA provenance to each artifact, signed by Sigstore through GitHub OIDC with no long-lived key.
- **Workflow permissions:** top level `permissions: {}`. Each release job gets only what it needs: `contents: write` and `pull-requests: write` to version and tag, `packages: write` for the image, `id-token: write` and `attestations: write` to attest (and to publish to npm).
- **Controller rollout:** production follows `ghcr.io/open-macaron/controller:latest` through the `macaron-controller` ImageStream (§2), so a controller release reaches the cluster without a pin or a deploy, within the scheduled import's interval. To roll out sooner, import it now: `oc import-image macaron-controller:latest`. The cluster doesn't verify the image's signature yet: OpenShift's `ImagePolicy` can't match a GitHub workflow's keyless signature (#35). Verify a digest by hand with `gh attestation verify oci://ghcr.io/open-macaron/controller@<digest> --signer-workflow open-macaron/macaron/.github/workflows/release.yml --source-ref refs/heads/main`.
- **Verification before pinning** (the CLI bundles, which downstream repositories pin by URL and sha256): `gh attestation verify <file> --signer-workflow open-macaron/macaron/.github/workflows/release.yml --source-ref refs/heads/main`.
- **Other images:** Bifrost (`docker.io/maximhq/bifrost`), Postgres (`registry.redhat.io/rhel10/postgresql-18`) and nginx (`registry.access.redhat.com/ubi10/nginx-126`) are pinned by digest in their manifests too.

## 2. Manifests (`deploy/openshift/`)

| File | What |
|---|---|
| `kustomization.yaml` | The resources, and ConfigMaps generated from `postgres/`, `edge/` and `deploy/bifrost/`. A content hash in each name rolls the pods when a file changes. No namespace: the scripts take it from `MACARON_NAMESPACE` |
| `postgres.yaml` | Red Hat's `rhel10/postgresql-18` as a single-replica StatefulSet on a `gp3-csi` volume. The cluster runs no Postgres operator: a test `PostgresCluster` was never reconciled |
| `postgres/macaron.sh` | Start hook, run on every start: the `bifrost` role and database, `CONNECT` revoked from PUBLIC, `pg_hba` restricted to `hostssl … scram-sha-256` |
| `postgres/macaron.conf` | TLS with the Service's serving certificate (issued and rotated by OpenShift's service CA), logs to stderr |
| `backup.yaml` | Nightly `pg_dump` of both databases, each by its owner, to the `macaron-backups` volume, kept 30 days. Each completed dump is recorded in the `database_backups` table, which the controller checks before migrating (§5) |
| `bifrost.yaml` | An initContainer renders `config.json` with `deploy/bifrost/render-config.sh` (`PG_SSL_MODE=require`; no provider and no LLM key: each run adds its payer's key). `Recreate`: never two instances charging the same keys |
| `controller-imagestream.yaml` | `macaron-controller:latest`, following `ghcr.io/open-macaron/controller:latest` with a scheduled import (the cluster's interval, about 15 minutes), pulled from ghcr.io by digest. The controller Deployment's `image.openshift.io/triggers` annotation rolls it out on each new digest |
| `web-imagestream.yaml`, `web.yaml` | The web app (`packages/web`) follows `ghcr.io/open-macaron/web:latest` the same way. It holds no credential and reaches only the controller's Service (`CONTROLLER_URL`). It trusts the router and the edge for the protocol and the client address (`PROTOCOL_HEADER`, `ADDRESS_HEADER`, `XFF_DEPTH=2`) |
| `controller.yaml` | Configuration from open-macaron/config's published snapshot (`CONFIG_URL`, §6). `DATABASE_URL` is assembled from the Secret's password and verifies the service CA. `RollingUpdate`: migrations run under an advisory lock and pg-boss coordinates through Postgres |
| `edge.yaml`, `edge/nginx.conf` | The Route (edge TLS, 600 s timeout for LLM streams, no sticky cookie) and nginx, which holds the routing contract of DESIGN.md §7. The official Caddy image can't be used under `restricted-v2`: its binary carries a file capability |
| `networkpolicies.yaml` | Default deny, DNS for every pod, then one allow-list per workload |

The edge exposes `/v1/bootstrap` and `/v1/webhook`, plus `POST …/messages`, `POST …/messages/count_tokens` and `GET …/models` under `/llm/anthropic/v1`. It forwards each to its canonical upstream path: `location =` matches exactly, case-sensitively, on the normalised path. `/api/auth/*` goes to the controller's sign-in (better-auth), with the client's address taken from the last `X-Forwarded-For` entry (the router's) in `X-Client-Address`, which is what sign-in's rate limits count. Every other path goes to the web app, which answers its own 404s; `/healthz` stays inside the cluster, and nothing reaches Bifrost's admin API or UI. Body limits are 26 MB (controller) and 32 MB (LLM routes).

### Security

- **Pods:** every pod runs under the `restricted-v2` SCC:
  - non-root, with a random UID;
  - read-only root filesystem, with `emptyDir` for the writable paths;
  - `capabilities.drop: [ALL]`, `seccompProfile: RuntimeDefault`;
  - no service account token, and one ServiceAccount per workload.
- **Network:**
  - Postgres is reached only by the controller, Bifrost and the backup job.
  - Bifrost is reached only by the edge and the controller, and the controller only by the edge and the web app.
  - The web app is reached only by the edge, and reaches only the controller.
  - Only the controller and Bifrost reach the internet: TCP 443 to non-private addresses. No cluster service, node or cloud metadata endpoint is reachable.
- **Database:**
  - network logins need TLS and scram, and are never the superuser;
  - the superuser is only reachable through the pod's local socket (`oc exec`), which needs the namespace's admin rights;
  - each role can open only its own database.

## 3. Local stack (`deploy/bifrost/dev.sh`)

`deploy/bifrost/dev.sh up` runs Bifrost and its Postgres, configured like production, rootless on one Podman network. Production's edge (`edge/nginx.conf`) sits in front, behind a local TLS terminator that stands in for the router. Images are read from the manifests, except Postgres: production's image needs a Red Hat login, so it uses the public CentOS Stream build of the same image. It serves `pnpm test:live` and manual checks, with `BIFROST_ADMIN_URL=http://127.0.0.1:18080` and `BIFROST_PUBLIC_URL=https://localhost:18443/llm/anthropic` in `dev.env`.

## 4. Secrets and settings (`scripts/provision-secrets.sh`, never in git)

Secrets are never in git and never on a command line. The script reads `~/.config/macaron/dev.env` and pipes each value through process substitution into `oc create secret --dry-run`. It then applies the result server-side, so no `last-applied-configuration` annotation keeps a copy of the values. Each workload gets its own Secret, holding only what that workload reads:

| Secret | Keys |
|---|---|
| `macaron-postgres` | `macaron-password`, `bifrost-password` |
| `macaron-backup` | `macaron-password`, `bifrost-password` |
| `macaron-controller` | `database-password`, `gh-interact`, `gh-push`, `gh-org`, `webhook-hmac`, `bifrost-admin-password`; with sign-in, `better-auth-secret` and `github-login-client-secret` |
| `macaron-llm-kek` | `v1`, `v2`…: the key-encryption keys users' LLM keys are sealed under, mounted as files in the controller only |
| `macaron-bifrost` | `admin-password`, `db-password`, `encryption-key` (no LLM key: runs are billed to users' keys) |
| `macaron-postgres-tls` | Created by the service CA |

| Value | Content | Rotation |
|---|---|---|
| `gh-interact`, `gh-push`, `gh-org` | PATs of macaron-bot, scopes in REPOSITORIES.md §3 | ≤ 90 days |
| `webhook-hmac` | Shared with `open-macaron/runner`'s `workflow_run` webhook and `open-macaron/config`'s `deployment_status` webhook (and any upstream admin who installs our webhook): rotate all of them together | Yearly |
| Database passwords, Bifrost's admin password | Generated by the script on a fresh namespace, then kept | On demand |
| `better-auth-secret` | Signs the web app's session cookies. Generated once, then kept | On demand: changing it signs everyone out |
| `github-login-client-secret` | The org GitHub App users sign in with (`GITHUB_LOGIN_CLIENT_SECRET` in `dev.env`) | When GitHub's app settings rotate it |
| `macaron-llm-kek` `v<n>` | 32 random bytes in hex, generated once. The newest version seals, every version opens. Keep a copy outside the cluster (the maintainers' password manager), as for Bifrost's `encryption-key`: the script refuses to go on when it can't read every version, but a lost namespace loses them | On demand, and whenever a namespace admin who could read it leaves: `LLM_KEK_ROTATE=1 provision-secrets.sh`, `oc rollout restart deployment/macaron-controller`, then `oc exec deployment/macaron-controller -- node dist/rotate-llm-keys.js` (re-seals every key; exits 1 if a key is under a version no longer present). Then `LLM_KEK_RETIRE=<old> provision-secrets.sh` and restart again. A lost version makes the keys under it unreadable: their users save them again |
| `encryption-key` | Encrypts the keys Bifrost stores. Generated once | **Never**: Bifrost can't change it without wiping its database. Keep a copy outside the cluster (the maintainers' password manager), or a lost namespace makes the `bifrost` dumps unreadable |

The settings ConfigMap `macaron-settings` holds:
- `PUBLIC_URL`, taken from the Route's generated host, and `BIFROST_PUBLIC_URL` (`<PUBLIC_URL>/llm/anthropic`);
- `MACARON_ENABLED` and `LOG_LEVEL`, which keep their values unless given in the environment. A fresh namespace starts disabled;
- `RUNNER_REPO_ID` and `RUNNER_OWNER_ID`;
- `CONFIG_URL` and `CONFIG_REPO_ID`: open-macaron/config's published snapshot (§6, "Configuration"). They default to `https://open-macaron.github.io/config/v1` and that repository's id, `1429850279`, and `deploy.sh` refuses to deploy without them;
- with sign-in, `GITHUB_LOGIN_CLIENT_ID` and `MACARON_ADMIN_USER_IDS` (the GitHub ids who sign in without an invitation and hold every capability; kept unless given);
- `MIGRATION_BACKUP_MAX_AGE_MINUTES`, kept unless given (`off` removes it): a controller release with migrations to apply starts only if the database was dumped within that many minutes (§5, "Releases with migrations"). Production sets `180`;
- optionally `LLM_ENDPOINT_DEFAULTS`, the LLM endpoints approved when the controller starts, a JSON list kept unless given: `LLM_ENDPOINT_DEFAULTS='[{"name":"Anthropic API","baseUrl":"https://api.anthropic.com"}]'`. The controller adds a default whose base URL is missing and never updates one. A default whose host doesn't resolve to public addresses is logged and left out. Administrators approve and disable endpoints from the web app (Administration → Endpoints).

**Sign-in** (the web app's users) is configured when `dev.env` has `GITHUB_LOGIN_CLIENT_ID` and `GITHUB_LOGIN_CLIENT_SECRET`; without them the controller runs as before, and the web app shows its sign-in page only. They come from an org GitHub App (`open-macaron` → Settings → Developer settings → GitHub Apps):
- callback URL `<PUBLIC_URL>/api/auth/callback/github`, "Request user authorization (OAuth) during installation" off, no webhook;
- permissions: Account → Email addresses: read-only, nothing else (no repository access);
- installed nowhere: users authorize it when they sign in;
- public ("Where can this GitHub App be installed?": Any account, or Advanced → Make public): GitHub answers 404 on `/login/oauth/authorize` to anyone outside the org for a private app, so invited users couldn't sign in.

Pods read Secrets and settings when they start: `oc rollout restart deployment/macaron-controller deployment/macaron-bifrost` after a change.

## 5. Deploy (`scripts/deploy.sh`)

```sh
export MACARON_NAMESPACE=<namespace>
deploy/openshift/scripts/deploy.sh                 # fresh namespace: creates the Route, stops at the missing Secrets
MACARON_ADMIN_USER_IDS=<your GitHub id> deploy/openshift/scripts/provision-secrets.sh
deploy/openshift/scripts/deploy.sh
```

The script:
1. Refuses an unclean checkout, or a commit other than `origin/main` unless `MACARON_DEPLOY_UNMERGED=1`.
2. Checks that `macaron-settings` has `CONFIG_URL`, and sets the controller and web images to the digests their ImageStreams hold (importing them on a first deploy), so a deploy never moves either.
3. Runs a `pg_dump` Job before applying.
4. Refuses to restart a changed Bifrost while runs are unsettled, because Bifrost writes spend to Postgres only every 10 s.
5. Applies server-side and waits for every rollout. A Deployment that doesn't become ready is rolled back.

Neither a configuration change nor a controller release is a deploy: the controller reloads open-macaron/config's snapshot when Pages publishes it, and the ImageStream picks up a release.

**Releases with migrations.** A controller release migrates the database when its pod starts, without `deploy.sh`. So a backup is required first, and the controller enforces it.
- **Rule:** with `MIGRATION_BACKUP_MAX_AGE_MINUTES` set, a new pod that finds migrations to apply (by name, as Drizzle applies them) checks `database_backups` for a dump of `macaron` within that many minutes.
- **Without one:** the pod logs `BackupRequired` with the pending migrations and the command to run, then exits. With `maxUnavailable: 0`, the previous pod keeps serving, and the new pod starts once a dump exists.
- **A fresh database** (no migration applied yet) is migrated without a backup: it has nothing to lose.
- **Before merging a PR that carries a migration:**
  1. Take the dump: `oc create job macaron-pg-dump-$(date -u +%Y%m%d%H%M%S) --from=cronjob/macaron-pg-dump`.
  2. Check that it completed: `oc wait --for=condition=complete job/<name>`, then `oc logs job/<name>`.
  3. Merge. `deploy.sh`'s pre-deploy dump counts too.
- **Turning it on in a namespace, in this order:**
  1. Release a controller that creates `database_backups`.
  2. Run `deploy.sh`, so the backup job records its dumps. Before the table exists, the job's insert would fail.
  3. Set `MIGRATION_BACKUP_MAX_AGE_MINUTES=180 provision-secrets.sh` and restart the controller.

## 6. Operations

- **Logs:** `oc logs deployment/macaron-controller` (JSON lines from pino, secrets redacted), `deployment/macaron-bifrost`, `deployment/macaron-edge`, `deployment/macaron-web`, `statefulset/macaron-postgres`.
- **Kill switch:** `MACARON_ENABLED=false deploy/openshift/scripts/provision-secrets.sh`, then restart the controller. The controller stops polling notifications and refuses to launch runs. Runs already going keep their keys until they finish or time out. Mentions aren't read any more, so `/stop` isn't either: cancel a run's workflow in open-macaron/runner (`gh run cancel <id> -R open-macaron/runner`), and the controller freezes its key when the completion arrives (the webhook and the reconcile job keep working). `oc scale deployment/macaron-controller --replicas=0` is the hard stop: open keys still expire on their own, and the sweeper deletes them on the next start.
- **LLM endpoints:** the APIs users may send their own key to, approved by an administrator from the web app. Only https base URLs whose host resolves to public addresses are accepted, checked when approved. A base URL never changes: to move, disable the endpoint and approve another. Each approval and change is recorded in `admin_audit`.
- **Who may trigger the bot:** people with an account of the web app, by their immutable GitHub id, within the capabilities an administrator granted them; nobody else. Without sign-in configured (§4), nobody can. Admins (`MACARON_ADMIN_USER_IDS`, set through `provision-secrets.sh`) sign in without an invitation, hold every capability, and invite everyone else from the web app. Each run is billed to its asker's own LLM key: until they save one on the web app's key page (for an endpoint an administrator approved), their mentions are refused. A fresh deployment therefore needs an admin to approve an endpoint (Administration → Endpoints, or `LLM_ENDPOINT_DEFAULTS`) before anyone can use the bot.
- **LLM gateway:** Bifrost, and every run is billed to the LLM key of whoever asked for it, on the endpoint they saved it for. Each approved endpoint becomes a Bifrost provider (`macaron-ep-<endpoint id>`) the first time a run uses it, priced from `deploy/bifrost/pricing.json` (mounted in the controller too, `LLM_PRICING_FILE`); the user's key is added to it for that run only, and removed when the run stops spending. A Bifrost restart drops these providers and fails runs in flight; the next run recreates them. Each user may save several keys (a default, and others set for organisations or repositories) and set a monthly cap on each: a run that could pass its key's cap (what the month billed that key, plus its runs in progress, plus its limit) is refused with what's left; per-repository and per-thread caps apply as well. Runs on free models also count against a monthly token cap, per key, 500M tokens unless the user changes or clears it, by the same rule over tokens. Models must be priced in `deploy/bifrost/pricing.json`, or marked `"free": true` with `max_run_tokens`: a $0 model never trips a USD budget, so a run that may use one is capped by tokens on its key instead. The controller refuses to start when Bifrost can't bill a configured model or doesn't answer, and refuses to mint keys for one after a config reload.
- **Configuration:** the controller reads [open-macaron/config](https://github.com/open-macaron/config)'s snapshot (`<CONFIG_URL>/config.json`, schema `config-published`). A change is a PR there, approved by the org folder's owners, or merged by hand by the platform team for `global.yaml` and settings that decide who can trigger the bot or what it may spend (that repository's README). `CONFIG_DIR` is only for local runs and tests.
  - **When it changes:** a successful Pages deployment of `CONFIG_REPO_ID` sends `deployment_status` to `/v1/webhook`, and the controller reloads that commit, retrying until Pages serves it. The two-minute reconcile also revalidates the snapshot (a 304 when unchanged), in case a delivery is delayed or lost.
  - **What it accepts:** a snapshot replaces the live one only if it is valid and Bifrost can bill every model it configures (priced, or free with a token ceiling). Otherwise the controller logs `configuration … rejected` and keeps the live one.
  - **What follows:** each applied snapshot, and each boot, queues an `ensure-fork` job per repository (REPOSITORIES.md §5). A repository whose fork isn't ready refuses requests.
  - **Which forks are ready:** `oc exec statefulset/macaron-postgres -- psql -d macaron -c 'select upstream_key, fork_name, ready_at from forks order by upstream_key'`.
  - **Boot:** the controller starts on the published snapshot. If Pages can't serve a valid one, it starts on the snapshot it applied last, which is stored in `config_snapshots`, also the record of which commit was live when. With neither, it refuses to start.
  - **Which commit is live:** `oc exec statefulset/macaron-postgres -- psql -d macaron -c 'select commit, applied_at from config_snapshots order by applied_at desc limit 5'`.
- **Controller version:** `oc get imagestreamtag macaron-controller:latest -o jsonpath='{.image.dockerImageMetadata.Config.Labels.org\.opencontainers\.image\.version}'`, and `oc describe imagestream macaron-controller` for the digests imported over time.
- **Rolling back the controller:** pin the tag to an earlier digest from that history, which also stops the scheduled import: `oc tag --scheduled=false ghcr.io/open-macaron/controller@sha256:<earlier> macaron-controller:latest`. The trigger rolls the Deployment to it. Following releases again means releasing a fixed version, then `deploy.sh` (it re-applies `scheduled: true`).
- **psql:** `oc exec -it statefulset/macaron-postgres -- psql -d macaron`, as the superuser over the local socket.
- **Off-cluster copy of the database:** the `macaron-backups` volume is in the same cluster. Until an object store is available, pull a dump to the operator's machine: `oc exec statefulset/macaron-postgres -- pg_dump --format=custom -d macaron > macaron.dump`, and the same for `bifrost`. Keep the dumps encrypted at rest.
- **Restore** (the procedure used for the migration):
  1. Stop the writers: `oc scale deployment/macaron-controller deployment/macaron-bifrost --replicas=0`.
  2. Recreate the databases empty, as the superuser: `DROP DATABASE … WITH (FORCE)`, `CREATE DATABASE macaron OWNER macaron`, the same for `bifrost`, then `REVOKE CONNECT … FROM PUBLIC` on both.
  3. `oc exec -i statefulset/macaron-postgres -- pg_restore --no-owner --role=macaron --exit-on-error -d macaron < macaron.dump`, and the same with `--role=bifrost -d bifrost`.
  4. Compare the row counts with the source, then scale the writers back to 1.
- **Moving `PUBLIC_URL`** (a new Route host or namespace):
  1. Run `provision-secrets.sh`, then restart the controller. Runs get `PUBLIC_URL` as their `controller-url`, which is also their OIDC audience, so the runner needs no change.
  2. Point `open-macaron/runner`'s and `open-macaron/config`'s webhooks to `<PUBLIC_URL>/v1/webhook`: `gh api -X PATCH repos/open-macaron/<repo>/hooks/<id>/config -f url=…` changes the URL alone. The reconcile job catches up any completion missed in between, and its revalidation any configuration change.

## 7. Open points

1. **Off-cluster backups:** the nightly dumps stay on a volume in the cluster. An object store, or a scheduled pull, is still to be chosen (#24).
2. **Monitoring and alerts:** nothing exports metrics or sends alerts yet. Wanted:
   - spend in the last hour;
   - open keys older than 1 h;
   - event lag, and a failing poller;
   - tokens close to expiry;
   - a dead-man's switch.

   The cluster has user-workload monitoring (`ServiceMonitor`, `PrometheusRule`), which would need a metrics endpoint on the controller.
3. **Signature check at pull time:** the controller follows `:latest` without a signature check, because OpenShift's `ImagePolicy` can't match a GitHub workflow's keyless signature yet (#35). Only the CLI bundles are verified, by a maintainer, before they are pinned.
4. **Image updates:** Dependabot bumps the Containerfiles' base images (their digest within the tag). Postgres, nginx and Bifrost are pinned by digest alone and bumped by hand.
