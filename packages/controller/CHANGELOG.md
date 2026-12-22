# @open-macaron/controller

## 0.32.1

### Patch Changes

- 7ad1b14: Bump `p-retry` (8.0.1 → 9.0.0).
- 7aa4ca0: Bump `hummingbird/nodejs:24` (new digest).
- 3cdef04: Bump `pg-boss` (12.39.0 → 12.40.0).

## 0.32.0

### Minor Changes

- ae72260: Pick a key's model per mode: plan and implement on one model, review and verify on another. A mode without a pick runs on the key's model; the review model becomes the `review` pick, which also checks a full review's rules. The release carries a migration: take a production dump before merging it.

### Patch Changes

- Updated dependencies [ae72260]
  - @open-macaron/contracts@0.27.0
  - @open-macaron/providers@0.2.2
  - @open-macaron/review@0.5.11

## 0.31.3

### Patch Changes

- 91d3f57: 👀 and the outcome reaction now go on the review that requested the work (through GraphQL), not on the pull request's body.

## 0.31.2

### Patch Changes

- 75978de: Compact answers say where work continues ("Work continues in #N.") in the answer itself, above the footer, instead of as a full-size line between the footer's small lines.

## 0.31.1

### Patch Changes

- Updated dependencies [64cc373]
  - @open-macaron/providers@0.2.1

## 0.31.0

### Minor Changes

- 69e2bba: OpenRouter as an endpoint provider: an administrator approves it with a name, its models and prices come from OpenRouter's public catalog (synced daily or on demand, per-token prices only, above a floor), and runs use slash-free names aliased to OpenRouter's ids. Bifrost's price overrides now match the upstream model id, endpoints are unique per provider and base URL, and comments show model names as runs send them.

### Patch Changes

- Updated dependencies [69e2bba]
  - @open-macaron/providers@0.2.0
  - @open-macaron/contracts@0.26.0
  - @open-macaron/review@0.5.10

## 0.30.0

### Minor Changes

- 96837ff: Models are picked per key, among what the key's endpoint offers: a model, a fast model and a review model, each left blank for the endpoint's default, which an administrator sets on the endpoint's page. The database keeps a key's picks on its endpoint, and replacing a key keeps its endpoint and picks: a key for another endpoint is another key. A run whose picked or default model is no longer offered at a price is refused, naming the key and the model. The migration copies each user's picks onto their keys where the endpoint offers them; `GET/PUT /v1/me/models` are gone, and the configuration's `model`, `fastModel` and `routerModel` are ignored (still accepted until open-macaron/config drops them).

### Patch Changes

- Updated dependencies [96837ff]
  - @open-macaron/contracts@0.25.0
  - @open-macaron/providers@0.1.1
  - @open-macaron/review@0.5.9

## 0.29.0

### Minor Changes

- 19f09c4: Each LLM endpoint has its own catalog of models and prices, instead of one global price list. A new package, `@open-macaron/providers`, holds what differs between kinds of endpoint (this release has one, `generic`: models and prices uploaded by an administrator as a `pricing.json`). Prices are kept with their history, a run records the models and prices it was minted with (`run_models`), and settlement reads them instead of the live list. Administrators approve an endpoint with its pricing, and see, upload and choose what each endpoint offers on its own page. The migration gives every existing endpoint today's `pricing.json` and the configuration's models as defaults, so runs cost what they did; `LLM_PRICING_FILE` is no longer read.

### Patch Changes

- Updated dependencies [19f09c4]
  - @open-macaron/contracts@0.24.0
  - @open-macaron/providers@0.1.0
  - @open-macaron/review@0.5.8

## 0.28.0

### Minor Changes

- fefc9e3: A controller release with migrations to apply starts only after a recent backup of the database, when `MIGRATION_BACKUP_MAX_AGE_MINUTES` is set: the backup job records each completed dump in the new `database_backups` table, and without one recent enough the new pod exits with the command to run while the previous one keeps serving. A fresh database, and a release without migrations, start as before.

