# pi adapter

Fills the [adapter contract](../../adapter-contract.md) for pi (`pi`). Facts checked 2026-12-15 against `pi` 1.9.0 and pi's own docs on the installed version. Anything not confirmed from a primary source is marked unsupported. pi has no tool approval prompts and no sandbox: its built-in tool selection comes from the start line.

The helmsman follows the written handover rule only. This adapter provides no context-size warning.

## Fields and sources

| Field | Value | Source |
| --- | --- | --- |
| `start.command`, `start.args` | `pi --provider {backend} --model {model} {toolset} {prompt}`. `--provider <name>` and `--model <pattern>` put the row's backend and model on the start line; `{toolset}` passes the role's tool flags; the trailing message starts the session with the brief. Shape as run by hand on 2026-12-14. | `pi --help` (1.9.0) and a run by hand, 2026-12-14 |
| `instructions.file` | `AGENTS.md`, read directly. Context files load even when project trust is declined, unless context loading is disabled. No pointer file is needed, so `instructions.pointsTo` is left out. | pi 1.9.0 docs, security.md (project trust) and `--no-context-files` in `pi --help` (1.9.0) |
| `skillsDir` | `.agents/skills`. Pi implements the Agent Skills specification and supports the project `.agents/skills/` location, discovered from the working directory up to the repo root. | pi 1.9.0 docs, skills.md |
| `subagents` | `false`. Pi has no built-in `subagent` tool: its README says it skips sub-agents, and `subagent/` is an example extension the user would have to add. | pi 1.10.0 docs, README.md, settings.md (built-in tools) and extensions.md (examples); the same in 1.9.0 and 1.11.0, read 2026-12-23 |
| `guard` | `start-line`. Tool flags restrict read-only and review roles. For coordinators, `-e` loads the shipped extension that checks edits, writes and shell commands. | `pi --help` (1.9.0), pi 1.10.0 extensions guide and `coordinate-guard.ts` |
| `toolSets` | `read-only`: `["--tools", "read,grep,find,ls", "--no-mcp"]` (allow list: read, grep, find and ls only; no write, edit or shell tool; connects no MCP server). `review`: `["--exclude-tools", "edit,write"]` (full tools minus edit and write). `build`: `[]` (full default tools). `coordinate` loads the coordinator extension below. | `pi --help` (1.9.0): `--tools`/`--exclude-tools`/`--no-mcp` and the built-in tool names |
| `trust` | `{ "kind": "flag", "flag": "--trust-kit-clone", "checkedVersion": "1.9.0" }`. The CLI extension answers `project_trust` only when the launch folder and the requested folder both match the clone path. | pi 1.9.0, `docs/extensions.md` and `docs/security.md` |
| `providers` | `["local"]`. Pi rows are staffed with models that run on the captain's own hardware; `local` is the kit's reserved provider value for that. | Kit decision of 2026-12-14 |
| `settings.template`, `settings.target` | Unsupported in v1. The kit ships no pi settings template; pi's guard is the start line only. | pi 1.9.0 docs, security.md |
| `guardrails` | Empty. See open points. | `pi --help` (1.9.0) and pi 1.9.0 docs, security.md: pi ships no hook or sandbox the kit can name here |

## Open points

- **Sandbox limits.** Pi has no per-tool approval prompts or sandbox, so pre-commit, the plan check and `land` (which need no harness) are the only standing guarantees; the tool sets on the start line carry the rest. Source: pi 1.9.0 docs, security.md.
- **`build` runs full tools.** Dispatch requires `--clone` and checks that the clone it made for this ticket has no Git remote. You must ensure that the machine running the clone has no push credential. The kit does not check credentials.
- **`review` requires a Git folder with no remote.** Dispatch refuses a configured remote or a failed check. Use `--clone --branch <branch>` to review a local branch in a fresh clone. The shell remains available.
- **Fresh clones.** For a non-coordinator in a clone made this run, dispatch starts pi with `-e <path-to-clone-trust.ts> --trust-kit-clone <clone-path>`. This loads the repo’s own extensions and settings without asking. It can also install missing packages listed in `.pi/settings.json` and start enabled MCP servers from `.pi/mcp.json`. The extension requests no saved decision, but `/reload` can save trust for the clone’s own folder in `~/.pi/agent/trust.json`. Unlike `--approve`, the flag leaves other folders reached through `/resume` or `/import` to pi’s normal trust checks. For another folder with no saved decision, pi 1.9.0 prompts you on `/resume` and silently declines trust on `/import`. Context files and the first `sessionDir` lookup can precede trust.
- **Backend naming was confirmed on one live run.** `--provider <name>` takes the provider id the row's `backend` names. `ollama` was used on a live run on 2026-12-14 (`--provider ollama --model qwen4:35b-a3b`, a local Ollama server); other backend ids, such as a llama.cpp server, have not been run with this adapter. Source: that live run; pi 1.9.0 docs, models.md and llama-cpp.md.

