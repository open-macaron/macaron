# UX Review – Design

Status: design, not implemented. No new mode: UX, accessibility and design checks run in `verify` and `full-review`, with tools and a skill shipped by the runner environment, and accessibility rules in open-macaron/knowledge.

What a UX review gives a pull request: the change read through a design lens, the application run on the pull request and on its base, both sides captured in the themes that matter, measured instead of eyeballed, and every concern confirmed or refuted with a cropped, annotated before/after image. On a second review of the same pull request, which earlier findings are fixed.

It is the bot’s version of two local skills, `design-review` (source reading, deterministic checks) and `pr-visual-verify` (before/after captures in every theme, DOM measurement, diff-based crop). Their rule carries over: **measure, don’t eyeball**.

## 1. Decisions

A first version of this document proposed a dedicated mode (`ux_review`). Discussed with the maintainer on 2026-12-08: a new mode is maintenance for every mode after it, and the needs fit the existing box. The dedicated mode stays described in §9, for if they stop fitting.

| Topic | Decision |
| --- | --- |
| Command | `@macaron-bot verify` with an instruction about UX, accessibility or design (`verify the UX of this change in all themes`). `@macaron-bot full-review` adds the knowledge rules in the same run, one review. No new mode, no new capability |
| Checks that need no running app | Knowledge rules (`projects/podman-desktop/rules/a11y/…`, `global/rules/a11y/…`), checked by `review` and `full-review` one rule at a time (§5) |
| Checks that need the running app | `verify`, which already builds the application, drives it and attaches screenshots |
| Tools | In the runner environment (`environments/podman-desktop/tools/`): `screenshot.mjs` gains options, new tools compose and measure contrast (§3). Options the model picks, never on by default: one screenshot of the current theme stays what it is today |
| Method | A skill in the environment (`ux-verify`), followed when the request is about UX, accessibility or design (§4) |
| Before/after | The agent builds the base itself in a worktree, captures, then captures the pull request’s build. Nothing stored between runs |
| Re-review | A convention in the skill: the summary records the reviewed commit and the findings; the next run reads them from the earlier loops (`priorLoops`) (§4) |
| Design guidelines | The project’s own: Podman Desktop’s `AGENTS.md` already points to `DESIGN-GUIDELINES.md`, which the harness loads. The skill cites its sections |
| Images | One composite per finding: cropped before/after, labelled, the element outlined in `#f0f`, redlines and numbered markers where a finding is about geometry. PNG, 2× |
| Models | `verify`’s run model, which must read images (it already must) |
| Mentions | None |
| Macaron itself | Almost no change (§6) |

## 2. How a Request Runs

```
@macaron-bot verify the UX of this change          @macaron-bot full-review
        │                                                  │
        ▼                                                  ▼
  verify run (unchanged mode, budget, Gate)        verify session  ∥  rule sessions (knowledge a11y rules)
        │                                                  │                      │
  environment AGENTS.md: "UX, accessibility or design → follow $MACARON_ENV/skills/ux-verify"
        │
  ux-verify skill:
   1 read the diff and DESIGN-GUIDELINES.md → concerns, states to capture, themes that matter
   2 earlier UX loop in priorLoops? → its commit and findings
   3 base:  git worktree at the merge-base → build → launch → screenshot.mjs (states × themes, --scale 2, --measure)
   4 head:  the checkout as built by the environment → the same captures
   5 compose.mjs → cropped before | after (| previous), annotated; contrast.mjs → ratios
   6 message: findings with measurements and composites, designer notes, closing note, ### Verdict
        │
  Controller: Gate → one comment (verify) or one review (full-review), as today
```

## 3. Runner Tools

In `open-macaron/runner/environments/podman-desktop/tools/` (and `podman-desktop-extensions`), installed by the environment as `screenshot.mjs` is today. Every option is opt-in: without options each tool does what the simplest use needs, and the skill tells the model when to ask for more.

### `screenshot.mjs`, Extended

Today: `--out FILE.png [--selector CSS]`, the whole window or one element, at 1×, in the current theme. Unchanged without new options. New options:

