# Wave brief: <WAVE-ID> (<TICKETS-SHORT>), <DATE>

Template for the brief the navigator or the captain writes to start a helmsman's wave. Copy it to `.git/briefs/wave-<WAVE-ID>-helmsman.md`, or, where your harness refuses that folder, to `docs/plans/<feature>/wave-<WAVE-ID>-helmsman.md` (leave it uncommitted). Then replace every `<…>`, delete the notes in this paragraph and the lines that do not apply, and keep every standing order below written out in full. Never write "as last wave" or "same as before": a pointer carries rules, not orders, and the wave-end orders are the ones that get dropped.

Placeholders:

- `<WAVE-ID>`: a short id for the wave, used in the brief's file name.
- `<TICKETS-SHORT>`: the ticket numbers in a few words, such as `tickets 12-14`.
- `<DATE>`: the wave's start date, `YYYY-MM-DD`.
- `<RUNG>`: the helmsman's rung (trial, supervised, standard or trusted).
- `<WORKSPACE>`: the Herdr workspace the wave runs in.
- `<PROTECTED-TABS>`: the tabs the helmsman must never touch, by label.
- `<STATUS-FILE-PATH>`: where the helmsman keeps the wave's status file. Where the harness refuses writes outside the plans folder, it must be under `docs/plans/<feature>/`, and so must the briefs you write. Leave them uncommitted.
- `<WORK-UNTIL>`: the stop time the captain set.
- `<WIKI-FILE>`: the wiki file the musician writes the wave's entry in. If the captain has set no wiki, delete this and put the entry in the handoff.
- `<TURN-SLICE>`: the number of turns each callee gets out of yours, such as `40`.
- `<TURN-FLOOR>`: the fewest turns worth giving a callee, such as `10`. Below it, follow the turn slice rule below.
- `<docs/plans/<feature>/issues/NN-<slug>.md>`, `<risky: reason | not risky>` and the other `<…>` in the Tickets section: the ticket's path and your note on it; the first paragraph under Tickets and Risk notes says what goes there. Replace or delete each.
- `<role>` in `private/personas/<role>.md`: the role's name, as in the roles list under Voices. Not filled in by the writer.
- `<NN>` in `ticket-<NN>`: the ticket's number, as in `ticket-47`. Not filled in by the writer.
- `<agent>`: the pane's agent name, `<what>-<who>` (the name `herdr agent wait` takes and the transcript file is named after), not the pane label `<who> · <model>`. Not filled in by the writer.
- `<what>`, `<pane>` and `<git dir>` in the wave-end orders: not filled in by the writer; the helmsman reads them as the wave-end order explains them.
- `<your name>` in the last line: not filled in by the writer; it is the name printed in the helmsman's own start prompt.
- `<one line>` and `<question>` in the last line: not filled in by the writer; the helmsman writes them.

You are the helmsman, at the `<RUNG>` rung. Read your card at `docs/agents/roles/helmsman.md` and the roles README. Workspace `<WORKSPACE>`. Never touch these tabs: `<PROTECTED-TABS>`.

## Tickets

<One line per ticket: path, then risky or not, with the reason. Say which run side by side and which wait on another landing. A ticket that is risky (guardrail, `land`, `dispatch`, an adapter, a one-way door) is scouted first.>

- `<docs/plans/<feature>/issues/NN-<slug>.md>`: <risky: reason | not risky>. <blocked by / runs beside …>

## Risk notes

<Anything the navigator or captain already knows that the crew would otherwise find late: a file two tickets both touch, a lesson from the last wave, a decision the captain made today. Delete the section if there is none.>

- Before the wave, run `node scripts/check-freshness.mjs docs/plans/<feature>` for every plan whose tickets are older than a few days; give the hits to the archaeologist with the 'For the reader' list, and fix or reorder the tickets before the first call. Where the harness refuses this script, the writer of the brief runs it. Where the writer is refused it too, the captain runs it.

## Standing orders (all of them apply; none is optional)