## Writing a claim

pi cannot name one writable path on its start line: it has no sandbox and its tool flags take tool names, not paths. `read-only` has no shell or write tool at all; the shell of `review` can write anywhere. So `review` and `read-only` start as they always did. Dispatch warns at the start, naming this adapter, and writes one `working` claim for the agent beside the call log. That claim is not updated later: read the agent's state from its pane and its done line.

## No headless review

The adapter declares no `review-headless`, so a pi review always takes a pane. Read 2026-12-25 in pi 1.11.0's docs (cli.md, cli-integration.md, json.md, security.md); pi was not run. What is missing:

- **One JSON object as output.** `--print` writes plain text and `--mode json` writes one event per line. `dispatch` reads a single object. `--print` does exit non-zero on a failed or cut-off reply, but its plain text is still not something `dispatch` can read. Under `--mode json` a failed or aborted reply does not by itself exit non-zero, so the exit code cannot stand in there.
- **A guard against shell writes.** pi has no sandbox and no approvals. `--exclude-tools edit,write` leaves a shell that can write, and headless nobody watches it.

## Coordinator permissions

Based on pi 1.10.0's extensions and CLI guides checked 2026-12-21. The start declines project trust for this run with `--no-approve`, disables extension discovery and MCP and loads `coordinate-guard.ts` explicitly. The guard allows read tools, plan edits and writes under the plans folder, and single git, herdr or Node dispatch, land and crew-status commands. Use plain commands without pipes, redirects, substitutions or chaining. The scripts handle their own git metadata.

A dispatched coordinator can write only under `docs/plans/`, and can run no kit script but `dispatch`, `land` and `crew-status`. A `plans_dir` setting moves that folder, as below. Call the scripts by the relative `node scripts/...` form. The guard refuses `( ) ; & | < > $`, a backslash and backticks even inside quotes: leave them out of `--log-result` text. This was run against the guard's function.

A helmsman or navigator here cannot edit a ticket in a builder's folder. It dictates the fix-round comment line, the `Status:` line and the spec row, and the shipwright commits those.

The plans folder is `plans_dir` in the working folder's `.nakama.conf`, or `docs/plans` without the setting. In any folder other than `docs/plans` the guard allows only `.md` files, because the setting may name a folder that holds code. Markdown there stays editable, so do not set `plans_dir` to `docs/agents`. The guard reads the setting with the `scripts/plans-dir.mjs` of the kit it belongs to, chosen by the guard file's own place (`docs/agents/adapters/pi` or `kit/adapters/pi`). If the guard is loaded from any other place, or that file is missing or refuses the value, or `.nakama.conf` is a symbolic link, the guard blocks every edit and write. It also refuses a target that is a symbolic link, lies behind one, or is a file with a second hard link. pi rewrites some path spellings, and which ones changes between its versions (checked in 1.9.0, 1.10.0 and 1.11.0), so the guard allows only paths made of letters, digits and `_ . - /`, and never changes a path. A plan whose name has a space, an accent or an apostrophe cannot be edited under `coordinate`: rename it. In a checkout whose own path has such a character, use relative paths. Real pi 1.9.0 loaded the guard in the kit's own layout and an installed one, and it followed the setting in both (2026-12-23).

**Under `coordinate`, no project skills load** (real pane, pi 1.9.0, 2026-12-21): `--no-approve` drops the project's `.agents/skills`, so `/skill:` commands such as `/navigator-start` are absent and the prompt lists no skills. A coordinator can still `read` a `SKILL.md` by path.

This is a string check with no sandbox. A failed extension load may leave tools unguarded. Stop if pi reports a load error.

This guard is not a security boundary. Both git and Herdr can run arbitrary commands and write product files. A git shell alias can execute a command, and `herdr pane run` starts a shell outside the coordinator's guard. Dispatch starts builders. Land runs the configured checks and moves the shared checkout.
