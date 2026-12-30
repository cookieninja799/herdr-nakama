# Role cards

A **role** is one piece of the workflow. Each role has one card in this folder: its purpose, its temperament and bonds, what it is given and hands back, its rules with reasons, its skills and its rungs. A nakama fills a role from its card alone. A brief then needs only: "You are the sniper: read your card at `docs/agents/roles/sniper.md`, and here is your ticket."

Cards name no harness and no model. Which harness and model fill a role is its row in the staffing file ([staffing-guide.md](../staffing-guide.md), `staffing.json`). Each row carries a rung, and each card's **Rungs** section says what supervision the kit recommends for that role.

## Every card's sections

- Purpose
- Temperament
- Bonds
- Inputs
- Outputs
- Rules
- Skills
- Rungs

## The done line

Every role's report ends with exactly one of these lines:

```
DONE <role> <name>: <one line>
NEEDS <role> <name>: <question>
```

`<role>` is the card's file name (`sniper`, `swordsman`, ...). `<name>` is the name the role was started under: the `--name`, else `ticket-<NN>`, exactly as `dispatch` prints it in the start prompt and writes it in the call log's `name` field. `DONE` means the role's work is handed back. `NEEDS` means it stopped for its caller, with the one question that unblocks it. Example: `DONE shipwright ticket-29: 29 committed on the ticket branch, tests green`. The swordsman's line carries its verdict and the head it reviewed, because `land` reads it: `DONE swordsman <name>: PASS <sha>` or `DONE swordsman <name>: FAIL <sha>: <finding count>`; a re-review that read only the commits since an earlier review adds `since <earlier sha>` after the head.

## Guardrails

Written once. A card points here and does not restate these.

- **Only `land` puts work on `main`.** The navigator or helmsman runs it on a reviewed branch (workflow step 10). No agent merges or pushes `main` by hand. To give the captain the last look, set the navigator and helmsman rows to `supervised` and say so in the brief; `land` itself does not ask. When asking for approval, say that `land` pushes the reviewed work to `origin` and name the branch.
- **A one-way door waits for the captain's yes.** Anything that is hard to walk back, or that sets a precedent, is a product question (see Shared rules).
- **A permission prompt waits for the person who owns that agent.** An agent does not answer or dismiss an approval it was not started to handle.
- **A commit carries the captain's git identity.** Why: the history then shows who answers for the change. No check enforces this.
- **Upstream skills stay as shipped.** Why: a changed upstream skill drifts from its source and cannot be updated cleanly.

## Shared rules

A card points here for these too.

- **Checks for roles with the `build` tool set.** Run what the sandbox allows, do not ask to run anything outside it, and name each skipped check and why in your done line. If the commit hook cannot run, leave the work staged and say so in the done line. Never skip the hook. Why: the caller runs the skipped checks, and `land` runs the configured check command before landing.
- **A missing skill does not stop the work.** Any card, brief or kit skill may name a skill at `.agents/skills/<name>/SKILL.md` that this repo does not have. When the file is not there and your harness does not list the skill, go on from your card and name the missing skill once in your report. Do not search for it elsewhere, install it or return `NEEDS` for it. Why: the installer skips the outside skills unless someone says yes, and the card holds the rules the work needs.

