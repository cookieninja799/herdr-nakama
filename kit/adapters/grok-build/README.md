# Grok Build adapter

Fills the [adapter contract](../../adapter-contract.md) for Grok Build (`grok`). Facts checked 2026-12-05 against `grok` 2.0.9 and the official docs. Anything not confirmed from a primary source is marked unsupported.

The helmsman follows the written handover rule only. This adapter provides no context-size warning.

## Fields and sources

| Field | Value | Source |
| --- | --- | --- |
| `start.command`, `start.args` | `grok --model {model} {toolset} {prompt}`. `-m, --model <MODEL>` takes the model id; `{toolset}` passes the role's start-line sandbox flags; the trailing `[PROMPT]...` starts an interactive session with that prompt. | `grok --help` (2.0.9) and https://docs.grok.com/build/features/sandbox |
| `instructions.file` | `AGENTS.md`, read directly. Grok also reads `CLAUDE.md`, `Agents.md`, `AGENT.md`, `Claude.md` and `.grok/rules/*.md` in each directory, from the repo root down to the working directory. No pointer file is needed, so `instructions.pointsTo` is left out. | https://docs.grok.com/build/features/project-rules (docs.x.ai redirects here) |
| `skillsDir` | Grok loads project skills from `.agents/skills` only in a trusted folder. | `grok inspect` (2.0.15) listed both kit skills after trust. See also https://docs.grok.com/build/features/skills-plugins-marketplaces |
| `subagents` | `true`. Grok runs subagents as independent child sessions with their own context. Read 2026-12-11 as a fetched summary, not in full. | https://docs.grok.com/build/features/subagents.md |
| `guard` | `start-line`. Read-only and review roles use the read-only sandbox. Builds use the workspace sandbox. Coordinators use `--permission-mode dontAsk` with explicit `--allow` rules. | https://docs.grok.com/build/features/sandbox and https://docs.grok.com/build/features/permissions.md |
| `toolSets` | `read-only` and `review` each pass `["--sandbox", "read-only"]` (OS-level Landlock/Seatbelt sandbox: reads everywhere, blocks repo writes and child network). `build` passes `["--sandbox", "workspace"]`: writes inside the working folder only. Checked on a real pane on 2026-12-15 (`grok` 2.0.21, `--trust --sandbox workspace`, linked worktree): a write in the cwd was allowed, a write outside it was refused, and `git commit` was allowed. **The `workspace` sandbox leaves network access open**, so a build nakama on Grok can reach the network and push; it is not an offline guard. `coordinate` uses the permission rules below. | https://docs.grok.com/build/features/sandbox |
| `trust` | `{ "kind": "flag", "flag": "--trust", "checkedVersion": "2.0.9" }`. Project hooks run only after the folder is trusted (`/hooks-trust` or per-run `--trust`). `--trust` works but `grok --help` does not list it. | https://docs.grok.com/build/features/hooks.md; `grok --help` (2.0.15 and 1.0.116) |
| `providers` | `["xai"]`. The kit staffs this adapter with xAI models only. Grok Build itself can also serve third-party models (GPT and others): on 2026-12-17, Grok 2.0.21's `grok models` listed them and named `gpt-6.2-sol` the default. A start without `--model` therefore runs a third-party model, which bills a separate, list-price pool. The start line always passes `--model {model}`; anyone starting Grok by hand must pass it too. | https://docs.grok.com/build/ and `grok models` (2.0.21) |
| `usage` | Left out until a real session is read. The guide says `grok usage <session-id>` prints JSON, with the cost in `costUsdTicks`. That is not dollars: the 1.0.116 guide says to divide by 10^10. The kit copies numbers as they are, so it logs no cost for a Grok call. | Grok's bundled sessions guide: 2.0.15 for the command, the JSON and the field name; 1.0.116, read 2026-12-23, for those and the divisor. See open points |
| `passesEnv` | `true`. Two variables set in the pane's environment before the start reached the agent's shell commands, and its claims were bound to their call. | Real-pane check, 2026-12-15: Herdr 0.9.5, model `grok-4.7-medium`, started by hand with `herdr pane run`, `--trust`, no sandbox |
| `herdrState` | Checked 2026-12-15 on Herdr 0.9.5, sampled every four seconds. `unknown` for about four seconds after a start, then a single `idle` sample before `working`. `working` was truthful throughout. The turn ended at `done` after the agent had reported itself blocked, so `done` is not evidence of the outcome. | Same real-pane check, 2026-12-15 (one run) |
| `inputBox` | `herdrAgent` `grok`; `boxLine` `^\s*│ ❯`; `emptyLine` `^\s*│ ❯\s*│\s*$`. The box is framed: `│ ❯ <draft> │`. Empty, the row is the marker and spaces inside the frame; no suggestion text was seen in the empty box. | Real-pane check, 2026-12-20: Herdr 0.9.5, Grok Build 2.0.15 with Grok 4.7, the box read empty and with a draft |
| `settings.template`, `settings.target` | Unsupported in v1. Grok's permission rules live in `~/.grok/config.toml` (TOML), not a JSON file the installer can merge, and the docs do not say project config may hold rules. | https://docs.grok.com/build/features/permissions.md |
| `guardrails` | Empty. See below. | |

