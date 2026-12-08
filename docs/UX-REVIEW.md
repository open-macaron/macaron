# UX Review – Design

Status: design, not implemented. Mode `ux_review`, command `@macaron-bot ux-review`.

A UX, accessibility and visual design review of a pull request in one run. It reads the change through a design lens, then runs the application on the pull request and on its base, captures and measures both, and confirms or refutes each concern with evidence. On a second review of the same pull request it also compares against the commit reviewed last time and reports which earlier findings are fixed.

It is the bot’s version of two local skills, `design-review` (source reading, deterministic checks) and `pr-visual-verify` (before/after captures in every theme, DOM measurement, diff-based crop). Their rule carries over: **measure, don’t eyeball**.

## 1. Decisions

| Topic             | Decision                                                                                                                                                                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Readers           | Verified findings for the pull request’s author on top, inline on their lines; a collapsed section for a human designer below (unverified concerns, click path, stress tests, what wasn’t checked); a closing note, written for this pull request, on what a person should look at. |
| Base              | The **merge-base** of the pull request’s head and its target branch: the commit GitHub’s own diff is computed from. A warning when design files changed on the target branch since.                                                                                                 |
| Baselines         | Head vs merge-base, always. On a re-review also the last reviewed head vs the new head, and a status per earlier finding (fixed/open/unverifiable).                                                                                                                                 |
| Getting “before”  | Rebuild every commit the run needs, in the same job. No stored captures (run artifacts are kept 3 days).                                                                                                                                                                            |
| Repositories      | A UX profile shipped by runner environments (`ux.json`); Podman Desktop first. Without one: source phase only.                                                                                                                                                                      |
| Trigger           | New mode `ux_review`, new capability `ux_review`. Standalone; `full_review` is unchanged.                                                                                                                                                                                           |
| Own pull requests | Refused, as `review` refuses them: the bot doesn’t grade its own work.                                                                                                                                                                                                              |
| Images            | One composite per finding: cropped before/after (/previous), labelled, the measured element outlined in `#f0f`, redlines and numbered markers where a finding cites geometry. PNG.                                                                                                  |
| Resolution        | 2× (retina) captures in this mode only, set in the UX profile; every other mode keeps today’s 1× screenshots.                                                                                                                                                                       |
| Design knowledge  | The project’s own guidelines (Podman Desktop’s `DESIGN-GUIDELINES.md`), named in the UX profile and read at the merge-base. The generic method (checklist, how to measure) in the engine. Knowledge lessons only for what doesn’t belong in the project’s file.                     |
| Models            | The source phase on the key’s review model (text only is fine); explore and judge on the run model, which must read images.                                                                                                                                                         |
| Code              | A shared engine package, `packages/ux-review`, with no bot dependency, so a local CLI can follow. Bot mode first.                                                                                                                                                                   |
| Evidence          | A published finding needs a line the pull request adds or changes (verified by the controller on GitHub’s diff) **and** a proof: a measurement or a composite. Anything weaker moves to the designer section.                                                                       |
| Mentions          | None. The review pings no one; the design team watches these pull requests.                                                                                                                                                                                                         |

## 2. Architecture

```
@macaron-bot ux-review  (on a pull request the bot didn't open)
        │
Controller: route, capability ux_review, run model reads images
   │  scope: design-relevant files in GitHub's diff? none → "nothing here for a designer", no runner, $0
   │  context.ux = { headSha, mergeBaseSha, designFiles, baseMoved, previous?: { headSha, findings } }   ← ledger
   ▼
Runner (full environment: the application built at head, as today)
   agent-cli → packages/ux-review:
   1 source     read-only session        → concerns, colour pairs, draft states, designer notes
   2 explore    MCP session, head only   → capture plan, every state replayed and every selector found
   3 capture    code: for sha in [head, merge-base, previous?]: worktree → prepare → reset → launch → replay
   4 measure    code: geometry/overflow/wrap diffs, contrast, crop, one composite per concern
   5 judge      read-only, reads images  → verdicts, earlier findings' status, new findings, closing note
   6 verify     code: line on the diff + proof exists, else demoted to the designer section
   → result.json (action ux_review, `ux`) + attachments
        │
Controller: Gate (media, schema) → re-verify lines on GitHub's diff → one GitHub review (COMMENT)
            → runs.ux_result keeps { headSha, findings } for the next re-review
```

