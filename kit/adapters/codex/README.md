# Codex adapter

Fills the [adapter contract](../../adapter-contract.md) for Codex (`codex`). Facts checked 2026-12-21 against `codex` 0.178.0 (`codex --help`, `codex debug models`, `codex exec --help`). Trust, `/status`, the environment, Herdr state and the input box come from real panes (see [What the checks showed](#what-the-checks-showed)); login checks are recorded below. Anything not confirmed is marked unsupported or unobserved.

## After a compaction

The installer adds a `SessionStart` hook with the matcher `^compact$` to `.codex/hooks.json`, beside any hooks of yours. It tells a navigator or helmsman to reread its card, the habits page and the newest notes, and runs the Claude Code adapter's script (`compact-reminder.mjs`, which says [who gets the line](../claude-code/README.md#after-a-compaction)). A session you started yourself is known by the coordinator start line, a `$navigator` prompt or a prompt that begins “You are the navigator” or “You are the helmsman”.

**You must trust the hook before it runs.** Codex skips a new or changed hook until you do: start `codex` in the repo, type `/hooks`, read it and trust it. Until then there is no reminder. Codex also loads a project's hooks only when you trust the project. The next Codex pane in the repo, a builder's or reviewer's included, may stop at the “Hooks need review” prompt; it is yours to answer, as under Open points. (https://learn.chatgpt.com/docs/hooks, read 2026-12-26; not checked on a real pane.)

## Fields and sources

| Field | Value | Source |
| --- | --- | --- |
| `start.command`, `start.args` | `codex --model {model} -c model_reasoning_effort=high --no-alt-screen {toolset} {prompt}`. `-m, --model` takes the model id; `-c key=value` sets the reasoning effort (`high`, unless the row's `effort` or the tool set changes it); `--no-alt-screen` keeps scrollback; `{toolset}` passes the role's sandbox and approval flags; the trailing `[PROMPT]` starts an interactive session with that prompt. | `codex --help` (0.178.0) |
| `effort` | `-c model_reasoning_effort=<level>`: `low`, `medium`, `high`, `xhigh`, `max`, `ultra`. It goes after the tool set, so it wins over the start line's `high` and the build set's `medium`. Which levels exist depends on the model. `persistent` is left out, though 0.179.0 lists it for `gpt-6.3-astra` ("Keep working on long-running tasks"): it is a way of working, not a step above `ultra`, and the doctor check ranks levels by their order. A row that asks for it is refused. The 0.179.0 help calls `-c` deprecated but still takes this key. | `codex --help`, `codex debug models`; real panes, 0.179.0: the footer showed `medium` for `high` then `medium`, and `xhigh` with a third `-c` at `xhigh`. 2026-12-23 |
| `instructions.file` | `AGENTS.md`, read directly, so `instructions.pointsTo` is left out. | Seen in the kit's own Codex sessions |
| `skillsDir` | `.agents/skills`. | Seen in the kit's own Codex sessions |
| `subagents` | `true`. The docs say "Current Codex releases enable subagent workflows by default", in the CLI too. In `codex features list`, `multi_agent` is deprecated and on, and `multi_agent_v2` is stable and off. | https://learn.chatgpt.com/docs/agent-configuration/subagents.md, read 2026-12-23; `codex features list` (0.178.0 and 0.179.0) |
| `guard` | `start-line`. No guard hook is shipped for this harness, so the guard is the sandbox and approval flags on the start line. The one hook shipped is a reminder (see [After a compaction](#after-a-compaction)). | `codex --help` (0.178.0); `hooks.template.json` |
| `toolSets` | `read-only` and `review` pass no `-s`: each selects a permission profile that extends `:read-only`, and keeps `-a never`, so a refused action returns to the model instead of waiting for a person. The profile reads everywhere and writes only to the claim folder (see [Writing a claim](#writing-a-claim)); a review also gets one temp folder (see [What a review may write](#what-a-review-may-write)). `build` passes `["-p", "{buildProfile}", "-c", "model_reasoning_effort=medium"]` (the later `-c` overrides the shared start line's high) and selects the generated profile described below. `coordinate` passes `-a never` through the coordinator launcher below, which supplies the session profile and start folder. | `codex --help` (0.178.0): `-s, --sandbox`, `-a, --ask-for-approval`. Build permissions checked with `codex sandbox` below. |
| `wake` | `codex queue --thread {thread} --message {message}`; the thread id is `CODEX_THREAD_ID`, and `herdrAgent` `codex` says which caller it applies to. See [Waking an idle navigator](#waking-an-idle-navigator). | `codex queue --help` and a real pane, `codex` 0.179.0, 2026-12-22 |
| `trust` | An ordered list for 0.178.0. “Folder access” requires option 1 selected and the confirmation footer. Dispatch sends `Enter` only in a clone made this run or a recorded ticket worktree. “Hooks need review” has `leaveManual: true` and no keys. It takes priority even when both dialogs appear in the pane read. Interactive `codex` has no trust flag. | Real panes, 2026-12-21 (see [What the checks showed](#what-the-checks-showed)) |
| `providers` | `["openai"]`. The kit staffs this adapter with OpenAI models only. | `codex debug models` (0.178.0) lists the catalog |
| `usage` | Left out: the shape is not read. In-session `/status` shows usage as screen text (`Weekly limit: [bar] <n>% left (resets <time>)`, unchanged after two runs); no command printing one JSON object was found, so the kit logs no cost for a Codex call. | Real panes, 2026-12-21 (see [What the checks showed](#what-the-checks-showed)): `codex` 0.178.0 |
| `passesEnv` | `true`. A variable set on the pane (`herdr tab create --env`) reached the agent's shell command under `-s read-only -a never`. | Real pane, 2026-12-21, `codex` 0.178.0 (see [What the checks showed](#what-the-checks-showed)) |
| `herdrState` | Checked 2026-12-21, Herdr 0.9.5. One sampled 3 s turn: `idle` at once after the start (never `unknown`), `working` while the command ran, `done` at the end with the right outcome. Not exercised: a turn that stops blocked or waits on a decision, and a long turn, so whether `done` can hide a wait is unobserved. | Real pane, 2026-12-21 (see [What the checks showed](#what-the-checks-showed)) |
| `inputBox` | `herdrAgent` `codex`, `boxLine` `^›`, `emptyLine` `^›\s*$`, checked 2026-12-21, Herdr 0.9.5. The empty row is `›` plus the dim placeholder "Ask Codex to do anything" (the relay drops dim text before `emptyLine`); a draft is normal weight. The wait held while a draft stood and woke when it was cleared. Not observed: the relay on a busy Codex pane. | Real pane, 2026-12-21 (see [What the checks showed](#what-the-checks-showed)) |
| `settings.template`, `settings.target` | `hooks.template.json` (beside this page) and `.codex/hooks.json`. The installer merges the template into that file. It holds the compaction reminder and no guard. | https://learn.chatgpt.com/docs/hooks, read 2026-12-26; not checked on a real pane |
| `guardrails` | Empty. No guardrail beyond the start-line sandbox is provided. | `codex --help` (0.178.0): no hook or settings flag checked |

## Login and usage

**Report a dead start** if the pane says “Choose how you want to use Codex.” and offers “Sign in with ChatGPT”, “Sign in with Device Code” or “Sign in another way”. The prompt never ran. The process stayed up at “Press enter to continue” with Herdr reporting `idle`. Ctrl+C at the menu returned 0. Neither that exit code nor a passing `dispatch --check` proves the agent started work.

Checked in a real pane and with both commands on WSL2 (Codex 0.178.0, Herdr 0.9.5, 2026-12-21). For the logged-out checks, including the interactive start, `CODEX_HOME` pointed at a new empty directory while the real session stayed signed in. A home under the system temporary directory also triggered a PATH alias warning.

| Command | Session | Relevant output | Exit with terminal | Exit without terminal |
| --- | --- | --- | --- | --- |
| `codex login status` | Signed in | `Logged in using ChatGPT` | 0 | 0 |
| `codex login status` | Signed out | `Not logged in` | 1 | 1 |
| `codex doctor` | Signed in | `auth is configured`, stored auth mode `chatgpt` | 0 | 0 |
| `codex doctor` | Signed out | `no Codex credentials were found` | 1 | 1 |

An earlier check reported that `login status` required a terminal. In the check above the output was the same with and without one. If the command refuses to run, check the auth section of `codex doctor`. A separate signed-out sandbox run also failed reachability, so the overall doctor exit code alone cannot diagnose login.

For the weekly allowance, type `/status` in an idle pane and press Enter twice. Read the percentage **left** and reset time. The percentage was the same before and after one short turn, so the display cannot tell you the cost of a turn. The adapter omits `usage` because no command returning the required JSON was observed. No quota-stop or rate-limit message was observed.

## Open points

- **Two trust prompts.** A worktree showed “Folder access” / “Trust this folder?” followed by “Hooks need review”. A plain folder showed only hooks. A later start showed neither. Codex stores folder trust for the whole repository, including the main checkout and its other worktrees. Each build profile has its own file, so a different profile may ask again.
- **Hook approval stays manual.** It stays with the owner of the pane, and the adapter never answers the hooks prompt, in a clone or anywhere. Option 2, "Trust all and continue", lets Herdr's own managed SessionStart hook (in the captain's Codex home) run outside the sandbox; option 3, "Continue without trusting", keeps the hook from running, so pane state is not reported to Herdr. The version observed is `codex` 0.178.0. Both entries record the observed version. Updating the version leaves hook approval manual.
- **A review writes to its temp folder and the claim folder only.** Its temp folder works; the checkout does not, so a test that writes beside the code still fails. No review turn has run on this profile yet: it was checked with `codex sandbox`. The [swordsman card](../../roles/swordsman.md) allows a verdict when the sandbox blocks tests. List each skipped check and its reason in the report and keep the done line unchanged. A missing tool or dependency still calls for `NEEDS`.
- **Enter count.** On an idle pane a plain message sent with `send-text` and one Enter was submitted. `/status` needed Enter twice (the first Enter takes the slash-command popup entry, the second opens it). The earlier "twice" for a follow-up message is not isolated: that pane may have been busy. How the relay behaves on a busy Codex pane is unobserved.
- **The model line is short.** The reviewer wrote "Reviewed in Codex with GPT-6." in its report, not the full model id. The exact model was harness `codex`, model `gpt-6.2-sol`: the pane label (which ends in `· gpt-6.2-sol`) and footer ("GPT-6.2-Sol high") carried it.
- **`herdrState` rests on one 3 s turn.** `working` showed once and `done` followed with the right outcome. A turn that stops blocked or waits on a decision, and a long turn, were not exercised, so whether `done` can hide a wait is unobserved.
- **Usage shape unverified.** `usage` stays out: `/status` shows the weekly limit as screen text only (`<n>% left`, the same before and after one short turn), and no machine-readable usage command was found.
- **Relay on a busy Codex pane unobserved.** The input-box wait test was run on a draft in an idle pane; a pane busy with a model turn was not tested.
- **`-a never` behaviour is partly seen.** The start line was accepted and writes failed with EROFS under `-s read-only`; that a refused action returns to the model is read from `--help` and the reviewer's NEEDS, not from a controlled check.

## Codex user rules

Before writing a brief or profile, a real start checks `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) on the pane machine. A mapped start uses the target login shell. Set the same Codex home there and in Herdr. A missing file leaves the start line unchanged. Node reads only this user file, except for a review or read-only start, which also reads the project's `.codex/config.toml` files. System configs are outside the check.

**A repo with its own MCP servers in `.codex/config.toml` can start no Codex reviewer or read-only scout (the archaeologist).** Codex starts those programs, and the branch under review chooses them. Dispatch refuses a `review` or `read-only` start when such a file, between the start folder and the top of the checkout, sets `mcp_servers` or cannot be read or parsed, and names the file. `acceptLosses` does not lift this. The reader knows TOML 1.0, so a file in newer syntax is refused too. For a clone or worktree that dispatch makes for the start, it reads the files there once they are on disk, before any pane opens. A refusal then leaves the folder behind and says how to retry. A builder's commit to an existing worktree after the check is not caught. Builds and your own `mcp_servers` in the user file are not affected.

`dispatch --check <role>` reads the dispatcher’s `CODEX_HOME` on this machine, even for a mapped row. It reports accepted losses and fails for any unaccepted loss without writing a brief or profile. Run it on the target to check that machine’s settings. Dry runs skip the rule check.

A review or read-only start refuses any `sandbox_mode`, and a user file that cannot be parsed and holds a permission or sandbox key, whatever `acceptLosses` says. Builds refuse that mode and the read-only permission preset. The role flags can replace the active permission profile, so dispatch lists filesystem and network entries from that profile and every parent, including denied reads. Accepting a parent name alone leaves its rules protected. A missing parent or inheritance cycle counts as `config-uncertain`. Dispatch does not merge profiles. Unreadable files and unresolved settings count as `config-uncertain`. If the reader cannot parse the TOML, dispatch checks for permission, deny, sandbox, approval and profile keys outside comments. A match counts as `config-uncertain` and reports the line and key without the value. With no match, this check allows the start, except that a review or read-only start refuses any project file it cannot parse. Choose another row or list each reported loss in the row's `acceptLosses`. Dispatch prints each accepted loss at every affected start.

Both a manual navigator start and a dispatched `coordinate` start check the user file before writing session rules. The coordinator keeps the read-only baseline outside the configured plans folder, temporary folders and shared Git directory. Git hooks and config stay read-only. Network access is enabled. Both starts refuse a read-only `sandbox_mode`, the `:read-only` preset (direct or inherited), either temporary-folder exclusion (`exclude_slash_tmp` or `exclude_tmpdir_env_var`), and `network_access = false`. They also refuse active or inherited filesystem and network rules, including denied reads, and `config-uncertain`.

Each exception must appear by exact name in `acceptLosses`. Dispatch uses the selected row and checks the pane machine. A manual start checks the local machine and uses the first Codex navigator row in the project's staffing file. Both print each accepted loss and stop if any loss remains unaccepted. Neither changes the user file.

Codex execution rules marked `allow` can still run commands outside the sandbox, even for review. Check the installed version before relying on build limits. Codex 0.178.0 let the build profile override `sandbox_mode`, but the [permissions guide](https://learn.chatgpt.com/codex/permissions.md) says a loaded `sandbox_mode` disables permission profiles. A version following that rule could use a wider user mode.

## Writing a claim

`read-only` and `review` name the claim folder, `.git/claims` in the Git common directory, as a writable path in their permission profile. For `read-only` it is the only one. Dispatch finds the folder on the pane's machine, makes it when it is missing and refuses the start when it is a link or a file. It also refuses when anything in the folder is not a plain file with one name, since a write there could change a file outside it. The usual cause is a hard-link copy of the repo: copy the named file and move the copy over it. The check runs once, at the start, so a link made later from outside the sandbox is not caught. The rest of `.git`, the checkout and `/tmp` stay read-only.

A sandbox mode (`-s`) switches permission profiles off, so `read-only` names no mode. Dispatch checks the user's and the project's `config.toml` for a `read-only` start as it does for a review: it refuses one that sets `sandbox_mode`.

Checked with `codex sandbox`, no model turn, `codex-cli` 0.179.0 on macOS, 2026-12-26: `crew-status` wrote its claim. A write beside the folder, in `.git/claims-other`, through a link in the folder, in the checkout and in `/tmp` was refused. A model turn in a real pane is not checked.

## What a review may write

One new folder and the claim folder ([Writing a claim](#writing-a-claim)), and nothing else. Dispatch makes `nakama-review-<call id>` in the pane machine's temp folder for each review start, private to the user (mode 700), and points `TMPDIR` at it. Tests that ask the system for a temp folder work there. The checkout, its Git directory, the home folder, `/tmp` itself, another review's folder and the checkout `land` tests in all stay read-only, and the network stays off.

- **A tool that writes to `/tmp` by name still fails.** Point it at `$TMPDIR`. The profile is not widened for it, because other agents and `land` keep their work in the temp folder.
- **The profile name is random for each start.** Codex merges a table of the same name from a user or project file into the profile on the start line. On 0.179.0 that opened the checkout and the network.
- **Dispatch refuses the start** when the user's `config.toml`, or a `.codex/config.toml` between the start folder and the top of the checkout, sets `sandbox_mode` or names this start's profile, or when the user's file cannot be parsed and holds a permission or sandbox key. The project's file has stricter rules too (see [Codex user rules](#codex-user-rules)). `acceptLosses` does not lift this. On 0.179.0 the start line won over `sandbox_mode`, but the documented rule is the reverse.
- **It also refuses** when the folder cannot be made, or would be inside a checkout of the repo or its Git directory.

Checked with `codex sandbox`, no model turn, `codex-cli` 0.179.0 on macOS 27.2 (arm64), 2026-12-24. Who removes the folder is in `dispatch.md`, "The review temp folder".

## No headless review

The adapter declares no `review-headless`, so a Codex review always takes a pane. Codex has a one-shot mode, `codex exec`, with a read-only sandbox by default. Read 2026-12-25 for `codex` 0.180.0 (`codex exec --help` and https://learn.chatgpt.com/docs/non-interactive-mode); no run was made. What is missing:

- **The kit's config check does not cover it.** `user-rules.mjs` refuses a config that widens the review, and a branch's own `mcp_servers`, only for the sets named `review` and `read-only`. Under the name `review-headless` a start would skip both refusals, so its guard would be weaker than the pane's.
- **No output `dispatch` can read as is.** `--json` prints one JSON object per line, and `dispatch` reads a single object. `--output-schema <file>` can shape the final message as one object, but it holds no status and no list of denied actions.

## Starting a build

Every Codex role on the `build` tool set needs a linked Git worktree: shipwright, sniper, doctor, cook and musician. Pass `--cwd` for one that exists, or `--worktree <branch> --cwd <new-folder>` to make one (a local start only). A primary checkout or `--clone` cannot be used. Install Codex and Git, sign in to Codex, and handle any hook approval in the pane. The `build` tool set runs at medium effort, unless the row sets `effort`.

Dispatch resolves the worktree and common Git directories from the target checkout. It atomically writes `nakama-build-<id>.config.toml` in the pane machine's Codex home (`$CODEX_HOME` when set to an absolute path, otherwise `~/.codex`). Starts in different worktrees select distinct files, and a retry in the same worktree selects the same file. When you trust a folder, Codex saves that in this file, so a later start keeps the file and Codex does not ask again. It is kept only if it starts with exactly the text dispatch would write and the rest is only what Codex saves: `[projects."<path>"]` tables with a `trust_level`, `[tui.model_availability_nux]` with model counts, and `[tui]` with only `screen_reader_detection_done`. The list is `buildProfile.savedTables` in `adapter.json`. Any other added line, such as a permission, a repeated table or key, or a folder path with a quote mark or backslash in it, makes dispatch write the file new, and Codex asks about trust again. Dispatch writes no trust entry itself. Dispatch stops before starting the pane if it cannot resolve the directories or write the profile. A dry-run shows `nakama-build-<worktree>` as a placeholder and writes no profile.

For a mapped row, the target needs Git and Node.js on its noninteractive SSH path. The saved, enabled Herdr machine profile must allow SSH without an interactive login. If you set `CODEX_HOME`, configure the same path in the SSH environment and the Herdr pane environment.

The profile extends `:workspace` and grants writes to the selected linked worktree's Git directory and to four shared Git directories (`objects`, `logs`, `refs/heads` and `claims`). This includes **all local branch refs**. These same grants were checked with a manual profile: Codex 0.178.0 left shared hooks, config, tags and other paths outside the granted roots read-only. A full Node test suite hit a child-process restriction in that pane. See [Child processes that fail with `EPERM`](#child-processes-that-fail-with-eperm). Use a disposable kit install with a small passing check command to verify an ordinary commit with hooks enabled.

## Waking an idle navigator

Codex starts no turn when a background task ends, but a message queued to its session does. When a worker the navigator started signs its last line, the relay leaves the pending line and the notification as for any captain session, then queues a fixed notice to the navigator's own thread. The notice names the agent and its pending file, and has the navigator report every `DONE` or `NEEDS` line in it that it has not yet told you, oldest first. It holds nothing the worker wrote, and nothing is typed into the pane, also for a `--caller navigator` call at depth 0. The `blocked` warning wakes nobody. A relay that dies just after queueing can queue a line again after a restart: a repeat is accepted so that no result is lost.

The relay runs `codex queue` itself because it is outside the sandbox: `dispatch` starts it, and the coordinator rules let `dispatch` run there. From inside the read-only sandbox `codex queue` fails (`failed to start embedded app server: Read-only file system`). A `dispatch` run inside the sandbox therefore gets the notification and pending line, plus a notification that the session could not be woken.

Seen in a real pane (`codex` 0.179.0, 2026-12-22): a message queued to an idle session starts a turn; one queued mid-turn, or while an approval prompt is open, is delivered once afterwards. Limits:

- **After an interrupt (Esc), the queue is held until a person types.** `--resume` does not release it. No wake happens if you interrupt and walk away.
- **A notice can arrive while a question is open.** The question tool ends the turn, so the notice starts one before you answer. It does not answer the question: the navigator reports the result and keeps the question open.
- **A successful `codex queue` means queued, not delivered.**
- Not checked: a closed and resumed session, `--no-daemon`, and a `CODEX_HOME` other than the one the session uses.

## Checks in a sandboxed build

Run what the sandbox allows. Do not ask to run anything outside it. If the full suite cannot start, run the checks that work on their own. Name each skipped check and the reason in your done line. Report any failures separately. If the commit hook cannot run, leave the work staged and say so in the same line. Never skip the hook.

The caller runs the skipped checks. The helmsman runs the full checks at landing. `land` runs the configured check command on the rebased branch and refuses to land it if the command fails.

### Child processes that fail with `EPERM`

A project's checks can fail in the build sandbox although the program they start works. Node's synchronous calls give the child a stdin pipe by default, and in the sandbox that pipe can bring an `EPERM`. Seen with `git --version` under the build profile, Codex 0.178.0, Node 22.23.5 and 26.13.1:

- **`execFileSync`** throws `EPERM` although the program exits 0.
- **`spawnSync`** returns the output and status 0, plus an `EPERM` error. Code that treats any `error` as a failure stops there.
- **`spawnSync` with `input`** never ends the child's input, so a child that reads to the end hangs unless you set a `timeout`.

If the child needs no input, ignore its stdin:

```js
execFileSync('git', ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
```

This fix does not help a call that passes `input`. Set a `timeout` on it, so that it fails instead of hanging. A timeout is a failure: report it as failed, not as skipped.

Leave network access off. Turning it on also clears the error, but it is a wider permission than the problem needs. The build profile stays as it is: fix the call in the project's checks.

Codex 0.179.0 still shows the error on Linux (WSL2) with Node 18.18.0 to 22.22.0, and ignoring stdin clears it there. On macOS, the same version with Node 26.15.0 did not show it: the calls above worked in `codex sandbox` with network access off.

## What the checks showed

All of these are from real panes, `codex` 0.178.0, 2026-12-21. The start line was `codex --model gpt-6.2-sol -c model_reasoning_effort=high --no-alt-screen -s read-only -a never`, followed by the prompt when one was given. Its flags were accepted, and the footer read "GPT-6.2-Sol high · <cwd>".

### Trust prompts

- **First start, in a fresh folder outside Git, no prompt on the start line.** The first screen was the hooks prompt:

```
Hooks need review
1 hook is new or changed.
Hooks can run outside the sandbox after you trust them.
› 1. Review hooks
  2. Trust all and continue
  3. Continue without trusting (hooks won't run)
enter confirm · esc skip
```

  The hook is Herdr's own managed SessionStart script (in the Codex home's `hooks.json`). The cursor starts on option 1. Down, Down, Enter chose option 3. Codex then showed its normal start screen ("To get started, describe a task...") with a "1 warning" footer. No folder-trust question appeared in this folder.
- **Second start, in a Git worktree, through `dispatch`.** The first screen was "Folder access ... Note: You're in a subdirectory of a Git project. Trusting will apply to the repository root ... Trust this folder? ... Your trust decision will be saved. › 1. Trust and continue  2. Back to Agent Command Center  enter continue · esc back · ^c quit". Enter chose option 1. "Hooks need review" followed, cursor on option 1. Down, then Enter chose option 2, "Trust all and continue". The prompt rode the start line, and the review began after both prompts were answered.
- **Third start, same worktree.** No prompt at all: both decisions persisted.
- **Later start, in another fresh folder outside Git.** Neither prompt appeared.

### Review run

- Under `-s read-only -a never` the reviewer's own probe showed `os.tmpdir()` and the checkout both fail with EROFS.
- The reviewer's first run ended on `NEEDS` because it wanted to run tests. A second message into the same pane produced a signed `DONE` line with a verdict. Its model line said "Reviewed in Codex with GPT-6."

### Pane probes

Herdr 0.9.5, in a fresh folder outside Git, with no prompt on the start line and a test variable set on the pane (`herdr tab create --env`).

- **`passesEnv`: true.** A prompt sent with `herdr pane send-text` and one `Enter` asked the agent to run `printenv` on the variable and reply with what it printed. The pane showed the command, the variable's value as its output, the same value as the reply, and `Worked for 3s`.
- **`herdrState`, one sampled turn.** `herdr agent get` ran about every 2 s (agent `codex`). It read `idle` with the box empty before the prompt, still `idle` 2 s after the prompt was sent, `working` at 4 s, and `done` from 6 s to the last sample at 10 s. The exact transition times are unspecified, and the startup transition was not observed. The turn lasted 3 s, so there is one `working` sample. Not exercised: a blocked or waiting turn, and a long turn.
- **State at a trust prompt, one sample.** `herdr pane list` showed agent `codex` and `agent_status` `idle` while the pane sat at the folder-trust prompt, before any model run. No sample was taken during the review or at its end.
- **`inputBox` (no model turn).** Marker `›` (U+203A). `herdr pane read --source visible --lines 12`: empty box `› Ask Codex to do anything` (the placeholder is dim, SGR 2, in the `--format ansi` read); with a draft sent by `send-text` and not submitted, `› hello draft` in normal weight. The whole box band has a background colour in both states. Below the box row: an empty row, the footer row, and the hint row "← for agents · ? for shortcuts" (4 rows from the box row to the bottom).
- **Wait test.** With the pattern `changedRowRegex` builds from the draft row, `herdr pane wait-output --source visible --lines 4 --regex <pattern>`: with the draft standing it timed out after 4000 ms; with the draft cleared by `ctrl+u` 3 s into a second wait it woke at once, matched line `› Ask Codex to do anything`. The empty box brings the dim placeholder back, which the plain wait sees as a change.
- **Enter count.** A plain message with one `Enter` on an idle pane submitted. `/status` needed Enter twice. A follow-up message after the review also needed it twice.
- **Usage.** `/status` showed "Model: GPT-6.2-Sol (reasoning high, summaries auto)" and `Weekly limit: [bar] <n>% left (resets <time>)`. The line was the same before and after two review runs, and before and after one short turn. No machine-readable usage command was found, so `usage` stays out.

## Coordinator start

From the repository root, run `node docs/agents/adapters/codex/coordinate.mjs` for a navigator. In this kit's source tree use `node kit/adapters/codex/coordinate.mjs`. Dispatch starts a helmsman through the same launcher on the pane's machine. The launcher names the repository root in the prompt because the session starts two folders below it.

The project must be trusted for project rules to load. For a navigator or helmsman, dispatch reports folder trust and hook review to the person at the pane and sends no answer, even in a fresh clone or a recorded ticket worktree. The launcher passes no trust setting and writes nothing to the user's Codex home. It puts `*` in `.nakama/.gitignore` before writing absolute paths to `.nakama/codex-coordinate/.codex/rules/nakama.rules`. Only sessions started in that subtree load these rules. A plain `codex` at the root omits both the rules and the coordinator profile.

A builder's folder is not on the coordinator's write list, so it cannot edit a ticket there unless the folder is under a temporary one. The launcher's prompt tells a navigator or helmsman to give the shipwright the exact fix-round comment line, `Status:` line or spec row to commit, then check the commit with `git show`.

See “The guarded start line” in `dispatch.md` for the command forms the rules match.

This is a guardrail. The session uses `-a never` and an inline profile extending `:read-only` with network access. The plans folder (`plans_dir` in `.nakama.conf`, default `docs/plans`), temp folders and Git common directory are writable, with Git's `hooks` and `config` read-only. Keep product checkouts out of writable temp folders. The edit tool cannot normally write product files, but `herdr`, `git` and `dispatch` can still change them. The allowed `land` and `dispatch` commands run outside the sandbox, including the check command run by `land`. Review those scripts and the check command before trusting the project.
