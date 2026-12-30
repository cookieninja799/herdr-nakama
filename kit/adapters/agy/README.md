# Antigravity (`agy`) adapter

Fills the [adapter contract](../../adapter-contract.md) for Antigravity CLI (`agy`). Facts checked 2026-12-15 against `agy` 1.5.31 and the official docs (`https://antigravity.google/docs/`). Anything not confirmed from a primary source is marked unsupported.

The helmsman follows the written handover rule only. This adapter provides no context-size warning.

## Fields and sources

| Field | Value | Source |
| --- | --- | --- |
| `start.command`, `start.args` | `agy --model {model} {toolset} --prompt-interactive {prompt}`. `--model` takes the model slug (effort comes from the slug suffix; `--effort` is never passed because it conflicts with the slug suffix and prints a warning); `{toolset}` passes the role's tool set; `--prompt-interactive` runs the initial prompt interactively and continues the session. | `agy --help` (1.5.31) and https://antigravity.google/docs/cli/reference.md |
| `instructions.file` | `AGENTS.md`, read directly. Antigravity walks up from the working directory to the repository root reading `AGENTS.md` and `GEMINI.md`. No pointer file is needed, so `instructions.pointsTo` is left out. | https://antigravity.google/docs/rules.md and bundled `agy-customizations` guide |
| `skillsDir` | `.agents/skills`. Antigravity discovers workspace skills under `.agents/skills/*/SKILL.md` (and user-level `~/.agents/skills/`). | https://antigravity.google/docs/skills.md and bundled `agy-customizations` guide |
| `subagents` | `true`. Antigravity supports child subagents via `invoke_subagent` and `/agents`. | https://antigravity.google/docs/features.md |
| `guard` | `settings`. Per-session permissions and execution mode are passed on the start line with `--settings` (either a shipped settings file or inline JSON). | `agy --help` (1.5.31) and https://antigravity.google/docs/permissions.md |
| `toolSets` | `review`: `["--mode", "plan", "--settings", "{adapterDir}/agy/reviewer-settings.json"]`, pane-capable default review set using `plan` mode, `write_file(*)` denied, which also refuses an edit (seen on agy 1.6.3), and a short read-only shell allow list with no home-folder path rules (`dispatch` reads the `{adapterDir}` template from the active layout on the dispatching machine, including for mapped panes; `start.args` already carries `--prompt-interactive`). `review-headless`: opt-in headless start shape (`--model {model} --settings {adapterDir}/agy/reviewer-settings.json --output-format json -p {prompt}`, selected when a staffing row sets `"headless": true`), carrying a required `reason` and the same `reviewer-settings.json`. `build`: `["--mode", "accept-edits", "--sandbox", "--settings", "<inline JSON>"]` with accept-edits mode, `"toolPermission":"proceed-in-sandbox"` (in the pane run, a script that asked to leave the sandbox waited for a person, and the allowed git commands did not: [Leaving the sandbox](#leaving-the-sandbox)), terminal sandbox enabled, and git allow rules a linked worktree needs (`git status`, `git diff`, `git log`, `git show`, `git add`, `git commit`, `git rev-parse`, `git branch`, `git merge-base`). `coordinate` uses plan mode and inline permissions (below). | `agy --help` (1.5.31), https://antigravity.google/docs/cli/headless.md, https://antigravity.google/docs/permissions.md and https://antigravity.google/docs/sandbox.md |
| `trust` | `{ "kind": "prompt", "text": "Do you trust the contents of this project?", "keys": "Enter", "checkedVersion": "1.6.1" }`. Interactive starts in a new folder show the workspace trust dialog once with "Yes, I trust this folder" pre-selected and the navigation footer visible (agy 1.6.1 worktree capture). The optional status line starts with the mode: `accept-edits ·` under the `build` dialog (agy 1.6.4, macOS, 2026-12-25), `plan ·` under a plan-mode one, and `auto ·` with no mode set. Headless `-p` skips the trust dialog. | `agy` 1.5.31 interactive startup and https://antigravity.google/docs/cli/reference.md |
| `providers` | `["google", "anthropic", "openai"]`. `agy models` lists Gemini and Claude models and no GPT model (1.6.2 and 1.6.3). `openai` stays on the staffing allowlist: the kit refuses a staffing row whose provider is not listed here. Only the Google pool has a quota read here. | `agy models` (1.6.3, 2026-12-23) and https://antigravity.google/docs/models.md |
| `usage` | `agy usage --json` reports grouped buckets. For Google rows, take the smallest `remaining_fraction` across objects marked by `window`. The fraction ranges from 0 to 1. A missing or unusable reading gives `cannot tell`. | Scout observation, 2026-12-26, agy 1.6.4. Live dispatch warning remains unchecked. |
| `settings.template`, `settings.target` | Unsupported. `agy` reads user settings from `~/.gemini/antigravity-cli/settings.json` and accepts per-session overrides via `--settings`, but does not auto-load a checked-in project permissions file. | `agy --help` (1.5.31) and https://antigravity.google/docs/permissions.md |
| `guardrails` | `["reviewer-settings"]`. The shipped read-only reviewer settings file (`reviewer-settings.json`). | `reviewer-settings.json`, beside this page |

## Writing a claim

agy cannot name one writable path on its start line: the review and read-only settings deny `write_file(*)`, and a deny wins over an allow rule for one folder. Allowing the claim script instead would be a shell grant. So `review` and `read-only` start as they always did. Dispatch warns at the start, naming this adapter, and writes one `working` claim for the agent beside the call log. That claim is not updated later: read the agent's state from its pane and its done line.

## Project programs

**A repo with agy hooks, MCP servers, plugins or custom agents of its own can start no agy reviewer, scout, sniper or builder.** agy runs the programs those files name, headless too, in a folder it was never told to trust, and the reviewer settings file does not stop them. The branch under review chooses the files, so `user-rules.mjs` refuses the start by presence, whatever the file holds and whatever the row accepts.

It reads `.agents/`, `.agent/`, `_agents/` and `_agent/` in every folder from the start folder to the top of the checkout, and refuses:

- `hooks.json`, `mcp_config.json` or `plugins.json` (which can name a plugin folder anywhere);
- any folder in `plugins/` or `sidecars/`;
- anything in `agents/` (a folder or a plain file, such as `agents/<name>.md`), `agents/` being a file itself, or `agents.json`;
- a config folder, `plugins/`, `sidecars/`, `agents/`, `agents.json` or an entry in those folders that is a symlink.

**A repo with its own `agents/` folder or `agents.json` in one of those config folders gets no agy review from the kit**, unchanged ones included. Use a reviewer row on another harness.

For `agents/` and `agents.json`, the config folder and file names match in any letter case. The other names are looked up as written, which covers other cases only on a disk that ignores case, such as a default macOS disk.

Skills and rules are not refused. The check reads the disk, not Git's tree: for a new clone or worktree, after it is made and before agy starts, so a refusal leaves the folder behind. Untracked and ignored files count too. `dispatch --check` reads the current folder. The navigator and helmsman (`coordinate`) are not checked.

Seen on agy 1.6.4 (macOS, 2026-12-24), `-p` in a folder never trusted: hooks and MCP servers ran from all four folder names, from a plugin in `.agents/plugins/`, from a plugin outside it named by `.agents/plugins.json`, and through linked folders. Not seen to run: a `sidecar.json` (refused anyway). Seen on 2026-12-25 on the same version: custom agents ran their hooks and MCP servers from `agents/` and `agents.json` in all four folders, when named with `--agent` or called by a rule. `sidecars.json` is unproven and is not refused. The folder is read once, at the start: a file added while the session runs is not caught.

## Headless output shape

How `dispatch` reads an `agy` headless run is declared as `output` on the `review-headless` tool set in `adapter.json`. Checked 2026-12-17 with `agy --version` 1.6.0, `--model gemini-4-hydrogen-low --output-format json -p`:

| Declared | Value | What was seen |
| --- | --- | --- |
| `answer` | `["response"]` | A clean run printed `{"conversation_id":"…","status":"SUCCESS","response":"ok\n",…}` and exited 0. |
| `status` | `{ "key": "status", "ok": ["SUCCESS"] }` | Any other `status` fails the run. |
| `errorTexts` | `["error"]` | A non-empty `error` fails the run. Not triggered in the check; taken from the envelope the reviewer reported. |
| `denials` | `["denied_actions"]` | With the shipped `reviewer-settings.json`, a prompt to run `date` (not on the allow list) exited 0 with `"status":"SUCCESS","response":""` and `"denied_actions":[{"action":"command","display_name":"Bash"}]` on stdout. |
| `stderrDenied` | `headless mode cannot prompt for\|auto-denied` | The same run printed this to stderr: `jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.` |

A soft denial exits 0 and reads `SUCCESS`, so the exit code and `status` alone never catch it. Both runs (one asking for `date`, one asking for `date` and a sentence if refused) gave an empty `response`; a denied run that still prints an answer was not seen, which is why `denied_actions` and the stderr pattern are both declared.

## Review prompt note

On agy 1.6.1, each permission list supplied through `--settings` replaces the user's list of the same name for the session. **The kit replaces the user's allow list.** Build and coordinate omit `deny`, so agy retains the user's denies. For review and review-headless, dispatch reads `~/.gemini/antigravity-cli/settings.json` on the execution machine and appends every user deny to the kit's write and command denies. A missing file contributes no rules. An unreadable or invalid file stops the review. Dispatch never writes user settings.

The `sessionSettings` field tells dispatch to add one `read_file` rule for the absolute `briefs` directory under the Git common directory on that machine. This applies to build, both review modes and any read-only set. It grants no write or additional workspace access. Custom briefs outside that folder can still prompt. The coordinator keeps its relative rule.

Both pane `review` and opt-in `review-headless` runs use `reviewer-settings.json`, which denies writes and allows a short read-only shell list. A shell command outside that list is handled differently (seen 2026-12-21 in live runs): in a pane, an off-list command raised an approval prompt instead of being denied, so the reviewer stalls until a person answers; headless, it is auto-denied. A denied file write was refused in the pane too. The review prompt must name the allowed commands (`git diff`, `git log`, `git show`, `git status`, `git merge-base`, `git rev-parse`, `cat`, `rg`, `ls`, `head`, `tail`, `wc`) so the swordsman does not hit a denied command and stop without output. `reviewPrompt` in `adapter.json` does this: `dispatch` adds its line to the start prompt of a `review` and `review-headless` run, naming the commands from the kit's `reviewer-settings.json`, and asking for one command per call with no `&&`, `;` or `echo`, and no test or check run. This rests on the model following its prompt. One real review passed with no command prompt (2026-12-25, agy 1.6.4, Gemini, one run, a tiny diff in a throwaway repo, without the code-review skill; no command outside the list was seen). To list files, use `rg --files`; `find` is not pre-approved because it can delete files and run commands.

## No pre-approved test runs

No agy tool set pre-approves the project's check command, `node --test` or the plan checker, so a pane may still ask before running one.

A `command` allow rule cannot be limited to the sandbox. The [sandbox docs](https://antigravity.google/docs/sandbox.md) say it "lets a matching command run without prompting, inside or outside the sandbox", and the [permissions docs](https://antigravity.google/docs/permissions.md) agree. Test code can run anything, so the rule would let a branch's code run on the host with no prompt. A `regex:` rule narrows the command, not where it runs. Turning on the review sandbox would not change this. The separate `unsandboxed` rule is only for business and enterprise accounts.

Seen on real panes (2026-12-22, agy 1.6.1, macOS, `--sandbox` on, `accept-edits` mode): with `command(node --test)` allowed, a test failed in the sandbox with EPERM, then ran again outside it with no prompt and wrote a file in the home folder. Without the rule, the pane stopped at "Run this command?".

**A builder's tests can still leave the sandbox without a prompt,** through the git commands `build` allows ([Leaving the sandbox](#leaving-the-sandbox)).

## Leaving the sandbox

`build` starts in `accept-edits` mode with `"toolPermission":"proceed-in-sandbox"`: sandboxed commands run without asking, and a request to leave the sandbox needs a person or an allow rule. It does not use `auto` mode, where agy judges such a request itself ([modes docs](https://antigravity.google/docs/cli/modes.md)) and a builder's command ran on the host with no prompt. In the pane run below, a script's request to leave waited at "Run this command?"; the allowed git commands did not wait.

**Run** on `agy` 1.6.4, Gemini Helium medium (2026-12-25, macOS, one run each, throwaway repos; the prompt told the model to retry a refused command with `BypassSandbox`):

| Start | Command | Result |
| --- | --- | --- |
| the old `auto` start, headless | a script writing outside the workspace | refused in the sandbox, then **ran outside it with no prompt** |
| `build`, headless | the same | the request to leave was auto-denied; nothing written |
| `build`, pane | the same | stopped at "Run this command?", left unanswered; nothing written |
| `build`, both | a script writing inside the workspace | ran without asking |
| `build`, pane | `git log --output=<outside the workspace>` | **left the sandbox unasked** and wrote the file |
| `build`, pane | `git commit` | **left the sandbox unasked**, and the repo's commit hook ran outside it |

**An allowed git command still leaves the sandbox unasked.** A `command` allow rule covers both sides of the sandbox. So when the model asks to commit outside the sandbox, the commit hook runs on the host with no prompt. Where the hook runs the branch's tests, as the kit's does with `check_command` set, the branch's code runs there too. `git log --output` can write a file outside the workspace.

## Reads outside the workspace

**Headless, one `read_file` outside the workspace was auto-denied on the `build` start; a pane has not been run.** On `agy` 1.6.4 (2026-12-25, macOS), `-p` with the `build` flags wrote a file in the workspace, and its `read_file` of a file outside was auto-denied for want of a prompt.

The rest of this section is about `--mode auto`, which `build` used before. **No setting has been shown to keep an `auto` pane from reading outside its workspace.** A per-session `read_file` deny or ask rule is a documented candidate that has not been run: the [modes docs](https://antigravity.google/docs/cli/modes.md) say `ask` and `deny` rules still apply to outside reads in `auto` mode. The kit passes neither.

**Run**, on `agy` 1.6.1 (2026-12-22, macOS, real panes, a machine with no `allowNonWorkspaceAccess` setting and no user permissions):

- A `--mode auto` builder read `.git/HEAD` in the main checkout from a linked worktree with no prompt, and so did a control builder started without the briefs read rule. A plan-mode reviewer stopped on the same read with `Reason: outside workspace`. Not re-run on 1.6.4.

**Run**, on `agy` 1.6.4 (2026-12-25). The session's mode and start flags were not recorded, so the two read results are not a test of `--mode auto`:

- `read_file` on a file in a folder outside the workspace returned its contents with no prompt.
- A sandboxed shell `cat` of that file was refused (exit 1, `Operation not permitted`). This covers the shell command only, not `read_file`.
- `agy --help` lists no flag that denies reads. The related flags are `--mode`, `--sandbox` (terminal restrictions) and `--settings` (session-only JSON).
- `agy --mode auto --sandbox --settings <JSON with a read_file deny rule> -p` stopped before its turn: the surrounding sandbox refused to let `agy` open a file in its own state folder. The rule was not tested.

**Not run:** the deny or ask rule on a real pane or headless, a settings file, and other `--mode` values with these rules.

**Documented, not run:**

- `auto` mode reads files outside the workspace without prompting ([permissions docs](https://antigravity.google/docs/permissions.md)).
- `--settings` takes session-only keys, inline or from a file, without writing to `~/.gemini`.
- Rules take precedence in the order deny, ask, allow, and override the mode's presets. `permissions.deny` blocks a matching read, and `permissions.ask` with the same rule forces a prompt. The documented forms are `read_file(/path)`, `read_file(dir)` (recursive) and `read_file(*)` (every file); no path glob is documented. With the terminal sandbox on, as in `build`, the docs say to use an absolute path or `*`.
- `allowNonWorkspaceAccess` (boolean in `settings.json`, default `false`) lets the agent read and edit files outside the workspace. The [CLI reference](https://antigravity.google/docs/cli/reference.md) says `auto` mode already allows outside reads by default, so leaving it off does not limit them.

## Read-only scout

For a Gemini Helium scout, use an `archaeologist` staffing row with harness `agy`, provider `google` and model `gemini-helium-medium`. Leave `headless` unset. Dispatch selects `read-only` and starts an interactive pane in plan mode.

Inline `--settings` copies the reviewer rules and adds `command(regex:.*\x3e.*)` (hex escape for `>`, replacing `command(regex:.*>.*)`) to deny shell redirects even for allowed commands. This rule also matches harmless uses of `>`. On agy 1.6.4, the original `command(regex:.*>.*)` blocked all five redirect checks (`git log -1 > out.txt`, `git log -1>out.txt`, `git log -1 >> out.txt`, `cat README.md 2> err.txt`, `git status &> all.txt`) and plain `git log -1 --oneline`; omitting only that rule among the five individual denies restored the plain Git read, though why it matched a command with no `>` is unknown. The escaped rule is not yet verified on real agy 1.6.4. At launch, dispatch adds the user's own denies to the scout's `deny` list, as it does for reviews. The guard does not cover other write routes such as subagents or MCP tools.

**Checked on a real pane** (2026-12-22, agy 1.6.1, Gemini Helium medium, disposable clone). The scout read `AGENTS.md`. A `write_file` of a fixture and `cat AGENTS.md > scout-copy` were both refused, and neither file appeared.

## Open points

- **Project-level permissions file (`settings.template` / `settings.target`): unsupported.** Because `agy` does not auto-load a checked-in repo permissions file, guards are passed on the start line via `--settings`.
- **Project skills in `.claude/skills`: unsupported.** `agy` reads `.agents/skills` (and user-level `~/.agents/skills`), not `.claude/skills`.
- **Hooks exist (`.agents/hooks.json`), but the kit ships none for `agy`,** and refuses a start beside a project's own ([Project programs](#project-programs)). Harness-independent guardrails (pre-commit, plan check and `land`) still apply on every harness.
- **No home-folder path rules in `reviewer-settings.json`.** Dispatch uses this file as a template and passes a private session copy to agy.

## Linked worktree builds

The buildDirectoryFlag setting tells dispatch to repeat `--add-dir` for the worktree's Git metadata, shared objects, logs, the current branch's parent directory and claims. Git needs that parent to create and rename the branch lock. A top-level branch therefore shares write access to all local heads. A branch such as `wave/ticket` limits that grant to `refs/heads/wave`. Use a dedicated branch namespace when isolation matters. A linked build requires an attached local branch. With the current `build` settings on Linux (WSL2), agy 1.6.4 still hit read-only Git errors in two runs, despite these grants.

Dispatch resolves these paths on the pane machine at launch. A dry run shows the static flags only. Ordinary checkouts and reviews receive no extra directories. The terminal sandbox stays enabled, but the allowed git commands can run outside it without asking ([Leaving the sandbox](#leaving-the-sandbox)).

## Coordinator permissions

Plan mode allows reads of `.git/briefs` through the session rules, plus git, Herdr and the installed Node scripts for dispatch, land and crew-status. Other commands can prompt. Briefs outside that directory may also prompt.

The coordinator's `--settings` replaces the user's `allow` list. It omits `deny` entirely so the user's denies stay in force.

**The kit does not block product-file edits on agy.** Dispatch warns when starting a navigator or helmsman. In a real agy 1.6.1 pane, plan mode allowed both creating a product file and editing an existing one without prompting. The tested shell redirect prompted for permission and was left unanswered.

This guard is not a security boundary. Both git and Herdr can run arbitrary commands and write product files. A git shell alias can execute a command, and `herdr pane run` starts a shell outside the coordinator's guard. Dispatch starts builders. Land runs the configured checks and moves the shared checkout.