1. **Staffing.** For each ticket: the shipwright builds, the swordsman reviews independently (prefer another provider or model when available and respect the captain's choice), the sniper tests it on real panes, and you land it with `land`. Start each builder with `--worktree <branch> --cwd <new-folder>`. Give later calls on the ticket the same `--cwd`, without `--worktree`. A harness that needs a clone takes `--clone`. A risky ticket is scouted first: the sniper writes a dated risk note under the ticket's `## Comments` before the shipwright starts. A ticket you do not scout or test gets a dated one-line reason under its `## Comments`. When a check fails and the shipwright cannot name the cause in one line, or a check both passes and fails on the same head (a flake), call the doctor to diagnose before any fix round; the diagnosis does not use up a fix round.
2. **Real panes.** Snipers write only their artifacts, in the folder the brief names. Test dispatch and Herdr behaviour on real panes; simulate only what cannot be run.
3. **Done lines.** Every nakama signs its done line with the name `dispatch` printed in its start prompt (the `--name`, else `ticket-<NN>`), exactly as printed, never the bare role name. Put that name in each callee's brief. Check this when you read a done line, and send it back if it is wrong.
4. **Logging results.** `--log-result` closes the open call of the crew member that signed the done line, so log each line as signed. When it cannot tell which call is meant, it writes nothing and lists the open calls: add `--name <agent name>` ("Which call a result closes" in `docs/agents/dispatch.md`). Read each pane's token footer and write it into the status file BEFORE logging its result, because logging closes the pane. If you cannot read it, write "not readable".
5. **Status file: `<STATUS-FILE-PATH>`.** Update it after every call, not only at the start: ticket, status, who works it, each callee's result with outcome and open decisions first, fix-round lines, tokens, and every push-back with its verbatim `NEEDS` line and what you did with it. Where your harness refuses writes outside the plans folder, keep the briefs you write in `docs/plans/<feature>/` too, uncommitted.
6. **Waits are reactive.** Wait for a pane's done line or an event. The caller waits with `herdr agent wait <agent>` and no `--until` (`--until idle` never matches `done`), and does not run a timer to poll.
7. **Fix rounds.** Allow at most 3 fix rounds per ticket. Count each as a dated line under the ticket's `## Comments` when work goes back, and send it back to the same shipwright. After a second failed review the doctor diagnoses before anyone changes code, and rounds 2 and 3 work from the diagnosis. If the doctor says to rebuild or shrink the ticket, tell the navigator in the status file and send no fix for it until the navigator answers. Rejected work re-enters through a fresh review, which may read only the commits since the last review. When the work is still rejected after 3 fix rounds, park the ticket with an `Open question (captain):` line that prices three choices (shrink it, drop it or pay for another round), put it in the status file, and go on with the rest of the wave.
8. **Turn slice.** You give each callee `<TURN-SLICE>` turns out of your own, state the slice in its brief and log it. Nothing enforces it. Below `<TURN-FLOOR>` turns, ask for more or return `NEEDS`. You may do the work yourself only if it is your own job or has no listed role. Tell each callee that if it runs out of turns it returns `NEEDS` and writes its partial state to a file, and read that file before you re-dispatch.
9. **Call log.** Every call, subagent calls included, goes through `dispatch` or `dispatch --log-result`.
10. **Work until** `<WORK-UNTIL>`, or until every ticket has landed, or until you hit a `NEEDS` you cannot settle.

## Wave end: do all of these, in this order

1. **The cook.** Call the cook. Transcripts live in the git common directory's `transcripts/` folder (find the directory with `git rev-parse --git-common-dir`), one subfolder per `<what>` (the first word of the pane's agent name, the part before the first hyphen), file `transcripts/<what>/<agent>.txt`, where `<agent>` is the pane's agent name `<what>-<who>` as `dispatch` logs it, not the pane label. `dispatch --log-result` saves a pane's text there (2000 lines, `--source recent-unwrapped`) only when the `transcripts/` folder exists, so create it (`mkdir <git dir>/transcripts`, where `<git dir>` is the output of `git rev-parse --git-common-dir`) before the first result is logged. Where the harness refuses `mkdir`, the writer of the brief creates the folder before the wave starts. Where the writer is refused it too, the captain creates it, also before the wave starts. `--keep-pane` saves nothing. The cook saves by hand only a pane that is still open when it runs (`<pane>` is that pane's id): make the subfolder first, then `herdr pane read <pane> --source recent-unwrapped --lines 2000 > <git dir>/transcripts/<what>/<agent>.txt`. Stdout alone is not a saved transcript. Keep every transcript. Only then close panes whose call is closed and whose branch landed, and remove only worktrees whose branch landed. List every pane or worktree left alone, and why. List the saved transcript files in the status file.
2. **The musician.** Call the musician to write the handoff and the wave's entry in `<WIKI-FILE>` (with no wiki set, in the handoff). The entry holds shas, verdicts, fix rounds, push-backs and the token figures from the status file.
3. **The status file.** Bring `<STATUS-FILE-PATH>` up to date: every ticket's final state, the landed shas, and a verdict if the wave needs more crew or should stop and regroup.
4. **Report.** Your last line is the done line below.

If you skip a wave-end step, write a dated one-line reason in the handoff (the roles README "Skips outside a ticket" rule: no ticket exists to carry it, and the next session reads the handoff first), and in the status file too. Never skip silently.

## Voices

If a private persona file exists for a role (`private/personas/<role>.md`), paste that role's `Voice:` line into the brief you write for it, followed by this permission line, word for word:

`Talk this way in your report prose and pane chat. Done lines, commits and ticket comments stay plain.`

Paste the line yourself; do not write "read your persona file". The voice lines are private: never copy them into this template or any committed file. If no persona file exists, leave the voice out. Roles: helmsman, shipwright, swordsman, sniper, cook, musician.

## Push back

Push back by the roles README ("Push back" under Calls).

End with exactly one line: `DONE helmsman <your name>: <one line>` or `NEEDS helmsman <your name>: <question>`. Your name is the one printed in your start prompt, exactly as printed.