| Unit                       | Holds                                                                                                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/ux-review` (new) | Phase prompts, Zod schemas for every handoff, capture (from `capture.cjs`), crop (from `crop.cjs`), contrast (from `check_contrast.py`), measurement diff, composite and annotations, evidence verification, rendering. |
| `packages/agent-cli`       | The mode: runs the phases in order, builds commits through the UX profile, assembles the result.                                                                                                                        |
| `packages/contracts`       | Mode, capability, action, `RunContext.ux`, `RunResult.ux`, the UX profile schema.                                                                                                                                       |
| `packages/controller`      | Route, scope check, the image-reading check, previous review lookup, re-verification, publishing, `runs.ux_result`.                                                                                                     |
| open-macaron/runner        | `ux.json`, `podman-desktop.sh --work <dir>`, `reset-home.sh`, in `podman-desktop` and `podman-desktop-extensions`.                                                                                                      |
| The upstream repository    | Its design guidelines (`DESIGN-GUIDELINES.md` for Podman Desktop), read from the checkout at the merge-base.                                                                                                            |
| open-macaron/knowledge     | Lessons for what the project’s guidelines don’t hold (runner facts such as “the theme is `preferences.appearance`”). Rules for code-level a11y checks belong to `review`, not this mode (§10).                          |

## 3. Contracts

### Mode, Capability, Action

- `Mode` gains `ux_review`: a migration of `run_mode`, and entries in every `Record<Mode, …>`: `allowedActions` (`["ux_review", "noop"]`), `MODE_INSTRUCTIONS`, `Budgets`, `requiredCapabilities` (`["ux_review"]`). It joins `fullEnvironmentModes`.
- `Capability` gains `ux_review`, appended by a migration, with an entry in the web app’s `capabilityInfo`.
- `ResultAction` gains `ux_review`. `review` isn’t reused: its refinement requires rule verdicts, and the output renders differently.
- `ROUTES`: another pull request → pull request head. The bot’s own pull request → refused, “I don’t review my own pull requests. To check this change, use `verify` on it”, as for `review`. An issue → refused, “runs on a pull request”.
- **Models.** A launch check refuses the run when the run model doesn’t read images (`readsImages` in the endpoint’s catalog, recorded today but not enforced), with a reply that names the model and links to the key page. Without it the run fails at its first screenshot, as `verify` did on GLM 5.3. The source phase runs on the key’s review model (§4).

### Context (Controller → Runner)

`RunContext.ux`, set iff the mode is `ux_review`:

```ts
ux: {
  headSha: string;
  mergeBaseSha: string;                                   // merge-base of head and the target branch
  designFiles: string[];                                  // from the controller's scope check on GitHub's diff
  baseMoved: string[];                                    // design files changed on the target branch since the merge-base
  previous?: { headSha: string; findings: UxFinding[] };  // the last completed ux_review on this pull request
}
```

Design-relevant files are selected by globs in the engine (components, styles, tokens, locale files, assets), the same list `design-review`’s prepare script filters on. `baseMoved` non-empty: the review warns that the “before” may not match the target branch today.

### Result (Runner → Controller)

`RunResult.ux`, required iff the action is `ux_review`:

```ts
ux: {
  baselines: { head: string; mergeBase: string | Unavailable; previous?: string | Unavailable };
  findings: UxFinding[];
  priorStatus: { id: string; status: "fixed" | "open" | "unverifiable"; evidence: string }[];
  forDesigner: { concerns: string[]; clickPath: string[]; stressTests: string[]; notChecked: string[] };
  statesCaptured: { name: string; size: string; themes: string[]; crop: "cropped" | `full: ${string}` }[];
  closingNote: { items: { topic: HumanTopic; text: string }[] };   // 1–4 items, each about this change (§6)
}
type Unavailable = `unavailable: ${string}`;
type HumanTopic = "taste" | "brand" | "product" | "motion" | "copy-tone" | "rendering" | "interaction";

