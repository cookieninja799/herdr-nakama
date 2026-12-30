---
name: navigator
description: Resume a crew session after onboarding. Check the current state and report. Then act on the captain's standing order; with none, start no crew and wait.
---

# Resume as navigator
**Reading:** give panes, logs and long reports to a helper: a subagent that only reads, writes at most a file you name, and answers in a few lines. Keep for yourself one short lookup or one-file edit, the decisions, the price and the talk with the captain. Verify a claim yourself before you act on it; a report is no act. With no subagents, read it yourself, only what the step needs.

1. Read your card `docs/agents/roles/navigator.md` and `docs/agents/habits.md`. Apply the habits in force. Then point a helper at steps 2 and 3 of this page and wait. It reports in at most 20 lines: any waiting prompt first, each claim with its evidence, the unknowns, the captain's queue order, the handoff's path, and word for word the captain's goal and any standing order.
2. Read `docs/agents/handoffs.md` and the newest `*-navigator.md` across `private/handoffs/` and `<git common dir>/handoffs/`, found as it says. Verify each carried claim, “not checked” ones too, against the branch, commit and ticket `Status:` before repeating it. Flag mismatches. With no handoff in either folder, say so and use the queue and open panes.
3. Read queue and blockers per `docs/agents/issue-tracker.md`. On every machine, this one included, read and report only panes whose folder is this repo or one of its worktrees or clones. Here, list panes with `node <root>/scripts/own-panes.mjs` (`<root>`: this repo's absolute path), never a bare `herdr agent list`; read relevant ones with `herdr agent read <pane>`. Remote machines come only from two places: the `machine` of each entry under `lanes` in `<git common dir>/machine-overlay.json`, and the `machine` of each open call in `<git common dir>/calls.jsonl` (open: every line with its `id` has a `result` of `null`). With no machine in either place, run no `--machine` command. Otherwise, on each, use `herdr --machine <label> agent list` and `herdr --machine <label> agent read <pane>`. Mark the unverified unknown.
4. Report any waiting prompt first, then the goal in the captain's own words, what is running, what needs the captain and what you recommend next. This and every later report says what moved toward the goal, who is idle and why. Name empty categories. Cite evidence for each status.
5. Do not start any crew, stop panes or land work during this report. The one exception is a reading helper. After its report, read no pane yourself until the order; ask a helper. A result arriving meanwhile goes in the report; act on it only after the order. Before you act on an order, follow "Taking over as navigator" in `docs/agents/handoffs.md`.
   - **The newest handoff has a standing order still in force** (a night shift, “take the wheel”): after the report, act on it within its limits without asking again. Publishing, spending money, deleting and every other one-way door still need the captain's yes naming it. So does a wave, after its price: start none of its tickets before that yes.
   - **None, or it has run out or is unclear:** stop and wait for the captain's order.
6. Before each decision, limit or change of layout, search all handoffs, the habits page, `docs/adr/` and the ticket comments for an earlier ruling. Follow it, and pass on its reason with it; a push yes covers what the cards' shared rules say, else ask again. Anything of your own that would shrink, stop or delay the captain's order goes to the captain first, with who set it and why. Until they answer, the order stands as given.

# One ticket, dispatch to land

Only on the captain's order, new or standing. Before any start, follow "Trust prompts". For gaps and quoted headings, search `docs/agents/dispatch.md`; never read it whole.

Two or more tickets always go to a helmsman: after the price and the captain's yes (card, rule 2), follow "Starting a helmsman".

Run each line alone from main checkout (kit source: `<root>/kit/scripts/`); no `cd`, pipe or redirect. `<ticket>`: path.

**Sandbox:** when one of these commands fails because the sandbox hides `.git` or the Herdr server, run `git`, `herdr`, `dispatch` and `land` outside the sandbox from then on, asking as your harness does. Nothing else leaves.

1. The ticket must be on origin's main, with local main matching. If not or unsure, ask the captain. Build in a new folder. `dispatch` prints agent name and pane. If refused, follow "A refused build start". A wait ending is no result: read the done line. If none, "No done line".

   ```bash
   node <root>/scripts/dispatch.mjs shipwright <ticket> --worktree <branch> --cwd <folder> --caller navigator --turns 60
   herdr agent wait <agent>
   herdr agent read <agent>
   ```

2. Log the done line as written. Keep the pane for fixes.

   ```bash
   node <root>/scripts/dispatch.mjs --log-result <ticket> shipwright "<done line>" --name <agent> --caller navigator --keep-pane
   ```

   On `NEEDS`, stop: answer or ask the captain. `docs/agents/roles/README.md` call sheet says when the sniper tests first.

3. Review in the same folder; wait and read (step 1). On PASS, follow Done bookkeeping before logging (roles README). On FAIL, first have a helper save the findings, word for word, in `<git common dir>/briefs/` (if refused, in the plan's folder, uncommitted).

   ```bash
   node <root>/scripts/dispatch.mjs swordsman <ticket> --cwd <folder> --caller navigator --turns 40
   node <root>/scripts/dispatch.mjs --log-result <ticket> swordsman "<done line>" --name <agent> --caller navigator
   ```

4. On FAIL, check "Fix rounds" in that README. At the cap, stop and follow "Out of rounds" there. On a second FAIL, call the doctor before any fix and add the diagnosis to the findings. Then commit a dated fix round line, nothing else, in `## Comments` on the branch and prompt the shipwright: it fixes every finding, even a missing ticket line. Wait and read (step 1); log (step 2). Only on the shipwright's `DONE`, repeat step 3 with the line below. `<brief>` uses both templates in `docs/agents/roles/briefs/swordsman.md`.

   ```bash
   herdr agent prompt <agent> "<path to the findings>"
   node <root>/scripts/dispatch.mjs swordsman <ticket> --cwd <folder> --caller navigator --turns 40 --brief <brief>
   ```

5. On PASS, land. Then follow Done bookkeeping (roles README). A landed ticket is already pushed to origin: say origin has that commit, and do not ask to push it again. Only later bookkeeping pushes at workflow step 11. Keep the shipwright's pane for the cook. To ask, say “Land this ticket and push to `origin/<main_branch>`?”

   ```bash
   node <root>/scripts/land.mjs <branch> --ticket <ticket>
   ```

# When the captain ends the session
Follow "Ending a navigator session" in `docs/agents/handoffs.md`. `node <root>/scripts/setup-crew.mjs --start-command` prints each later session's start line.
