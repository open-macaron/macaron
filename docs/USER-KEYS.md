# Users' own LLM keys

Every run is billed to a key of whoever asked for it, on an endpoint an administrator approved, under monthly caps the user sets on that key (epic #51). A user may save several keys: their default pays everywhere, except on the organisations and repositories they set another key for (§6). This document is the design #58–#61 implement, and what the spike (#57) verified it on.

## 1. What Bifrost does (verified, #57)

Against `deploy/bifrost/dev.sh up` (Bifrost v2.3.0, the pinned image, configured like production), with the company gateway and a real key standing in for a user's:

| Question | Answer |
|---|---|
| A provider at runtime, base type `anthropic`, a custom `base_url`, one key? | Yes: `POST /api/providers` (`custom_provider_config.base_provider_type: anthropic`), then `POST /api/providers/{p}/keys`. Key values come back masked (first and last 4 characters). |
| Does it answer Claude Code's calls? | Yes, once `allowed_requests` has `responses`, `responses_stream`, `count_tokens` and `list_models` (Bifrost maps Anthropic Messages to `responses`): messages, streaming, token counting and the model list all work through the edge. |
| Routing | A virtual key whose `provider_configs` hold only that provider routes unprefixed model names (`claude-haiku-5-5`) to it: Claude Code needs no change. |
| Pricing | A runtime provider's models are **unpriced** (`/api/models/details` has no costs: charged $0, so a budget can't limit them). A `provider`-scoped **pricing override** per model fixes it; `/api/models/details` then reports the prices under `overridden_pricing`. Charges were exact (2 calls × (10 in × $1/M + 4 out × $5/M) = $0.00006). |
| One user's run using another's key? | Not when the virtual key's `key_ids` names the run's key: with a valid and an invalid key on the same provider, the key bound to the invalid one failed every call (401), the other succeeded every call. **Never `key_ids: ["*"]` on a shared provider.** |
| A key deleted mid-run | Its virtual key's next call fails (`no_key_supports_model`): settlement cuts access at once. |
| A Bifrost restart (`source_of_truth: config.json`) | **Runtime providers and their keys are gone**; pricing overrides and virtual keys stay, but virtual keys lose their bindings to the providers. |
| Keys at rest | Encrypted (`BIFROST_ENCRYPTION_KEY`): a 128-character ciphertext in `config_keys`; the key appears in no table, in no `pg_dump`, and not in Bifrost's logs. |
| A private base URL | Refused by Bifrost itself (400, "private IP addresses are not allowed"), on top of our own check and the egress NetworkPolicy. |

## 2. How it works

```mermaid
flowchart LR
  Admin -->|approves| EP[(llm_endpoints)]
  EP -->|ensure, before each mint| BP["Bifrost provider macaron-ep-&lt;id&gt;<br/>base_url, allowed requests,<br/>price overrides from its catalog"]
  User -->|saves, checked with the endpoint| K[(llm_keys<br/>sealed under the KEK)]
  User -->|sets keys for orgs and repos| T[(llm_key_targets)]
  Launch["RunLauncher.launch"] -->|payer, repository| Pick["LlmKeysService.keyFor<br/>repo, else org, else default"]
  T --> Pick
  K --> Pick
  Pick -->|that key's caps| Check["LlmKeysService.upstreamFor<br/>unseal, check with the endpoint"]
  Check -->|the chosen key| Mint["BudgetService.mint"]
  Mint -->|add key macaron-run-&lt;run&gt;| BP
  Mint -->|virtual key, key_ids: that key only| VK[virtual key]
  VK -->|runner| BP -->|user's key| Upstream[user's endpoint]
  Stop[completion, abort] -->|remove the run's key| BP
  Settle[settlement] -->|read spend, delete the virtual key| VK
```

- **One Bifrost provider per approved endpoint** (`macaron-ep-<endpoint id>`, base type anthropic, the four request types Claude Code sends, 16 requests in flight). The controller ensures it before every mint (`BifrostKeys`), since a Bifrost restart drops providers created at runtime.
- **Prices are provider-scoped overrides,** one per model a run uses, created or brought back to the price in the endpoint's catalog (§7): every field Bifrost's price patch accepts, zeros for a free model. With no provider configured Bifrost lists no catalog price at all, so its own price list is never what bills a run.
- **The user's key is in Bifrost for one run only:** added to the endpoint's provider under the run key's name (`macaron-run-<run id>`) when the run is minted, and the run's virtual key may use that key alone (`key_ids`). It is removed as soon as the run stops spending (completion or abort); settlement still reads the spend from the virtual key, then deletes it. Housekeeping sweeps any user key no unsettled run names.
- **A Bifrost restart breaks in-flight runs** (their keys and bindings are gone). `deploy.sh` refuses to restart Bifrost while a run is unsettled; an eviction mid-run fails that run, and its user retries.
- **Prices are list prices.** An endpoint may bill differently (the company gateway does): the web app says "estimated", and each endpoint carries a pricing note.
- **No shared key:** Bifrost's configuration has no provider and no LLM key.

