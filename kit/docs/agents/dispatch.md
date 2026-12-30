# Dispatch

`dispatch` is the single way to start a nakama. It works in classic Herdr only, and it never names a harness: the staffing row says which harness and model, and that harness's [adapter](adapter-contract.md) says how to start it.

```bash
node scripts/dispatch.mjs <role> <ticket> [--row N | --model M | --harness H] [--name NAME] [--brief FILE] [--attempt K] [--min-pane <cols>x<rows>] [--machine LABEL] [--workspace ID] [--cwd DIR] [--caller ROLE] [--depth N] [--turns N] [--floor N] [--clone [--branch NAME] | --worktree BRANCH] [--relieve AGENT --handoff FILE] [--dry-run]
node scripts/dispatch.mjs --check [<role>] [--row N | --model M | --harness H]
node scripts/dispatch.mjs --log-result <ticket> <callee> "<done line>" [--name NAME] [--model M] [--caller ROLE] [--depth N] [--turns N] [--keep-pane] [--dry-run]
node scripts/dispatch.mjs --trust-machines local,LABEL,... | none
```

On these pages `dispatch` and `land` are short for `node scripts/dispatch.mjs` and `node scripts/land.mjs`; there is no such command on PATH.

In the kit's own source tree the same scripts live under `kit/scripts/` (`node kit/scripts/dispatch.mjs ...`). `dispatch` finds the staffing file, adapters and role cards through `scripts/kit-paths.mjs`: `docs/agents/...` in an installed repo, `kit/...` in the source tree, installed first when both exist. `NAKAMA_REPO_ROOT` (alias `DISPATCH_REPO_ROOT`) names another root; `--check` and `--dry-run` accept it at any path, while a real start, a headless run or `--log-result` honours it only inside the OS temp directory.

From a linked worktree, `--check` and launches read `.nakama.conf`, staffing, adapter definitions and session templates from the main checkout. The ticket and pane keep their own working directories. Local launches resolve relative `--settings` paths in the main checkout. Mapped panes resolve them in the target repository’s main checkout, including paths with `{adapterDir}`. Absolute paths stay absolute. If dispatch cannot verify the settings source for a linked worktree, it refuses the launch. When a separate Git directory records no main checkout, a local `--clone --dry-run` with no explicit destination can show only the default clone folder.

Before starting a pane in a linked worktree, dispatch names harness settings and hook files that differ from the configured main branch. It warns if it cannot compare them. The harness can still load files from the worktree. Running the worktree’s `dispatch.mjs` also runs branch code. A review clone has its own checkout and can run its own hooks.

For adapters with `sessionSettings`, a dry run shows the static template. At launch dispatch resolves the Git common directory from the chosen working directory and grants read access to its `briefs` folder. For build, review and read-only panes, dispatch copies the brief (including a caller’s `--brief`) into that folder under the call ID after creating any clone or worktree. The prompt names this copy. Mapped panes use the target machine's Git paths and user settings. Headless reviews run locally. When the template sets denies, dispatch combines them with the user's denies in a private temporary file on the execution machine. The file stays available for the pane to open and can be removed after the session. Invalid or unreadable user settings stop that launch.

Starting a pane or a headless run requires write access to the shared checkout, even from a writable linked worktree. Both `dispatch` and `land` check by creating and removing an empty directory in the checkout root. If the checkout is read-only, `dispatch` refuses before writing a brief or call line. Run the command it prints from the directory it names in a shell with write access. `land` checks before fetching or pushing. You can still use `--check` and `--dry-run`, and `--log-result` can still record a result when the Git directory is writable.

## What it does

