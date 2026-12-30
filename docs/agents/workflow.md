# Workflow

How work moves from the captain's queue to main. Words are defined in `GLOSSARY.md`, if the repo has one; staffing is in [staffing-guide.md](../../kit/docs/agents/staffing-guide.md); ticket format is in [issue-tracker.md](issue-tracker.md); session carry-over is in [handoffs.md](handoffs.md).

## The flow

Use the navigator start command printed by setup. Some adapters prepare session permissions in a dedicated folder. Resolve card and ticket paths from the repository root named in the prompt.

The steps below follow one ticket, which the navigator keeps. With two or more tickets, the navigator names the plan's weakest spot and price, follows the captain's decision, starts a helmsman and ends its turn; the helmsman then runs steps 4 to 11 for each. The navigator's duties are on its [card](../../kit/docs/agents/roles/navigator.md).

1. **Vision.** The captain writes the vision first ([vision-guide.md](vision-guide.md)). Every role works toward it.
2. **Queue.** The captain keeps the queue ordered. Why: the navigator picks what is next from the order and never has to guess priority.
3. **Pick.** The navigator takes the first ticket in the queue that is `ready-for-agent` and has every `Blocked by:` ticket `done`. A ticket with an open question is parked (`needs-info`) and skipped.
4. **Brief.** The navigator, or the helmsman in a wave, writes a brief: "You are the <role>: read your card", the ticket path, and only what the card does not already say. A fix brief may add work but never narrows an acceptance box. Why: one home per rule, so the brief cannot contradict the card. Keep briefs in the repo (or the handoffs folder), never only in a temp folder a harness may clean up.
5. **Dispatch.** The navigator, or the helmsman in a wave, runs `dispatch` with a role and a ticket. It reads the staffing row, starts the nakama through its harness adapter in a labeled pane of a Herdr workspace it never guesses, and fails with a clear message if it cannot tell the workspace. `dispatch --check` says whether a row can start. Why a single start path: the staffing file and the pane label then say who has which ticket, so there are no claims to keep. Start each shipwright with `--worktree <branch> --cwd <new-folder>`. Give later calls on the ticket the same `--cwd`, without `--worktree`. A harness that needs a clone takes `--clone`.
6. **Build.** The shipwright builds one ticket on its own branch, test-first, and runs the check command. One ticket per shipwright, one branch per ticket.
7. **Test.** For a ticket that changes how the running app behaves, the navigator or helmsman starts the sniper, or the shipwright calls it, before review. The sniper checks the shipwright's branch against the running app from outside the code, in the shipwright's worktree (read-only; it stays until the reviews pass), and links one artifact (a log or a screenshot) per behaviour it checked. Who may call it, and how a skipped check is logged, is in the [roles README](../../kit/docs/agents/roles/README.md#shared-rules); a docs-only ticket skips this step. Why: the one who builds is not the one who says it works.
8. **Review.** The swordsman reviews the branch independently. Prefer a different provider when available, or a different model on the same provider, to catch mistakes the shipwright may miss. The captain may choose the same model for both roles. The staffing check prints a warning when the roles share a provider. A shipwright never approves its own build.
9. **Report.** Every nakama reports through the ticket file (a dated comment under `## Comments`) or a handoff, and ends with a `DONE` or `NEEDS` line naming its harness and model (a swordsman's `DONE` line is `PASS <sha>` or `FAIL <sha>`, the head it reviewed, which `land` reads). Why: the captain can then tell which staffing works.
10. **Land.** The navigator (or the helmsman, in a wave) lands the finished branch with `land <branch>`: rebase on a throwaway branch, run the check command, push the checked commit to main (fast-forward only), then fast-forward the shared checkout. It refuses a diverged or already-rebased branch, a dirty tree and a failing check, and says the rule and the fix. `land` never force pushes. Two lands of different branches may run at once in one checkout: origin decides which goes first, and the other rebases, runs the check again and lands after it. Why: the shared working tree moves only after origin took the push, so a land that loses never leaves it half-moved.
11. **Done.** The navigator or helmsman sets the ticket's `Status:` under [Done bookkeeping](../../kit/docs/agents/roles/README.md#shared-rules). Commit only the status, spec table and checkbox edits allowed there. Check the captain's push decision in the handoff. Ask for approval again unless the yes covers this push (remote, branch and every commit) by the push rule in the [role cards' shared rules](../../kit/docs/agents/roles/README.md#shared-rules). On a yes, give the captain `git push origin main` to run (use the configured branch name in place of `main`) after checking that only the intended commits will go up. After a no, keep the commit local and tell the captain the next `land` is blocked until the push. Why: bookkeeping happens once, at merge, so shipwrights never race on the shared table.

After a rebase conflict, follow the commands printed by `land` in the clean ticket worktree. Save the backup tag first, then follow the printed steps, resolve each conflict, and read the printed list of files before the review. For a pushed ticket, only the operator may update that ticket branch with the printed `--force-with-lease` command. Its lease names the exact origin commit that `land` checked. If it fails, stop and inspect the remote changes with the navigator. Never force push main. Record a new full swordsman review of the rebased head before retrying `land` from the shared checkout.

`land` checks for looser permissions in the settings files the adapters on origin main name in `settings.target` and `settings.personal.file`. It also refuses a branch that drops or loosens an adapter’s declaration of those files. Changes that loosen those permissions go through a pull request the captain merges.

## Day one

The first session of a repo that just installed the kit. The installer sets up the files and the commit hook. The first-session skill `navigator-start` holds the steps and runs them with the captain, in the navigator's seat. Every step is safe to run again: a re-run re-proposes and never re-writes what the captain has already accepted.

The order depends on the stage, set in the [Stages](#stages) section: a new repo skips the survey. An unset stage is treated as `established`.

## Stages

The stage is set at the first session (see Day one) and changes the defaults below. Nothing else about the flow changes.

- **`new`:** no survey; the grill follows the machine facts. With no code yet, the kit self-check is the check command until the first ticket adds a real one; a repo with code uses its own. Light risk defaults: the navigator marks a ticket risky only on the existing rules.
- **`established`:** the survey first, then the grill from its map. The repo's own check is found and run once, with the captain's consent. Normal risk defaults.
- **`live`:** the first release has no live-app guards; they come later. Until then, `live` behaves as `established`.
- **Unset:** behaves as `established` until the first-session skill has asked.

## Waves, calls and fix rounds

- **Wave.** Two or more tickets the navigator picked and one runner, a helmsman, carries together through dispatch, merge and ticket status. Tickets that do not touch the same files are built at the same time; the rest wait their turn. The navigator or captain starts the helmsman; a single ticket stays with the navigator. The helmsman may halt a wave; the plan and the decisions stay with the navigator.
- **Call.** One nakama asking another for a job. State the outcome wanted and a file pointer, in one or two lines, and leave the method to the callee. The callee answers with `DONE` or `NEEDS` plus a file reference. `NEEDS` returns upward to the caller and is never a call. How a nakama pushes back on an order is the [Push back rule](../../kit/docs/agents/roles/README.md#calls). Where a call is the default, and how a skip is recorded, is the call sheet in the same [Calls section](../../kit/docs/agents/roles/README.md#calls). Who may call whom is the `calls` section of [staffing.json](../../kit/docs/agents/staffing.json); the shared rules are in [roles/README.md](../../kit/docs/agents/roles/README.md). Why: how the work was done is checked at the gates (tests, review before merge), so briefs stay short.
- **First review.** Review the whole diff on the assigned axis and list every blocker you can find.
- **Later reviews.** Check each earlier blocker and test what the fixes could have broken. Report each fix checked and its result. Block only on unresolved blockers, regressions caused by the fix, or problems that would break the product or lose data. Report old minor problems as notes. Keep all other nonblocking findings in the notes too. Count only blockers on a FAIL. The same limits apply when a rebase requires reading the full diff.
- **Fix rounds.** A ticket gets at most 3. The navigator or helmsman writes a dated line under the ticket's `## Comments` each time it sends a fix back (for example `2026-12-11: fix round 1, <reason>`). After a second failed review the doctor diagnoses before anyone changes code; rounds 2 and 3 work from the diagnosis, each followed by a review of that fix. If the doctor says the ticket should be rebuilt or shrunk, the navigator decides before more work starts.
- **Out of rounds.** When the review after the third fix round fails, park the ticket. The navigator or helmsman writes an `Open question (captain):` line on it with three choices, each with its price: shrink it, drop it or pay for another round. The rest of the wave goes on without waiting for the answer. Another round is one only the captain can approve: it goes to the same shipwright and needs a fresh swordsman PASS on the exact head before landing. If that review fails, park the ticket again. The navigator records any scope change on the ticket before work resumes.
- **Rejected work re-enters through a fresh review.** A fix does not skip the swordsman.

## Open questions

A nakama that needs the captain writes one `Open question (captain):` line in the ticket with its recommended answer and sets the ticket's `Status:` and its row in the spec's ticket table to `needs-info` (format in [issue-tracker.md](issue-tracker.md)). The ticket is parked until the captain answers. Ask only when all three hold: the captain would notice the answer, nothing in the vision, glossary or spec settles it, and it is hard to walk back. Otherwise decide from the closest existing pattern and log one `Decided without the captain:` line under `## Comments`. Why: over-asking is the largest source of interventions.

## Rules and their reasons

- **Keep the queue ordered.** Captain's job; see step 2.
- **Check the clock before claiming a time.** Read the system clock for any time, date or duration you state; never reason it out from memory. Why: a stale guess in a report or a ticket comment misleads the next reader.
- **Claim on a change of state, and sparingly.** Report your own state with `node scripts/crew-status.mjs <state>` when it changes, not on a schedule, and end the turn after `needs-decision` or `blocked`. Why: a claim file nobody trims grows without bound, a nakama asked to report burns the turn the board needed, and one that stops without saying why is a stalled crewmate the board cannot see.
- **A refusal seen twice becomes a check.** When the same refusal or failure hits twice, add a check for it to the adopter's check command, so the third time never reaches a reviewer.
- **Reports name harness and model.** The staffing file is a plan until a run confirms what ran.
- **Refer to plans and tickets by name, not by queue position.** Positions change; names do not.
- **Check carried to-dos against the repo before passing them on.** A dated handoff is a record, and a stale item gets repeated otherwise.
- **Product first.** A session builds no new tooling unless a failure blocks the ticket. Log the failure as an intervention; file a ticket once the same kind recurs.
- **One shell command per call, in the shape the harness allows.** Refused command shapes cost interventions.

## Suite tests and review evidence

- **Suite tests.** A ticket that adds tests to the repo's own test suite must register them in the check command in the same branch. Otherwise the next landing could pass without running those tests.
- **One-off checks.** When a ticket asks for a one-off runtime or browser check, record the command and its output on the ticket as evidence. Reviewers judge whether the evidence shows what the ticket asks for. A reviewer can require registration of this check in the check command only when the ticket calls for it.
- **User waivers.** Count a waiver only when a dated line on the ticket records the user's waiver of a named finding. Apply it only to that finding. Treat an agent's `Decided without the captain:` line as a decision record only.

## Scope

One captain with one navigator per repo. Several captains, each with their own crew and navigator, are a v2 question.