## 3. Storing users' keys (#59)

- AES-256-GCM (`node:crypto`, 12-byte IV, 16-byte tag, both enforced), sealed under a key-encryption key (KEK) in its own Secret, `macaron-llm-kek`, mounted read-only as files (`v1`, `v2`…, mode 0440) in the controller only. Never an environment variable, never in Postgres, `pg_dump` or the repository. The cluster has no Vault, External Secrets or KMS: its namespace admins can read Secrets. The key page says so.
- AAD = user id + endpoint id: a ciphertext can't be moved to another user or endpoint (moving one between two keys of the same user on the same endpoint gains nothing). Each row has its `kek_version`. Rotation: `LLM_KEK_ROTATE=1 provision-secrets.sh`, a controller restart, `node dist/rotate-llm-keys.js` in the pod, then `LLM_KEK_RETIRE=<n>` (docs/DEPLOYMENT.md §4).
- Unsealed in two places only: `LlmKeysService.upstreamFor`, which hands the key to Bifrost for one run, and the rotation.
- Write-only: the API returns each key's name, endpoint, last 4 characters, status, validation date, targets and month (caps, spend, reservations); never the key, nor its ciphertext. Saving needs a sign-in younger than 10 minutes (the session's creation, which renewals don't move), allows 5 attempts per user and hour and one at a time, and checks the key with its endpoint (`GET /v1/models`, `x-api-key`, no redirect, through a lookup that refuses non-public addresses at connect time). No database connection is held during that check. The form field is `_key`: remote forms never send it back.
- Before each run the key is checked again: one the endpoint now refuses is marked `rejected` and the run is refused.
- Append-only `llm_key_events` (triggers refuse update, delete and truncate, except with the user): created, replaced, deleted (with what fell back to the default), used by a run (with its thread), rejected by the endpoint, unreachable. Each event keeps the key's id and its name then, without a foreign key: the history outlives its keys.

## 4. Who pays (#60) and how much (#61)

