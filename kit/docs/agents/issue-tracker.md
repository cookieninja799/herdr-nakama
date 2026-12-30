# Issue tracker: Local Markdown

Check `plans_dir` in `.nakama.conf` for the plans folder. If `plans_dir` is unset, use `docs/plans`.

## Layout

Create one folder per feature under the plans folder. With `plans_dir=docs/crew-plans`, a feature called `example` has these files.

- Write the plan in `docs/crew-plans/example/spec.md`.
- Put one file per ticket in `docs/crew-plans/example/issues/`. Name each file `<NN>-<slug>.md`, starting with `01`.

## Ticket conventions

- **Status line:** Record the ticket's status near the top of the file as `**Status:** <status>` (or `Status: <status>`).
  - Valid status words are the five triage labels in `docs/agents/triage-labels.md` (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) plus `done` (set when a ticket is finished).
  - The plan check reads only the **first word** of the status line, so notes after it are allowed (for example: `**Status:** done (2026-11-20, on branch t-05)`).
- **Blocking edges:** Record prerequisites near the top of the ticket as `**Blocked by:** 01, 02` (or `None`). A ticket cannot start until every ticket it lists is `done`.
- **Owns:** List every file the ticket may change, its tests included, near the top of the ticket as `**Owns (edit only these):**`, each path in backticks. Write the label exactly so, bold, at the start of a line, or the plan check does not see the list. Without it, each tracked file the ticket names under `## What to do` or in an acceptance box draws a `box-outside-owns` warning.
- **Owns overlap:** The plan check warns (exit code unchanged) when two open tickets that neither block the other list the same path under `**Owns (edit only these):**` — across plans too, and across branch plans named by `--branch <ref>` or found by `--open-plans`. To record the share, write `**Overlap:** <plan> NN, ...` (or `None`) near the top of the ticket; either way, sequence them by hand or accept the overlap.
- **Comments:** Append progress notes and review comments to the bottom of the ticket under a `## Comments` heading.
- **Open question:** To ask the captain something, write one line that starts `Open question (captain):`, then the question and your recommended answer. Set the ticket's `Status:` and its row in the spec's ticket table to `needs-info` while it waits.
  - The line must start the line. Allowed starts: the plain form, indented, after a list marker (`-`, `*`, `+` or `1.`), or in bold as `**Open question (captain):**`. A mention in the middle of a sentence does not count.
  - When the captain answers, rewrite the line as `Answered (captain, YYYY-MM-DD): <answer>` and set the ticket back to `ready-for-agent`.
  - An answered line is never flagged. An open question on any ticket whose status is not `needs-info` is flagged by the plan check.

## Ticket example

A short ticket that passes the plan check with no warning:

```markdown
# 01: Add a multiply function

**Status:** ready-for-agent

**Blocked by:** None

**Owns (edit only these):** `src/math.mjs`, `test/math.test.mjs`

## What to do

Add `multiply(a, b)` to `src/math.mjs`, with a test in `test/math.test.mjs`.

## Done when

- [ ] `multiply(2, 3)` returns 6 (a test in `test/math.test.mjs` asserts it)
- [ ] `npm test` passes
```

## Spec ticket table

Each `spec.md` includes a ticket table with `#` and `Status` columns and links to `issues/<NN>-<slug>.md` that mirror each ticket's status word:

```markdown
## Tickets

| # | Ticket | Status |
| - | ------ | ------ |
| 01 | [First slice](issues/01-first-slice.md) | ready-for-agent |
```

## Queue order

The captain's order comes first; the newest navigator handoff carries it. Where it is silent, take one plan's tickets in the row order of its spec's ticket table. Between plans with no order given, ask the captain.

## Plan check

Self-check and the pre-commit hook read `plans_dir`. The standalone checker defaults to `docs/plans` even when you set another folder. With `plans_dir=docs/crew-plans`, run `node scripts/check-plans.mjs . docs/crew-plans` from the repo root.

The full command is `node scripts/check-plans.mjs [repo-root] [plans-folder] [--branch <ref>]... [--open-plans]`. In the kit's own source tree, use `node kit/scripts/check-plans.mjs` with the same arguments. The checker flags the following problems.

