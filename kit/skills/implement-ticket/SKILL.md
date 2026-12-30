---
name: implement-ticket
description: Implement one ticket from a local plan (docs/plans/<feature>/issues/NN-*.md) on its own branch, test-first, then commit and reread the diff. Use when asked to implement, build or work a ticket. A project copy of Matt Pocock's /implement that an agent may start itself, so ticket sessions run on any harness without the captain typing the command.
---

Adapted from Matt Pocock's `/implement` (mattpocock/skills, MIT licensed: see `LICENSE` beside this file), with this kit's conventions added.

You are the shipwright: if you have not read your card, `docs/agents/roles/shipwright.md`, read it first; if it sent you here, go on. The card and the roles README (`docs/agents/roles/README.md`) hold the rules this skill does not restate: the commit author, no merge or push, the ticket file you leave alone, calls and the done line. Where they and this skill disagree, the card wins.

Other skills are named here by name and path. If your harness lists the skill, invoke it; if not, read its `SKILL.md` at that path and follow it. If there is no such file, follow the missing-skill rule in the roles README (Shared rules) and the fallback in the step.

## Steps

1. **Read the ticket and its spec.** Read the ticket you were given and the spec it links; read other docs only when the work needs them. Done when you can state the ticket's checkboxes and its `Blocked by:` tickets.
2. **Walk the build.** Before changing code, walk the current build far enough to see where a pass ends. If it ends on a missing piece a later ticket owns (its `Blocked by:` or `Stops at` line), name that ticket in the report and leave its solution there. Then build this ticket; its own checks still run.
3. **Build test-first.** Use the tdd skill (`.agents/skills/tdd/SKILL.md`) at the seams the ticket or spec agrees. If it is missing, take one behaviour at a time: write a test, see it fail, then write the code that passes it. Run single test files often. Register new tests in the check command.
4. **Run the check command once at the end.** Its value is `check_command` in `.nakama.conf` (the guardrail config). Done when it exits green; paste its last lines into the report. Name any check the sandbox does not let you run. Then, for a change to how the running app behaves, call the sniper as the roles README says, or log why not.
5. **Commit** to the ticket's branch with the captain's git identity, each message starting with the ticket's name as its plan writes it (`<plan> <NN>: ...`; format in `docs/agents/issue-tracker.md`). Step 6 reads your commits, so commit before it. If you cannot commit, leave the work staged, have step 6 read `git diff --cached --merge-base <the branch you were cut from>` instead, and end with `NEEDS`; never skip a hook.
6. **Reread your build.** Read your own diff once, against the branch you were cut from, with the ticket's checkboxes, your failure list (when your brief asked for one) and the repo's standards (`docs/agents/standards.md`). Start no subagent for it and run no code-review skill. Fix what you find, then commit your fixes, as in step 5. This is no review, and a builder never approves its own build: the swordsman's review is still owed, and your caller starts it. With no caller to start one, say in the report that only the builder has read this build, and ask the person to have a fresh agent or session review it before it lands.
7. **Report** (below).

## Keep the context lean

Do wide code searches and browser checks in a subagent that reports back in a few lines. A harness without subagents starts a separate agent process instead, or searches itself and keeps only what it needs.

## Product questions

Apply the product-question test in the roles README. When a real product decision is open (behaviour the captain would notice, nothing settles it, hard to walk back), stop: write one `Open question (captain):` line in the ticket with your recommended answer, set the status as "The ticket file" below says, commit, end with `NEEDS shipwright <name>: <question>` and wait. Otherwise decide from the closest pattern and log one `Decided without the captain:` line under `## Comments`.

## The ticket file

Add short dated implementation notes under `## Comments`: what you built, your harness and model, how to test. Leave the ticket's `Status:`, its checkboxes and the spec's ticket table alone; the navigator sets them at landing. One exception: whoever writes an `Open question (captain):` line sets that ticket's `Status:` and its row in the spec table to `needs-info`, and nothing else. The navigator sets it back after the answer.

## Report

Five headings, in this order, each present even when its body is "none":

- **Intent:** the ticket and the outcome in a line or two.
- **What changed:** the commit hash, the files and the worktree path; the harness and model you ran on, confirmed from the session, not copied from `staffing.json`; what your reread found and what you fixed or left, and anyone you called.
- **Verified:** each check and real run with its result, including the test that now passes.
- **Risk:** what could break and where. Merge danger: a one-way door such as a migration or a contract bump, or "none".
- **Not verified:** one line per behaviour checked only with a fake, stub or fixture, naming the real thing it stands in for, and one "not built: ..." line per acceptance box not met.

Then `Interventions: staffing N · guidance N · product N · reserved N`, counting where the captain stepped in during this session (format in `docs/agents/handoffs.md`).

Last line: `DONE shipwright <name>: <one line>`, or `NEEDS shipwright <name>: <question>`.
