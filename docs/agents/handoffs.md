# Handoffs

A handoff carries work from one session to another: a dated file the next session reads cold. Flow context is in [workflow.md](workflow.md).

## Where they live

Handoffs go in a git-ignored folder of the adopting repo, by default `private/handoffs/`. Add `private/` to `.gitignore`. Why private: they carry session detail and personal context that must not reach a shared repo. If a handoff must travel between machines, copy it deliberately.

One exception: a navigator or helmsman under the kit's `coordinate` sandbox that cannot write to `private/handoffs/` writes to `<git common dir>/handoffs/` instead, and creates that folder if it is missing. Every other session keeps `private/handoffs/`. `git -C <repo root> rev-parse --git-common-dir` prints the Git directory; a relative answer counts from the repo root. Do not widen the sandbox for a handoff. Where the harness refuses that folder too, have the musician write the handoff from text the manager dictates, or put its text in the report.

## When to write one

- A session is ending with work in flight (a branch not landed, a ticket half built).
- A session other than a manager's runs long and the next step is a fresh one. Order at the boundary: commit, then the handoff.
- The helmsman hands over at about 180k tokens of context and does not run on past it. Order: push, then retro, then handoff. Push only on a yes you already hold that names the branches and the remote, never main, and covers every commit the push would send up, by the push rule in the role cards' shared rules; do not ask the captain yourself. Without such a yes, after a no, or with no answer, keep the branches local and list them in the handoff. Why: pushed work is safe on the remote first, the lessons are written while the session still holds them, and the handoff is the last thing the successor reads. A manager leaves no background agent of its own running at handover; panes survive it.
- At the end of each turn, the helmsman runs `node scripts/context-size.mjs` (in the kit checkout, `node kit/scripts/context-size.mjs`). It shows the size and warns once at or above the mark. A reading below the mark resets the warning. If the model's window is not well above 180k, choose a lower mark and pass it: `node scripts/context-size.mjs --mark 90000`. If the size is unavailable, follow the written rule above. The navigator skips this check and stays on through compaction.
- The navigator hands the crew to a new navigator session.

Not for a finished ticket: that report goes in the ticket's `## Comments`.

## Replacing a full helmsman

The full helmsman signs `NEEDS helmsman <name>: relieve me, handoff <path>` and stops. Whoever started it then runs one command, from its own pane and the repo root, with the script path written as "The guarded start line" in the kit's `dispatch.md` says:

```bash
node scripts/dispatch.mjs helmsman <ticket> --relieve <old agent> --handoff <path> --caller navigator
```

`<ticket>` is the brief or ticket the old one was started on, `<old agent>` is the agent name `dispatch` printed for it, `<path>` is the path exactly as the helmsman signed it, and `--caller` is whoever started it. Add `--brief` with the wave's brief if there is one, and `--dry-run` first to see the plan.

The command starts the successor on standby, with the handoff in its brief but no wave yet. Once the successor has answered from that brief, the command saves the old helmsman's text, closes its pane, sees that it is gone, and only then gives the successor the wave. Do not close, start or log either of them by hand. Allow it 3 minutes. Two helmsman sessions can be open for up to about 90 seconds; only the old one has the wave.

- **It fails:** do what its last line says. A successor that cannot log in, has no quota or crashes leaves the old pane open. Without a handoff, nothing is closed or started.
- **The handoff was wrong or missing:** correct the file at the signed path, or have the old helmsman sign the new path, and run the command again. The successor gets the corrected text.
- **It has already worked:** a second call is refused and changes nothing.
- **The helmsman runs on another machine:** copy the handoff here first, to the same path from the repo root. At the default limit of one pane per model there, the command is refused; "Relieving a helmsman" in the kit's `dispatch.md` says what to do.
- **In any doubt:** stop and tell the captain.

## Naming

`YYYY-MM-DD-<topic>.md`, for example `2026-12-05-navigator.md`. The receiving session looks in both folders and reads the newest file ending in `-<topic>.md`: the later date in the name, or on the same date the file changed last. If today's name is taken, put the time before the topic: `2026-12-05-1540-navigator.md`.

## Format

Sections, in this order:

- **Goal:** what the next session must achieve, in a sentence or two.
- **State:** branch and commit to start from, and anything in flight (open branches, running panes). For every ticket in flight: the state you read and where you read it from, one of a `DONE` line, a commit sha, or "not checked". Add the read route for every machine a pane runs on: `herdr --machine <label> agent list` and `herdr --machine <label> agent read <pane>`. A navigator adds the captain's queue order, its own pane id (`HERDR_PANE_ID`, or "none") and its machine, named as in `docs/agents/environments.md`.
- **Done:** what is finished, with links to commits and tickets.
- **Retro:** what went wrong and the lesson, one line each, or "none". The retro has no other file.
- **To do:** the steps, in order, as the next session will run them.
- **Bring back:** what the next session must commit or report, and where it goes.
- **Rules:** what not to touch, and which rules apply.

The last line is `Interventions:` and counts where the captain had to step in this session, for example `Interventions: staffing 1 · guidance 0 · product 2 · reserved 0`. Staffing is a decision the crew could have made itself (who runs on what, an approval prompt, a nudge). Guidance is a new kind of call, written into a rule or card so the next one is the crew's. Product is what a feature should do. Reserved is the captain's by rule (money, a new staffing rung). Add one bullet per staffing, guidance or reserved call. Why: the count is the one measure of whether the crew runs without the captain, and a missing line is a gap in it.

## Ending a navigator session

When the captain ends the session:

1. Ask once before you push, naming each ticket branch with unlanded commits, its head commit and the remote, never main. On a yes, push them and record in the handoff what went up, by commit and remote. On a no, or with nobody there to answer, keep them local and list them in the handoff. The push rule in the role cards' shared rules says what a yes covers, a standing one included.
2. Write the handoff yourself, the **Retro** lines first; where the harness refuses the folder, follow the exception in [Where they live](#where-they-live).
3. End your own background agents. Leave the helmsman's and the crew's panes open.
4. Give the captain the handoff's path and the command that starts the next session.

## Taking over as navigator

Do this before you dispatch or land anything.

- Look up the pane id from the handoff in `herdr agent list`. If it is your own pane, or no agent in this repo's folder holds it, the old session is over: go on.
- If it is still open, ask the captain to close it, and wait for the answer.
- If the handoff names no pane, or another machine, ask the captain whether that session is closed. With no handoff at all, go on.
- The helmsman and the crew it left keep running: never stop one. Their results go to the old pane, so start your own wait on each open call.

Why: two navigators on one queue dispatch the same ticket twice.

## After the fact

A dated handoff is a record. Check every item against the repo before acting on it, and leave old handoffs in place. A manager's successor verifies each carried item against the repo (branch, sha, ticket `Status:`) before repeating it to anyone or acting on it; a "not checked" item is checked before use. A new navigator then follows [Taking over as navigator](#taking-over-as-navigator). A helmsman's successor whose first message says `started as <name>` was started by `dispatch`, and [the command above](#replacing-a-full-helmsman) closes the old helmsman before it gives the successor the wave. That successor lists panes and closes nothing: if the old helmsman is still listed, it dispatches and lands nothing and returns `NEEDS`. A successor without those words was started by hand: it lists panes, finds the previous helmsman's, and stops it before it dispatches or lands anything. Why: two helmsmen on one wave dispatch the same ticket twice. If one turned out wrong, add a short note at the bottom instead of editing it.