- a ticket with no status line (`missing-status`)
- an unknown status word in a ticket or spec table (`unknown-status`)
- a ticket whose status disagrees with its row in `spec.md` (`status-mismatch`)
- a ticket with no row in `spec.md` (`missing-row`)
- a row in `spec.md` whose ticket file does not exist (`missing-ticket`)
- an open question line on a ticket whose status is not `needs-info` (`open-question`)

It also prints warnings that never change the exit code: an `owns-overlap` for two open unordered tickets sharing an Owns path, in one plan or across plans (with `--branch <ref>` or `--open-plans`, plan files of unmerged branches are read with `git ls-tree` / `git show`, never checked out, and join the comparison), and a `test-outside-owns` for a ticket that owns a non-test file which a file under `test/` references by path or name while no open ticket owns that test file — the check command may not pass without editing it.
A `box-outside-owns` warning flags an open ticket whose acceptance boxes, Evidence or What to do section names a tracked path outside Owns or quotes text found only outside Owns (mark a reference path with `(read only)` to exempt it).

The pre-commit hook runs this check and blocks the commit on a finding, or when the check itself breaks. Known limit: if the last line of the check's output is longer than Node's longest string (about 512 MiB), the hook stops with `ERR_STRING_TOO_LONG` before it prints the check's error or a Fix line. Git still refuses the commit. Run the check by hand to see its error.

The hook's checks read the working tree, so it refuses a commit while a tracked file there differs from what the commit holds, and names the files. It looks again after the check command, and also refuses when what is staged changed meanwhile, because a check that fixes files, even one that stages its fix, passes on something other than what was staged. Untracked files do not count as such a difference: the hook's pass line names them, because a check can pass only thanks to a file the commit leaves out. The plan check is separate and reads the plan files as they are on disk, so an untracked, malformed plan file still blocks, through the plan check. With no `check_command`, only files in the plans folder count, and untracked files are not named. Known limit: the hook sees what `git status` shows, so not ignored files, nor files marked `assume-unchanged` or `skip-worktree`.

## Freshness check

Run `node scripts/check-freshness.mjs <ticket-file | plan-folder> [--base <ref>]` (in the kit's own source tree: `node kit/scripts/check-freshness.mjs`) before a wave whose tickets are older than a few days. Given a plan folder it checks every ticket that is not `done` or `wontfix`. It reads the repo at `--base` (default `HEAD`) and prints one line per hit: a named path that is missing (and not marked `new`), a backticked name found in no tracked file at the base ref other than Markdown (so a ticket's own text never counts), a `file:line` citation past the end of the file, an Owns file with commits since the ticket's last commit, a `Blocked by` ticket that is not `done`, an Owns file shared with another open ticket, and a new manifest whose number is already taken. A last section, "For the reader", lists the Owns files that changed and the sentences that make claims about behaviour; give it to the archaeologist with the hits. A hit is a question, not a verdict: the exit code is 0 whatever it finds, and non-zero only for a bad argument.

## When a skill says "publish to the issue tracker"

Create the ticket file in the feature's `issues/` folder under the [layout above](#layout). Add the ticket's row to `spec.md`'s ticket table after the last row, in the same commit as the ticket file; a ticket with no row is flagged by the plan check as `missing-row`.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The captain or navigator will normally pass the path or the ticket number directly.

## Wayfinding operations

Used by `/wayfinder`. Paths below are relative to the plans folder. The **map** is a file with one **child** file per ticket.

- **Map**: `<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
- **Child ticket**: `<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line uses the words above, `Status: ready-for-agent` on a new ticket.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `done`.
- **Frontier**: scan `<effort>/issues/` for files that are open (neither `done` nor `wontfix`), unblocked, and unclaimed (no `Claimed by:` line); first by number wins.
- **Claim**: add a `Claimed by: <name>` line near the top and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `Status: done`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
- **Research branch**: the `/wayfinder` research step says to push it. Ask before you push it, by the push rule in the role cards' shared rules. Say so in each research subagent's prompt: it leaves the branch local, and the session that started it asks.

<!-- Adapted from skills/engineering/setup-matt-pocock-skills/issue-tracker-local.md in https://github.com/mattpocock/skills MIT License Copyright (c) 2026 Matt Pocock Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. -->