## 0.27.0

### Minor Changes

- b1b5b28: Users can save several LLM keys (up to 10, each named). Their default key pays for every run, except on the organisations and repositories they set another key for: a repository wins over its organisation. Monthly caps, in dollars and in tokens on free models, are now per key. Deleting a key sends what it paid for back to the default, and the key page warns about it first. A migration turns each existing key into its user's default, carrying over the user's caps. `/v1/me/llm-key`, `/v1/me/month` and `/v1/me/monthly-cap` are replaced by `/v1/me/llm-keys` and `/v1/me/llm-key-targets`.

### Patch Changes

- Updated dependencies [b1b5b28]
  - @open-macaron/contracts@0.23.0
  - @open-macaron/review@0.5.7

## 0.26.12

### Patch Changes

- 07db484: Security fixes: bump `body-parser` (2.3.0 → 2.4.0), `qs` (6.16.0 → 6.17.1), `undici` (6.29.0 → 6.29.1).
- Updated dependencies [07db484]
  - @open-macaron/contracts@0.22.2
  - @open-macaron/review@0.5.6

## 0.26.11

### Patch Changes

- b1a417e: Bump `@playwright/test` (1.64.1 → 1.65.1), `@swc/core` (1.16.18 → 1.16.22), `@testcontainers/postgresql` (12.2.0 → 12.2.2), `@vitest/coverage-v8` (5.0.4 → 5.1.1), `eslint` (10.12.0 → 10.15.0), `globals` (17.13.0 → 17.14.0), `msw` (3.0.3 → 3.0.7), `typescript-eslint` (8.71.1 → 8.73.0), `vitest` (5.0.4 → 5.1.1).
- Updated dependencies [b1a417e]
  - @open-macaron/review@0.5.5

## 0.26.10

### Patch Changes

- 9ad9af6: Bump `drizzle-orm` and `drizzle-kit` (1.0.0-rc.4 → 1.0.0-rc.6).

## 0.26.9

### Patch Changes

- 3198a7a: Bump `@secretlint/core` (13.0.7 → 14.1.0). Its official rules are now built in, so the recommended preset and the pattern rule come from `@secretlint/core` and their packages are dropped.

## 0.26.8

### Patch Changes

- 487471e: Bump `@sindresorhus/slugify` (3.0.1 → 4.0.1).

## 0.26.7

### Patch Changes

- 8114bef: Bump `@secretlint/secretlint-rule-pattern` (13.0.7 → 13.1.0), `@secretlint/secretlint-rule-preset-recommend` (13.0.7 → 13.1.0), `better-auth` (1.7.11 → 1.7.27), `file-type` (22.1.1 → 22.3.0), `jose` (6.2.12 → 6.2.18), `markdown-table` (3.0.4 → 3.1.0), `unist-util-visit` (5.1.0 → 5.2.0), `zod` (4.6.6 → 4.6.7).
- Updated dependencies [8114bef]
  - @open-macaron/contracts@0.22.1
  - @open-macaron/review@0.5.4

## 0.26.6

### Patch Changes

- 53f552b: Bump `@nestjs/common` (12.1.3 → 12.6.0), `@nestjs/core` (12.1.3 → 12.6.0), `@nestjs/platform-express` (12.1.3 → 12.6.0), `@nestjs/swagger` (12.0.2 → 12.1.2), `@nestjs/terminus` (12.1.0 → 12.2.0), `@nestjs/testing` (12.1.3 → 12.6.0), `nestjs-pino` (5.3.1 → 5.3.2).

## 0.26.5

### Patch Changes

- 4f09441: Bump `hummingbird/nodejs:24` (new digest).
- f34f9b1: Bump `pg-boss` (12.37.1 → 12.39.0).

## 0.26.4

### Patch Changes

- b996000: The footer of a review (`review`, `full-review`) gives the command that runs the same review locally: `npx @open-macaron/review --project <project>`.

## 0.26.3

### Patch Changes