## Open points

- **Hooks exist but the kit ships none.** Grok supports `PreToolUse` and can deny a tool call (JSON in `.grok/hooks/*.json`, exit code 2 or `{"decision":"deny"}`); project hooks run only after the folder is trusted (`/hooks-trust` or `--trust`). The docs say Grok also reads hooks from `.claude/settings.json` and maps tool names. Whether Claude Code's command-shape hook behaves the same under Grok is not confirmed, so the adapter does not claim it. Source: https://docs.grok.com/build/features/hooks.md
- **So on Grok the guarantees are pre-commit, the plan check and `land`** (they need no harness). The command-shape hook and deny list are not provided here.
- **`usage` is unfilled.** `grok usage <session-id>` is documented but has not been run on a real session, and `costUsdTicks` needs converting before it can fill `costUsd`. Until both are done, the cost fields of a Grok call stay null.
- **`passesEnv` and `herdrState` come from one run started by hand,** not through `dispatch` and with no sandbox. Whether they hold under the `read-only` and `workspace` sandboxes is not checked.
- Deny rules and `PreToolUse` hooks still apply under `--always-approve` (permissions page above).

## Writing a claim

Grok Build cannot name one writable path on its start line: `--sandbox` takes a profile name, and the only documented way to add a writable path (`read_write`) is a profile in a `sandbox.toml` file, which the kit does not write (https://docs.grok.com/build/features/sandbox and https://docs.grok.com/build/settings/reference, read 2026-12-26). So `review` and `read-only` start as they always did. Dispatch warns at the start, naming this adapter, and writes one `working` claim for the agent beside the call log. That claim is not updated later: read the agent's state from its pane and its done line.

## No headless review

The adapter declares no `review-headless`, so a Grok review always takes a pane. Grok has a one-shot mode, `-p` with `--output-format json`, which prints one object. Read 2026-12-25 for `grok` 2.0.25 (its bundled guide and https://docs.x.ai/build/cli/headless-scripting); no run was made. What is missing is in the kit:

- **The sandbox check cannot handle a one-shot start.** `user-rules.mjs` looks only at a tool set whose first argument is `--sandbox`. With the flag first, keeping a user's profile replaces the whole argument list, so `-p`, the model and the prompt are lost. With the flag anywhere else the check is skipped, and a user's stricter profile is dropped unnoticed.
- **Folder trust.** The guide says a one-shot run in a folder with project instructions or settings needs `--trust` or a saved grant. `dispatch` adds no trust flag to a headless start.

## Coordinator permissions

**Grok does not follow the `plans_dir` setting yet.** The start line allows `docs/plans/**` whatever `.nakama.conf` says, so in a repo that sets another folder a Grok coordinator is refused plan edits there and may still edit under `docs/plans`.

**Not proven on a pane.** Based on the Grok Build 2.0.15 permissions guide checked 2026-12-21, `dontAsk` denies unmatched calls. The kit allows plan edits under `docs/plans/**`, git, Herdr and the installed Node scripts for dispatch, land and crew-status. The script rules match `scripts/`, not the source tree's `kit/scripts/`, so use the relative `node scripts/...` form.

A dispatched coordinator can write only under `docs/plans/`, and can run no kit script but `dispatch`, `land` and `crew-status`. This is read from the rules above, and the paragraph below says what can get past them.

A helmsman or navigator here cannot edit a ticket in a builder's folder. It dictates the fix-round comment line, the `Status:` line and the spec row, and the shipwright commits those.

User and project rules (including Claude settings) can widen access. Bare mkdir and touch still run. Redirect handling is unconfirmed.

This guard is not a security boundary. Both git and Herdr can run arbitrary commands and write product files. A git shell alias can execute a command, and `herdr pane run` starts a shell outside the coordinator's guard. Dispatch starts builders. Land runs the configured checks and moves the shared checkout.

## Keeping a user's sandbox

The table gives the default flags. Before a real build, review or read-only start, dispatch keeps a compatible user profile by passing its name to `--sandbox`. Grok replaces profiles wholesale. A workspace profile with denied paths can protect a build while still allowing writes that a review forbids. Dispatch stops and names the affected settings unless the staffing row accepts each loss. See the Grok sandbox section of `docs/agents/dispatch.md` for the files and checks. Dispatch uses the shared Node TOML reader and stops if it cannot read or parse a file. That reader is the Codex adapter's `user-rules.mjs`, which the installer puts in every repo. If it has been removed, a start with any of these files present stops and says so. Coordinators pass no sandbox flag.

Grok 2.0.25 was checked on Linux with dummy files. With `bwrap` missing, both `workspace` and `read-only` refused to start. The installed sandbox guide says a custom profile that cannot be applied stops the start and only `devbox` can continue without isolation. `devbox` was not tested.

Under `read-only`, shell commands could write `/tmp` and `/var/tmp`. Keep projects outside temporary directories. The shell could not write the tested project, `GROK_HOME` or its worktrees. Grok itself still saves sessions there. A user's always-approve setting carries into the pane because the role leaves it in place. That setting was not tested through Herdr.