UxFinding = {
  id: string;            // ux-1, ux-2…; stable across loops: a re-review keeps earlier ids
  category: "visual" | "interaction" | "a11y" | "copy" | "responsive" | "motion" | "state" | "i18n" | "tokens";
  severity: "error" | "warning";
  title: string;
  explanation: string;
  guideline?: string;    // a section of the project's guidelines, e.g. "Destructive actions › Very destructive"
  line: { file: string; line: number; quote: string };   // an added or changed line
  proof: { kind: "measurement"; text: string } | { kind: "image"; attachment: string };
}
```

Matching a new observation to an earlier finding’s id is the judge’s call, backed by the evidence it attaches. A finding that fails verification is never dropped: it moves to `forDesigner.concerns` with the reason.

### Environment UX Profile

`environments/<name>/ux.json` in open-macaron/runner, copied to `$MACARON_ENV/ux.json` by the environment, validated with a contracts schema. (Not called an adapter: Macaron’s adapters are the harness adapters for Claude Code, Codex and opencode.)

```json
{
  "cdp": "http://127.0.0.1:9222",
  "page": { "titleIncludes": "Podman Desktop" },
  "prepare": "pnpm install --frozen-lockfile",
  "resetState": "bash \"$MACARON_ENV/reset-home.sh\"",
  "launch": "bash \"$MACARON_ENV/podman-desktop.sh\" --work {dir}",
  "guidelines": ["DESIGN-GUIDELINES.md"],
  "scale": 2,
  "themes": ["light", "dark", "hc-light", "hc-dark"],
  "theme": {
    "get": "window.getConfigurationValue('preferences.appearance')",
    "set": "async (t) => window.updateConfigurationValue('preferences.appearance', t)",
    "waitMs": 1200
  },
  "sizes": {
    "wide": [1451, 975],
    "narrow": [800, 900],
    "wrap": [
      [640, 900],
      [520, 900]
    ]
  },
  "annotations": {
    "outline": { "color": "#f0f", "width": 2 },
    "redline": { "color": "#f0f", "width": 1, "fontSize": 11 },
    "markers": true
  }
}
```

- `launch` builds and starts the checkout in `{dir}`, stopping the previous instance; one instance at a time, on one CDP port. `podman-desktop.sh` gains `--work <dir>`, defaulting to `$MACARON_WORK` so today’s modes are unchanged.
- `resetState` gives every build the same fresh home directory: a settings migration in one build can’t leak into the next. Theme switches only touch that throwaway home, so nothing needs restoring.
- `guidelines`: paths in the upstream repository, read at the merge-base (`git show <mergeBase>:<path>`), never at head: a pull request can’t rewrite the guidelines that judge it. When the pull request changes one, the designer section says so.
- `scale`: the device scale factor of this mode’s captures, default 2. Widths, heights, padding and annotation sizes are in CSS px.
- `annotations`: optional, the values shown are the engine’s defaults. Widths and font sizes in CSS px.
- No `ux.json`: the review runs the source phase only, and says screenshots aren’t available for this environment.

### Stored State

A jsonb column `runs.ux_result` holds the verified findings and the head of each completed `ux_review`. `previous` is the latest completed one on the thread. No new table.

## 4. Phases

Every session has a fixed tool list, a schema (`--json-schema`, draft 7) and a turn cap. Code passes data between them.

1. **Source** (read-only: Read, Grep, `git show` / `diff` / `log`; no MCP; the key’s review model, which may be text-only, e.g. DeepSeek V4.1 Flash). Gets the diff of `designFiles`, the method, the project’s guidelines at the merge-base, the repository’s lessons as skills, and `previous.findings`. Ported from `design-review` steps 2–6: references by file type, full files and their base versions, the visual / interaction / a11y / copy / responsive / motion-parameter / state-coverage / i18n fan-out / token-escape checks, the project’s guidelines, colour pairs for the contrast checker, the project’s a11y linters scoped to changed files when installed. Returns `{ concerns[{ id, category, line, question, needsRunning, guideline? }], colorPairs[{ fg, bg, where }], draftStates[{ name, purpose, hint }], forDesigner }`. A concern that needs no running app (a missing `aria-label`) goes straight to the judge with an objective check (grep output, contrast ratio), never an opinion.
2. **Explore** (MCP and the capture tool, on the head build only, capped tool calls and minutes; the run model). Turns each draft state into `steps` (click / waitFor / eval / wait) and measurement selectors, and replays them in the capture tool: a state counts only when every selector reports `found: true`. Transient states are forced with `eval` and discarded with `reloadAfter`. Returns the capture plan (the `capture-config.json` shape) and `unreachable[{ state, why }]`, which goes to `notChecked`. States are named `<subject>-<variant>-<size>`, at the wide size plus the narrow one when layout is touched, plus the wrap sizes when text can wrap.
3. **Capture** (code). For each of head, merge-base and previous: `git worktree add` (fetching the commit anonymously if the clone lacks it), `prepare`, `resetState`, `launch`, then the plan in every theme. Before each capture it freezes what changes between builds on its own: an injected stylesheet (`*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important }`), and a wait for the network to go idle. Retina through CDP (`Emulation.setDeviceMetricsOverride`, `deviceScaleFactor` = `scale`), cleared afterwards. Writes PNGs and measurement JSON per state (rect, relative to anchor, `insideAnchor`, colours, effective background, font, line count, scroll vs client width). A step that fails on a baseline is evidence (“this state doesn’t exist before”), not a crash. Explore’s own head captures are discarded: every side is captured the same way.
4. **Measure** (code). Per selector, before vs after: position relative to the anchor, `insideAnchor`, overlaps, `overflowsX`, lines, font sizes, colours. Contrast for every measured text/background pair and every `colorPairs` entry, in every theme. The crop. A composite per concern (§5). Writes a compact digest for the judge, not the raw dumps.
5. **Judge** (read-only, reads images; the run model). Gets concerns, the digest, the composites, the project’s guidelines and the earlier findings. Returns per concern `confirmed | refuted | could_not_settle` with evidence references, `priorStatus` for every earlier finding, `newFindings` (each citing a measurement or a composite), which composites to publish, which redlines each composite draws, and the closing note (§6).
6. **Verify** (code). Each finding’s line is on an added or changed line of the diff, with that quote; its proof exists (the attachment was made, or the measurement text matches a value in the digest); its `guideline`, when set, names a heading of the guidelines file. Attachments are kept within the limits (§5), ranked by severity. What fails is demoted to the designer section with the reason.

The first implementation step is a spike on a runner: a 2× capture of Podman Desktop under Xvfb (1600×1000 screen, software rendering) must give a 2902×1950 image for a 1451×975 viewport. If CDP emulation doesn’t, the fallback is launching Electron with `--force-device-scale-factor=<scale>`.

## 5. Images

- **Crop** (from `crop.cjs`, `pngjs`): pixel diff with a per-channel threshold and a block filter against anti-aliasing noise; the changed box is unioned over themes and sides so every panel lines up; padded 24 CSS px, at least 480×240 CSS px, clamped to the image. No difference, or more than 80% changed: the full window, and the caption says so.
- **Composite**: an SVG with the cropped panels as PNG data URLs, labels as `<text>`, annotations as `<rect>` / `<line>` / `<text>`, rendered to PNG by `@resvg/resvg-wasm` (maintained, WASM: no native build, no browser) with a bundled OFL font (Inter: `.ttf` and `OFL.txt` in `packages/ux-review/assets/`). Same output on a runner and a laptop.
  - Panels: **Before** (merge-base `abc123`) | **After** (head `def456`), and **Previous** (`9f8e7d`) on a re-review when that region changed since. A label strip above each: commit, theme, size.
  - **Outline:** the measured element, on every panel, `annotations.outline` (default `#f0f`, 2 CSS px).
  - **Redlines:** only when a finding cites geometry. Dimension lines between measured rects (a gap, a width, an offset) with their value in CSS px on each panel, so the change reads directly: `8 px` before, `−14 px` after. `annotations.redline` sets colour, stroke and label size.
  - **Markers:** numbered circles (①, ②…) on the composite, matching the finding numbers in the review, when one composite carries more than one finding or redline. Off with `annotations.markers: false`.
  - One theme, the one where the issue shows; a grid with one row per theme when the finding depends on the theme.