- 11df33a: The configuration's per-mode `models` are gone (#209): each user picks the model that checks the knowledge rules, and open-macaron/config no longer uses them. A configuration that still sets `models` is now refused, like any unknown key.
- Updated dependencies [11df33a]
  - @open-macaron/contracts@0.22.0
  - @open-macaron/review@0.5.3

## 0.26.2

### Patch Changes

- a341fda: A review shows its cost once it settles (#204). GitHub's REST API answers 404 to a review's author who has no write access to the repository, which the bot never has upstream, so the ⏳ stayed: the review is now updated through GraphQL (`updatePullRequestReview`), which accepts it.

## 0.26.1

### Patch Changes

- 8295d64: A configuration may leave out the deprecated per-mode `models`, global defaults included: they default to none. Until now, dropping `models.review` from open-macaron/config's `global.yaml` failed validation ("defaults.models: expected record").
- Updated dependencies [8295d64]
  - @open-macaron/contracts@0.21.1
  - @open-macaron/review@0.5.2

## 0.26.0

### Minor Changes

- a62e0ea: Each user picks the model that checks the knowledge rules: a "Review model" on the key page, their default model when left blank. It runs their `review`s and the rule checks of their `full-review`s. The configuration's per-mode `models` (`models.review`) are deprecated and ignored: a benchmark on five Podman Desktop pull requests found the free DeepSeek V4.1 Flash as good as Sonnet at it. A pick a run doesn't use no longer refuses it when it loses its price.

### Patch Changes

- Updated dependencies [a62e0ea]
  - @open-macaron/contracts@0.21.0
  - @open-macaron/review@0.5.1

## 0.25.0

### Minor Changes

- 35c1145: `@macaron-bot full-review` (or `full_review`) runs a `verify` and a `review` in one run, posted as one GitHub review (#190, the last part of #186; opt-in, an experiment). It runs on a pull request the bot didn't open, on any platform the repository enables (`full-review on windows <hint>`), for someone with both the `verify` and `review` capabilities. Unlike a `review`, it isn't refused when no rule applies: its verification still runs.

## 0.24.0

### Minor Changes

- 85081d0: A `full_review` run gets its context, its Gate and its single GitHub review (#189, part of #186), still unreachable until #190. Its context carries the pull request and its rules, as a review's, plus the lessons, as a verify's; the rules are checked on the repository's review model (`review.model`, from `models.review`), which the run's key allows. The Gate verifies its verdicts like a review's and checks its answer like a reply. It is published as one review: the verify answer and its screenshots first, then the rule checks, the rules' model in the footer. Over GitHub's size limit, the table keeps its violations and warnings only (`attentionOnly` in `renderMarkdown`), and as a last resort the answer is cut.

### Patch Changes

- Updated dependencies [85081d0]
  - @open-macaron/contracts@0.20.0
  - @open-macaron/review@0.5.0

## 0.23.0

### Minor Changes

- bdba764: A `full_review` mode, not reachable yet (#187, part of #186): a verify session and the rule review in one run, published as one GitHub review. It needs both the `verify` and `review` capabilities (`requiredCapabilities` replaces `requiredCapability`), sets the project up, and is budgeted as a verify plus a review, so the configuration has no budget of its own for it. A review result may carry the verify answer in `message`.

### Patch Changes

- Updated dependencies [bdba764]
  - @open-macaron/contracts@0.19.0
  - @open-macaron/review@0.4.1

## 0.22.1

### Patch Changes

- e6659ea: Reviews no longer report code a change only moves: a violation quoting a line the diff removes elsewhere (moved or re-indented code) is ignored, and the judge is told that what an edited line already had isn't the change's doing. Explanations say what the quoted code is before the fix. `macaron-review` prints what needs attention in full and the rules that passed or don't apply on one line (`--verbose` shows them all), without the repeated severity, with short quotes and costs rounded to the cent plus a total.
- Updated dependencies [e6659ea]
  - @open-macaron/review@0.4.0

## 0.22.0

### Minor Changes

- cfb4f0f: The configuration is per GitHub organisation: `orgs/<org>/org.yaml` replaces `projects/`. An org file names its owner by account id, lists its repositories under `repos`, and may give every repository it doesn't list a `fallback` (any repository setting). The controller follows a renamed org by its id, forks a fallback repository on its first request, and refuses archived ones. There is no org budget (the former project budget is gone): every run is paid by whoever asked for it, under their own monthly cap, with the per-repository and per-thread caps as before; the ledger records each row's org, existing rows included. config-cli reserves `id` and `fallback` for the platform team and checks each org's id. The web app's Projects page becomes Organisations (`GET /v1/orgs`).

### Patch Changes

- Updated dependencies [cfb4f0f]
  - @open-macaron/contracts@0.18.0
  - @open-macaron/review@0.3.19

## 0.21.0

### Minor Changes

- 5eabb9c: Add an admin Models page: each model's average cost and tokens per settled run over the last 7, 30 or 90 days, as ranked bar charts, with totals in a table (`GET /v1/admin/models`).

### Patch Changes

- Updated dependencies [5eabb9c]
  - @open-macaron/contracts@0.17.0
  - @open-macaron/review@0.3.18

## 0.20.0

### Minor Changes

- b4e2518: Show token usage: the overview's "Runs this month" card becomes "Tokens this month", with progress against the monthly token cap, and each run on the usage and activity pages shows the tokens it used, in millions.

### Patch Changes

- Updated dependencies [b4e2518]
  - @open-macaron/contracts@0.16.0
  - @open-macaron/review@0.3.17

## 0.19.0

### Minor Changes

- 75749f8: Each user has a monthly token cap for their runs on free models, which cost $0 and so never meet the dollar cap. It starts at 500M tokens for everyone (`DEFAULT_MONTHLY_TOKEN_CAP`, existing users included), and the key page shows it beside the dollar cap: tokens used this month, tokens reserved by runs in progress, and a field in millions of tokens that can be changed or cleared for no cap. A run on free models that could pass it is refused with the same words as for dollars: `this run may use up to 50M tokens, and your monthly token cap of 500M has 20M left: raise it on macaron (…), or wait for next month`. Each run records its token ceiling (`runs.token_limit`), reserved until it settles. `MyMonth` gains `monthlyTokenCap`, `tokensUsed` and `tokensReserved`; `PUT /v1/me/monthly-token-cap` sets the cap.

### Patch Changes

- Updated dependencies [75749f8]
  - @open-macaron/contracts@0.15.0
  - @open-macaron/review@0.3.16

## 0.18.0

### Minor Changes

- d9b5191: Every run's tokens are recorded at settlement, paid runs included: Bifrost counts tokens on every rate limit, capped or not, so `runs.tokens_used` no longer waits for a token cap. The footer's spent line shows the thread's total for every thread: `Spent on this thread: $0.26 and 3.4M tokens.` (no longer "on free models"). A failed run still names an exhausted token budget only when its key had a cap.

## 0.17.0

### Minor Changes

- c08acc3: The footer of an answer shows the tokens of the thread's runs on free models, which cost $0: `Spent on this thread: $0.00 and 1.2M tokens on free models.` Each run's token counter is read from its key at settlement, when the key had a token cap, and kept in `runs.tokens_used` (new column).

## 0.16.1

### Patch Changes

- 9dfb39a: `macaron-agent finish` refuses a result that would read badly once published: an attachment no text places (it would never be shown) and a reply to anything but a review comment (it would be quoted after the message, repeating it), each with the exact change to make. The prompt says so too. The last check, after the session, repairs instead of failing the run: unplaced attachments are added after the message, and an unthreadable reply becomes the message when there is none. The pattern of `attachment:<id>` references is shared from contracts (`ATTACHMENT_REFERENCE`).
- Updated dependencies [9dfb39a]
  - @open-macaron/contracts@0.14.1
  - @open-macaron/review@0.3.15

## 0.16.0

### Minor Changes

- b401fb2: Users can pick free models: a model marked `"free": true` in `deploy/bifrost/pricing.json`, with its own `max_run_tokens`, is offered on the key page and labelled `(free, capped by tokens)`. A run whose key allows one is capped by tokens on that key — the smallest ceiling among the key's free models — next to its USD budget, and a request over the cap gets 429; a run on free models alone settles at $0 at once. A run that fails, or is timed out, with its key at the cap says so in the thread (`its token budget was exhausted (…)`). A zero price without the mark is still refused, and paid runs keep their USD budget alone. GLM 5.3 and DeepSeek V4.1 Flash, served free by EnMaaS, are pinned at 50 million tokens per run.

### Patch Changes

- Updated dependencies [b401fb2]
  - @open-macaron/contracts@0.14.0
  - @open-macaron/review@0.3.14

## 0.15.0

### Minor Changes

- 5d473ba: Users pick the models their runs use on the key page: a model and a fast model, among the models the gateway prices. Their picks replace the configuration's defaults for the runs they pay for, but not a model the configuration sets for a mode; a pick that loses its price refuses the run and points at the key page.

### Patch Changes

- Updated dependencies [5d473ba]
  - @open-macaron/contracts@0.13.0
  - @open-macaron/review@0.3.13

## 0.14.0

### Minor Changes

- 5988311: The bot's answers name the model of their run: in the compact footer, the review's footer and the status comment's header.

## 0.13.0

### Minor Changes

- 96f4b99: `GET /v1/me` says when the user closed the web app's onboarding (`onboardedAt`, null until then), and `PUT /v1/me/onboarding` records it, keeping the first time. Existing accounts count as onboarded.

### Patch Changes

- Updated dependencies [96f4b99]
  - @open-macaron/contracts@0.12.0
  - @open-macaron/review@0.3.12

## 0.12.0

### Minor Changes

- b4e12f4: OpenRouter is removed: Bifrost is the only LLM gateway, and its variables (`BIFROST_ADMIN_URL`, `BIFROST_PUBLIC_URL`, `BIFROST_ADMIN_PASSWORD`, `LLM_PRICING_FILE`) are required. `LLM_BACKEND` and the `OPENROUTER_*` variables are gone (a leftover value is ignored), and a migration drops `runs.key_backend`.

## 0.11.0

### Minor Changes

- 9e9b47f: `implement` and `address_review` runs get the project's rules from open-macaron/knowledge: an index in the system prompt, the full text in a file per rule, and the instruction to check their changes against the rules that match before finishing.

### Patch Changes

- Updated dependencies [9e9b47f]
  - @open-macaron/contracts@0.11.0
  - @open-macaron/review@0.3.11

## 0.10.0

### Minor Changes

- 891f775: The bot refuses `@macaron-bot review` on its own open pull request, and from an issue that has one, and suggests `verify` instead.

## 0.9.0

### Minor Changes

- 9ca6995: The projects move from the Overview page to a Projects page in the menu. `GET /v1/projects` now serves pages of rows (`limit`, `after`), loaded 25 at a time.

### Patch Changes

- Updated dependencies [9ca6995]
  - @open-macaron/contracts@0.10.0
  - @open-macaron/review@0.3.10

## 0.8.0

### Minor Changes

- a71ccab: The web app's Overview page lists every configured project and repository, with whether each one finished onboarding (`GET /v1/projects`).

### Patch Changes

- Updated dependencies [a71ccab]
  - @open-macaron/contracts@0.9.0
  - @open-macaron/review@0.3.9

## 0.7.0

### Minor Changes

- 703d412: The controller now owns the bot's forks, so onboarding a repository is just the open-macaron/config pull request. When a configuration goes live, and at every boot, the controller does four things for each repository:
  
  - It forks the upstream under a random name, or adopts the bot's existing fork of that fork network.
  - It switches off the fork's Actions, wiki, issues and projects.
  - It records the fork by repository id in a new `forks` table.
  - It comments on the config pull request with the fork's link, or with why there is none.
  
  Requests on a repository are refused until its fork is ready. A repository file's `fork` key is now ignored, so a configuration can't point a repository at another of the bot's repositories. The comment needs `GH_ORG` to have Pull requests write on open-macaron/config.

### Patch Changes

- Updated dependencies [703d412]
  - @open-macaron/contracts@0.8.0
  - @open-macaron/review@0.3.8

## 0.6.0

### Minor Changes

- acf0af5: Admins see the bot's activity: an Activity page lists every run with who asked for it, its instruction, status, cost, failure and workflow run, and every refused request with the reason it was answered with. Filters (person, repository, status, mode) live in the URL, and each user's row on the Users page links to their activity. The controller now keeps a refused request's reason (`events.refusal`) and serves `GET /v1/admin/runs` and `GET /v1/admin/refusals`.

### Patch Changes

- Updated dependencies [acf0af5]
  - @open-macaron/contracts@0.7.0
  - @open-macaron/review@0.3.7

## 0.5.0

### Minor Changes

- 3a1032a: Compact mode, on by default: a request gets 👀 and then a single answer, with its loop, mode, runner, run and the thread's spending in a `<sub>` footer, instead of a status comment as soon as the run starts. Set `compact: false` in a project or repository of open-macaron/config to keep the status comment. Failures are posted in both modes, now including a run that couldn't be started, which is no longer retried automatically. A review's footer names its loop and runner.

### Patch Changes

- Updated dependencies [3a1032a]
  - @open-macaron/contracts@0.6.0
  - @open-macaron/review@0.3.6

## 0.4.4

### Patch Changes

- b604d5d: `@macaron-bot retry` replays the last refused request (a platform not enabled yet, an account or a capability missing) once its cause is fixed, instead of answering that there is no failed loop to retry.

## 0.4.3

### Patch Changes

- 11f2d38: Bifrost v2.3.2: v2.3.0 leaked a goroutine every 3 seconds until it was OOM-killed, and the restart dropped the providers of in-flight runs. The admin client is regenerated from v2.3.2's OpenAPI document.

## 0.4.2

### Patch Changes

- 4daadd6: Run on Node.js 24.22.1 with libbrotli 1.2.1, which fix CVE-2026-111497 (Node2Shell, remote code execution in the Brotli decoder). The images now build on Red Hat's hardened Hummingbird Node.js images: UBI's have no fix yet.

## 0.4.1

### Patch Changes

- Updated dependencies [fbd5b6e]
  - @open-macaron/contracts@0.5.0
  - @open-macaron/review@0.3.5

## 0.4.0

### Minor Changes

- 1cc069c: Every run is billed to the LLM key of whoever asked for it; there is no shared LLM key any more. Before a run, the controller checks the payer's saved key with its endpoint (a key the endpoint refuses is marked rejected), then adds it to Bifrost for that run only: each approved endpoint is a Bifrost provider (`macaron-ep-<id>`) priced from the pinned `pricing.json` (`LLM_PRICING_FILE`), and the run's virtual key may use that key alone. The key leaves Bifrost when the run stops spending; Housekeeping sweeps leftovers. Runs record their payer (`runs.payer_id`) and the key's history lists each run. Without a usable key, the bot answers with a refusal linking to the key page, and the web app's overview says so. Bifrost's shared provider and `LLM_UPSTREAM_URL`/`LLM_UPSTREAM_KEY` are gone, and `LLM_BACKEND=openrouter` refuses runs.
- 7dfb14e: Each user may set a monthly cap on what their key is billed (`users.monthly_cap_micros`, `PUT /v1/me/monthly-cap`, `GET /v1/me/month`). A run that could pass it is refused, with what's left: this month's settled runs billed to the user, plus their runs still in progress, plus the run's limit. The key page sets the cap and shows how much of it is used; the overview shows a gauge.

### Patch Changes

- Updated dependencies [7dfb14e]
  - @open-macaron/contracts@0.4.0
  - @open-macaron/review@0.3.4

## 0.3.0

### Minor Changes

- 9ab8f08: Who may trigger the bot is an account of the web app, no longer open-macaron/config's `users` lists: a mention counts only from someone with an account (by their GitHub id) or a review bot the configuration lists. A run's mode needs the capability `requiredCapability` names, held by the account it runs for: explicit commands, retries and the bot's own escalations alike; a review bot's comments count for whoever asked for the thread's last run. Asking for something one's account can't is refused with a reply that names the capability. `MACARON_ALLOWED_USER_IDS` is gone (invitations do its job); a project's `users` list is deprecated and ignored.
- b6b02bf: Approved LLM endpoints: the APIs users may send their own key to. Administrators approve them from the web app (Administration → Endpoints: a name, an https base URL whose host resolves to public addresses, an optional pricing note), then disable or enable them; a base URL never changes, and every change is recorded in `admin_audit`. `LLM_ENDPOINT_DEFAULTS` (a JSON list in the settings) approves the deployment's defaults at start, adding those missing and never updating one.
- 47abc60: Users save their own LLM key, for an approved endpoint (Settings → LLM key). The key is checked against the endpoint (`GET /v1/models`, no redirect), then sealed with AES-256-GCM under a key-encryption key from the Secret `macaron-llm-kek` (`LLM_KEK_DIR`, files `v1`, `v2`…), bound to its user and endpoint. It's write-only: only its last 4 characters are ever shown. Saving or deleting needs a sign-in younger than 10 minutes and is limited to 5 attempts an hour; each change is in the key's append-only history. `node dist/rotate-llm-keys.js` re-seals every key under the newest key-encryption key.

### Patch Changes

- Updated dependencies [9ab8f08]
- Updated dependencies [b6b02bf]
- Updated dependencies [47abc60]
  - @open-macaron/contracts@0.3.0
  - @open-macaron/review@0.3.3

## 0.2.0

### Minor Changes

- 415a29e: Sign-in for the web app: better-auth with the org GitHub App, by invitation only (or the operator's `MACARON_ADMIN_USER_IDS`). GitHub's OAuth tokens are never stored and no IP address is kept. New routes for the web app only: `/v1/me` (profile, capabilities, usage history) and `/v1/admin` (invitations, users' capabilities, audited). Runs record the GitHub id of who asked for them. Sign-in stays off until `BETTER_AUTH_SECRET`, `GITHUB_LOGIN_CLIENT_ID`, `GITHUB_LOGIN_CLIENT_SECRET` and `MACARON_ADMIN_USER_IDS` are set.

### Patch Changes

- Updated dependencies [6b1ed0d]
  - @open-macaron/contracts@0.2.0
  - @open-macaron/review@0.3.2

## 0.1.0

### Minor Changes

- f238b34: The controller can load its configuration from open-macaron/config's GitHub Pages snapshot (`CONFIG_URL`, `CONFIG_REPO_ID`) instead of `CONFIG_DIR`. It reloads when that repository's Pages deployment succeeds, applies a snapshot only if it is valid and the active LLM backend prices its models, and starts on the last applied snapshot (`config_snapshots`) when Pages is unavailable. contracts gains `PublishedConfig` and `parseConfigTree`'s shared validation.

### Patch Changes

- 92b7ca5: `parseConfigTree`, `readConfigFiles` and `loadConfigTree` move to contracts, so config-cli validates open-macaron/config with the controller's own checks. knowledge-cli's owner-approved merge now comes from the shared `@open-macaron/owners` package, with the same behavior and the same status comments. New: `@open-macaron/config-cli` (validate, build the Pages snapshot, owner-approved merges that leave changes to trust and spending settings to the platform team).
- Updated dependencies [92b7ca5]
- Updated dependencies [f238b34]
  - @open-macaron/contracts@0.1.0
  - @open-macaron/review@0.3.1