- The run is billed to the account it runs for (#71), recorded on `runs.payer_id`: whoever asked, or for escalations, retries and review bots' comments, whoever asked first; and to one of that account's keys (§6), recorded on `runs.llm_key_id`. Without a usable key (none saved, no default and none set for the repository, rejected, endpoint disabled, unreadable, endpoint unreachable) the run is refused with a reply that says why and links to the key page.
- A monthly cap per key (calendar month, UTC), optional: a run is refused when what the month was billed to its key, plus the limits of the key's runs in progress, plus its own limit would pass the cap. The refusal names the key and says what's left. Per-repository and per-thread caps apply as well.
- A monthly token cap per key, for runs on free models, which cost $0 and so never meet the dollar cap: the same rule over tokens (what the key's runs on free models used this month, plus the token ceilings of those in progress, plus the run's own ceiling), with the same refusal (`this run may use up to 50M tokens, and the monthly token cap of 500M on your key "Work" has 20M left: …`). Every key starts at 500M (`DEFAULT_MONTHLY_TOKEN_CAP`); clearing it means no cap, as for dollars.
- Caps are per key so that a work key and a personal key keep budgets of their own. A deleted key's runs keep their spend in the ledger, but `runs.llm_key_id` goes null: they count against no key any more.

## 5. Choosing the models (#131)

- **Each key picks its models**, among what its endpoint offers at a price or for free (§7): a model, a fast model, and a model per mode (`llm_key_mode_models`: plan and implement on one model, review and verify on another). A blank pick means the endpoint's default (an administrator sets a default model and fast model per endpoint), and a mode without a pick runs on the key's model. The `review` pick also checks a full review's rules. Free models are labelled `(free, capped by tokens)`: a run's USD budget or token cap can't bound any other model (DESIGN.md, "Bifrost only charges priced models, so a free one is capped by tokens").
- **The database keeps a key's picks on its endpoint** (composite keys from `llm_keys` to `llm_endpoint_models`). Saving a pick the endpoint doesn't offer at a price is refused with the offending field. Replacing a key's secret keeps its endpoint and its picks: a key for another endpoint is another key.
- **At launch:** the model is `mode pick ?? key's model ?? endpoint default`, and the fast model `pick ?? endpoint default`. A `full_review` runs on its own mode's model, and checks its rules on the `review` mode's, in rule sessions of their own when it isn't the run's model (`review.model` in the context, a model the run's key allows). Only the models a run uses are checked. This applies to every run on the key: the payer's own runs, and the escalations, retries and review comments billed to them.
- **A model no longer offered at a price refuses the run,** whether it was picked or an endpoint default, rather than silently running on another one. The refusal names the key and the model and links to the key page.
- **Only models that read images belong in a catalog's offer:** `reproduce`, `verify` and `implement` runs look at their screenshots, and a text-only model fails the run at its first image (`rits/zai-org/glm-5-3` was dropped for that). Catalogs record whether a model reads images (`supports_vision` in a pricing document).
- **The configuration's `model` and `fastModel` are ignored,** and accepted until open-macaron/config drops them. The per-mode `models` went first: a benchmark on 2026-11-20 (5 Podman Desktop pull requests and a sandbox one) found the free DeepSeek V4.1 Flash as good as Sonnet at checking rules, so the choice moved to each user, then to each key. EnMaaS is withdrawing DeepSeek; the same benchmark on 2026-12-09 (the 5 pull requests, 3 runs each) found the free Muse Spark (`rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4`, which also reads images) as good, and faster (80 s against 113 s a review): it replaces DeepSeek in the pinned price list.
- **The migration copied each user's picks** (`users.model_preferences`, kept unused until a later release drops it) onto their keys, where the key's endpoint offers that model at a price; a pick it doesn't stays blank.
- **A key's review model became its `review` pick** (`20261210100628_key_mode_models`); `llm_keys.review_model_id` stays, unused, for the previous release during the rollout, until a later release drops it.

## 6. Several keys

- A user may save up to 10 keys (`MAX_LLM_KEYS`), each with a name of their own (`Work`, `Personal`). Names are letters, digits, spaces and `._-` only: refusals quote them on GitHub, where `@`, markdown or a link would do more than name a key.
- **The default key** pays for every repository no target names. A key saved while the user has no default becomes it (their first, or the next one after they deleted the default, as the add dialog says); another becomes it on the key page (one default per user, a partial unique index). Deleting the default leaves none: runs on repositories no target names are refused until the user makes another key the default, and the key page and the overview say so.
- **Targets** (`llm_key_targets`): an organisation (`podman-desktop`) or a repository (`podman-desktop/extension-bootc`), lowercase since GitHub's names aren't case-sensitive, set to one key. At launch the key is the one set for the repository, else for its organisation, else the default (`LlmKeysService.keyFor`). Nothing is unsealed until that choice is made and its caps passed; `upstreamFor` then unseals that key alone. At most 200 targets per user.
- Deleting a key drops its targets: they fall back to the default. The delete dialog lists them and names the key that will pay for them, or warns when there is none; the history's `deleted` event records them.
- Replacing a key's secret (`PUT /v1/me/llm-keys/{id}`) keeps its name, targets and caps; renaming, making it the default and its caps go through `PATCH`. Saving, replacing and deleting need a fresh sign-in; saving and replacing count against the 5 attempts per hour, across all of the user's keys. `PATCH` and targets need neither: they only choose among keys the user already proved, and set caps on them.
- Every change to a user's keys and targets takes a transaction-scoped advisory lock on that user (`lockKeysOf`), so the checks on their number, names and default hold across controller replicas; a row lock can't, as a first key has no row yet.
- A key deleted after the launcher chose it refuses the run (`this account's LLM key was deleted meanwhile`), whether the deletion is seen by the cap check, the unsealing, or the run's foreign key.
- The migration made each existing key its user's default, named after its endpoint, with the user's caps, and attributed every past run to it. It keeps `users.monthly_cap_micros` and `monthly_token_cap`, unused, so a controller of the previous release keeps reading users during the rollout; a later migration drops them (#259). What can't stay compatible: the previous release saves a key by `user_id`, no longer unique, so a save it handles during the rollout fails, and the runs it starts then aren't attributed to a key (repository and thread caps still bound them). Rolling the controller back past this release leaves saving keys broken until it rolls forward again.
- Model picks (§5) stay per user, whichever key pays.

## 7. Endpoints' providers and catalogs

- **Providers** (`packages/providers`) are what differs between kinds of endpoint: how a key is checked, and where models and prices come from. The controller gives a provider its safe GET (public addresses only, no redirect, bounded) and keeps every policy; a provider only returns data. An endpoint's provider never changes, like its base URL; there is one endpoint per provider and base URL. Two providers:
  - **`generic`:** any Anthropic-compatible API, its keys checked on `GET /v1/models`, its models and prices uploaded by an administrator as a `pricing.json` (Bifrost's price-list format, plus `free` and `max_run_tokens`).
  - **`openrouter`:** OpenRouter's Messages API at its own base URL (`https://openrouter.ai/api`, an administrator types none). A key is checked on `GET /v1/key` (its model list is public, so it would accept any key), in `x-api-key` as runs send it. Models and prices come from its public list (`/api/v1/models`, fetched from that fixed address only, up to 8 MB), synced daily (`sync-catalogs`, 04:43 UTC) or on demand from the endpoint's page. Only models that speak the Messages API with tools are kept, and moving aliases (`~vendor/…-latest`) are left out. New models stay unoffered until an administrator offers them; a price change is a new price row, applied to the next run; a model the list drops loses its price.
- **Catalogs** (`llm_endpoint_models`): each endpoint's models, offered by an administrator, never deleted. A model is priced (input and output above $0, every field Bifrost's price patch accepts), free with a token ceiling, or unpriced: an unpriced model can't be offered. An upload replaces the catalog: a changed price is a new row, a model it no longer names loses its price and stops being offered.
- **What a feed can price:** per-token prices only, as Bifrost bills them (`prompt`, `completion`, cache reads, cache writes and 1-hour cache writes), with the long-context tiers Bifrost has a field for (above 100K, 128K, 200K and 272K prompt tokens; cache prices only above 200K). Reasoning tokens are billed as output, and images and audio as input: a model that prices them apart, at no more than those rates, is kept (Bifrost bills them as output or input tokens, at those rates). A model is left unpriced, with the reason in the sync's report, when it charges per request, for images, audio or reasoning above those rates, for image or audio output, when its price varies (`-1`), changes at another size or with the time of day, when it's free on OpenRouter (a feed never makes a model free), or when its input or output costs less than $0.01 per million tokens (`FEED_PRICE_FLOOR`: below it a dollar budget bounds nothing). Claude Haiku 5.5 is unpriced for that reason today: its cache reads cost more above 100K tokens, which Bifrost can't bill. The one charge tolerated is `web_search`, per search a session asks for: Bifrost can't bill it, so a run that searches the web can exceed its budget by those fees.
- **Names:** OpenRouter's ids (`anthropic/claude-sonnet-5.5`) can't be run names, since Bifrost reads a known prefix as one of its own providers. A run uses the id with its first `/` turned into `:` (`anthropic:claude-sonnet-5.5`); the run's upstream key aliases it back to the id, and the price override matches the id, as Bifrost prices the request it sends upstream (an override on the alias would bill $0).
- **Prices** (`llm_model_prices`) are append-only: every price a model had, with its source (`seed`, `upload`, `feed`). A database check keeps a feed from ever making a model free; composite keys keep a model's current price its own, and an endpoint's defaults its own models.
- **Runs** resolve their models (the key's picks, else its endpoint's defaults, §5), and record what they were minted with (`run_models`: model and price per role). The Bifrost overrides come from those prices; settlement reads `run_models`, never the live catalog.
- **The migration** seeded every existing endpoint with `deploy/bifrost/pricing.json` as literal values, filtered as the controller filtered it before, and the configuration's models as defaults: runs cost what they did. A new generic endpoint brings its own `pricing.json` when it's approved; one approved by `LLM_ENDPOINT_DEFAULTS` starts empty, and runs on it are refused until an administrator uploads one. `LLM_PRICING_FILE` is no longer read; it stays set, and mounted, for a rollback, and goes in a later release. A later migration made endpoints unique per provider and base URL rather than per base URL, so OpenRouter can be approved beside a generic endpoint someone pointed at it; a controller rolled back past it can't approve an endpoint (its `ON CONFLICT (base_url)` matches no index), everything else works.

