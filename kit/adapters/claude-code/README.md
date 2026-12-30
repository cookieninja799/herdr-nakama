# Claude Code adapter

Fills the [adapter contract](../../adapter-contract.md) for Claude Code (`claude`).

## Crew panes

The swordsman (`review`) and archaeologist (`read-only`) start with `--add-dir {claimFolder} --disallowedTools Edit Write NotebookEdit Workflow ScheduleWakeup AskUserQuestion ListAgents ReportFindings Artifact ArtifactComments ArtifactData ArtifactCheck mcp__*`. The `build` and `coordinate` tool sets add no flags.

Past the edit tools, the list drops tools a reviewer has no use for, so their definitions are not re-read on every turn. A reviewer asks through its `NEEDS` line, not a dialog. `Agent`, `Bash`, `Read` and `Skill` stay.

`mcp__*` removes every MCP tool, your project's own servers included. If a review needs one, change both sets in `docs/agents/adapters/claude-code/adapter.json` (`kit/adapters/…` in the kit's own repo): take `mcp__*` out, which brings back every MCP server's tools. (Flag behaviour: https://code.claude.com/docs/en/cli-reference; checked on 2.1.357, 2026-12-23.)

**Bash can still write files.** No sandbox is on unless you enabled one.

A subagent started from such a pane gets no Edit, Write or NotebookEdit either (checked on a real pane, Claude Code v2.1.354, 2026-12-21).

In crew panes, the kit’s status line replaces yours and shows the pane’s context count.