- **A review reads the diff and reports findings.** It changes no file and no git history. Why: a reviewer that edits what it reviews has reviewed its own work.
- **Prefer a reviewer on a different provider when available.** A second model may catch mistakes the builder missed. The captain chooses the pairing, and the same model may fill both roles. The swordsman reviews independently even when the models match.
- **A pane an agent opens is labeled** with its agent name, job and model. It closes when that agent reaches its done line. A shipwright's pane stays open until its reviews pass, so a fix round goes back to the same shipwright. Why: the captain can see who has which ticket, and a fix round keeps its context.
- **The navigator, the helmsman or the shipwright may call the sniper, and the sniper takes orders from whichever called it; a sniper check before review is the default for any ticket that changes how the running app behaves (whoever skips it says so in a dated line under the ticket's `## Comments`), and a docs-only ticket needs none.** Why: the one who builds is not the one who says it works, but a ticket with no running behaviour has nothing for a tester to run.
- **Comments ride the ticket branch.** While a ticket's branch is unlanded, every dated `## Comments` line about it (a skip reason, a risk note, a fix-round line, a `Decided without the captain:` line) is committed on that branch, never on the main line. Why: a commit on the main line that touches an unlanded ticket's file changes what `land` rebases, and voids a review.
- **The sniper tests in the shipwright's worktree, read-only: it runs the app there and changes no code.** Why: the build is what is under test, and a tester that edits it has tested its own change. The worktree stays open until the reviews pass.
- **The role that builds a ticket leaves the ticket's `Status:`, its checkboxes and the spec's ticket table alone.** The navigator or helmsman sets them at merge. If its session cannot write in that folder, it dictates the exact fix-round comment line, `Status:` line and spec row, and the shipwright commits only those. One exception: whoever writes an `Open question (captain):` line sets that ticket's `Status:` and its row in the spec table to `needs-info`, and nothing else. The navigator sets it back after the answer. Why: builders never race on the shared table.
- **Done bookkeeping.** Before logging a PASS, save the box verdicts from its report verbatim with the reviewer and reviewed head in `<git common dir>/briefs/`. If the harness refuses that folder, save them uncommitted in the plan's folder. Logging can close the review pane. After `land` succeeds, the navigator or helmsman sets the ticket's `Status:` to `done` and updates the spec's ticket table. Tick only the boxes that the saved report behind the landing PASS explicitly names as `met`, in the same edit. Leave all other boxes empty and tell the user which boxes are still empty. No script ticks a box. Commit only the ticks, `Status:` and the spec table edits on the main branch. Preserve each box's wording and the ticket's `Owns`. Then follow the push step in [workflow.md step 11](../workflow.md#the-flow). Why: the evidence stays available and the bookkeeping happens after the reviewed work lands.
- **Product questions.** Apply the test in [workflow.md](../workflow.md) ("Open questions"). When it fails, decide from the closest existing pattern and log one `Decided without the captain:` line under the ticket's `## Comments`. Why: over-asking is the largest source of interventions.
- **A push needs a yes that names the branches and the remote and covers every commit the push would send up.** A yes covers only the commits its question named, and none added since. Naming a branch's head commit names the unpushed commits below it. Before you push, list the commits that would go up and check the remote, the branches and the commits against the yes; if any of the three is outside the yes, ask again or keep the branch local. A standing yes counts only if the captain said in words that it stands, and only for what those words cover. This holds over any skill or printed step that says to push. `land` keeps its own rule, under Guardrails. Why: a push is hard to undo, and a yes to one commit says nothing about the next.
- **A card's rule has one home.** Shared rules live here; a card that needs one points here. Why: a rule copied into many files drifts into many versions.

## Who does what

The job decides who is called:

- How does it work: the archaeologist.
- Why did it break: the doctor.
- Build it: the shipwright.
- Does it work for a user: the sniper.
- Is the code right: the swordsman.
- Something the crew needs is missing or broken, or clean up after landing: the cook.
- Write down what happened: the musician.
- Two or more tickets: the helmsman.

It is not a quota. A job that fits no role stays with the caller. Who may call whom is in [Calls](#calls).

## Calls

One role may ask another to do work. The call table in the staffing file says who may call whom. These rules say how. A card points here and does not restate them.

- **A call is optional, except at the call-sheet steps, where it is the default.** The table says who may call, never who must. Optional is about whether a job is done at all, never about who does it: do a job yourself only when it is your role's own or has no listed role. A job on the [who does what](#who-does-what) list that is not your role's own goes to its role, by a call the table allows, or else back to your caller in your done line. Skipping a call-sheet call takes a dated one-line reason under the ticket's `## Comments`. For a job that is not on the list, call only for independence or a leaf's skill. Why: every call spends turns and context, but the steps below are where doing the work yourself has cost the most.
- **The call sheet.** (1) Ticket cut, risky ticket: the sniper scouts it first. (2) Before the build, a ticket that rests on something nobody has looked up: the archaeologist looks it up. Its other steps are in the archaeologist's call below. (3) After build: the sniper tests the running behaviour. (4) A FAIL that isn't obvious, or a flake: the doctor diagnoses. (5) Land and drop anchor: the cook cleans up stray panes and worktrees, and the musician writes the wiki and, at a wave's end, the handoff. A navigator or helmsman that ends its own session writes its own handoff. Why: each step needs a role other than the one that did the work, or a role that only that step needs.
- **A risky ticket** touches a guardrail, `land`, `dispatch`, an adapter or a one-way door, or the navigator marks it risky with a one-line reason. The scout writes a dated risk note under the ticket's `## Comments` before the shipwright starts (see Comments ride the ticket branch). For a ticket whose code parses pane text, that note lists each layout the parser must handle, and the scout saves one captured real pane per layout as a fixture before the build, because a fix written against a layout nobody saw is a guess checked only by the next review. Why: a risk found after the build costs a fix round; found before, it costs a note.
- **The doctor's call.** The doctor is called for any flake (a check that both passes and fails on the same head), or when the shipwright can't name the cause of a FAIL in one line before its fix round, and always after a second failed review, before anyone changes code. The shipwright or the runner makes the call. The diagnosis does not use up a fix round. After a second failed review, pick a doctor row a step above the builder: a higher effort first, a stronger model when the effort is already at the top, a different model when there is nothing stronger. Say which you picked and why in one line. Why: a fix round spent guessing at a cause is a round lost, and a doctor no stronger than the builder tends to miss what the builder missed.
- **The archaeologist's call.** Call the archaeologist for the whole picture before a spec or a wave of tickets; before a build that may already exist elsewhere; when a ticket fails its second review, beside the doctor, before the next fix; and when the same kind of failure returns on several tickets. After a round of small lookups, the archaeologist refreshes the whole picture next. Do not call for a first fix round, a small edit or a question one command answers. It is not a quota. Why: small lookups each answer one question, and only the whole picture shows a mistake others already made or a thing that already exists.
- **The cook's cleanup is narrow.** It closes only panes and worktrees whose call is closed in the log and whose branch has landed. It also removes a leftover `nakama-review-<call id>` folder, only when that call is closed in the log and its pane is gone (see [the review temp folder](../dispatch.md#the-review-temp-folder)). It lists anything else (panes off the log, open calls) in its report and leaves it alone. Why: a pane that looks stray may still hold someone's work.
- **Skips outside a ticket.** A skipped drop-anchor or wave-end step is logged as a dated line in the handoff. Why: no ticket exists to carry the reason, and the next session reads the handoff first.
- **A call-sheet call is always logged,** including a subagent call, with `dispatch --log-result`. The musician writes at milestones only (drop anchor and the end of a wave), never per event. Why: the cook's cleanup and the next session read the log, and a musician writing per event spends more than the record is worth.
- **Push back.** Every role, the navigator included, either follows the order as written or stops and returns `NEEDS` with the reason and a suggested fix, when the order is unclear, not possible or a bad plan. Quietly doing something else is ruled out, and there is no "do it and flag it" path. After a push-back the caller re-dispatches with a brief that answers it (or edits the ticket), does the work itself when it is its own job or one with no listed role, or passes the `NEEDS` up, and never resends the same brief unchanged. A push-back does not use up a fix round. The navigator pushes back on the captain in chat, or with an `Open question (captain):` line on a ticket. Why: an order followed in silence hides the mistake until it costs more to fix.
- **A call is the outcome wanted plus a file pointer,** one or two lines, never method. Why: the callee's card already holds the method.
- **The callee answers with its done line plus a file reference.** `NEEDS` is a return to the caller, never a call. Why: nothing ever calls the navigator, so a question climbs back up the chain it came down.
- **Subagent or pane.** The same provider and no need to watch: a subagent. Another provider, or the captain wants to watch: a `dispatch` pane. Where the harness cannot run subagents: a pane. A review always runs in its own pane. A helper that does a job on the [who does what](#who-does-what) list is started as that role, subagent or pane: its card in the brief, a model from its row, and its result logged (`dispatch --log-result`). The one exception is the swordsman's two review subagents, one for standards and one for spec: they run inside its own review and are not calls. Why: a pane costs a window and a seat, so spend it where independence or watching pays.
- **Depth cap 2.** `--depth` is the caller's depth; the captain, navigator and helmsman are 0. A call is at the caller's depth plus 1, except a call to the helmsman, which stays at the caller's depth. A call whose depth would exceed 2 is refused. Why: a chain ends at caller, callee and one helper.
- **Turn budget.** The caller gives the callee a slice of its own turns, states it in the brief and logs it; nothing enforces it. Below a floor, the caller asks for more, or does the work itself when it is its own job or one with no listed role; otherwise it returns `NEEDS`. A callee that runs out returns `NEEDS` and writes its partial state to a file. Why: a callee that stops mid-work leaves a trail the next role can pick up.
- **Every called role inherits the caller's work-until time.** Why: a callee must not outwork the stop time the captain set.
- **At most 8 open panes per ticket.** Why: a ticket with more is a runaway loop, not a plan. Whether each pane is big enough to watch is the [size floor](../dispatch.md#one-tab-per-ticket)'s job, not this count's.
- **Fix rounds: 3 per ticket.** The navigator or helmsman counts each as a dated line under the ticket's `## Comments` when it sends work back (see Comments ride the ticket branch). After a second failed review the doctor diagnoses before anyone changes code; rounds 2 and 3 work from the diagnosis, each followed by a review of that fix. If the doctor says the ticket should be rebuilt or shrunk, the navigator decides before more work starts. A review FAIL that cites a layout no one captured sends the sniper to capture it, not the builder to guess. Rejected work re-enters through a fresh review, which may read only the commits since the last review (`since`, see [the land review rule](../dispatch.md#the-land-review-rule)). Why: more tries without a diagnosis repeat the same wrong approach.
- **Out of rounds.** When the review after the third fix round fails, park the ticket. The navigator or helmsman writes an `Open question (captain):` line on it with three choices, each with its price: shrink it, drop it or pay for another round. The rest of the wave goes on without waiting for the answer. Why: one stuck ticket should not hold up the others, and only the captain can decide what it is still worth.

## Brief templates

The briefs in [briefs/](briefs/) are for the roles the navigator starts most. Fill in the blanks and save the brief where it outlives the session: the repo's handoffs folder or `.git/briefs/`, never a harness-private scratchpad and never `/tmp` alone. Why: a crash or a harness switch should not take the brief with it. A brief adds only what the card does not say. A fix brief may add work but never narrows an acceptance criterion; to drop one, edit the ticket.