1. Reads the role's row from [staffing.json](staffing.json): the first row, or the one picked with `--row` (1-based), `--model` or `--harness`. `--harness` alone on a harness with several rows of the role takes the one marked [`"preferred": true`](staffing-guide.md#a-preferred-row-for-a-harness). If several rows still match, dispatch refuses the pick and lists each row's selectors.
2. Finds the ticket (a number such as `27`, or a file path) and the brief. With no `--brief` it writes a minimal one to `<git dir>/briefs/<name>-<call id>-<role>.md`, so a later start never rewrites it (a start that reads a copy, on another machine or with session settings, has the copy named `<call id>.md` instead); a brief you wrote is read as is.
3. Builds a prompt that points at the role card and the brief and asks for the done line.
4. Fills the start line from the adapter: `{model}` and `{backend}` from the row, `{toolset}` from the role's tool set (see [the guarded start line](#the-guarded-start-line)).
5. Opens the ticket's tab, or splits it (see [one tab per ticket](#one-tab-per-ticket)), labels the tab and pane by [the naming scheme](#names-and-layout), writes the call's open line, runs the adapter's start command there with the model and prompt filled in, writes the `started` mark (see [the call log](#the-call-log)), then waits (up to 30 s) until Herdr reports an agent in the pane and sets the agent name with `herdr agent rename <pane> <agent name>`. When Herdr has no agent in the pane by then, the pane's last lines are printed, and what follows depends on the pane:
   - **A local pane that is still there** may hold a slow harness. Dispatch prints `sent, not confirmed` and that the agent name was not set, skips step 6 and exits 0; the call stays open. The [relay](#relaying-the-last-line), when one runs, first waits up to 10 minutes more for the agent and sets the name then. A harness that exited at once looks the same, because its shell keeps the pane: look at the pane.
   - **A local pane that is gone, or any remote start:** the start failed. Dispatch exits non-zero with one line naming the pane, the agent name and the Herdr error, and closes the call as `failed:`. A pane list Herdr cannot give does not count as gone.

   If the rename fails after any [name retries](#names-and-layout), dispatch fails the same way and leaves a local pane running for the navigator to handle. The agent name must match `[a-z][a-z0-9_-]{0,31}`; dispatch refuses before any Herdr command when it does not.
6. Handles [trust prompts](#trust-prompts), then asks `herdr agent get` every half second, on the machine the pane is on, until it can say what became of the start. It stops at the first of these; each one but the first also prints the pane's last lines:
   - **`working` or `done`:** it prints `started`.
   - **`blocked` for 2 s:** it prints that the agent waits at a box. The exit code is 0 and the call stays open: answer the box in the pane. The 2 s are there because a trust question just answered can still read as blocked.
   - **Gone, on two reads in a row:** the harness has exited. The start failed: the exit code is not 0 and the call closes with a `failed:` line. On another machine the pane is closed too, as after [any failed remote start](#remote-start). A Herdr that cannot be reached is not a gone agent.
   - **None of these after 30 s** (`DISPATCH_WORK_WAIT_MS` changes the limit): it prints `sent, not confirmed` with the last state. That includes a first `gone` read or a `blocked` shorter than 2 s when the limit falls. The exit code is 0 and the call stays open: look at the pane. `idle` alone says nothing before the limit, because a harness can read `idle` for some seconds before it works and can also stay `idle` on a sign-in menu. If Herdr's answer holds no state at all, dispatch says so without waiting.

The pane's shell carries four environment names, set when Herdr creates the pane (`herdr tab create --env`, or `herdr pane split --env` for a split): `NAKAMA_CALL_ID`, the call's `id` in the call log, `NAKAMA_AGENT`, the initial agent name (a later rename cannot change the shell environment), and the role and depth mark described below. `crew-status` reads the first two, so a claim is bound to the call that started the agent. They are set on the pane, not as a prefix on the start command, because a prefix reaches that one command and not the pane's shell. A headless run has no pane. Dispatch sets the callee's own role and depth in the harness environment, replacing any caller mark. When a claim is worth writing is the [claim rule](workflow.md#rules-and-their-reasons) in the workflow doc.

`<name>` is `--name`, else `ticket-<NN>`. It still names the saved brief and the call-log lines; it is not a Herdr label.

When a persona file exists for the role, the start prompt also carries that file's first `Voice:` line and one sentence asking for the first reply in that voice, before the role-card sentence. The file is `<personas_dir>/<role>.md`. `personas_dir` is an optional key in `.nakama.conf`; the default folder is `private/personas`. A missing folder, a missing file, an unreadable file, or a file with no `Voice:` line leaves the prompt unchanged. Done lines, commits and ticket comments stay plain.

## Names and layout

Three parts. **What** is a lowercase feature code plus the ticket number, `<code><NN>`: the initials of the feature folder's hyphenated words, or its first two characters for a one-word folder (`crew-expansion` ticket 11 is `ce11`). Two feature folders with the same code are refused with both folders named. A ticket path outside `docs/plans/<feature>/issues/` has no feature code: the what falls back to `ticket-<NN>` and there is no clash check. **Who** is the role card's `Nickname:` value, lowercased, or the role name when the card has none.

| handle | single build | attempt `k` (`--attempt K`) |
| --- | --- | --- |
| tab | `<what> <slug>` (the helmsman: `<what> <slug> · helm`) | `<what> <who> <k>` |
| pane | `<who> · <model>` | `<who> <k>` |
| agent name | `<what>-<who>` | `<what>-<who>-<k>` |

For non-ticket calls, dispatch prints a repeated word only once where two parts meet, so `--name foo-pip` with nickname `pip` gives the agent name `foo-pip`.

A later call of the same role on the same ticket gets a count suffix on the agent name only: the second is `<what>-<who>-2`, the third `-3`. The count is the number of earlier calls (start lines for that role and ticket in the call log; refused and headless lines do not count, and a failed start counts only when it got as far as its open line), so the same log gives the same first choice. An attempt keeps its own `-<k>`. A name over the length limit with the suffix is refused before anything starts.

Another repository on the same Herdr may already hold that name. Only on `agent_name_taken` does dispatch try the next number (`-2`, then `-3`, and so on), up to five names in all. For an attempt the extra number follows `-<k>`. Dispatch shortens the stem as needed to fit a retry within 32 characters. On success with a different name, dispatch appends the new name on the same call id and pane, keeping the original launch time. The relay and `--log-result` use that name. Any other error ends the rename immediately.

The agent name is what `herdr agent wait` takes. A start with `--attempt` is blind: no model or harness in the tab, pane or agent name, so a reviewer in a pane cannot unblind. After the pick the label may show the model; renaming after the pick happens outside dispatch.

Layout:

- one crew workspace per machine;
- a tab per attempt while building, then one tab per ticket after the pick, with the losing tabs closed and the winner renamed to `<what> <slug>`;
- reviewers and testers as splits in the ticket's tab, closed when they finish;
- the tab closed when the ticket lands.

### One tab per ticket

The first call on a ticket opens its tab, `<what> <slug>`. Each later call splits the tab's newest pane instead of opening a tab: the second pane goes right, the third down, and so on in turn, all with `--ratio 0.618`, so the older pane keeps 0.618 of the space and the panes shrink toward the bottom-right corner. Each pane keeps its own label and agent name. Dispatch finds the tab from Herdr at start time (`tab list`, `agent list`, `pane layout`): an open tab with that exact label that holds an agent named `<what>-…`, and the newest pane is the highest pane number.

- Before it splits, dispatch works out the columns and rows both panes would have, from the pane's `rect` in `pane layout`. If either would be under the floor, it opens an overflow tab instead, `<what> <slug> 2` (then `3`, and so on), which starts its own spiral. The floor is 60 columns by 15 rows (`PANE_FLOOR` in `dispatch-core.mjs`); `--min-pane <cols>x<rows>` changes it for one start. No count of panes limits a tab. A narrow tab overflows sooner: 120 columns would split into 74 and 46, so by default each call there gets its own tab.
- If the size of the pane or the tab's layout cannot be read, dispatch opens a new tab under the next free number and says so on stdout. It never splits blind.
- If no tab matches (the first call, or the tab was closed), or more than one does, dispatch opens a new tab; it never picks between two.
- The helmsman runs the whole wave, so it keeps its own tab, `<what> <slug> · helm`, and never joins its crew's tab.
- A best-of-N attempt keeps its own blind tab and is never a split. A headless run opens no pane. `--dry-run` skips layout and placement calls.
- If Herdr refuses the split, dispatch opens a new tab, says so on stdout, and the call still starts.

Hands off: dispatch names, renames, moves and closes only tabs and panes it started. It never touches a pane it did not start; touching any other pane, the captain's own panels included, needs the captain's yes first.

## Default review brief

Without `--brief`, a swordsman gets the branch checked out in the target directory, its merge base with `main_branch` and both review axes, Standards and Spec. The saved file and the inline headless brief use the same text. If the brief names the merge base without a commit ID, resolve it in the target checkout before reviewing. If the target is on `main_branch`, the diff would be empty. Pass `--cwd` pointing to the feature checkout or supply `--brief FILE`. If dispatch cannot identify the branch, it asks for `--brief FILE` with the branch, base and axes. A dry run only warns.

When the sandbox stops tests, the reviewer may give a verdict and must list each skipped check and its reason in the report. Keep the verdict line unchanged for `land`. A broken environment such as a missing tool or dependency still calls for `NEEDS`. `land` runs the configured check on the rebased branch. If `check_command` is empty and the sandbox prevented testing, the reviewer must say that no run backs the verdict.

## Checks in a sandboxed build

Run what the sandbox allows. Do not ask to run anything outside it. If the full suite cannot start, run the checks that work on their own. Name each skipped check and the reason in your done line. Report any failures separately. If the commit hook cannot run, leave the work staged and say so in the same line. Never skip the hook.

The caller runs the skipped checks. The helmsman runs the full checks at landing. `land` runs the configured check command on the rebased branch and refuses to land it if the command fails, or if it passes but moves HEAD or changes what `git diff` shows against the rebased commit. `land` asks git before and after the check, so a file that differed before it counts only when the check changes it again. Untracked files do not matter; a file the check adds with `git add` or `git add -N` does. `land` reads `check_command` from `.nakama.conf` on origin's main branch, and reads it again on each retry. The local file counts only when origin's has no `check_command` or does not exist.

This catches a check that writes by accident, such as a formatter or a build, not one that hides what it writes. These writes are not seen and the branch lands. What lands is still the rebased branch, never what the check wrote:

- a file the check edits and puts back, also when it staged the edit;
- a change git would not commit, because a filter or a line-ending setting undoes it;
- a file git is told not to look at (`--assume-unchanged`, `--skip-worktree`, `core.ignoreStat`), or a mode or link with `core.fileMode` or `core.symlinks` off;
- a file or submodule taken out of the index before the check;
- in a submodule, a further edit when it was edited before the check, and an edit that `git status` there does not show.

## The guarded start line

Run `dispatch` and `land` one plain command at a time, in the form your harness's rules accept. Leave off redirects, pipes, and chains such as `cd ... &&`.

- **Claude Code and Codex:** an absolute script path, `node <root>/scripts/dispatch.mjs ...` or `node <root>/scripts/land.mjs ...`. In the kit source tree use `<root>/kit/scripts/`.
- **pi, Grok Build and Antigravity:** exactly `node scripts/dispatch.mjs ...` or `node scripts/land.mjs ...`, from the repository root.

In `--log-result` text, leave out what pi's guard refuses even inside quotes: `( ) ; & | < > $`, a backslash and backticks.

**Why use these forms?** An absolute path identifies the trusted script even if the session changes folders. A relative path could select a writable copy, so stay in the repository root where the rules hold only that form. A shell wrapper can prevent the allow rule from matching, leaving `land` without permission to update the shared checkout.

When an adapter declares `coordinateScript`, the pane runs that launcher on its own machine. Dry runs print the launcher without creating session files. If it starts in a nested folder, use the repository root in the prompt for relative card and ticket paths. Leave trust and hook prompts for a person.

The Codex coordinator sets `NAKAMA_COORDINATOR_ROOT` to its checkout root. Before reading adapters, `dispatch` checks that the current project shares that root’s common Git directory. Linked worktrees qualify. A separate clone does not.

A Codex build writes its build profile in `$CODEX_HOME` (default `~/.codex`). Some starts also write a settings file in a temporary folder. The build profile allows writes to the linked worktree’s Git directory but keeps `commondir`, `gitdir` and `config.worktree` read-only, even when the last file is absent.

**A local `--cwd` must be a folder that exists.** Otherwise `dispatch` refuses the start before any Herdr call, and so does a dry run. `--worktree` and `--clone` make the folder, so they are exempt.

**A shipwright never starts in the main checkout.** `dispatch` refuses a local `shipwright` start there, in a subfolder too and on any branch, and a dry run warns. Pass `--worktree <new-branch> --cwd <new-folder>` to make a linked worktree, `--cwd <worktree>` for one that exists, or `--clone`. On another machine `dispatch` cannot check the folder: give a linked worktree or a clone.

Every role has a fixed tool set: archaeologist `read-only`; swordsman `review`; shipwright, sniper, musician, doctor and cook `build`; navigator and helmsman `coordinate`. The adapter's `toolSets` holds the arguments for each, and they replace `{toolset}` on the start line. The row's `backend` replaces `{backend}`. A `hooks` adapter with no `{toolset}` token starts exactly as before.

Before any Herdr call, `dispatch` and `dispatch --check` fail closed. They refuse, each with a message saying what to add or fix:

- a half-built adapter: no `guard`, `trust` or `providers`, or a start-line or settings guard with no `toolSets`.
- a tool set the adapter does not define for the role (for example, a navigator on an adapter with no `coordinate`), or one that is neither an argument list nor a headless start object. A headless start object whose `args` has no `{prompt}` is refused too. A headless start shape is fine: it runs as [a headless run](#headless-runs).
- a row whose provider is not in the adapter's `providers`.
- a row with no `backend` on an adapter whose `start.args` use `{backend}`.
- a row whose `effort` is not one of the adapter's `effort.levels`.

**A row's effort.** The adapter's `effort.args` go right after the tool set, so the row wins over an effort the tool set carries. When the adapter names a variable that outranks its flag, the pane gets that variable at the same level. A headless run and an adapter with no `effort` field cannot take one: `dispatch` prints a note and starts the row as it would without it. A row with no effort starts exactly as before.

**The doctor against the builder.** `dispatch doctor <ticket>` compares the picked row with the ticket's finished builds in the call log, on any branch. The same model at the same or a lower effort, or a doctor row whose effort is not known, prints a warning and starts anyway. When only the builder's effort is unknown (an older line, or the harness's own default) it prints a note, since the step up cannot be told. Different models are not compared.

The day-one survey has no ticket, so the brief template is passed as the ticket file and as the brief: `node scripts/dispatch.mjs archaeologist docs/agents/roles/briefs/archaeologist-survey.md --brief docs/agents/roles/briefs/archaeologist-survey.md`.

A Claude Code pane's footer count: its adapter starts it with `--settings {adapterDir}/claude-code/statusline-settings.json`, which prints `<used>k / <size>k`. `dispatch` fills `{adapterDir}` with `kit/adapters` when the repo root holds `kit/adapters` and no `scripts/adapters` (a kit source repo), and with `scripts/adapters` otherwise. A local start at the main checkout root uses a relative path. Linked worktrees and mapped panes get an absolute path in the main checkout on the pane’s machine. The size is the window the status line reports, which can differ from `/context`'s auto-compact window, and the count reads `0k` before the first reply and after `/compact`.

## Grok sandbox

A Grok start with a sandbox flag checks the target before writing a brief or creating a checkout. For a new clone or worktree, it also reads the files of the made checkout before the harness starts, so a linked `.grok` folder or another letter case is read as the disk holds it. If the tree lacks the project file, dispatch waits for the disk check to reject an unresolved profile name. A refusal there writes a `failed:` line and leaves the folder and any new worktree branch behind. Keep `GROK_HOME` and `GROK_SANDBOX` the same in Herdr and the dispatch environment (the target login shell for mapped starts). As with Codex, `--check` reads local settings and dry runs skip the probe.

Inside `GROK_HOME` (default `~/.grok`), a `requirements.toml` pin wins. Next come nonempty `GROK_SANDBOX`, then `[sandbox] profile` in `config.toml` and `managed_config.toml`. Required definitions win over user `sandbox.toml`, which wins over the project's `.grok/sandbox.toml`. System and device policy are outside this check. Node reads these files with the same TOML reader as the Codex check. Dispatch refuses a Grok start if the reader cannot parse a file, even when it contains no recognizable sandbox keys. Unreadable files, parse failures, unsupported profile definitions, unresolved names and incompatible pins stop the start even with accepted losses.

With no selection the role keeps its usual flag. A compatible profile stays selected, including a read-only profile on a build. A review needs both blocked project writes and blocked child network. Even `strict` allows project writes. When the profiles conflict, dispatch names the file and each limit the role would replace. To allow that replacement, list every reported rule in that row's `acceptLosses`, for example `"acceptLosses": ["sandbox.deny"]`. This accepts the whole deny list, including future edits. Dispatch prints the accepted rule names on every affected start and omits private values.

## Codex user rules

Before writing a brief or profile, a real start checks `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) on the pane machine. A mapped start uses the target login shell. Set the same Codex home there and in Herdr. A missing file leaves the start line unchanged. Node reads only this user file, except for a review or read-only start, which also reads the project's `.codex/config.toml` files. It refuses the start when one sets `mcp_servers` or cannot be read or parsed (see [the Codex adapter](adapters/codex/README.md#codex-user-rules)). It also refuses such a start when a `.codex/rules` folder in one of the places it looks for those files holds a `.rules` file, or cannot be listed, with or without a `config.toml` there: Codex runs a command that a rule allows outside the sandbox. The user's own rules folder does not count. System configs are outside the check.

For a clone or worktree that dispatch makes for the start, the project's files are read there, after it is made and before any harness starts. A refusal then writes a `failed:` line, leaves the folder (and a worktree's new branch) behind and says how to retry.

`dispatch --check <role>` reads the dispatcher’s `CODEX_HOME` on this machine, even for a mapped row. It reports accepted losses and fails for any unaccepted loss without writing a brief or profile. Run it on the target to check that machine’s settings. Dry runs skip the rule check.

A review or read-only start refuses any `sandbox_mode`, and a user file that cannot be parsed and holds a permission or sandbox key, whatever `acceptLosses` says. Builds refuse that mode and the read-only permission preset. The role flags can replace the active permission profile, so dispatch lists filesystem and network entries from that profile and every parent, including denied reads. Accepting a parent name alone leaves its rules protected. A missing parent or inheritance cycle counts as `config-uncertain`. Dispatch does not merge profiles. Unreadable files and unresolved settings count as `config-uncertain`. If the reader cannot parse the user file's TOML, dispatch checks for permission, deny, sandbox, approval and profile keys outside comments. A match counts as `config-uncertain` and reports the line and key without the value. With no match, this check allows the start. A project file that cannot be parsed still refuses a review or read-only start. Choose another row or list each reported loss in the row's `acceptLosses`. Dispatch prints each accepted loss at every affected start.

Both a manual navigator start and a dispatched `coordinate` start check the user file before writing session rules. The coordinator keeps the read-only baseline outside the configured plans folder, temporary folders and shared Git directory. Git hooks and config stay read-only. Network access is enabled. Both starts refuse a read-only `sandbox_mode`, the `:read-only` preset (direct or inherited), either temporary-folder exclusion (`exclude_slash_tmp` or `exclude_tmpdir_env_var`), and `network_access = false`. They also refuse active or inherited filesystem and network rules, including denied reads, and `config-uncertain`.

Each exception must appear by exact name in `acceptLosses`. Dispatch uses the selected row and checks the pane machine. A manual start checks the local machine and uses the first Codex navigator row in the project's staffing file. Both print each accepted loss and stop if any loss remains unaccepted. Neither changes the user file.

Codex execution rules marked `allow` can still run commands outside the sandbox, even for review. Check the installed version before relying on build limits. Codex 0.178.0 let the build profile override `sandbox_mode`, but the [permissions guide](https://learn.chatgpt.com/codex/permissions.md) says a loaded `sandbox_mode` disables permission profiles. A version following that rule could use a wider user mode.

### The review temp folder

A Codex review may write to the claim folder ([Writing a claim](adapters/codex/README.md#writing-a-claim)) and to one temp folder: `nakama-review-<call id>`, which dispatch makes for that start in the temp folder of the machine the pane runs on, with mode 700. The pane's `TMPDIR` names it. The start is refused, with a `failed:` line, when the folder cannot be made or would be inside a checkout or Git directory of the repo. A user or project Codex config that sets `sandbox_mode` or names the start's permission profile refuses the start too, whatever the row accepts.

- **`--log-result` removes it** once the call's pane is closed or gone. A start that fails before the harness runs removes it at once.
- **While the pane stays open the folder stays,** and one line names it (`--keep-pane`, a pane Herdr would not close, a start that failed with the harness already running).
- **The cook's sweep removes what is left:** a `nakama-review-<call id>` folder whose call is closed in the log and whose pane is gone. Its path is in `<git common dir>/review-folders/<call id>`; delete that file with it.

## agy project programs

agy runs the programs a project's own config folders name (hooks, MCP servers, plugins, custom agents), without asking. So an agy start on any tool set but `coordinate` is refused when the start folder, or a folder above it in the checkout, holds one, or holds a linked config folder. A new clone or worktree is read once it is made, before agy starts, and is left behind on a refusal. So a repo with its own `agents/` folder or `agents.json` there gets no agy review from the kit, even unchanged ones: use a reviewer row on another harness. No `acceptLosses` lifts this. The files and what was seen are in the agy adapter's README, "Project programs".

## Headless runs

A reviewer starts in a visible pane in its ticket's tab by default. In that tab it is a split beside the builder's pane, as [one tab per ticket](#one-tab-per-ticket) lays out. A headless run is an explicit opt-in: a staffing row sets `"headless": true` to select the adapter's named headless tool set (`review-headless`), a headless start shape (`{ "headless": true, "reason": "...", "args": [...], "command"?: "...", "output": {...} }`). A value that is not `true` or `false`, or an opt-in the adapter has no headless set for, is refused. Without the opt-in nothing runs headless: a headless start shape under the plain `review` name is refused, not run. Every headless start object must carry a non-blank `reason` (for example: a trust prompt, a tool guard, an output shape or a quota read), checked by `check-adapters`, and `dispatch` prints that reason when it runs headless. When a call runs headless, `dispatch` runs it as a plain process: no Herdr tab, no pane and no Herdr call, so it needs no workspace either. It fills `{model}`, `{backend}`, `{prompt}` and, when the caller passes an adapter directory, `{adapterDir}` into the shape's `args`, runs the command (the shape's own, else the adapter's start command) in `--cwd`, and waits for it to end.

- The output is written to `<git dir>/briefs/<name>-<role>.out` (`<name>-<role>-<K>.out` with `--attempt K`), beside the saved briefs. When that name is taken, the call id goes before `.out`, so no run overwrites an earlier one's output. `dispatch` prints the stated `reason` and that output path; link the output path from the ticket.
- A headless run opens no pane, so it does not count toward [the pane cap](#the-pane-cap), and a ticket at the cap does not refuse it. It is logged as one closed line (`headless: <path>`), never as an open call.
- It fails (non-zero exit, a `failed:` line in the call log, the output file kept) when the harness exits non-zero, gives an empty answer, reports an error or any denied action, or its output is not the one JSON object the adapter declares. Fail closed: an adapter that declares no output shape, an unknown shape, a JSON array or text instead of an object all fail the run, and `--check` reports the missing declaration. A denied action means the review is incomplete: widen the reviewer's allow list or name the allowed commands in the prompt, then run it again.
- How to read a harness's JSON is that adapter's fact, not the kit's. A headless tool set declares `output` ([adapter contract](adapter-contract.md)): the keys that hold the answer, optionally a status key with its ok values, error flags and error texts, denial lists, and a stderr pattern for denials that never reach the JSON. The adapter README records where each came from, with the date and the CLI version.
- The reviewer is handed its brief inline in the prompt, so a headless reviewer in a linked worktree reads nothing outside its workspace (the saved brief sits in the shared git directory). `dispatch`, not the reviewer, writes the output file.
- `--dry-run` prints the headless command, `reason` and output path, runs nothing and writes nothing. It skips any declared quota read because no local folder was checked, and prints `cannot tell` once on stderr.

A review starts in a visible pane in the ticket's tab by default and counts toward the cap; headless runs happen only when a row opts in to a headless tool set with a stated `reason`.

## Who may call whom

`--caller <role>` says who is dispatching; `--depth <n>` is the caller's depth (captain, navigator and helmsman are 0); `--turns <n>` is the turn slice given to the callee. All three go into the saved brief. With `--brief FILE` your file is not edited; the same Caller and Turn slice lines are added to the prompt the callee is started with. In an unmarked shell with neither caller nor depth, the caller is the captain at depth 0, and the captain may dispatch any role, the navigator included. The call is at the caller's depth plus 1, except a call to the helmsman, which stays at the caller's depth.

**Marked panes.** Dispatch sets `NAKAMA_ROLE` to the callee's role and `NAKAMA_DEPTH` to its depth. The navigator works at 0 even though the captain's call counts as 1. The helmsman keeps the caller's depth. Other roles add one. Dispatch uses this pair as the caller and depth for starts, relief and `--log-result`, even on another machine without the original call log. Omit both flags or supply matching values. A conflicting flag, a partial mark or an invalid mark stops dispatch.

A process that edits its own environment can change or remove the mark. A harness that does not declare `passesEnv` may drop both variables. With both absent the same defaults apply as in the captain's shell, and explicit flags still work.

**An unmarked crew pane without `--caller`.** A crew agent that leaves the flag out has its call logged as the captain's, and at depth 0 the callee's done line is not typed back to it. `dispatch` then prints one warning line on stderr with the part to add (`--caller <role>`, and `--depth <n>` when the starter is below depth 0 and gave none). It never refuses, and the start goes on as written. It prints none on `--relieve`: a relief finds the old helmsman by its caller, so an added flag would be refused.

It knows a crew pane the same way on every harness, from the shell and the [call log](#the-call-log), not from the harness: the shell holds `NAKAMA_CALL_ID` and `NAKAMA_AGENT` (set on every pane `dispatch` opens) and Herdr's `HERDR_PANE_ID`, and the log's line for that call names the role. It stays silent where it cannot know: the captain's or a plain user's shell, outside Herdr, a hand-started agent, a harness whose tool shell drops any of those names, or a call that is not in this repo's log (a pane in a `--clone` checkout or on another machine).

Before starting anything, dispatch checks the call and exits non-zero, calling no Herdr command, when (with `--machine`, this machine's saved list is read first, to check the label):

- the [call table](staffing.json) (`calls`) does not allow the pair. Any call to the navigator is refused (return `NEEDS` to your caller instead); the helmsman is started only by the navigator or the captain; only the archaeologist may call itself. The message lists what the caller may call.
- the call would be past depth 2 (`MAX_DEPTH` in `dispatch-core.mjs`). Do the work yourself only if it is your own job or has no listed role. Otherwise return `NEEDS` to your caller.
- the ticket already holds the cap of open panes (`MAX_PANES` in `dispatch-core.mjs`). See [the pane cap](#the-pane-cap).
- `--turns` is under the slice floor. `--floor <n>` sets it for the call (a whole number, 0 or more; anything else is refused); without it the floor is `SLICE_FLOOR` in `dispatch-core.mjs`, which is unset (`null`) until the captain sets it after the dogfood. While unset, no `--turns` value is refused. If it is your own job or has no listed role, do the work yourself or ask for more budget. Otherwise ask for more budget or return `NEEDS`.

Every refusal says what to do next. Subagent calls are not checked here; the role cards cover them.

## The workspace is never guessed

The workspace comes from `--workspace`, `HERDR_WORKSPACE_ID`, or the workspace part of `HERDR_PANE_ID`. If none is set, or two disagree, dispatch exits non-zero and says what to set. Why: over ssh there is no pane context, and a guess once put five nakama in the wrong workspace. After the tab is created, dispatch checks the new pane belongs to the workspace and stops if it does not.

## Quota check

Before a pane or headless start, if the chosen row's adapter declares `usage.quota` for the row's provider, dispatch runs that command and prints the verdict (`ok`, `warn` or `cannot tell`). At 25% or less remaining (0 included), it prints one warning and the start goes ahead. No quota verdict refuses a start. A harness with no declared read for the row's provider prints nothing new.

The verdict comes from stdout and exit code only, never stderr, with closed stdin and discarded stderr so noisy stderr cannot hide a good reading. A missing program, nonzero exit, timeout (five seconds) or unusable stdout prints one `cannot tell` line and lets an otherwise valid start proceed. Never infer sign-out from the read.

Dispatch runs a declared read only in the same local folder already checked for this row by the ordinary launch or `--check` path. Without that check (for example a dry run, a mapped row, a pending clone or worktree, or a tool set the adapter's guard skips), dispatch skips the read and prints `cannot tell` once. `--check` prints the verdict under the row on stdout without adding Herdr calls; starts print it on stderr so stdout stays clean.

## `--check`

Reports each row of the role (every role when none is given) as `ok` or `FAIL` with the reason: no adapter installed for the harness, an adapter missing its `{model}` or `{prompt}` token, a start command that is not on `PATH`, or any refusal from [the guarded start line](#the-guarded-start-line). For advice about shared quotas and reviewer pairings, run `node scripts/check-staffing.mjs`. `dispatch --check` skips that advice. `ok` means only that the adapter loads and agrees with the row, the launch checks pass and the start command is on `PATH` (and, for a mapped row, that its machine answers). Login remains unchecked. An `ok` row without a reading (or with `cannot tell`) prints `login and usage not checked`. It prints each row's `note` or `warn` under it. Exit 0 only when every checked row can start. It makes no Herdr call for a local row. For a row the [machine overlay](#remote-start) maps, it also reads `herdr machine list` (this machine's saved list) and asks the machine to list its panes: the label must be saved, enabled and answering, or the row is `FAIL` with the reason (an unknown label names the saved ones).

If a command on `PATH` is a link and this session cannot read its target, `dispatch` prints a warning. The link alone does not block a start. The sandbox may hide the target, or the link may be broken. Run `dispatch --check` again outside the sandbox before changing the crew. If the warning persists, check the link and the target’s permissions.

## Relieving a helmsman

When a helmsman signs `NEEDS helmsman <name>: relieve me, handoff <path>`, whoever started it replaces it with one call. [handoffs.md](handoffs.md#replacing-a-full-helmsman) says when and how to run it; this section says what it does.

```bash
node <root>/scripts/dispatch.mjs helmsman <ticket> --relieve <old agent> --handoff <path> --caller navigator
```

It is a `dispatch` call so that it runs wherever `dispatch` may: no other script is added to a coordinator's allow list. `--relieve` names the agent to stop, so a call that arrives late never stops its successor. In an unmarked shell `--caller` is `captain` by default, and no other caller's helmsman is touched.

By default the successor stays on the old helmsman's machine, even if the overlay has changed. To move the wave, add `--machine <label> --workspace <id> --cwd <absolute-folder>`. Give the workspace and checkout on the destination. The old machine's values only carry over on that same machine.

The successor starts on standby. Dispatch stops the old helmsman on its original machine only after the successor has answered from its brief. In order, under [one lock for the repo](#one-call-about-a-helmsman-at-a-time):

1. **The log and the handoff.** It finds the last helmsman call of this ticket and caller for the agent `--relieve` names, passing over a call logged `failed:`, and reads the handoff, which must be a regular file, not empty and newer than that helmsman. The path counts from the root of the checkout the old helmsman was started in; `.git/handoffs/<file>` is in the Git directory its worktrees share. Then come the checks of any call: who may call, the depth, the turns and [the pane cap](#the-pane-cap), where the old helmsman still counts while its call is open. No Herdr command has run yet.
2. **Is it still the helmsman?** It refuses if a later helmsman call has the wave. A call logged `failed:` has none, and neither has a standby that never got its go: a relief that broke off is finished by running it again. After a relief that worked, the call says who has the wave, and that nothing is left to do.
3. **What Herdr says.** Herdr must say that the old helmsman holds its pane, or that it knows neither. The line it signed (the newest one in its pane, else the log) must carry the name it was started under and end with the very path you give `--handoff`. If the old pane is already gone, only a logged line will do.
4. **The start.** The successor inherits the old call's model, harness, depth, turns and name unless overridden. The usual start checks run before tab creation. A headless row is refused. At the default limit of one pane per model on a named machine, a relief can start beside the pane it replaces. Only that start leaves out that pane, after checking its owner on the target. Every other pane still counts, including a standby left open after a failed relief.
5. **Standby.** The first prompt only names the successor's brief. That brief holds the handoff, and opens with the standby text: answer `READY` and a code, go on in the same turn, and only read until the go is there. The go is a file beside the brief, with `.go` in place of `.md`.
6. **The answer.** It waits at most 90 seconds from the launch for a line with only that word and code. The code is only in the brief, so the answer shows that the harness, the login, the quota and the folder work. Herdr must also not call the successor `idle`, `done` or `blocked`: one whose turn has ended, or waits on a question, would never look for its go. With no such answer in time, the old pane is not touched.
7. **The stop.** It notes the signed line in the log, saves the old pane's text, checks again that both still hold their panes and that the successor's turn runs, and closes the old pane. Here the save is required: a missing `transcripts/` folder is made, and an empty read or a read-only transcript keeps the pane open. Only when Herdr says that it knows neither the agent nor the pane is the line logged as the old call's result. So a relief that fails before that does not close the old call: if it was open, its place under the pane cap stays taken. A call already closed with `--log-result ... --keep-pane` holds no place (see the known limits below).
8. **The go.** It checks the successor once more, then makes the go file. The successor looks for it every few seconds, for up to 5 minutes, and signs `NEEDS` if it does not come.

**The one key a start can send to a successor** is the adapter's checked answer to the harness's own folder [trust prompt](#trust-prompts) (`Down Enter` in Claude Code, `Enter` in Codex and Antigravity), under the rules there: only after the captain's yes and in a folder that qualifies. A plain start sends the same. No other key is sent to the successor, and a relief types nothing into its pane after the start line. Why: a harness can show a question of its own at any time (Claude Code's "Teach auto mode about your environment?" came up after a first turn), and a typed line then answers it.

**A call that fails says in its last lines what to do.** As a rule, fix the cause and run the same command again. A line printed as a command runs in a shell as it is, for a successor on another machine too (over `ssh`). The exception to the rule is a go file that could not be made: the old helmsman is stopped, so run the printed command within 5 minutes. Until 6 minutes after it was printed, another relief is refused, since that command could still give the wave away. A relief never closes a successor it has launched, so a failed one leaves its pane open for you to read. Look at it, then close it: on a named machine it counts against the capacity, though its `failed:` call does not count under [the pane cap](#the-pane-cap) (see the known limits below).

**A handoff corrected after a refusal is accepted on the repeat.** Correct the file at the signed path, or have the old helmsman sign the new path. The newest line it signed is the one that counts, also after its pane is gone, and the successor's brief gets the text as it is at that call.

**Two helmsman sessions can be open for up to about 90 seconds,** the successor on standby beside the old one. Only the old one has the wave, but only its brief holds the successor back: nothing blocks it from calling `dispatch`.

Allow the call 3 minutes. If your shell stops it earlier, the lock stays: list the panes, remove the lock if no call about a helmsman is running, and run the same command again. That starts another successor, and the earlier one gives up on its own after 5 minutes. Its call stays open in the log until you log its line with `--log-result ... --name <its agent name>`.

Known limits:

- When no handover line can be read in the old pane, the relief prints a `--log-result ... --keep-pane` command. That command closes the old helmsman's call and leaves its pane open, so the pane no longer counts under [the pane cap](#the-pane-cap), also when the relief after it fails.
- A failed successor's call is logged `failed:` while its pane stays open for you to read, so that pane does not count under [the pane cap](#the-pane-cap) (as with a failed local plain start); each retry can leave another uncounted pane until you close it by hand. On a named machine it still counts against the machine's capacity.
- The Herdr status lookup in step 6 has no time limit of its own, so one that hangs holds the call past the 90 seconds. An answer it returns after them is not accepted.
- Herdr closes a pane by id, whoever holds it. The checks come just before, but a pane that changes hands, or a turn that ends, in that last moment is not caught.
- A start command that is missing is found only when the wait runs out.
- An old helmsman whose pane is gone and whose signed line was never logged cannot be relieved: start a new one with `dispatch` and give it the handoff in `--brief`.
- Where Herdr reports no state for a harness, a turn that ended early is not noticed. Not run in a real pane: Grok Build, Antigravity and pi.

For a helmsman on another machine, copy the handoff here first, to the same path from the repo root, or to `.git/handoffs/` if it was written there. It is matched by that path, not its contents. An absolute path is refused.

`--brief FILE` carries the wave's brief. `--row`, `--model`, `--harness`, `--workspace`, `--cwd`, `--depth` and `--turns` set the successor's start. `--dry-run` reads the log and the handoff and prints the plan. It asks Herdr nothing, so only the real call looks at the panes, the signed line and the target.

### One call about a helmsman at a time

A relief, a plain start of a helmsman and `--log-result` for a helmsman each hold the lock `relief.lock` in the Git directory until they end, for every ticket in the repo. While one runs, the others are refused and nothing is done: they do not wait. Why: during a relief the newest open helmsman is the standby, so a result logged then would close it, and a plain start then would put a second helmsman on the wave. A dry run takes no lock.

A call that is killed leaves the lock, and the next one says how to clear it. The lock does not count helmsmen: with no relief running, a plain start goes ahead even if the ticket already has a helmsman. Look first.

## Remote start

A row whose lane the machine overlay maps to a Herdr saved-machine label starts on that machine. The overlay is `machine-overlay.json` in the git common directory, never tracked: `{ "lanes": { "<lane>": { "machine": "<label>" } } }`. `dispatch` merges it into the staffing file (`mergeMachineOverlay`, as `check-staffing` does) before it picks the row, and refuses a bad overlay. A row with no mapping runs locally by default. The same file can set how many runs of one model a machine holds: `{ "machines": { "<label>": { "maxPerModel": 3 } } }` ([staffing guide](staffing-guide.md#lanes-and-the-machine-overlay)).

Use `--machine <label>` to send one pane start to a saved, enabled Herdr machine. This overrides the overlay for that call and also works on a row without a lane. Use a plain label starting with a letter or digit and containing only letters, digits, underscores and hyphens. Addresses, hosts, paths and headless rows are refused. The flag leaves staffing and the overlay unchanged.

```bash
node scripts/dispatch.mjs shipwright 27 --row 2 --machine box-b --workspace w1 --cwd /work/clone
```

For a mapped row:

- **Every Herdr call to the target is prefixed** with `--machine <label>` before the subcommand (`herdr --machine <label> tab create ...`; after the subcommand Herdr refuses it): the placement and layout reads, the tab and pane steps, the agent steps, the pane close, and the detached relay's calls about the callee. The relay's line typed into the caller is not prefixed, because the caller's pane is on this machine.
- **The workspace comes only from `--workspace`.** This machine's `HERDR_*` ids name workspaces that are not on the target, so they are ignored (one note says so). No `--workspace` is a refusal.
- **The working folder is `--cwd`, and it must be an absolute path on the target.** A relative or `~` path, or none, is refused: Herdr would open the target's home. Both refusals come before contacting the target.
- **The call log records the branch on the target.** For both a lane mapping and a per-call `--machine`, dispatch reads Git in `--cwd` over batch-mode ssh using the saved Herdr profile. Only a linked worktree on a branch supplies a name. A main checkout, detached HEAD or fresh build clone leaves the branch blank. A review clone records its selected branch. If the read fails, dispatch warns and continues without a branch. A build with no branch counts for every branch of its ticket. A dry run skips this read.
- Without `--clone`, dispatch copies the generated brief or `--brief FILE` over ssh to `briefs/` in the target’s Git common directory before opening a pane and points the prompt there (`--dry-run` previews the copy without contacting the target).
- **Remote build preparation uses the target's login shell.** Dispatch sends the preparation script over ssh on standard input and runs `node` through `"$SHELL" -lc` so the login PATH applies even when a non-interactive ssh session cannot find Node.
- **The pane starts with a plain git pager.** The start line begins `GIT_PAGER=cat `. It has to sit in the command text: `dispatch` strips every `GIT_*` variable from its own children, so an environment variable would never arrive.
- **Capacity is read from the target.** Before anything is made, `dispatch` runs `herdr --machine <label> pane list` and counts the panes whose label carries the row's model (a pane label is `<who> · <model>` and holds no lane, so two lanes on one model share the count; a lane in the label is a follow-up). A best-of-N attempt's label hides its model, so `dispatch` also counts a listed pane that an open call in this repo's call log holds on that machine and model; no pane counts twice. An attempt started from another repo is not counted, nor is one whose result is logged while its pane is kept open. The cap is the row's own `maxConcurrent`, else the machine's `maxPerModel`, else 1. At the cap it refuses, naming the machine, the cap, each holder, and where the number came from and how to raise it. A pane list it cannot read refuses too. A finished pane still open counts until it is closed, when its label carries the model. A local row counts 1 and lists nothing.
- **A failed start cleans up: all or nothing.** A failure at any point after the tab or split was made, the run step and the agent naming step included, closes the pane it made on the target through the same prefix (`herdr --machine <label> pane close <pane>`) and says so on stdout. Herdr closes the tab when that was its last pane; a pane that someone added there stays. If Herdr does not answer the close in 5 s, dispatch says to close the pane by hand. The call log still gets its `failed:` line. A local start keeps its pane on a failure after the run step, as before. A [relief](#relieving-a-helmsman) closes nothing once its successor is launched, on any machine.
- **`--log-result` closes the pane on its machine.** Every start records its machine in the call log, so a changed overlay does not matter. For an older line that records none, `dispatch` finds the machine from the rows the call's harness, model, provider and rung match. If those rows sit on different machines, it keeps the pane and says so.
- **The board asks the call's machine.** `crew-board` runs `herdr --machine <label> agent list` once for each other machine an open, launched call runs on, and waits at most 5 seconds for each. A machine that does not answer shows as `not read`, never as `lost`. With no such call it contacts no other machine. Claims in a local clone listed in `dispatch-clones.json` reach the board. Claims written on another machine do not, and the row says they were not read.
- **`--dry-run` prints the commands.** The JSON adds `machine` and `commands`: every Herdr command of a new-tab start, each with its `--machine` prefix, and the pane's start line with `GIT_PAGER=cat`. With `--machine`, the only lookup is the local `herdr machine list` to validate the label.

A headless run has no Herdr call and stays on this machine, whatever its row maps.

### Build on another machine

Run every step on the main machine. Use the same caller throughout (pass `--caller <role>` on each dispatch if acting for a role).

1. Start the mapped row in the target's linked worktree on the ticket branch with `node scripts/dispatch.mjs shipwright <ticket> --row <row> --workspace <target-workspace> --cwd <target-worktree> --brief <brief>`.
2. Record the shipwright's full reply line with `node scripts/dispatch.mjs --log-result <ticket> shipwright "<DONE line>"` before fetching.
3. Before bringing the branch over, make sure the builder's work is committed on it with the hooks enabled. A fresh clone on the target lacks the project's hooks. If the builder could only stage, take the target's staged diff (`git diff --cached --binary`), apply it with `git apply --index <patch>` in a clean worktree on the main machine at the same commit, and commit on the ticket branch with hooks enabled. If you committed locally, skip to review.
4. Bring the committed branch over under its own name. If it's already checked out on the main machine, run `git pull --ff-only <target-repo-url> <branch>` in that worktree. Otherwise run `git fetch <target-repo-url> refs/heads/<branch>:refs/heads/<branch>`. Alternatively, `node scripts/fetch-back.mjs <target-worktree> <ticket> <lane> <k> --machine <label> --branch <branch>` copies the logged builder to `<ticket>-<lane>-<k>`.
5. Dispatch a swordsman to review the resulting head and [log the verdict](#the-land-review-rule).
6. After a PASS, run `node scripts/land.mjs <branch>`. For `fetch-back`, run `node scripts/land.mjs --ticket <path> <ticket>-<lane>-<k>` because the final number is the candidate number.

## Fresh clones and `fetch-back`

`--clone` starts the nakama in a fresh clone made for the run, so a candidate works in a folder no other run shares.

- **Builds** start on `main_branch` from `.nakama.conf`. Pi build roles require `--clone`.
- **Reviews** use `swordsman <ticket> --clone --branch <branch>`. Omit `--branch` to use the branch on the ticket’s latest completed shipwright result. Dispatch refuses a missing or unavailable local branch. Use a fresh `--cwd` if the build used the default clone folder.
- **Pi reviews without a clone** require a Git folder with no remote. A mapped dry run cannot check that folder, so use `--clone` to preview it.
- Dispatch removes `origin` and checks the selected branch and absence of remotes before starting. You must ensure the Pi build machine holds no push credential. Dispatch cannot check that.
- **Local row.** `git clone` from this repo into `--cwd` when given, else `<repo>-clones/<name>`. The default is outside this repo's checkout and the same for every worktree, but not always beside the main checkout. With a separate git directory and no `core.worktree`, git cannot name the main checkout, so every worktree uses `<git dir>-clones` instead. Symlinks are followed: a default folder that really sits inside the checkout is refused, and so is a folder that cannot be made; pass `--cwd` then. A folder that already holds files is refused. The pane starts in the clone. The default is outside the checkout because a harness in a folder inside it reads the project’s instruction files as a parent’s and may stop at another prompt. In a submodule the default sits inside the superproject, so a harness may stop at another prompt there; pass `--cwd`.
- **Finding and removing local clones.** Delete only clones dispatch made, one by one, and only once their run is finished and any work you want is fetched back. Each is listed in `dispatch-clones.json` (`machine` is `null` for a local one), and its `.git/dispatch-clone` holds the same `id`. Leave everything else in `<repo>-clones` alone: dispatch uses that folder even when it already existed. Clones made earlier in `<git dir>/clones/<name>` stay there until you delete them; `fetch-back` and a later `--cwd` call still work on them, because both take the folder’s path.
- **Mapped row.** `dispatch` cuts a git bundle of the selected branch beside the saved briefs, copies the bundle to `<folder>.bundle` on the target with `scp` (`-o BatchMode=yes`), and clones from the bundle over `ssh` into `--cwd`, which must be an absolute folder on the target made of letters, digits and `. _ - /`. For panes using session settings, dispatch streams the brief over SSH into the clone’s Git briefs folder after cloning. For other panes, dispatch copies the brief with `scp` to `<folder>.brief.md` beside the clone before cloning. The prompt names the target copy. The ssh destination is the target of the saved Herdr machine profile for the label (`herdr machine list`, this machine's list); there is no new configuration. A label with no usable profile fails the call.
- **Nothing else is copied.** Only the bundle and the brief travel. No command names a key, token, ssh config or credential file, and none copies a folder.
- **The record.** Each clone is appended to `dispatch-clones.json` in the git common directory, beside `briefs/`: `{ id, ticket, folder, machine, base, time }`, where `id` is the call's id in the call log and `machine` is `null` for a local clone. The call log itself gains nothing. Dispatch reads this file to know a clone was made in this run. A file that is damaged stops the start and is left unchanged; the message names it. Each write takes the short record lock described under [Trust prompts](#trust-prompts).
- **`--dry-run` prints the clone commands** (`clone` in the JSON) and makes nothing: no clone, no bundle, no copy, no record.
- A clone is left in place when the start fails later; the record says where it is.

### `fetch-back`

```bash
node scripts/fetch-back.mjs <clone> <ticket> <lane> <k> [--branch NAME]
node scripts/fetch-back.mjs <clone-folder-on-machine> <ticket> <lane> <k> --machine <label> --branch NAME
```

Fetches a candidate's branch from its clone into this repo as the local branch `<ticket>-<lane>-<k>` (for example `09-far-lane-1`), without checking anything out. `<clone>` is a local clone folder. For a clone on a mapped machine, pass its absolute folder there and `--machine <label>`: the ssh destination is read from Herdr's saved machine profile for that label (`herdr machine list`, the same parsing `--clone` uses), never typed, and `--branch` is required. A typed `user@host:/folder` address is refused, and so is an unknown or disabled label, with the fix in one line. The branch is `--branch`, else the one a local clone has checked out. An existing branch of that name is never overwritten. For a recorded build, fetch-back appends the matching shipwright result under the new branch name with its original call id. The original branch still matches. It installs through `51-fetch-back.manifest` and also uses `scripts/kit-paths.mjs` and `scripts/dispatch-core.mjs`, which `50-dispatch.manifest` ships. It reads builder results with `scripts/call-log.mjs` from `51-call-log.manifest`.

## Trust prompts

Check `dispatch-trust.json` in the common Git directory. A missing file or an old empty list without `"declined":true` is unanswered. Skip this question for a recorded answer (approved labels or an explicit decline).

Before the first crew start with an unanswered question, the navigator tells the captain this question and the command below. “Without an answer, dispatch can answer checked trust prompts in recorded ticket worktrees and fresh clones for non-coordinators. A fresh clone can also get a trust flag. A no stops both. May dispatch answer checked folder trust prompts for a helmsman and on later starts in recorded clones? Which machines do you approve? Claude Code and Codex may save trust for the entire repository, including the main checkout and linked worktrees.”

Only the captain can opt in. In a Herdr pane with no agent in it, in this repository, they run `node scripts/dispatch.mjs --trust-machines <labels>`, replacing `<labels>` with only the comma-separated machine labels they approve. Include `local` only if they approve this machine. For a remote alone, use its label alone, for example `box-a`.

For an opt-in from an agent’s pane, outside Herdr, from a pane Herdr does not list, or when Herdr does not answer, `dispatch` refuses and saves nothing. This stops an agent that runs the command itself. It does not stop one that types into a plain pane through Herdr, sets another pane’s id, or writes the file itself.

On an explicit no, run `node scripts/dispatch.mjs --trust-machines none`. Silence leaves the question open. Never treat silence as `none`. Each answer replaces the previous list in `dispatch-trust.json` in this clone’s common Git directory. Linked worktrees share the decision. Another clone starts without it.

If no decision is recorded, the first start from a terminal in the captain’s agent-free Herdr pane asks for the list. Enter or `no` declines. Interrupting the question leaves it open. A decision saved in another pane while the question is open takes precedence. From any other place, dispatch proceeds with no extra permission, saves nothing and prints the question after each successful start, until the captain says yes or `--trust-machines none` records a no. Checks and dry runs leave the decision alone.

To withdraw permission, ask the navigator once. The navigator runs `dispatch --trust-machines none` and tells the captain that **trust already saved by a harness stays until they remove it in that harness’s settings**. After a no, dispatch sends no keys, passes no trust flag and reports any trust dialog it recognizes, even in fresh clones and recorded ticket worktrees. A later yes clears the decline.

Use `--worktree BRANCH --cwd DIR` to create a linked worktree on a new branch from HEAD for a local pane. Omit `--worktree` on later calls to the same directory. A dry run creates nothing. This flag cannot be combined with `--clone`, a mapped row or a headless start.

After Git succeeds, `dispatch` appends the ticket path, real folder, branch and time to `dispatch-worktrees.json` in the common Git directory. It writes a matching record to `dispatch-worktree.json` in the linked worktree’s Git administrative directory. Both records must match. Git removes the marker on `git worktree remove`, so recreating the folder by hand on any branch leaves it untrusted. These files are trusted like the call log. Anyone who can write both can add a folder. There is no command to register a hand-made worktree.

**The record lock.** `dispatch` holds `dispatch-worktrees.json.lock` or `dispatch-clones.json.lock` only while it reads and replaces that record file, never while Git works, so two starts at once both get recorded. The lock is a folder holding one file whose name starts with the owner's process id. A lock whose process is gone is taken over. One held by a running process is waited for, up to 3 seconds, and then the start is refused with a message that names the lock. A lock file left by an older version names no process: delete it once no dispatch is running. The lock and the record file are checked before the worktree or clone is made, so a refusal there leaves nothing behind. If the record fails after that, the message names the folder, which stays without a record and so untrusted.

The main checkout, hand-made folders and navigator starts always go to the person. A helmsman needs permission for this machine, a recorded clone or recorded ticket worktree, and a current HEAD equal to or ancestral to the project’s configured landing branch. Dispatch checks that branch in the calling repository even for a remote clone. Neither coordinator receives a trust flag.

For other roles, these defaults apply until the captain declines. A **recorded ticket worktree** qualifies for its ticket on the first and later calls. A **clone made in this run** qualifies immediately, even without project permission. Dispatch checks the clone’s call id, folder and machine in `dispatch-clones.json` against a marker in the clone’s own `.git/dispatch-clone`. With permission for the machine, a later call in that clone also qualifies for checked prompt answers. Dispatch verifies the physical root and marker on the target machine. Older clones without markers and replacements at the same path need a person.

The adapter's `trust` field holds one object or a non-empty ordered list. Entries are numbered from 1. All prompts share one wait of up to 10 seconds (set `DISPATCH_TRUST_WAIT_MS` to change it). When a later prompt appears first, `dispatch` skips missing entries. Each answer names the entry and advances past it. The wait ends quietly if no further prompt appears.

A prompt with `leaveManual: true` has text and no keys. If its text appears anywhere in the pane read, even alongside a previous dialog, `dispatch` prints its number, says it is waiting for the pane's owner and stops watching without sending keys. The recorded yes does not change this.

- **`none`:** nothing.
- **`flag`:** unless the captain has declined, a non-coordinator in a clone made this run gets the trust flag right after the command. The harness may write its own trust store. Without the flag, dispatch watches the pane and reports a dialog for a person to answer.
- **`prompt`:** `dispatch` waits for the pane to show the adapter's `text`, then sends the entry's `keys` once with `herdr pane send-keys <pane> <key>...` (empty output on success). It reads the pane again right before sending; if the prompt changed, it sends nothing, says so and keeps watching. In every folder, `dispatch` checks for a decline and any required permission again right before sending. A prompt or a permission that changes in the moment between the last check and the send can still get the keys. It does this in a qualifying folder when `checkedVersion` is a real version. An entry whose `checkedVersion` is `unchecked` is report-only: `dispatch` sends nothing.
- **Anything else is reported, not answered:** a prompt outside those rules, an `unchecked` entry, a trust dialog whose text is not the adapter's, or an entry of another kind. `dispatch` prints the pane and the last lines of its text and leaves the dialog for the captain. A pane that shows no trust dialog gets no message.
- **Not covered:** a harness's sandbox refusing to run is a different check, and an adapter file's stale trust text is corrected in the adapter, not here.

## Watching

Dispatch returns once it has seen what became of the start (step 6 of [what it does](#what-it-does)). `started` means the agent worked at that moment. A box that comes later, such as a usage limit, is not seen by this check. Watch with `herdr agent wait <agent>` with no `--until`, and confirm by reading the done line at the end of the report. An agent nobody is watching reads `done` when its turn ends, not `idle`, so `--until idle` can wait forever; the default (idle, done or blocked) cannot. An agent that shows `idle` has not necessarily finished.

## When the navigator runs the work

The cases the `navigator` skill points to.

Log every result with `--name <agent>`, the agent name `dispatch` printed for that call: a second call of a role on one ticket signs with the same name as the first, and [the log refuses](#which-call-a-result-closes) a line that could be either's. A headless run has no agent name, so leave the flag out.

### Starting a helmsman

Copy `docs/agents/roles/briefs/wave-helmsman.md` (in the kit's own source, `kit/templates/wave-brief.md`) to `<git common dir>/briefs/wave-<id>-helmsman.md`, or, where your harness refuses that folder, to `docs/plans/<feature>/wave-<id>-helmsman.md` in the plan's folder (leave it uncommitted), and fill it in. A wave has no single ticket, so the brief stands in for it. `<id>` is letters and digits; it keeps two waves apart.

```bash
node <root>/scripts/dispatch.mjs helmsman <brief> --brief <brief> --name <id> --caller navigator
```

If no helmsman row can start, tell the captain. Run the tickets yourself, one at a time, only on their yes.

Then start the wait and end your turn. Log its done line, and relieve it when it asks, by [the command in handoffs.md](handoffs.md#replacing-a-full-helmsman), with `<brief>` as the ticket.

### No done line

Read the pane, then:

- **It shows a prompt:** tell the captain before anything else.
- **It is working:** wait again.
- **It is idle:** its turn may not have begun, so read it once more. Still idle, prompt it once for its done line.
- **The agent is gone:** log `NEEDS <role> <name>: pane lost` as its result, which closes the call. Start the role again with the same `--cwd` and no `--worktree`; it finds the work left in that folder.
- **A helmsman is gone:** tell the captain. Check each of its tickets (branch, call log, open panes) before anything new starts, and leave its crew running.

### A refused build start

**The refusal prints another command.** The harness builds only in a fresh clone. Run the printed command. When its done line is logged, bring the branch here and give it a folder. `<NN>` is the ticket's number:

```bash
node <root>/scripts/fetch-back.mjs <clone> <ticket> clone 1
git worktree add <folder> <NN>-clone-1
```

Go on from the review with that folder and that branch. For a fix round, commit the dated line in the clone, not in `<folder>`: commits on both sides stop the pull. After the fix, and before the next review, run `git -C <folder> pull --ff-only <clone> <branch in the clone>`. A review that is refused prints its own command; fill in its blanks.

**It says `--worktree` requires a local pane.** The builder's row is on another machine. Follow [Build on another machine](#build-on-another-machine). Wait, read and prompt there with `herdr --machine <label> agent ...`.

## Relaying the last line

Beside each pane start, `dispatch` starts a small detached relay (`scripts/relay-result.mjs`) when `HERDR_PANE_ID` is set: the caller's pane is the pane `dispatch` ran in. The relay waits through Herdr (no timer) for the callee to settle, reads the callee's pane, and if the last signed line is `DONE <role> <name>: ...` or `NEEDS <role> <name>: ...`, delivers it once to the caller, marked `[relay from <agent>] ` (see typing into the caller, below). Pane text decorates a signed line (indent, a bullet, a trailing clock) and hard-wraps long ones; the relay strips the decoration, joins the wrapped rows, and ignores echoed prompts and placeholders. The relay's files are per call, named `<agent>.<call id>` in `<git dir>/relays/`. A line already relayed is remembered in `<agent>.<call id>.last`, so within one call only a new, different line sends again, and a new call under the same agent name (an attempt started again) relays its line even when it reads the same as the last one.

**Whose line it is.** `dispatch` gives the relay the role and name it started (`--role`, `--name`). The last line signed with both is the callee's own and goes first, even when another signed line, such as a test's output, sits below it. A line signed by another role or name is relayed only when the pane holds no own line that is still to be sent, and it is marked: `[relay from <agent>] (signed by another name, check the pane) DONE ...`. It is never dropped, because a misspelled signature would then leave the caller waiting. Read the pane before you act on a marked line.

**When the relay stops.** `dispatch` also gives it the call's id and the [call log](#the-call-log) (`--call`, `--log`). When the relay stops and the log holds a result for that call, it says nothing. When the call is still open, it tells the caller once, `[relay from <agent>] the relay has stopped watching: ` and the reason:

- the agent is gone: Herdr answered that the agent or its pane is not found;
- it reached its limit, the four-hour ceiling;
- Herdr did not answer 10 times in a row;
- it could not read Herdr's answer;
- the caller's own pane is gone.

This is not a signed line, so it wakes no session. The callee may still be working: look at its pane, then log a result or start the call again.

Only a "not found" answer counts as gone. Any other failed call, such as a dropped link to another machine, is tried again after 30 seconds, up to 10 tries in a row. That pause is the only one in the relay. After a failed wait it reads the callee's state afresh, so a line signed while the link was down still arrives.

The parser reads plain pane text. It takes the last signed line a person would read: a prompt echo never counts, including an indented continuation that itself looks signed; a signed line inside a fence or a rendered code block never counts, including a block whose header row comes after the content; a wrap after a hyphen joins with no extra space; a fold-marker row stops a wrap. A short or narrow read whose reply marker has scrolled out still yields the real signed line. Reply bullets other than the filled one, and a real line ending in an ellipsis, still count. When the read also carries escape sequences, those sequences may demote a signed line the text rules already suspect sits in a rendered block: a non-bullet line after a blank whose colour differs from a neighbour. Bold or other emphasis alone does not demote. Escape sequences never pick or promote a line. If demotion would hide every remaining signed line, the last line the text rules accept is returned. The relay itself still reads plain pane text, with no `--format ansi`. Known limits: on a plain read, a signed line that sits last inside a rendered block whose fences were stripped can still be picked; the same layout with escape sequences present returns the earlier real line. A short read can fold the reply behind a fold-marker row, so the last signed line on the live pane may be absent from the plain text; the parser returns the last signed line that read still shows, or null when the folded read shows none. A leftover signed line on a blocked pane is not a new line; the blocked-callee rule below decides whether to send it.

When the callee is `blocked`, the relay first sends a new signed line if the pane shows one that was not already relayed, then arms one wait with a timeout of 20 minutes. A signed line left over from an earlier turn is not sent again. If the callee is still `blocked` when that wait times out, the relay sends one line that is not a signed line, `[relay from <agent>] blocked for 20 minutes`, once per blocked spell. If the callee leaves `blocked` before the limit, it sends nothing more for that spell. The 20-minute limit is a constant a run can set shorter. A wait that times out because the four-hour ceiling is reached does not send the blocked line.

For a remote start the relay gets `--machine <label>` and prefixes its wait, get and read calls with it; the line it types into the caller goes to this machine. It never logs a result, closes a pane or answers. The caller still runs `--log-result` and decides. With `HERDR_PANE_ID` unset, `dispatch` prints one line saying no relay runs and starts as before. Headless calls and `--dry-run` start no relay. The caller must be a pane Herdr detects as an agent; any other caller gets the notification and pending file below.

**Who is typed into.** The relay gets the caller's name and depth from `dispatch` (`--caller-name`, `--depth`). A call the captain's own session started (caller `captain`, depth 0, the default in an unmarked shell) is recorded, never typed: the relay raises the notification and appends the line to `<git dir>/relays/<agent>.<call id>.pending`, and it writes the caller's pane id to `<git dir>/relays/<agent>.<call id>.caller`. It does not run `herdr agent prompt` and does not read the caller's input box, so a person's half-typed message is never touched. A line of a call the caller already logged is still dropped once the callee is gone. A crew caller (depth 1 or more, a helmsman for one) keeps the typed relay below: for a crew caller the relayed line is the message it acts on.

**Typing into the caller.** For a crew caller, the caller's pane is often the pane a person types into, so the relay types its line only when the caller's input box is empty. It looks up the caller's agent kind (`herdr agent get`) and the adapter that declares that kind in its `inputBox` field (see the [adapter contract](adapter-contract.md#visibility-fields)), then reads the bottom rows of the caller's screen once. If a dialog is open below the input box, it types nothing, even when the input line above the dialog is empty, and leaves the line as below. If the input box is empty, it makes the check below, reads the screen a second time, and types the line with `herdr agent prompt` only if the box is still empty and no dialog has opened. If not, it shows one Herdr notification saying a relay is waiting, and waits inside Herdr (`herdr pane wait-output --source visible`, over the rows from the box row down) until the box row reads anything but the draft, with no timer in the kit. Herdr's wait polls on its own side. It matches plain text, so it wakes when a draft is sent, edited or cleared, even when the harness then draws a dim suggestion in the empty box. Each wake reads the box again: empty, the line is typed; still busy with a new draft, the relay waits on that one. A wake the read shows unchanged is not waited on again, so the relay never spins: the line is left as below.

Just before typing, the relay checks the call log again. When the call has a result there, a signed line or a blocked line is dropped only if the callee is gone. While the callee is alive the line is delivered: a pane kept open with `--keep-pane` works on after its first result is logged, and the line may come from a fix round. A signed line whose pane went away while its call is still open is delivered. A signed line already in the sidecar is not typed either. A line Herdr could not type is left as below.

**Checking that it arrived.** The relay has Herdr wait until the caller is seen working (`--wait --until working --until blocked`). The line is left as below, and never typed again, when Herdr answers `agent_prompt_stalled` (no work seen within 5 seconds), when any other error comes back, when the caller is seen `blocked` instead, or when the answer does not say `working` (an empty one, for example). The line may have arrived all the same, so the caller can find it twice: once typed, once pending. A caller that is already working counts as reached at once, so there the check proves nothing. The callee may finish another turn during this wait, so the relay then reads the callee's state and pane again before it waits for new work.

A caller with no `inputBox` for its harness, or one Herdr does not see as an agent, is never typed into. The relay shows a Herdr notification titled `relay from <agent>` with the marked line as its body, and appends the line to `<git dir>/relays/<agent>.<call id>.pending` for the caller to read. The same happens when the box stays busy until the four-hour ceiling, when a wake shows the box unchanged, or when the caller's pane goes away while the relay waits. The same check comes before any delivery, typed or left: a line of a logged call whose callee is gone is dropped, with no notification and no pending line. At the ceiling the last line is typed only if the box is empty at that moment.

Known limits: a few milliseconds pass between the confirming read and the typing, and a keystroke in that window lands before the relayed line. A dialog is known by what it draws below the input line: a second horizontal rule, a menu pointer on an indented row, or a row naming the keys that answer it (`esc to cancel`). One that draws none of these is not seen, and a footer that draws one keeps the relay from typing. A box left holding a draft delays the relay until the draft is sent or cleared, or until the ceiling. A relay that reaches a caller who already read the line through its own watcher, but has not logged it yet, still arrives, marked as a relay.

## Waiting for a relayed line

A captain's agent whose adapter declares no [`wake`](adapter-contract.md#waking-an-idle-session) runs `node scripts/await-relay.mjs` as a background task after each start it makes (the kit's `scripts` folder, as installed). It blocks, with no timer, on a watch of `<git dir>/relays/` and one of the file `<git dir>/relays/bell` until a pending line exists for the open captain calls started from its own pane (`HERDR_PANE_ID`, so two captain sessions on one repo do not take each other's lines), prints the line on stdout, marks it consumed and exits 0. Of the calls that share an agent name only the latest counts: an earlier call's line that was not printed stays in its own file and is not printed for the new call. A relay started before the files were per call writes `<agent>.pending`: when the latest call has no `.caller` or `.pending` file of its own, that file is read instead if it was last written after the call started, and lines already marked consumed are not printed again. A line already pending when it starts is printed at once. A second run prints only a newer line. The relay adds one byte to `bell` after each pending line, and `await-relay` creates the file when it is missing: macOS can deliver a folder's events late or never, and the watch on the file does not rely on them. A `bell` deleted or replaced during a wait is made again if missing and watched afresh. A relay started before `bell` existed does not write it, and a `bell` that cannot be written or watched is skipped: the pending line is still saved, printed and, for a harness with `wake`, queued, and a wait has only the folder watch. With `HERDR_PANE_ID` unset it prints one line to stderr and exits 1. A harness that can wake its agent when a background task finishes wakes it with the line; run `await-relay` again after each line while the callee is still working. A harness that cannot wake on a background task reads `<agent>.<call id>.pending` itself, or watches the callee, as before.

**A harness with `wake`.** When the captain's session runs a harness whose adapter declares `wake`, the relay also queues a fixed notice to that session, which starts its next turn: the agent does not run `await-relay` in the background. The notice names the callee and its `<agent>.<call id>.pending` file, never the callee's words, and has the agent report every `DONE` or `NEEDS` line in it that it has not yet told the user, oldest first. The `blocked` line is recorded and announced, and wakes nobody. A relay that dies just after queueing can queue the same line again after a restart: a repeat is accepted so that no result is lost. A `--caller navigator --depth 0` call from such a session is handled the same way and never typed. The pending line and the notification are kept, because a queued message can wait: after a person interrupts the session, it is held until they type, so no wake is promised then. A notice that arrives while a question to the user is open does not answer it. If queueing fails, a second notification says the session could not be woken.

## The pane cap

A ticket holds at most `MAX_PANES` (8) open panes, one number set beside `MAX_DEPTH` in `dispatch-core.mjs`. It is a safety net, not a layout rule: the [size floor](#one-tab-per-ticket) keeps each pane usable, but it does not limit what a runaway dispatch loop spends, and a ticket with eight open panes is a loop, not a plan. An open pane is an open call in the [call log](#the-call-log): a start line with no result line for its id. The cap counts every open call on the ticket whatever its caller or callee, and it counts only that ticket: panes on a different ticket never count against it.

The ninth call on one ticket is refused before any Herdr command runs. The message names the cap, names each pane holder (the callee, the caller and the pane), and says the next step: wait for one pane to return its done line, then log its result with `--log-result` to free a slot. Logging a result closes that call and [closes its pane](#closing-the-pane), and the next dispatch on the ticket then starts. The `--log-result` lookup needs `--caller <holder>` when the pane's caller is not the captain, the same way the start line was recorded. The cap applies to `dispatch` calls only; subagent calls inside a harness are covered by the role cards and recorded by the caller's own log lines. The refusal is logged as a `refused:` line and `--dry-run` writes nothing, refused or not.

## The call log

Dispatch refreshes the crew snapshot after each call log entry, including a refusal, a failed start or a close with `--log-result`. Dispatch and `crew-status` also refresh it after writing a claim. These writes use the files on disk and saved observations for the same started calls. They run no Herdr commands. The snapshot keeps just the latest refusal in `latestRefusal`, outside the lanes and crew count.

For a local `--clone`, dispatch gives the pane the launching checkout in `NAKAMA_LAUNCHER_ROOT`. Before refreshing that checkout, `crew-status` checks the clone marker, the dispatch record and the open call. If the snapshot cannot be written, for example when the sandbox allows only the claim folder, the command warns on stderr and keeps its original exit status. The saved claim is available on the next authorized rebuild. Run `node scripts/crew-board.mjs` in the launching checkout to rebuild with fresh Herdr evidence.

Dispatch records calls in `<git dir>/calls.jsonl`, a JSON-lines file in the git directory beside the saved briefs. Worktrees share it and git never sees it, so `git status` stays clean after a call. A `--dry-run` writes nothing, and [some refusals](#refusals-that-write-no-line) write no line.

Each line is one JSON object:

| field | meaning |
| --- | --- |
| `id` | the call's id; a result line reuses the start line's `id` |
| `time` | when the line was written (ISO) |
| `caller` | who dispatched, `captain` by default |
| `callee` | the role called |
| `ticket` | the ticket's path from the repo root (`docs/plans/<feature>/issues/NN-<slug>.md`), so two plans with the same ticket number are told apart. A call whose ticket has no file is logged as typed, and older lines hold the number as typed |
| `depth` | the caller's depth, 0 by default |
| `turns` | the turn slice, or `null` when none was given |
| `result` | `null` while the call is open, `refused: <why>` or `failed: <why>`, or the done line |
| `name` | the pane name; every call line dispatch writes carries it |
| `pane`, `agent` | optional: the Herdr pane id and the agent name a pane start recorded, so `--log-result` knows which pane to close. A result line copies them. Headless, refused and older lines have neither |
| `model`, `provider` | optional: the staffing row a started pane runs on (a result line copies them), or what `--log-result --model` was given. Older lines have neither |
| `effort` | optional: the effort the start line asked for, the tool set's own included. Left out when the line sets none, so the harness's default held. A result line copies it |
| `harness`, `rung` | optional: the harness and rung of the staffing row a pane start or headless run used. A result line copies them. The row's subscription or account name never goes in the log |
| `tokens`, `costUsd`, `quotaPct` | on a result line `--log-result` closes: a number from the adapter's `usage` command, or `null` ([see cost](#cost)). Older lines have none |
| `machine` | optional: where a pane start runs, the saved Herdr label (from `--machine` or the machine overlay) or `local` for this machine, so do not save a machine as `local`. A result line copies it. Headless, refused and older lines may have none |
| `branch` | optional: the branch the call works on. For a pane or headless run in a linked worktree it is the branch checked out there, or the new one from `--worktree`; for a review with `--clone`, the branch under review. A main checkout, a detached HEAD, a fresh build clone, a refused call, a call that failed before its open line and older lines have none. A result line copies it. A build with no branch counts for every branch of its ticket |
| `cwd` | optional: the folder a pane start ran in. `--relieve` defaults to that folder only on the same machine |
| `row` | optional: the number of the staffing row a pane start used. `--relieve` takes that row again if it still has the same model and harness |
| `relieves` | optional: on the open line of a successor started with `--relieve`, the `id` of the call it takes over from |
| `work` | optional: on that same line, where the successor's brief is, on the machine it runs on |
| `signed` | optional: on a line with `result` still `null`, the handover line a relief read in the old helmsman's pane, written before it closes that pane |
| `given` | optional: the time a relief gave its successor the wave. A successor without it, and without its go file, never had the wave |
| `offered` | optional: the time a relief could not make the go file and printed the command that does |
| `host` | optional: a label for the machine the call started on, never the real hostname (see [the host label](#the-host-label)) |
| `started` | optional: the time the pane really launched, on a line for the same `id` with `result` still `null` |

If Herdr returns `pane_send_failed` because the new shell is still in canonical mode, it has typed nothing. Dispatch waits 250 ms and retries the same `pane run` up to ten times in the same pane. Other errors fail immediately. If the last attempt fails, dispatch reports Herdr's message.

A call dispatch starts writes one open line (`result: null`) before it launches anything: the pane exists and is named in the line, but the start command has not run. An open call means someone is assigned. Once the Herdr run step (`herdr pane run`) succeeds, dispatch writes the `started` mark: a line with the same `id`, `result` still `null` and a `started` time. If Herdr reports the agent name as taken, dispatch appends the accepted name on another line with the same `id`, pane and launch time. The board, relay and `--log-result` use the latest agent name for that call and pane. The pane cap and the name count each count the call once. An open line with no `started` line behind it reads "assigned, never launched". A start that fails after its open line (the pane rename, the run step, or setting the agent name) closes that same call with a `failed:` line on the same `id`; when it fails before the run step there is no `started` line. A local start whose agent Herdr has not seen in time, in a pane that is still there, has not failed: its call stays open, counts toward the pane cap, and its result closes it like any other. Its lines hold the agent name dispatch meant to give; until the agent has that name, `--log-result` keeps the pane and says so. A call refused by the [call table, depth cap or slice floor](#who-may-call-whom), the [pane cap](#the-pane-cap) or a machine's [capacity](#remote-start) writes one line saying it was refused and why (`refused: <caller> may not call <callee>…`). A call that fails to start after those checks, for example on a bad workspace, a missing brief or a Herdr error, writes one line saying it failed and why.

#### Refusals that write no line

These refusals of a start print the reason and exit non-zero, but leave nothing in the log, so a missing line does not mean nobody tried:

- a command line the argument check rejects, which prints the usage text: an unknown role or flag, a missing ticket, a malformed value such as `--row 0`, or `--row` together with `--model` or `--harness`;
- a run outside a git repository, or a root or Herdr override that is not honoured there;
- a missing or invalid staffing file, or a bad machine overlay;
- a `--machine` that is not a saved, enabled machine with a plain label, or that is given for a headless row;
- a review with `--clone` whose build branch is not known or does not exist in this repo;
- a missing clone: a build without `--clone` on an adapter that requires a fresh clone, or a review without it there in a folder not shown to have no remote;
- a shared checkout that dispatch cannot write to;
- [user rules](#codex-user-rules) on the pane machine that the row would lose without accepting it, or that cannot be checked there (a refusal after creating the checkout or a row mapped to an unsaved or disabled machine does write a `failed:` line);
- a call log that cannot be written. If the write fails after the pane is made, the call's open line may already be there.

A command line can pass the argument check and still be wrong. A `--row` that is out of range, a `--model` or `--harness` that does not pick one row, and a `--worktree` without `--cwd` or together with `--clone` each write a `failed:` line.

`--check`, `--trust-machines` and a refused `--log-result` write no line either.

#### Logging the result

The caller records the result later with:

```bash
node scripts/dispatch.mjs --log-result <ticket> <callee> "<done line>" [--name NAME] [--model M] [--caller ROLE] [--depth N] [--turns N] [--keep-pane] [--dry-run]
```

This appends a result line for the same call — same `id`, new `time`, `result` set to the done line — closing [the call it names](#which-call-a-result-closes). The call is found by the ticket's path: pass the path, or a number that names one ticket file, which dispatch turns into that path. A number that several plans share closes a call only when the log holds one of those plans; otherwise the command exits non-zero, writes nothing and asks for the ticket file path. A ticket with no file is looked up and logged as typed. A start line with no result line reads as an open call. With no open call for the ticket and callee under any caller, it records one closed line instead: a subagent call the caller made itself inside its own harness, which dispatch never started. An empty done line is refused, and so is one that starts `headless:`, `refused:` or `failed:`, for any callee: only `dispatch` writes those. `--dry-run` prints what it would log and writes nothing.

#### Which call a result closes

`--log-result` closes the open call of the crew member that signed the done line, `DONE <role> <name>: ...` or `NEEDS <role> <name>: ...`, whichever call is newer. `<name>` may be the call's `name` or its `agent`. When it cannot tell which call is meant, it exits non-zero, writes nothing, closes no pane and lists the open calls with agent, pane, name and caller.

- **Two calls share a name,** both open or one already ended (its pane may be kept and sign again): add `--name <agent name>`. The flag decides over the signature, except that a line signed by a different open call is refused.
- **No name in the line** (free text, a bare `PASS <sha>`), or a name the log does not know (for any callee but the swordsman, see the next point): the only open call closes; with two or more it is refused. It is also refused when the signer's own call has already ended.
- **A swordsman line signed with a name the log does not know,** while a review is open or a headless one has no result yet: refused, because that line decides a landing and may be a subagent's. If it is the reviewer's own line, run the command the refusal prints: it adds `--name` with the call's agent name (the call's `name` for a headless run). A swordsman line with no name still closes the only open call.
- **The role in the line is not the callee given:** refused.
- **`--caller`** follows the pane mark and defaults to captain in an unmarked shell, so one caller's result never closes another caller's call. When the open call is under another caller, or could be, it is refused and the message names the `--caller` to pass.

**Who counts as the builder.** Pairing advice uses the call log. For this purpose, a shipwright line counts only when it is closed with a `DONE` line and records a model. A call closed `NEEDS`, `refused:`, `failed:` or `headless:`, and a start still open, is not a builder, so an unfinished build does not affect pairing advice.

**A build the navigator committed after a `NEEDS`.** The callee's `NEEDS` stays in the log as the callee wrote it. The model that committed is recorded by a second, hand-made line, in this order:

```bash
node scripts/dispatch.mjs --log-result <ticket> shipwright "NEEDS shipwright <name>: <the callee's question>" [--caller ROLE]
node scripts/dispatch.mjs --log-result <ticket> shipwright "DONE shipwright <committer>: committed the callee's work, <sha>" --model <the committing model> [--caller ROLE]
```

`--caller` on both lines must be the caller that started the shipwright (the lookup defaults to captain in an unmarked shell): with the wrong caller the line is refused and nothing is written. Write the first line before the second: while the callee's start is the only open call, the second line would close it with the callee's model, since a start keeps the model it recorded. The first line closes the callee's open start, so it keeps the callee's model and does not count. The second finds no open call, so it records one closed line (see above) that carries `--model`; that line counts, and the callee's model does not. Pairing advice then compares the reviewer with the model that committed the work. The hand-made line has no start behind it and no branch, so it counts for every branch of the ticket, and a swordsman line made this way is still not a review. Do not close the callee's start with a `DONE` line: it would record the callee's model as the builder.

#### Cost

When `--log-result` closes a call it runs the call's adapter `usage` command (see the adapter contract's [visibility fields](adapter-contract.md#visibility-fields)) and fills `tokens`, `costUsd` and `quotaPct` on the result line from the JSON it prints, by the adapter's `shape`. A field is `null` when the adapter has no `usage`, the shape does not name it, the command fails or times out, or the output is not a number there. A failed read never fails the result, and a number is never guessed or priced by the kit. `crew-board --cost` shows the three fields on each row (`unknown` for a null); the default view shows none.

#### Closing the pane

After the result line is written, `--log-result` closes the pane of the call it closed, so finished crew do not pile up in tabs and keep their agent names taken. It closes the pane only when all of these hold:

- the call's start line records a `pane` and an `agent` (older lines, headless runs and subagent lines have none: nothing happens, silently);
- `herdr agent list` still shows that pane holding that agent name (a reused or renamed pane is kept, with one line saying why);
- the pane is not the one running this command (`HERDR_PANE_ID`; a pane on another machine can have the same id and is not kept for it), so a callee that logs its own result is never closed mid-command;
- `--keep-pane` was not given.

The pane is closed with `herdr pane close <pane>`. Dispatch never closes a tab: Herdr closes a tab when its last pane goes. The result line is written first, and a Herdr refusal to list, read or close prints one line and leaves the exit code 0. `--dry-run` makes no Herdr call and prints which pane it would close. For a remote call every one of these steps carries the call's `--machine` prefix (see [remote start](#remote-start)).

**The save switch.** If the git common directory (beside `calls.jsonl`, shared by every worktree) has a `transcripts/` folder, the pane's text is saved before the close: `herdr pane read --source recent-unwrapped` for a fixed number of lines, written to `transcripts/<what>/<agent>.txt`, where `<what>` is the first word of the agent name. No folder, no save. If the read fails or is empty, the pane changes hands meanwhile, or the write fails, the pane stays open, an earlier transcript stays as it was, and one line says so. No save replaces a transcript: when the name is taken, the text goes to `<agent>.2.txt`, then `.3` and so on, with the permissions of `<agent>.txt`. When that file is read-only, the pane stays open. `--keep-pane` saves nothing. Make the folder (`mkdir <git dir>/transcripts`) while the personas are being debugged, and remove it when the transcripts are no longer wanted.

#### The host label

`host` says which machine a call started on, so snapshots from several machines can be merged later. It is a label, never the real hostname:

- Set `host=<label>` in `.nakama.conf` (letters, digits, dot, underscore and hyphen, 32 characters at most). `scripts/host-label.mjs` reads the line.
- With no `host=` line, or one that is not a plain label, the label is a masked fallback: `host-` and eight hex digits of a hash of the hostname. One machine always gets the same fallback.
- A `host=` line that names the machine's real hostname (whole, or its first part) is not used; the masked fallback is logged instead.

### Logging a review result

`land` reads a review from the call log, and only from there. A review counts only when its result line closes a swordsman start line that `dispatch` wrote for the ticket: the result carries the same `id` as the start. A closed swordsman line with no start behind it (a hand-made line, made by `--log-result` when no call was open) is not a review and does not count; `land` refuses it as no recorded review. The reviewer closes its own call with a done line that starts with the verdict and the reviewed head:

```bash
node scripts/dispatch.mjs --log-result <ticket> swordsman "DONE swordsman <name>: PASS <sha>" [--caller ROLE]
node scripts/dispatch.mjs --log-result <ticket> swordsman "DONE swordsman <name>: FAIL <sha>: <finding count>"
```

This is the line the swordsman card and the start prompt tell the reviewer to write; a bare `PASS <sha>` also reads. The model and provider come from the start line (or the headless run line); `--model` stays for results of started calls whose line records no model, and it never turns a hand-made line into a review.

- **Fix-round re-review:** run a second `dispatch swordsman <ticket>`. It is a new start with its own agent name, and its result closes it. When both reviews ran under the same `name` (`ticket-<NN>` by default), log the second with `--name <agent name>`. Close the first review's call before the second starts, so both do not count toward the pane cap. A prompt sent into a live reviewer pane writes no start, so its verdict does not gate `land`.
- **Headless reviewer:** a headless run opens no pane and writes one closed `headless: <path>` line. `--log-result` closes the headless line the done line names, or else, for a line with no name and with no call open, the newest one no result has claimed yet for the same caller, callee and ticket, on that line's `id`, so the result reads as a review. A hand-made line beside a headless run (another id) does not.

A swordsman result is an exact verdict or a one-line `NEEDS`, and `--log-result` refuses anything else: it writes nothing, closes no pane and shows the shapes to use, so log the done line alone. The exact shapes are the whole text, one line of printable characters (no carriage return, tab or other control character, in the name either), with single spaces: `PASS <sha>`, `PASS <sha> since <earlier sha>`, `FAIL <sha>: <n>` and `FAIL <sha> since <earlier sha>: <n>` (`: <n>` may be left out, or say `<n> findings`), each bare or after `DONE swordsman <name>: `; or `NEEDS swordsman <name>: <question>`. One exception, so that a FAIL is never lost: a text that starts as a FAIL (`FAIL <sha>`, after `DONE swordsman <name>:` or bare) is logged and counts whatever follows, but only an exact FAIL can be the review a later `since` review rests on.

A swordsman line with no readable verdict, head, start or model counts as no review. The builder's model is read from every closed `DONE` shipwright line on the ticket that carries one (fix rounds included); the sniper tests and does not build, so its lines never count. See [the review rule `land` applies](#the-land-review-rule).

### The land review rule


`land` refuses unless the call log (`calls.jsonl` in the git directory, see [dispatch](dispatch.md#the-call-log)) holds a recorded review of the branch's current head that passed. The ticket is the last number in the branch name (`v1-33` is ticket 33).

- A PASS of the current head lands unless a FAIL still applies. A FAIL stays when the failed commit and the head have the same files apart from ordinary plan files (below), even after a reword or squash. No PASS overrides it. Rebasing onto a moved main clears the FAIL if main changes files outside that exception, even when the rejected edit survives. The rebased head needs its own PASS.

  `land` ignores Git replace refs throughout, including in Git commands that inherit the check command’s environment. Commit the fix, then get a review of the new head.
- One fresh PASS counts even when the reviewer uses the builder's model. A separate swordsman still reviews the work.
- A `trial` or `supervised` PASS counts on its own. `land` recommends a second review only when no fresh PASS at `standard` or higher covers the code. A missing rung defaults to `standard`. A FAIL blocks landing on every rung and model.
- A commit after the PASS needs a new review, unless it changes only plan files: tickets and `spec.md` files under `docs/plans/` (or the folder that `plans_dir` names in `.nakama.conf` on origin's main branch). Each commit is read on its own, so a change that a later commit takes back needs one too. So does a late fix to a README, a role card or an ADR, a change to an `AGENTS.md` or `CLAUDE.md` in the plans folder, and a submodule bump. A merge is read against each parent, so it needs one too, unless it differs from every parent only in plan files. A delta review is enough.
- A FAIL of an earlier commit of the branch refuses too when it is recorded after the PASS. So does a FAIL of a commit this repo does not have, because `land` cannot place it.
- When the landing brings a commit on which another ticket has a FAIL, and no later PASS of that ticket is on a commit it brings, `land` warns and names that ticket. When two tickets share the number, only a PASS logged under the FAIL's own ticket path counts. It never refuses, because the branch may be the repair. When git or the plan files cannot be read for this, `land` warns that it could not check.
- A swordsman line that is neither an exact verdict nor a one-line `NEEDS` refuses when it is newer than the PASS (an older log may hold one, free text included). `land` prints the line. A newer PASS of the head clears such a line.
- Only a recorded result counts: a done line shaped `PASS <sha>` or `FAIL <sha>` whose id closes a swordsman start or headless line `dispatch` wrote. A hand-made line is no review, whatever model it names. A claim in a brief, a handoff, a pane or a commit message is never a verdict, and a result that cannot be read as verdict, head and model counts as no review.
- A builder with no recorded model cannot be compared, so the review is refused until the build is logged with its model.
- **A delta review.** A done line `PASS <sha> since <earlier sha>` (or `FAIL <sha> since <earlier sha>: <n>`) says the reviewer read only `<earlier sha>..<sha>`. `land` accepts such a PASS only when, from the call log and git: the `since` sha is the head of an earlier readable review of the ticket (earlier in the log, not by clock); that review is a full review or a delta that passes this same check, so a chain ends at a full review; and the `since` sha is a proper ancestor of `<sha>`. The current-head and plan-files rules above still apply to `<sha>`. Otherwise it refuses, naming the range ("covers only `<since>..<sha>`; there is no recorded review of `<since>`") or the rebase ("`<since>` is not in the history of `<sha>` (the branch was rebased)"), and the fix is a full `dispatch swordsman <ticket>`. A PASS with `since` in any other shape (`PASS <sha>, since <earlier sha>`, a doubled space or a tab around `since`, or a `since` that is not a whole hex sha, such as `<earlier sha>~1`) is not a verdict: `--log-result` refuses it, and in an older log it is never a full review. A FAIL always counts, whatever its `since` names; one that is not in the exact shape counts as a FAIL and no delta review can rest on it. No flag skips this. A rebased branch gets a full review. **What the check cannot prove:** that the reviewer really read the range. It proves the range is the whole gap between a recorded review and the head, so no commit is outside every review.

**The same check at start.** `dispatch swordsman <ticket>` runs the same comparison (one function, `checkReviewer` in `land-decision.mjs`) on the picked row, against the closed `DONE` shipwright lines already in the call log, before any pane opens:

- Your chosen reviewer starts. If it shares a model or provider with a builder, `dispatch` and `land` warn only when a better swordsman row covers the build, including fix rounds. They name the model and its `--row` number. They prefer a different provider, then a different model if the chosen model built the work.
- Headless starts and `--dry-run` use the same check. A dry run opens no pane.
- With no recorded builder, the call starts and prints one line saying the review cannot be checked against a builder yet (the build may be hand-made or unfinished). An unreadable log counts as no builder.
- Only the swordsman role is checked, and `dispatch --check` stays blind to who built a ticket.

The refusal names the ticket, what was found (no review, review of an older head, FAIL, missing builder model, unreadable result) and the next step, for example `dispatch swordsman 33` to review the head `<sha>`. There is no flag that skips the rule, and `--force` is refused as before. To land without a review, merge by hand with git.
- The call log is trusted. Anyone who can append to it can forge a review; the guard stops verdicts that are not in the log, not a forged line.