**Crew panes start without your claude.ai connectors** (mail, calendar, drive and so on): the settings file `dispatch` passes sets `disableClaudeAiConnectors`. Your own sessions keep them. To turn them back on, remove `disableClaudeAiConnectors` from `scripts/adapters/claude-code/statusline-settings.json` (`kit/adapters/…` in the kit's own repo). Setting it to `false` in your user settings does not help, because Claude Code honors `true` from any settings file. (Headless runs, 2.1.357, 2026-12-23; https://code.claude.com/docs/en/mcp and https://code.claude.com/docs/en/settings)

**Crew panes start with `/auto-mode-setup` off**: the same file sets `"skillOverrides": { "auto-mode-setup": "off" }`, because the "Teach auto mode about your environment?" box that offers it takes the keys of a line typed into the pane. Your own sessions keep the command. (Setting: https://code.claude.com/docs/en/auto-mode-config. With it, the command answers that it is disabled, 2.1.358; whether the box stays away too is not checked.)

Servers from the project's `.mcp.json` or from plugins still load in `build` and `coordinate` panes. `review` and `read-only` panes get no MCP tools from any source, connectors turned back on or not (`mcp__*`, under Crew panes).

## Writing a claim

`review` and `read-only` name the claim folder, `.git/claims` in the Git common directory, with `--add-dir`. Dispatch finds it on the pane's machine and makes it when it is missing. Edit and Write stay removed.

**This limits nothing.** Bash can already write anywhere your user can, claims included, so the flag names the folder and does not fence off the rest. With Claude Code's own sandbox turned on, a claim is not checked.

## No headless review

The adapter declares no `review-headless`, so a Claude Code review always takes a pane. Claude Code has a one-shot mode, `-p` with `--output-format json`, which prints one object that `dispatch` could read. What is missing:

- **A run that stops when the project's settings are invalid.** With `-p`, a settings file that fails validation is silently ignored (`claude --help`, 2.1.358). The project's deny list, ask rules and command-shape hook all live in `.claude/settings.json`, and the branch under review can change that file. The help ties the silence to `-p` because no error dialog is shown; what a pane does with such a file was not checked.

Checked on Claude Code 2.1.358, macOS, 2026-12-25, against a local fake API, with an empty user config. The project had the ask rule `Bash(cat *.env)`, the run used `--permission-mode dontAsk`, and the fake model asked for `cat fake.env`:

| `.claude/settings.json` | Result |
| --- | --- |
| Valid | Denied, one entry in `permission_denials`. |
| The same rule plus `"env": 5`, or cut-off JSON | The file was printed. Exit 0, no denial, empty stderr. |
| The same two broken files, also passed with `--settings .claude/settings.json` | The same: printed, exit 0, no denial. |
| The same two broken files, with a separate valid guard file passed with `--settings` | The same: the project's rule was lost. |

So a guard file from the kit could carry the kit's own rules, but not the ones a project added. Only the ask rule was tried; the deny list and the hook were not.

## After a compaction

A `SessionStart` hook for the `compact` source tells a navigator or helmsman to reread its card, the habits page and the newest notes (`compact-reminder.mjs`, in `scripts/adapters/claude-code/`, `kit/adapters/…` in the kit's own repo). The Codex adapter runs the same script.

It prints nothing for any other role, for a normal start and for a subagent, and it always exits 0, so it never blocks a session. A pane `dispatch` started is known by `NAKAMA_ROLE`. A session you started yourself is known from its transcript: `/navigator` or `/navigator-start`, the navigator skill, or a prompt that begins “You are the navigator” or “You are the helmsman”, the role's name followed by punctuation or the end of the line. Giving the session another role the same ways ends the reminder. A navigator or helmsman you started another way gets no line, and its card's own rule is all it has.

A pane marked with another role starts no script. In a linked worktree the hook runs the main checkout's copy, never the branch's own, and prints nothing when the main checkout has none. The line names the handoff folder in the shared Git directory. (Hook: https://code.claude.com/docs/en/hooks, 2026-12-26.)

## What the command guard refuses

The command-shape hook checks every Bash command Claude Code runs in the repo, in your own sessions as well as crew panes. It wants one plain command per call, so it refuses `a && b`, as well as chains with `||`, `;` or `&`, pipes other than one trailing `less`, `more`, `head` or `tail`, command substitution, heredocs, multi-line commands, subshells, `pushd`/`popd` and a second shell such as `sh -c`. It also refuses `git commit -F`, `git commit --no-verify`, `git reset --hard`, a forced `git push`, `rm -rf`, a change to `core.hooksPath` and a few like them; the header of `command-shape.mjs` (in `scripts/adapters/claude-code/`, `kit/adapters/…` in the kit's own repo) lists them.

The hook is not a security boundary. It reads the text of a command, and a program that an allowed command starts can do what the hook refuses.

## Linked worktrees

A script changed on a ticket branch should not run in another role's session before it lands. From a linked worktree, the command-shape hook and the status line run the main checkout's scripts. When the main checkout has no copy that runs, or Git does not record where it is (a bare repository, one named `.git` included, `--separate-git-dir`, a submodule), the hook refuses every Bash call and the status line is empty. The installer refuses to install or upgrade in a bare repository, a submodule or a repo with `--separate-git-dir`. If you broaden the hook's matcher, those tools get the same refusal. The same applies when a Git lookup fails in a linked worktree; a folder that is no Git repository runs its own copy.

When the hook itself does not run, the settings command prints `hook-help.txt` (beside the hook), which says how to get out. A refusal from the hook goes out twice: on stderr with exit 2, which blocks the call, and on stdout as a deny decision with the same reason, so the agent reads `PreToolUse:Bash hook error: Refused: …` (the prefix is Claude Code's). Without a decision it reads, after that prefix, the whole settings command before the reason (both seen on 2.1.358). That is still so for a refusal the command makes itself, when the guard did not run, so the command holds only a sentence for a hook that timed out or did not run. After a timeout that sentence is all you see.

Running the installer again replaces the kit's old hook command. Entries whose values or matcher you changed keep them, so two changed entries stay two. An untouched default entry beside a changed one is removed. An entry with `if`, `async: true`, `asyncRewake: true` or `args` does not block every call, so it is kept and the default stays beside it.

Claude Code runs identical hook commands once, with the later entry's options (seen on 2.1.355). So the installer puts a plain entry after every weaker copy of the kit's hook in `.claude/settings.json`, such as one with `async: true` or a `timeout` under the kit's. Both stay.

**The refusal does not survive an edit to your own Claude settings.** A copy of the kit's entry with `async: true`, a very small `timeout` or an explicit `shell`, in your user settings, the project's local settings file (the main checkout's too, in a worktree) or a `--settings` file of your own, can switch the refusal off. So can `disableAllHooks` there. The installer does not read those files, and nothing warns you.

**`"disableAllHooks": true` in the project's shared `.claude/settings.json` turns the command-shape hook off**, and the kit's status line with it. The installer keeps your value and names the key and the file under "Not in force". To turn the hook on, remove the key. The deny and ask lists are permissions, not hooks. (https://code.claude.com/docs/en/settings-reference, 2026-12-24; not checked on a real pane.)

**Not covered:**

- Claude Code reads `.claude/settings.json` from the worktree, so a branch can change its own hooks and permissions. A branch cut before this change still holds the old command.
- `dispatch` resolves the status line’s settings file from the main checkout on the pane’s machine. A command in that file can still run code from the pane’s working directory.
- A review clone (`--clone`) is its own main checkout, so it runs the branch's files.
- A hook command you edited stays, with the new one added beside it. A status-line settings file you edited is not updated.

## Fields and sources

| Field | Value | Source |
| --- | --- | --- |
| `effort` | `--effort <level>`: `low`, `medium`, `high`, `xhigh`, `max`. `CLAUDE_CODE_EFFORT_LEVEL` outranks the flag, so a row with an effort also sets it on the pane. An unknown level only warns and uses the default, so `dispatch` refuses it first. A model without the level falls back to the highest one below it. An organisation cap can still lower it. | `claude --help` and an unknown level run with `--version` (2.1.357); https://code.claude.com/docs/en/model-config; real panes, 2.1.357: “Opus 5.6 with xhigh effort” from `--effort xhigh`, and “low effort” from the same line with the variable at `low`. 2026-12-23 |
| `trust` | The folder and repository dialogs both start on “❯ No, exit”. The complete second line must say “Yes, I trust this folder” or “Yes, I trust this repository”. Send `Down Enter` only at the confirmation footer. “Allow external CLAUDE.md file imports?” is never answered: dispatch reports it as waiting. | Claude Code 2.1.354 pane captures; the imports prompt on 2.1.357. Repository trust can include the main checkout. |
| `inputBox` | `herdrAgent` `claude`; `boxLine` `^❯`; `emptyLine` `^❯\s*$`. The box row is the last row starting with `❯`, between two rules; empty, it is `❯` and a no-break space. The empty box often shows a dim suggestion (`Try "…"` in a fresh session, a next-step guess after a turn), and a cleared draft brings one back. The relay's read drops dim text before it applies `emptyLine`; Herdr's wait cannot see the dim style, so it wakes on the box row changing instead. | Real-pane check, 2026-12-20: Herdr 0.9.5, Claude Code v2.1.348, the box read empty, with a dim suggestion, with a draft, and after the draft was cleared |
| `wake` | Left out: Claude Code wakes its agent when a background task ends. A session that starts crew as the captain runs `await-relay` in the background. A navigator that passes `--caller navigator` waits with `herdr agent wait` instead, and the relay types the result into its empty input box. | [Waiting for a relayed line](../../dispatch.md#waiting-for-a-relayed-line) |
