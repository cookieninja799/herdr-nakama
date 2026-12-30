# Adapter Contract

An adapter is the one small piece that plugs a harness into the kit. The core (staffing, role cards, `dispatch`, `land`, the checks) never names a harness; everything harness-specific lives in `docs/agents/adapters/<harness>/` and `scripts/adapters/<harness>/`.

## The file: `adapter.json`

One JSON file per harness. The folder name and `harness` match the `harness` value in [staffing.json](staffing.json).

| Field | Required | What it holds | Why the kit needs it |
| --- | --- | --- | --- |
| `harness` | yes | The id staffing rows use (`claude-code`). | Joins a staffing row to its adapter; a row with no adapter is a gap the add-a-harness check reports. |
| `name` | yes | Human-readable name. | Messages and reports name the harness plainly. |
| `start.command` | yes | The program to run. | `dispatch` starts the nakama without knowing the harness. |
| `start.args` | yes | Argument list. Must contain `{model}` and `{prompt}`. May also contain `{toolset}` (filled from the started role's tool set) and `{backend}` (filled from the staffing row's `backend`) and `{adapterDir}` (filled by `dispatch` with `kit/adapters` in a kit source repo, `scripts/adapters` when installed). | Lets `dispatch` pass the staffing row's model, brief prompt, tool set and backend in the harness's own syntax. |
| `effort` | no | How the harness takes a reasoning effort at start: `args` (the arguments, with one `{effort}` and no other brace), `levels` (its level names, lowest first) and optional `env` (a variable that outranks those arguments, set to the same level on the pane; its name must contain `EFFORT`). Needs `{toolset}` in `start.args`: the arguments go right after the tool set, so they win over an effort the tool set carries. Check the flag on the real harness first. Leave it out when the model name carries the effort. | A staffing row can say how hard its model works. Without the field, `dispatch` prints a line and starts the row as it would without an effort. |
| `instructions.file` | yes | The file the harness reads for project instructions. | Every harness must end up reading `AGENTS.md`. |
| `instructions.pointsTo` | no | The file that holds the real rules, when `instructions.file` is only a pointer. | Keeps `AGENTS.md` the single source. |
| `subagents` | yes | `true` when the harness can run subagents, `false` when it cannot or its documentation does not say. | A call for a same-provider second opinion can use a subagent where the harness has them and must go through a pane where it does not. A new harness has to answer, so the choice is never silently missing. |
| `skillsDir` | yes | Where the harness finds skills. | The skills install step and the onboarding checklist need the path. |
| `guard` | yes | Where the harness's guard comes from: `hooks`, `settings` (a settings file passed on the start line) or `start-line` (tool flags only). | Tells the crew which guarantees hold on each harness and whether role tool sets are required. |
| `sessionSettings` | no | Object with `flag` for the JSON argument or template path, `briefRead` for the directory read rule and `userFile` relative to the execution user's home. Applies to build, review, review-headless and read-only. | Adds the Git briefs directory to `permissions.allow`. If the template supplies `permissions.deny`, dispatch appends the user's denies before launch. Omitted deny lists stay inherited. |
| `toolSets` | yes for `settings` and `start-line`; optional for `hooks` | Object mapping known tool set names (`read-only`, `review`, `review-headless`, `build`, `coordinate`) to either an argument array for `{toolset}` or a headless start object (`{ "headless": true, "reason": "...", "args": [...], "command"?: "...", "output": {...} }`). `review` is the default pane-capable argument list; `review-headless` is the named opt-in selected when a staffing row sets `"headless": true`; a headless start object under a plain name never runs, and `dispatch` refuses the call. Every headless start object must carry a non-blank `reason` stating why the run is headless (for example: a trust prompt, a tool guard, an output shape or a quota read) and must declare `output`, how `dispatch` reads the run: `answer` (JSON keys holding the answer, required), `status` (`{ "key", "ok": [...] }`), `errorFlags` (keys that are `true` on an error), `errorTexts` (keys that are non-empty on an error), `denials` (keys holding a list of denied actions) and `stderrDenied` (a regular expression for a denial notice that only reaches stderr). `dispatch` fails a run with no usable `output`, output that is not one JSON object, or any signal that fired. | Gives each role a fixed tool set on harnesses without hooks, with pane reviews by default and an explicit headless opt-in when a row states why. |
| `reviewPrompt` | no | Object with `text`, a line added to the start prompt of a `review` or `review-headless` start, and `allowFrom`, a settings file path under the adapters folder. `dispatch` fills `{commands}` in `text` with the `command(...)` entries of that file's `permissions.allow`. It stops the start when the field is half filled, or the file cannot be read or allows no command. | For a harness whose reviewer stops at a command off its allow list. It changes no permission and relies on the model following its prompt. |
| `cloneLimits` | no | Boolean, defaults to false. | When true, builds require a fresh clone made by dispatch with no remote. Reviews require a Git folder verified to have no remote. |
| `firstRun` | no | Array of short, nonblank lines of plain text without command-line flags. Name the harness in each line. Use “may” for prompts unconfirmed in a real pane. | The installer prints these lines once per staffed harness after a real install. |
| `coordinateScript` | no | A path `<harness>/<script>.mjs` under the adapters folder. Requires a `coordinate` argument list and `{toolset}` in `start.args`. | The installer prints the Node launcher for a navigator. Dispatch runs it in the coordinator pane. When the adapter has an `effort`, the script must accept those arguments after the tool set. |
| `toolSetWarnings` | no | Object mapping tool set names to warning strings. On starts and dry runs, `dispatch` prints the selected set’s warning to stderr. Omit a set to print no warning for it. | Makes limits visible at launch without putting harness names in core scripts. |
| `userRules` | optional | `true` requires a `kit/adapters/<harness>/user-rules.mjs` module installed at `scripts/adapters/<harness>/user-rules.mjs`. See [User-rules module](#user-rules-module). | Keeps a user's own limits from being replaced unnoticed. Dispatch checks the row's `acceptLosses` before writing a brief. |
| `buildDirectoryFlag` | optional | Flag repeated before each extra Git directory on a build start. | Antigravity’s `--add-dir` grants whole directories. It cannot keep individual files inside the worktree’s Git directory read-only. |
| `buildProfile` | optional | Object with `homeEnv` (environment variable), `homeDir` (directory relative to the user's home), filename `prefix` and `suffix`, `header` (profile header lines), and `writeEntry` (template containing `{path}` for a quoted absolute path). Optional `readEntry` is a single line with one `{path}` for a quoted absolute path. It makes `commondir`, `gitdir` and `config.worktree` read-only inside the linked worktree’s Git directory. Optional `savedTables` lists what the harness itself saves at the end of the profile: objects with `table` and `line`, each a regular expression for a whole line, the table's header and a line inside it. `line` captures the key in a group. A start keeps a profile that adds only such tables, each table and key once, and otherwise writes it new. Allow only text the harness can read back, and never a permission. Requires `{toolset}` in the start arguments and `{buildProfile}` in the build argument array. | Prepares a profile on the pane machine before a build start. Uses the linked worktree's Git directory and the common `objects`, `logs`, `refs/heads` and `claims` paths. The worktree Git directory determines the profile name. |
| `trust` | yes | One object or a non-empty ordered list of objects. Each entry is `{ "kind": "none", "checkedVersion": "..." }`, `{ "kind": "flag", "flag": "--trust", "checkedVersion": "..." }`, or `{ "kind": "prompt", "text": "...", "keys": "Enter", "checkedVersion": "..." }`. Prompt text matches whole lines. A prompt can replace `keys` with `"leaveManual": true` to leave the decision to the pane’s owner. Optional `alternateText` names a second complete match with the same keys. With `footer` (optionally also `alternateFooter`), the matched options (or explicit `selection` when the text is a question) must immediately precede that final line, allowing one trailing status line beginning with `statusPrefix` if specified (one string, or a list with one per mode, such as agy's `auto · ` and `plan · `). | Records how a harness handles first-run folder trust and which version was checked, so starts never stall unexpectedly. |
| `providers` | yes | Non-empty list of provider ids whose models this harness may be staffed with. | Keeps a harness staffed only on providers the captain allows for it. |
| `starter` | no | An object with `provider` from `providers`, distinct `builder` and `reviewer` model ids and the recommendation date `dated` (YYYY-MM-DD). | The installer shows the dated suggestions before the adopter chooses. An adapter without these suggestions remains available for manual staffing. |
| `settings.template` | no | A settings template, path relative to the kit. | A hook or deny list that needs this harness lives here, not in the core. |
| `settings.target` | no (needed with `template`) | The captain's settings file in the adopting repo. | The installer merges the template into it. `land` refuses a branch that loosens a permission in it, or that drops or changes this field. |
| `settings.personal` | no | The settings file the harness reads for one person in the same repo: `{ "file": "...", "plainKeys": [...] }`, with `file` relative to the repo root and `plainKeys` the top-level keys that hold no permission. Claude Code's is `.claude/settings[.]local.json`. Its adapter writes the dot as `\u002e`, because the personal-data check reads the plain name as a hostname. | Git may not ignore it in an adopting repo. `land` refuses a branch that loosens a permission in it. A change to any key outside `plainKeys` and the `allow`, `ask` and `deny` lists counts as loosening. `land` reads this field from origin's main branch, and refuses a branch that drops it, changes `file` or adds to `plainKeys`. |
| `guardrails` | no | Names of the guardrails this adapter provides. | Documents which guarantees hold only on this harness. |
| `usage` | no | Optional pre-start `quota` reads and/or a result read shaped like `{ "command": "...", "args": [...], "shape": { "tokens": "...", "costUsd": "...", "quotaPct": "..." } }`. See [Visibility fields](#visibility-fields). | The kit never guesses what a call cost; it reads it the harness's own way or logs nothing. |
| `passesEnv` | no | `true` when the harness passes the pane's environment through to the agent's commands, `false` when it does not. | A claim binds to its call through the environment. Where it does not pass, claims are unbound and rank lower. |
| `herdrState` | no | A note on how reliable the harness's Herdr state is: `{ "checked": "<date>", "note": "...", "herdrVersion": "..." }`, filled from a real-pane check. | The board counts a Herdr state as evidence only where it can be trusted. |
| `inputBox` | no | How the harness's input box looks: `{ "herdrAgent": "...", "boxLine": "...", "emptyLine": "...", "checked": "<date>", "note": "...", "herdrVersion": "..." }`, filled from a real-pane check. See [Visibility fields](#visibility-fields). | The result relay types into a caller only when its box is empty, so a relayed line never joins a person's half-typed message. Without it the caller is never typed into. |
| `wake` | no | How to start a turn in an idle session of this harness. See [Waking an idle session](#waking-an-idle-session). | The result relay queues a notice to a captain session that a background task cannot wake. Without it the captain's agent waits as before. |

## Installer fields

The installer reads these to order its suggestions and to list a harness's models. All are optional.

- `suggestOrder`: a number; the installer suggests the lowest first. An adapter without it comes last. Advice only: nothing is refused.
- `wellTested`: `true` for a harness the kit has been tested on most. The installer marks every other one lightly tested.
- `modelList`: how to ask the harness for its models. Without it, with a failed or slow command, or with no model read, the installer shows the `starter` models.
  - `args`: arguments for `start.command`.
  - `format`: `json` reads the list under `array`, takes each entry's `id` key and keeps the entries that match every pair in `where`. `lines` matches `pattern`, a regular expression with a named group `model` and optionally `backend`, against each output line.
  - `makers`: for a harness with several providers, maps a model name's first part (up to the first `-`) to its provider. A model with no match is left out.
  - `backends`: with a `backend` group, the only backends offered.

## User-rules module

`probe(toolSet, context)` returns, or resolves to, CommonJS source that runs on the pane machine and prints one JSON object. It returns `null` when that tool set has nothing to check. `context` holds:

- `args`: the tool set's argument list from `adapter.json`.
- `project`: the folder the pane starts in, on the pane machine. `null` when the module sets `readsNewCheckout` and that folder is not made yet: read no project file then.
- `checkout`: `null`, or before a new checkout exists, the `checkoutFiles` from the Git tree, base64 by path and `''` for a file it lacks.

The printed object holds `file` (the file to name) and `rules` (exact loss names, each needing a place in the row's `acceptLosses`). Optional: `reason` (printed), `error` (refuses the start, whatever the row accepts) and `args` (replaces the tool set's arguments for this start). Never print a path inside the user's settings or a value from them.

Three optional exports:

- `beforeCheckout`: `true` runs the check before dispatch's checkout write probe.
- `checkoutFiles`: project paths the check reads, or a function from the tool set name to them (`null` for none), taken from the tree being checked out when the checkout does not exist yet. `--check` reads the current folder.
- `readsNewCheckout`: a function from the tool set name to a boolean. When `true` for a start that makes a new clone or worktree, dispatch asks `probe` twice: first with `project` `null`, then, once the checkout is made and before any harness starts, with `project` set to it. Both probes receive the original arguments. The second receives `checkout: null` and chooses the launch arguments. Both answers are checked for losses, and a refusal leaves the folder behind.

## Fail-closed rule

The add-a-harness check (`node scripts/check-adapters.mjs`) fails closed on any half-built or mismatched adapter (`dispatch` enforces the same checks):

- For pi, dispatch pairs `--trust-kit-clone <clone-path>` with `-e <path-to-clone-trust.ts>` as the first arguments only for a non-coordinator in a clone made this run, unless the captain declined trust answers. On a mapped machine it copies the dispatching adapter’s extension into the clone’s Git directory. The extension answers yes only when the launch folder and the folder pi asks about both resolve to that clone path.
- A single `trust` object works like a one-entry list. Each entry needs its own `checkedVersion`. Errors and placeholder version warnings number list entries from 1.
- Only a prompt can use `leaveManual`. It must be boolean and cannot appear alongside `keys`. A manual prompt still requires `text`. Its appearance anywhere in the pane read stops all automatic answers, even if an earlier dialog is still visible.
- Missing `subagents`, `guard`, `trust` or `providers` fails, naming the missing field.
- A `settings` or `start-line` adapter with no `toolSets`, any adapter with an unknown tool set name (outside `read-only`, `review`, `review-headless`, `build`, `coordinate`), or a headless start object with a missing or blank `reason` fails.
- A staffing row whose `provider` is not listed in its adapter's `providers` fails, naming both the provider and the adapter.
- A staffing row on an adapter whose `start.args` include `{backend}` fails when the row has no `backend`.
- A malformed `usage`, `passesEnv`, `herdrState` or `inputBox` fails, naming the field. Leaving one out does not: see [Visibility fields](#visibility-fields).

## Visibility fields

`usage`, `passesEnv`, `herdrState` and `inputBox` hold the facts about seeing the crew that differ by harness. All four are optional.

- **Absent means unknown.** A field left out (or set to `null`) lowers trust in what the board shows for that harness. It never refuses an adapter and never refuses a start.
- **Present means well-formed.** A malformed value fails the add-a-harness check and the start, naming the field, because a reader must never act on a value it cannot read.
- **Record what was seen, not what was assumed.** Leave a field out until it has been checked.

**`usage`** can contain pre-start quota reads, a result read or both. For a quota-only adapter omit the result fields.

```json
{ "usage": { "quota": { "<provider>": { "command": "meter", "args": ["--json"], "usedPct": "window.used" } } } }
```

Each `usage.quota` entry names a command, optional string arguments and exactly one dotted JSON key. Use `usedPct` for percentage used, `leftPct` for percentage remaining (both 0 to 100), or `leftFraction` for a fraction remaining (0 to 1). An array accepts only a zero-based index or `*`. A `*` segment selects every array item or object value. For example, `groups.*.buckets.*.remaining` takes the fullest bucket across groups. For groups whose names vary, set `bucketKey` to a field that identifies a bucket. Dispatch searches the JSON for objects containing that field, stops descending at each match and reads the dotted key relative to every match. No matches or a missing, nonnumeric or out-of-range value in any matched bucket mean `cannot tell`. For remaining capacity, dispatch compares the smallest reading directly with the limit (a quarter of capacity) in the same units. Dispatch runs the command only in a local folder already checked for that row, with closed stdin and discarded stderr. Verify the read on a real pane first. It must send no prompt and spend no quota.

The result read uses these fields.

- `command`: the program that prints the session's usage as one JSON object.
- `args`: its arguments, a list of strings. Optional.
- `shape`: which key of that JSON holds each cost field. At least one of `tokens`, `costUsd` and `quotaPct`; a field with no key stays null. The kit holds no price table: `costUsd` is filled only when the harness reports dollars itself.

**`passesEnv`** is `true` or `false`.

**`herdrState`** is an object:

- `checked`: the date of the real-pane check.
- `note`: what was seen, in plain words: what the state shows just after a start, whether `working` is truthful, and what the state at the end of a turn does and does not prove.
- `herdrVersion`: the Herdr version checked. Optional.

**`inputBox`** is an object:

- `herdrAgent`: the agent kind Herdr reports for the harness (the `agent` field of `herdr agent get`). The relay maps a caller's pane to its adapter through it.
- `boxLine`: a one-line regular expression, anchored with `^`, that matches the input box row, empty or not, by its marker (the part before any text). When several rows match, the last one is the box.
- `emptyLine`: a one-line regular expression that matches that row only when the box is empty. Herdr matches one line at a time, so neither pattern may span rows. Write both in the syntax JavaScript and Herdr's Rust regexes share.
- `checked`, `note`, `herdrVersion`: as for `herdrState`. The note says what the empty and the busy box looked like, and any placeholder the empty box shows.

The relay reads the box once with escape sequences and applies `emptyLine` to the box row after dropping dim text, since a harness draws a placeholder dim. A placeholder written in normal text cannot be told from a draft: say so in the note. While the box is busy, Herdr waits, as plain text, for a row starting with the same marker to read anything but the draft; the relay builds that pattern from `boxLine` and the row it read. Herdr's wait cannot see dim text, so it never waits on `emptyLine`. An adapter with no `inputBox` is never typed into: its callers get a Herdr notification and a pending file instead.

### The real-pane check

`herdrState`, `passesEnv` and `inputBox` are filled only from a real-pane check. On a real Herdr pane, with the cheapest staffing row for the harness:

1. Set a variable in the pane's environment, start the harness, and have the agent print that variable from a shell command. `passesEnv` is `true` only if it prints.
2. Give the agent a task with a known course: work for a while, then stop for a reason you chose (blocked, or waiting on a decision).
3. Sample `herdr agent get` every few seconds from the start to the end of the turn, and write down each state beside what was really true.
4. Write into `note` what the state showed after the start, whether `working` matched real work, and what the last state was against the real outcome. Record the date in `checked` and the Herdr version in `herdrVersion`.

For `inputBox`, in a scratch pane of your own: start the harness, read the bottom rows with `herdr pane read <pane> --source visible --lines 12`, once with the box empty and once with a draft typed by `herdr pane send-text` and not sent, and once more with `--format ansi` to see any placeholder's style. `emptyLine` must match the empty box row (dim text dropped) and not the draft row; `boxLine` must match both. Then clear the draft while `herdr pane wait-output <pane> --source visible --lines <rows from the box row down> --regex '<pattern>'` runs, with the pattern `changedRowRegex` in `scripts/relay-result.mjs` builds from the draft row: it must wait while the draft stands and wake when it is cleared. Never type into a pane you did not start.

## Waking an idle session

`wake` is for a harness that starts no turn when a background task ends. Leave it out when the harness does.

- `herdrAgent`: the agent kind Herdr reports for the harness. The relay queues only to a caller of this kind.
- `command` and `args`: the program that queues a message for a session, and its arguments as a list. `{thread}` and `{message}` are each replaced as a whole argument; no shell reads them.
- `threadEnv`: the variable that holds the session's own id in the agent's shell. `dispatch` starts the relay with it.
- `checkedVersion`: the harness version on which a queued message was seen to arrive.

The relay ignores a `wake` with a missing field, and the add-a-harness check does not yet validate it. Before adding one, try the command by hand on a session that is idle, mid-turn and waiting on a prompt, and write the limits in the adapter's README.

## What stays outside the adapter

Guardrails that need no harness hold on every harness and are never in an adapter: pre-commit, the plan check, `land`. The ones that need a harness (a command-shape hook, a deny list) are listed in the adapter's `guardrails`, so you can see where a guarantee applies.

## Settings merge

The installer merges `settings.template` into `settings.target`. It only adds: objects merge key by key, lists keep your entries and gain missing template entries, and a value you set is never changed. A template hook may carry `replaces`, the exact command an earlier kit wrote or a list of them, and `precedence`, the adapter's rules for which matchers cover a tool and which copy of a command runs: the merge swaps such a command for the new one, gives an entry that holds only the kit's earlier values the keys named in `added`, drops an untouched default beside an entry you customized, and puts a plain entry after any weaker copy. A byte-order mark at the start of the file is read past. A file that is not valid JSON is left as is and reported. Re-running the installer adds nothing twice.

## Claude Code adapter

- Start: `claude --model {model} {toolset} --settings {adapterDir}/claude-code/statusline-settings.json {prompt}`. The kit's status line replaces yours in crew panes and shows the pane's context count. Instructions: `CLAUDE.md`, which imports `AGENTS.md`. Skills: `.claude/skills`. Guard: `hooks`. Providers: `["anthropic"]`.
- `review` and `read-only` add `--add-dir {claimFolder} --disallowedTools Edit Write NotebookEdit Workflow ScheduleWakeup AskUserQuestion ListAgents ReportFindings Artifact ArtifactComments ArtifactData ArtifactCheck mcp__*`. The following `--settings` flag ends the tool list before the prompt. `build` and `coordinate` add nothing.
- Trust prompt: Claude Code `2.1.354` shows “❯ No, exit” above “Yes, I trust this folder” (`trust.text`) or “❯ No, exit” above “Yes, I trust this repository” (`trust.alternateText`). Both require the confirmation footer and send `Down Enter`. A different selection or wording leaves the prompt for a person. Claude Code `2.1.357` also asks “Allow external CLAUDE.md file imports?” when a parent folder’s `CLAUDE.md` imports a file outside the working folder. That entry is `leaveManual`: dispatch reports it as waiting and never answers it.
- Command-shape hook (`PreToolUse`, `Bash`): refuses chains (`&&`, `||`, `;`, `&`), pipes other than one trailing pager (`less`, `more`, `head`, `tail`), command substitution, heredocs, multi-line commands, subshells, `pushd`/`popd` and `git commit` with `-F`/`--file`. It also refuses forced pushes (`--force`, `-f` or a leading `+` refspec), changes or overrides to `core.hooksPath` and command-line `alias.*` definitions. The hook refuses `env` with options, `git --config-env` and `git --attr-source`. A plain push, an explicit `--force-with-lease=<ref>:<commit>` and a read of `core.hooksPath` pass this check. Continued lines (a backslash, then a line break) are joined as bash joins them before the multi-line rule applies, and the joined command is judged: a harmless one is allowed. It prints the reasons first, followed by one fixed advice line for each triggered rule. It never hangs, and a guard that fails refuses the call: the hook refuses if input stalls past 2 seconds, on a stdin error, on unreadable input and when the check throws. The installed command refuses when the hook is missing, crashes or cannot start, and in a linked worktree when the main checkout has no copy that runs. Each refusal names the way out. `"onFailure": "block"` in the settings makes Claude Code block when the command itself fails or passes the 10-second timeout. `onFailure` needs Claude Code 2.1.295 or later: an older one lets the call through then, and the installer says so under "Not in force". An entry you edited is kept as it is, so add `"onFailure": "block"` to it yourself. **Way out of a broken guard**, which refuses every `Bash` call: in a terminal outside the agent, run the installer again in the main checkout (with `--force` if a hook file is there but damaged or edited: a plain run keeps such a file as your edit; `--force` replaces every kit file you edited, after a copy). If that does not help, remove the hook's entry from the `.claude/settings.json` of the folder the agent runs in (in a linked worktree, the worktree's own copy: removing it in the main checkout does nothing there); removing only `onFailure` is not enough, because the command itself refuses. The next install puts back what you removed.
- Deny list (trimmed): `git reset --hard`, `git commit` with `--no-verify` (and its abbreviations), `-n`, `-an` or `--amend`, `git add` with force, `rm -rf`, and a pipe into `sh`, `bash` or `zsh`. Asks before reading `.env` files with `cat`, `head`, `tail`, `less`, `more` or `grep`.
- Not in v1: a blanket `git push` deny (the captain sets that per machine) and allow rules.
- Visibility: `passesEnv` is `true` and `herdrState` records the real-pane check of 2026-12-15 (Herdr 0.9.5, one run on the cheapest row, started by hand): `unknown` for about four seconds after a start, `working` truthful, and a turn that ended at `done` while the agent was waiting on a decision. `inputBox` records the real-pane check of 2026-12-20 (Herdr 0.9.5, Claude Code v2.1.348): see the adapter's README. `usage` is left out until its usage source is verified.
- A corpus test in the kit's own repo (`test/claude-code-adapter.test.mjs`) keeps the hook and deny list from blocking normal work: safe commands must pass both, unsafe ones must be refused.

## Coordinator tool sets

Navigator and helmsman use `coordinate`. Keep it distinct from `build` and document which writes the harness still permits. A pane `review` set that holds `{tempFolder}` gets one new folder per start, as a quoted path, and `TMPDIR` names it; `{permissionProfile}` becomes a random name for that start (Codex uses both). In pane `review` and `coordinate` tool set arguments, `{adapterDir}` points to shipped data under `kit/adapters` in source or `docs/agents/adapters` after install. It is absolute locally and relative to the repository on a mapped machine. Ship any guard there through the adapter manifest.

A `read-only` or `review` set names the claim folder with `{claimFolder}`, the one path of the Git directory it may open. Dispatch fills in `claims` under the Git common directory of the pane's checkout: a bare path when the token is a whole argument, a quoted string inside a longer one. It makes the folder when it is missing and refuses the start when it is a link or a file, or when anything in it is not a plain file with one name. When a set has no `{claimFolder}`, the start goes on as before, dispatch prints a warning naming the adapter and writes one `working` claim for the agent beside the call log; there only the folder and the agent's own file are checked. Say in the adapter's README which of the two holds, and never widen a shell grant for it. A set that uses `{permissionProfile}` is checked by the [user-rules module](#user-rules-module) as `review`.

A coordinator launcher takes no arguments for a manual navigator start. For a dispatched start it receives the expanded start arguments, including the prompt, without any trust flags from dispatch. Resolve checkout paths and prepare session files inside the launcher so mapped starts use the pane machine's paths. Include the repository root in the prompt if the launcher changes the working directory.