- **Format:** PNG, never lossy: proofs depend on 1 px lines, text edges and colour values. GitHub’s attachment docs list PNG, GIF, JPEG and SVG, not WebP or AVIF, and the Gate refuses AVIF. A cropped 2× composite should weigh a few hundred kB, so the run’s 50 MB is not what binds: its 20 files are, which is why there is one composite per finding. Each image stays under GitHub’s 10 MB per image (stricter than the Gate’s 25 MB per file), downscaling a full-window theme grid when needed. `@jsquash/oxipng` (lossless) only if sizes ever matter.
- **Display:** composites are embedded as `<img src="…" width="<CSS width>" alt="…">`, so a 2× image shows at its CSS size, sharp on high-density screens.
- Implementation checks: resvg-wasm’s `fontBuffers` option, and a version older than the catalog’s 3-day `minimumReleaseAge`.

## 6. Publication

One GitHub review, event COMMENT, on the reviewed head:

```md
## UX / a11y review: 2 findings, 1 earlier finding fixed

Compared head `def456` with merge-base `abc123` (and the previous review at `9f8e7d`). States: …

### Findings

1. ❌ **Status label renders below the header** · a11y · `Page.svelte:42`
   Measured: label y=120..134, header ends at y=120 (640 px, dark). ①

   <img src="attachment:ux-1" width="600" alt="Before / after, dark, 640 px">

### Since the last review

| Finding                     | Status   | Evidence              |
| --------------------------- | -------- | --------------------- |
| ux-3 Button wraps at 520 px | ✅ fixed | lines 2 → 1 at 520 px |

<details><summary>For a designer: what still needs human eyes</summary>
Unverified concerns · click path · real-content stress tests · not checked (RTL, …) · states captured, crop fallbacks
</details>

> This was an AI read of the change: it measured and compared, but it has no eye for design. The new status
> label is the first warning colour in this header – whether it fits Podman Desktop’s look is a person’s call.
> The spinner now eases in over 280 ms; worth watching it run to judge how it feels.
```