| Option | Does |
| --- | --- |
| `--themes all` or `--themes light,dark,…` | Captures once per theme, switching through CDP (`window.updateConfigurationValue('preferences.appearance', t)`), restoring the original after; `FILE-<theme>.png` per theme |
| `--scale 2` | Device scale factor through CDP (`Emulation.setDeviceMetricsOverride`), cleared after. Sizes stay in CSS px |
| `--size 800x900` | Viewport for the capture (narrow widths, wrapping) |
| `--steps steps.json` | Click / waitFor / eval / wait before capturing, as `capture.cjs` does, so the same state is reached on both builds |
| `--measure selectors.json` | Writes `FILE.json`: per selector, rect, rect relative to an anchor, `insideAnchor`, colour, effective background, font, line count, scroll vs client width; `found: false` when absent |
| `--freeze` | Injects `*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important }` and waits for the network to go idle, so two builds differ only by the change |

### New Tools

| Tool | Does |
| --- | --- |
| `compose.mjs --before A.png --after B.png [--previous C.png] --out F.png [--annotate notes.json]` | Pixel diff with a threshold and a block filter, one crop box for every panel (padded 24 CSS px, at least 480×240, full image when nothing or almost everything changed), panels side by side with a label strip (commit, theme, size), then annotations: an outline around a rect, a redline between two rects with its value in CSS px, an arrow, a numbered marker. Colours and widths from `--style` (default: `#f0f`, outline 2 CSS px). Prints the crop box and whether it fell back to the full image |
| `contrast.mjs --pairs 'fg,bg' …` or `--measured FILE.json` | WCAG ratios and AA/AAA pass for any CSS colours, including `color(srgb …)` and `oklch()`, read straight from `--measure` output |

Composites are SVG (panels as PNG data URLs, labels and annotations as SVG elements) rendered to PNG by `@resvg/resvg-wasm`, with Inter (OFL, `.ttf` and `OFL.txt` beside the tools): no browser, no native build, the same output on a runner and a laptop. `pngjs` for the diff and the crop, `colorjs.io` for colours. All pinned in the tools’ `package.json`.

Ported from the local skills: `capture.cjs` → `screenshot.mjs` options, `crop.cjs` → `compose.mjs` (its self-test kept), `check_contrast.py` → `contrast.mjs`. `compare_visuals.py` (an HTML report) isn’t needed: composites replace it.

### Building the Base

`podman-desktop.sh` builds and starts whatever `$MACARON_WORK` points at, so the base needs no new script:

```sh
git worktree add "$RUNNER_TEMP/base" <merge-base>
(cd "$RUNNER_TEMP/base" && pnpm install --frozen-lockfile)
MACARON_WORK="$RUNNER_TEMP/base" bash "$MACARON_ENV/podman-desktop.sh"   # builds and starts the base
# … captures …
bash "$MACARON_ENV/podman-desktop.sh"                                    # back to the pull request's build
```

The merge-base is `git merge-base HEAD <target branch>`, fetching the target branch anonymously if the clone lacks it: the commit GitHub’s own diff starts from. The skill warns when design files changed on the target branch since. Both builds share Podman Desktop’s home directory; the skill resets `settings.json` to the environment’s before each launch, so a migration in one build can’t leak into the other. The pull request’s own build is reused (`--no-build`) when nothing changed it.

## 4. The `ux-verify` Skill

`environments/podman-desktop/skills/ux-verify/SKILL.md`, linked into `$MACARON_ENV/skills/ux-verify/` by the environment (`ln -s "$ACTION_PATH/skills/ux-verify" "$MACARON_ENV/skills/ux-verify"`): one source, no copy to keep in sync. It is text only; the tools stay copied, as they need `npm ci` in `$MACARON_ENV/tools`. On Windows, Git Bash’s `ln -s` makes a copy unless `MSYS=winsymlinks:nativestrict` is set, and native links need an administrator or Developer Mode (hosted Windows runners run as an administrator); where a link can’t be made, the environment copies. The environment’s `AGENTS.md` gets one paragraph: when the request is about UX, accessibility, design or visuals, follow it. It is the two local skills merged and rewritten for a run where nobody can answer questions:

1. **Read before running.** The diff, the full changed files and their base versions, the shared layout component that hosts a changed snippet, `DESIGN-GUIDELINES.md`. Concerns are questions with a file and line; most need the app, some (a missing `aria-label`) don’t.
2. **Plan small.** States from the diff and the concerns, not a checklist: one per rendered variant the change touches, at the wide size, plus a narrow one when layout changed, plus narrower ones when text can wrap. Themes: all four when colours, tokens or contrast are involved; the current one otherwise.
3. **Capture both sides the same way**, with the same steps file, `--freeze`, `--scale 2`, `--measure`. Force transient states with an `eval` step; never race the real trigger.
4. **Measure, don’t eyeball.** Geometry from `--measure`, ratios from `contrast.mjs`, never estimated. The author’s own screenshots are claims to reproduce, not evidence.
5. **Compose and annotate** one image per finding with `compose.mjs`, and attach it with `macaron-agent attach`. A run attaches at most 20 files: composites, not raw captures.
6. **Re-review.** When an earlier loop’s summary holds a UX review (`UX-reviewed <sha>: ux-1 …; ux-2 …`), build that commit as a third side, compare, and report each earlier finding as fixed, still open or not verifiable, keeping its id. End the summary with the same line for the next run.
7. **Write the message** (verify’s format, below).

### The Message

Within `verify`’s format, which ends with a `### Verdict` section:

```md
Built `def456` (this pull request) and its merge-base `abc123` on Linux, captured 3 states in 4 themes at 2×.

### Findings
1. ❌ **Status label renders below the header**: `Page.svelte:42`, DESIGN-GUIDELINES › …
   Measured: label y=120..134, the header ends at y=120 (640 px, dark). ①

   <img src="attachment:image-1" width="600" alt="Before / after, dark, 640 px">

### Since the last review
| Finding | Status | Evidence |
|---|---|---|
| ux-3 Button wraps at 520 px | ✅ fixed | 2 lines → 1 at 520 px |

<details><summary>For a designer</summary>
Unverified concerns · click path · real-content stress tests · not checked (RTL, …)
</details>

> This was an AI read of the change: it measured and compared, but it has no eye for design. …

### Verdict
❌ **Not verified**
- ❌ The status label stays inside the header at every width
- ✅ The new label passes AA contrast in all four themes
```

- **Closing note:** a blockquote written for this change, just above the verdict (verify’s message must end with it). It names only what this change touches among taste, brand fit, product fit, how motion feels, the tone and emotional weight of copy, real-device rendering and live interaction, and invites a person to look. Never a fixed text, never a mention.
- **Images** are embedded with `<img width="<CSS width>">`, so 2× captures show at their size, sharp on dense screens. `finish` and the publisher find `attachment:<id>` anywhere in the text (`ATTACHMENT_REFERENCE`), so an `<img src="attachment:…">` counts as placed and is rewritten to the hosted URL.
- Verdict items are the claims asked about, at most 6, as verify requires.

## 5. Knowledge Rules

What can be judged from the diff alone goes to open-macaron/knowledge, one checkable question per rule, so `review` checks it cheaply on every pull request and `full-review` next to the visual check. Candidates, each to be written in the repository’s rule format with examples:

| Rule | Check |
| --- | --- |
| `a11y/require-accessible-name-on-icon-buttons` | Does an added icon-only button or link lack `aria-label` / `title` / visible text? |
| `a11y/no-click-handler-on-non-interactive-elements` | Does an added `<div>` or `<span>` get an `onclick` instead of being a `<button>` or `<a>`? |
| `a11y/require-reduced-motion-fallback` | Does an added transition or animation lack `motion-reduce:` / `prefers-reduced-motion` handling? |
| `a11y/no-color-only-status` | Does an added status rely on colour alone, with no icon or text? |
| `a11y/require-label-for-inputs` | Does an added form control lack an associated label? |
| `a11y/no-positive-tabindex` | Does an added element use `tabindex` greater than 0? |
| `podman-desktop/svelte/no-hex-colors-in-components` | Does an added Svelte line use a hex/rgb literal or a Tailwind palette colour instead of a `--pd-*` variable? |

Generic ones go to `global/rules/a11y/`, Podman Desktop’s to `projects/podman-desktop/rules/`. A rule that only Podman Desktop’s guidelines define stays in `DESIGN-GUIDELINES.md` (see the umbrella issue completing it) and is checked by the skill, not duplicated as a rule.

## 6. Changes Outside the Runner

- **open-macaron/macaron:** none required. Worth proposing separately: refuse a `verify`, `reproduce`, `implement` or `full-review` run whose model doesn’t read images (`readsImages` is recorded in each catalog but not enforced: GLM 5.3 failed at its first screenshot instead of being refused). A README line once the skill works: `verify` can check UX.
- **open-macaron/config:** probably a higher `budgets.verify`. Two Podman Desktop builds and a vision model reading several composites may exceed the default; to measure on the sandbox first.
- **open-macaron/knowledge:** the rules of §5.
- **podman-desktop/podman-desktop:** completing `DESIGN-GUIDELINES.md` (colour and themes, accessibility, states, motion, layout, copy), tracked by an umbrella issue.

## 7. Limits

- **Not enforced, only asked.** The model follows the skill; code doesn’t run the phases or check that a finding’s line and measurement are real, as it does for rule violations. The skill insists on measurements; reviewers judge the rest.
- **Re-review by convention.** It depends on the earlier summary keeping its `UX-reviewed` line (4,096 characters per summary) and on that commit still being fetchable after a force push.
- **Cost and time vary.** Two builds (three on a re-review) take about 20–35 min, within verify’s budget and timeout.
- **Linux rendering.** Linux fonts, Xvfb, no GPU: pixel-level type judgments don’t carry over to macOS. Windows runs are possible where the repository enables them; macOS isn’t (no nested virtualisation for Podman on GitHub’s macOS runners).
- **Noise between builds.** `--freeze` removes animations; data that differs between the two builds (containers, online catalogs) can still widen crops.
- **20 attachments per run,** 10 MB per image on GitHub. PNG only: GitHub doesn’t list WebP or AVIF among attachment types.
- **Retina under Xvfb is unproven.** The first step is a spike (§8).
- **No taste.** The closing note hands brand, product fit, motion feel and the weight of copy to people.

## 8. Steps

1. **Spike, in the runner:** `screenshot.mjs --scale 2 --themes all` on a `verify` run on the sandbox. A 1451×975 viewport must give 2902×1950 images in four themes. Fallback: launch Electron with `--force-device-scale-factor=2`.
2. **Tools:** the rest of `screenshot.mjs`’s options, `compose.mjs`, `contrast.mjs`, each with a self-test (the crop cases of `crop.selftest.cjs`, known WCAG pairs, sampled pixels of a composite: a `#f0f` outline pixel at the rect).
3. **Skill and the `AGENTS.md` paragraph.** First check the link on the hosted runners: a real symlink on Linux and on Windows (with `MSYS=winsymlinks:nativestrict`), readable by the agent; macOS once an environment runs there (Podman Desktop can’t: no nested virtualisation). Then live on the sandbox: a pull request with a deliberate contrast regression and an overflow at a narrow width → `verify the UX` → a fix → `verify the UX` again: findings, composites, ✅ fixed, cost. Then a copy of the podman-desktop#19398 change: the bot must find what the local skill found.
4. **Knowledge rules** (§5), in parallel.
5. **Measure cost** on 5 real Podman Desktop pull requests, then propose the budget.

## 9. If Verify Isn’t Enough

A dedicated mode becomes worth its maintenance only if these show up in practice:

- **Unverifiable findings:** the model publishes findings without a real changed line or a real measurement, and reviewers can’t tell. A mode could have the controller verify each finding against GitHub’s diff, as it does for rule violations, and demote what fails.
- **Lost re-reviews:** the summary convention breaks or gets cut. A mode could store the reviewed commit and findings per run (a jsonb column on `runs`) and hand them to the next one.
- **Runaway cost or variance:** a mode could run fixed phases (source → explore → capture → measure → judge), each a schema-bound session with a turn cap, as `review` does after its fan-out problem.
- **Inline comments:** a mode could publish a GitHub review with a comment on each finding’s line.

Each of these needs a mode (`ux_review`), a capability, contracts, a migration and controller work. The first version of this document describes that design in full (`git log -p docs/UX-REVIEW.md`).

## 10. Out of Scope

From the local skills, still a human’s: taste and brand fit, product fit, how motion feels, real-device rendering, live interaction (drag, races), emotional response to copy. Not now: a local CLI, video, environments other than Podman Desktop and its extensions, caching baselines across pull requests, lossless PNG optimisation.