- An inline comment per verified finding, on its line, with its composite. Earlier threads are left alone: GitHub marks them outdated.
- **The closing note** is a blockquote at the very end, written by the judge for this change, never a fixed text that readers learn to skip. It picks only the topics the change touches (taste, brand fit, product fit, how motion feels, the tone and emotional weight of copy, real-device rendering, live interaction) and says what about this change a person should look at. It invites a look rather than disclaiming. The schema requires 1–4 items, each about this change; a unit test checks that two different fixtures don’t produce the same note. It mentions no one.
- `baseMoved` non-empty: a line under the heading, “`main` changed these design files since this branch started: …; the before may not match `main` today”.
- The footer as for every run (loop, runner, run, cost), plus the baselines.
- No design file changed: a short reply, no review, no runner.
- Mentions defused (`sanitize()`), as every published text. The bot pings no one.
- GitHub limits a review body to 65,536 characters: the designer section is cut first, then the earlier findings’ table, never the findings or the closing note.

## 7. Failures, Budget, Time

| Failure                                     | Outcome                                                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run model doesn’t read images               | Refused at launch, with a reply naming the model                                                                                                     |
| Source session fails or breaks its schema   | One retry, then the run fails (😕, `retry` hint)                                                                                                     |
| Explore can’t reach a state                 | That state goes to `notChecked`; the others go on. None reachable: source-only review, saying so                                                     |
| Merge-base or previous build fails          | That side is `unavailable: build failed (…)`. Without a merge-base, findings stand on code proof alone and the review says the comparison is missing |
| Previous head can’t be fetched (force push) | No delta; earlier findings are judged on head alone, and the review says why                                                                         |
| Judge fails                                 | One retry, then the source concerns are published unverified, all in the designer section                                                            |
| Over the attachment limits                  | The highest-severity composites are kept; the other findings keep measurement proof only                                                             |

- **Budget:** `budgets.ux_review` in open-macaron/config (defaults in `global.yaml`); watchdog, caps, `stop` and `retry` as for every mode. Session caps to start with, tuned on the sandbox: source 40 turns, explore 80 tool calls, judge 30 turns.
- **Time:** two Podman Desktop builds (install + build ≈ 4–6 min each), three on a re-review, plus captures: about 20–35 min. `timeout-minutes` 60 for this mode. A re-review skips the previous build when no design file changed between the previous head and the new one.
- **Cleanup:** none; the runner is thrown away.

## 8. Testing

- **`packages/ux-review` (unit):** crop (the `crop.selftest.cjs` cases on synthetic PNGs: no change, mostly changed, one box across themes and sides, clamping); contrast (known WCAG pairs, `color(srgb …)` and `oklch()` input); measurement diff (fixture JSON; podman-desktop#19398 as the reference: label y=120..134, header ends at y=120 → outside the anchor); composite (dimensions and sampled pixels: the label strip, a `#f0f` outline pixel at the rect, a redline; not a golden image: font hinting drifts); verify (added line passes, context line or wrong quote demoted, missing attachment demoted, unknown guideline heading demoted, limits drop lowest severity first); every handoff schema and the UX profile schema; the closing note (two fixtures, two different notes; no mention); rendering snapshots (first review, re-review, source-only, nothing for a designer, base moved, over the size limit).
- **`agent-cli`:** phase order with fake sessions and each fallback of §7; worktree and build orchestration with a stub `ux.json`; guidelines read at the merge-base, not head; result assembly.
- **`controller`:** routes (own pull request and issue refused), capability, the image-reading check, the scope check (no dispatch without design files), `baseMoved`, `runs.ux_result` written and picked as `previous`, line re-verification on a fixture diff, publishing (integration, msw), the migration.
- **Live, sandbox only:** first the retina spike (§4). Then a pull request with a deliberate contrast regression and an overflow at a narrow width → `ux-review` → a fix → `ux-review` again: findings, composites, ✅ fixed, previous build skipped when no design file changed, cost settled. Then a copy of the podman-desktop#19398 change: the bot must find what the skill found.

## 9. Limits

What this design can’t do, or does worse than the local skills:

- **No permanent storage.** Every run rebuilds what it compares; only the verified findings survive a run.
- **Linux rendering.** Runners render with Linux fonts, on Xvfb, without a GPU. Pixel-level type judgments don’t carry over to macOS, where most designers look.
- **Noise between builds.** Animations, timestamps, container lists and online content change on their own. Freezing (§4) removes most of it; what remains widens crops or falls back to full windows.
- **Exploration can fail.** A state explore can’t reach yields no finding, only a “not checked” line.
- **Prompt injection through the app.** The judge reads what the pull request’s code renders. Verification bounds it (a real added line, a real measurement): a tampered pull request can hide a problem, never invent one.
- **20 attachments per run,** and 10 MB per image on GitHub.
- **Podman Desktop and its extensions only,** on Linux, in the default locale.
- **No taste.** Brand, product fit, how motion feels, the emotional weight of copy: the closing note hands these to people.

## 10. Out of Scope

- From the skills, still a human’s: taste and brand fit, product fit, how motion feels, real-device rendering, live interaction (drag, races), emotional response to copy.
- Code-level a11y checks that need no running app (an icon-only button without `aria-label`, a `<div>` with a click handler, an animation without a `prefers-reduced-motion` fallback) are better as knowledge rules (`global/rules/a11y/…`), enforced cheaply by `review` on every pull request. This mode still reports them when it finds them.
- Not in this version: the local CLI, folding into `full_review`, video, environments other than Podman Desktop and its extensions, caching baselines across pull requests, a configurable list of people to mention.

## 11. Dependencies

New entries in the catalog of `pnpm-workspace.yaml`, pinned, each older than `minimumReleaseAge`:

| Package             | For                                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@resvg/resvg-wasm` | Composite SVG → PNG with the bundled font                                                                                                                                                            |
| `pngjs`             | Pixel diff, crop, decoding panels                                                                                                                                                                    |
| `playwright-core`   | CDP capture and measurement (the catalog’s Playwright version; no browser download). If it weighs too much in the `macaron-agent.mjs` bundle, capture loads the environment’s own Playwright instead |
| `colorjs.io`        | Parsing any CSS colour, WCAG contrast                                                                                                                                                                |
| `@jsquash/oxipng`   | Optional, lossless PNG optimisation                                                                                                                                                                  |

Plus Inter (`.ttf` and `OFL.txt`), vendored in `packages/ux-review/assets/`.

The skills’ Python and shell scripts are ported, not shipped: `check_contrast.py` becomes TypeScript on `colorjs.io`; `compare_visuals.py` (an HTML report) is replaced by the composites; `prepare_pr_review.sh` splits into the controller’s scope check and agent-cli’s worktrees (the runner has no GitHub token).
