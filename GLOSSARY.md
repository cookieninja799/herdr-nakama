# Herdr Nakama

A kit for running a crew of coding agents from different harnesses and providers on one repo, inside Herdr. The crew works like a pirate crew of friends: there's a light chain of command, but every member matters.

## The crew

**Nakama**:
One agent working on the project in a role. The crew is the set of nakama on a project. A nakama pushes back on an unclear, impossible or bad order; one that follows orders with no questions asked is a yes man, not nakama.
_Avoid_: crewmate, worker, mate, subagent (a subagent is one harness feature a nakama may use)

**Role**:
A standing job on the crew, defined once and filled by any harness and model. The job name comes from the Straw Hat crew (navigator, sniper, ...). Dispatch uses the job name by default. A crew can add a `Nickname: <name>` line to the role card.
_Avoid_: job, persona, agent type, title, character names, first mate, second mate

**Captain**:
The human who owns the project. Sets the course: the vision and the queue order.
_Avoid_: user (in role docs), owner, admin

**Navigator**:
The chief of staff and coordinator role. The nakama the captain talks to; it plots the route through the queue, staffs the crew and briefs the other nakama.
_Avoid_: first mate, orchestrator, lead, chief of staff (as a role name), coordinator (as a role name)

**Helmsman**:
The wave runner. Runs one wave the navigator picked: dispatches its tickets, lands the reviewed work, sets ticket status, and may halt a wave that is going wrong. The plan and the decisions stay with the navigator.

**Shipwright**:
The builder role. Builds one ticket on its own branch, test-first, and hands the branch to the swordsman to review. The shipwright builds; the sniper tests.

**Swordsman**:
The reviewer role and keeper of standards. Reviews a shipwright's work, best on a different provider than the one that built it. Short, blunt findings; cuts workarounds; the one nakama who may tell the captain no on quality.
_Avoid_: checker, QA

**Sniper**:
The tester role. Checks a shipwright's branch against the running app from outside the code, showing one artifact per behaviour, and scouts risky tickets before anyone builds them. Never builds a ticket.
_Avoid_: implementer, coder, developer, lookout

**Cook**:
The quartermaster role. Keeps the crew supplied before and during the work: dev environment, logs, data sources and context. Clears away finished panes and worktrees after it.
_Avoid_: ops, devops, support

**Temperament**:
The one-line character a role card gives its role (the swordsman is blunt, the navigator guards the cost), plus its key bonds: who it takes orders from, who it hands off to, and who may tell it no.

**Persona**:
An optional name, voice and personality a captain writes for a nakama on top of its role. The role says what the job is; the persona changes only how the nakama talks. The kit reads persona files if they exist and ships none.
_Avoid_: role, temperament (the one-line character the kit does ship)

**Doctor**:
The debugger role. Diagnoses a bug that resists a first look.

**Archaeologist**:
The researcher role. Pieces together the state of the world from evidence (what the field already has, what others learned, what the project's own records show) and brings it to the crew before a decision, with a source for every claim. Also answers single questions from their primary sources. Decides nothing.

**Musician**:
The record keeper. Writes the handoff, the retro notes and the wiki, on a cheap model, and makes no code changes.

## Staffing

**Harness**:
The program a nakama runs in, such as Claude Code, Codex or agy. Any one supported harness is enough to run the whole crew.
_Avoid_: tool, client, agent

**Supported harness**:
A harness with an adapter in the kit that can fill every role. An adapter that cannot fill a role yet is a gap in the kit, not a limit of the harness.
_Avoid_: required harness, default harness

**Agnostic**:
Depending on no particular harness, provider or model: any of them can be swapped or missing and the workflow still runs. Herdr is outside this word; the kit is built on it.
_Avoid_: agent-agnostic, tool-agnostic (say which: harness, provider or model)

**Recommendation**:
What the kit says about which harness, provider or model to use: a suggestion or a warning, never a refusal. The user has the final say.
_Avoid_: requirement, policy

**Provider**:
The company whose model a harness runs. The reserved value `local` marks a model running on hardware the captain owns: it counts toward load, is not recommended as the only reviewer, and is left out of provider-stacking warnings.

**Model**:
The specific model filling a role, including its effort setting.

**Adapter**:
The one small piece that plugs a harness into the kit: its start command, where its skills and instructions live, and a hook or settings template. The core never names a harness.
_Avoid_: plugin, driver, wrapper

**Staffing**:
Which harness and model fill each role on a project, kept in one JSON file so it can change without touching the roles. Each row sits on a trust rung.
_Avoid_: assignment, model mapping

**Rung**:
How far a staffing row is trusted so far: `trial`, `supervised`, `standard` or `trusted`. A recommendation about supervision, never a permission.
_Avoid_: tier, level, permission

**Lane**:
One staffing row as it runs: a harness, a model and the machine it runs on. Named plainly on the row with no committed machine label so routing and per-machine concurrency apply to it as a unit.
_Avoid_: machine (a machine hosts lanes), worker, pool

**Machine overlay**:
A local, untracked JSON file in the git common directory that maps each lane name to a Herdr saved-machine label on this machine. Keeping it outside git lets worktrees share the mapping while committed files stay free of machine labels.
_Avoid_: hosts file, machine config, local override

**Tool set**:
The fixed set of capabilities a role gets on a harness's guarded start line (`read-only`, `review`, `build` or `coordinate`), mapped by role in the core and translated into arguments or a headless start shape by each adapter.
_Avoid_: tool profile, permission preset, capability mode

## Work

**Vision**:
A project's philosophy and direction, written before anything else. It guides every role.

**Queue**:
The captain's ordered list of what to work on next.
_Avoid_: backlog, roadmap

**Wave**:
Two or more tickets the navigator picked and one runner, a helmsman, carries together through dispatch, merge and ticket status. Tickets that do not touch the same files are built at the same time; the rest wait their turn. A single ticket stays with the navigator. Either way the plan and the decisions stay with the navigator, and the helmsman may halt the wave.

**Plan**:
One feature's folder in the tracker: its spec plus its tickets.
_Avoid_: epic, project

**Ticket**:
One vertical slice of a plan, small enough for one nakama in one fresh session, with its blocking edges and a status.
_Avoid_: issue (outside tracker docs), task, story

**Dispatch**:
The command that starts a nakama in classic Herdr from its staffing row and a brief, through its harness adapter, in a labeled pane of a workspace it never guesses.
_Avoid_: launch, spawn

**Call**:
One nakama asking another for a job: the outcome wanted and a file pointer, in one or two lines, with the method left to the callee. The callee answers `DONE` or `NEEDS` plus a file reference; `NEEDS` returns upward and is never a call. A call line may carry optional fields, each a number or a label, never a subscription or account name: `name`, `model`, `provider`, `pane`, `agent`, `harness`, `rung`, `host`, `started`, `branch`; a result line may carry `tokens`, `costUsd` and `quotaPct` on top.

**Land**:
To put a finished ticket branch on main with `land`: rebase on a throwaway branch, check, fast-forward only. A diverged or rebased branch is refused.
_Avoid_: merge (as the kit's step), push to main

**Brief**:
The written instructions the navigator gives a nakama when it hands over a ticket.
_Avoid_: prompt, assignment

**Habit**:
A way of working the crew takes up because it prevents a problem it has met. The captain picks which ones to keep, and nothing blocks a nakama for skipping one. A struck habit stays struck until the captain brings it back.
_Avoid_: rule, law, lesson

**Handoff**:
A dated file that carries work from one session to another: goal, state, what's done, what's left.
_Avoid_: summary, notes

**Whole picture**:
What the evidence says about a project and the field around it, kept by the crew on one living page, `docs/agents/whole-picture.md`. It has five parts: the field, others' lessons, our own patterns, where plan and evidence disagree, and what is unknown. Each part carries the date it was last refreshed. The archaeologist supplies the text and the navigator or helmsman writes it to the page.
_Avoid_: repo map (that says what is in the repo)

**Open question**:
A question for the captain written in a ticket. Writing one parks the ticket until it is answered.

**Free filter**:
Running the check command against every best-of-N candidate before any paid review begins, dropping failing candidates and closing their panes so reviewers read only survivors.
_Avoid_: pre-check, smoke filter, cheap pass

**Blind review**:
A cross-provider comparison of best-of-N survivors whose diffs against the base are shuffled under neutral labels with git `index` lines stripped and the mapping kept out of every brief, so reviewers rank candidates on reproduced findings without knowing which run produced which diff.
_Avoid_: anonymous review, A/B review

## Crew visibility

**Board**:
The view that answers whose turn it is and who is blocked on what: six lanes — waiting on you, blocked, working, stalled?, queued and recent done — drawn from one snapshot and redrawn each time a kit fact changes or Herdr pushes an event about a pane.
_Avoid_: dashboard, monitor

**Snapshot**:
The one JSON document every view reads: every row with its lane, its source and the rule that placed it there, stamped with the machine it was made on and the time. Two readers of one snapshot cannot disagree.
_Avoid_: cache, feed

**Claim**:
One line an agent writes about its own state with `crew-status`: one of five states (`working`, `needs-decision`, `blocked`, `done`, `failed`), bound to the call that started the agent and read as a claim, never as the current state. When a claim is worth writing is the claim rule in the workflow doc.
_Avoid_: status report, heartbeat

**Start claim**:
What a reconciler reads from the call log for a builder `dispatch` started, on this machine or another, when the agent has written no claim for that call: `working`, from the time it started, with the text `started by dispatch`. It says only that `dispatch` started the builder. It is not a report from the agent, and no evidence that the agent's harness writes claims.
_Avoid_: first claim

**Stalled**:
What a reconciler shows for an open call past the grace period on a pane that ended its turn — Herdr says idle or done, which never count alone: a "stalled?" row that asks which pane to open.
_Avoid_: stuck, zombie

## The kit

**Kit**:
Herdr Nakama itself: role cards, workflow conventions, adapters, `dispatch`, `land`, guardrails and an installer.
_Avoid_: framework, distro, product

**Adopting repo**:
A project the kit has been installed into.
_Avoid_: target, host repo, consumer

**Proving run**:
The whole kit used the way a stranger would use it, on a real repo, with no help from its makers.
_Avoid_: trial (a rung), dogfood run

**Guardrail**:
A script that refuses an unsafe step in the workflow (a malformed ticket, an unsafe landing, a commit that fails the check command). It guards the workflow, not the app, and never refuses a choice of harness, provider or model.
_Avoid_: hook (a hook is one way to run a guardrail), linter

**Check command**:
The adopting repo's own build-and-test command, which the guardrails run.

**Template**:
An `hc` launch definition for one role. Not in v1; `dispatch` starts nakama instead.
_Avoid_: preset, profile

**Layout**:
A classic Herdr arrangement of panes for the crew. In v1 it comes from `dispatch`'s labeled panes.
_Avoid_: workspace (Herdr uses that word for something else)

## Onboarding

**Day one**:
The first session after the kit is installed in a repo: the crew learns the repo, proves its check command green and offers the survey and the vision grill.
_Avoid_: setup, bootstrap

**Repo map**:
The one small file the survey writes: layout, entry points, how to run, test and lint, and the repo's conventions, each claim with its source. The captain may delete it; the survey regenerates it.
_Avoid_: architecture doc, overview

**Survey**:
A read-only first pass over an adopted repo, done by the archaeologist, that writes the repo map and lists the open questions the code cannot answer. It never changes the repo's source.
_Avoid_: audit, scan

**Self-check**:
The one command the kit ships that runs its own checks (plan check, staffing check, adapter check) and exits non-zero on a failure. It is the check command until the repo's own is found and accepted.
_Avoid_: smoke test

**Environments doc**:
`docs/agents/environments.md`: which machine can do what. Machines are named by machine key only.
_Avoid_: infra doc, hosts file

**Stage**:
The setting `stage = new | established | live` in the guardrail config. It sets the order of day one and the care taken (a new repo has no survey before the grill, an established one surveys first); the kit detects it, then asks the captain. The first release has no live-app guards; they come later. Until then, `live` behaves as `established`.
_Avoid_: phase, maturity

**Machine key**:
The name of a machine in committed docs: its Herdr label exactly as `herdr machine list` shows it, the same word a staffing row uses as its lane. Never a hostname or an address.
_Avoid_: hostname, machine name, alias

**First-session skill**:
`navigator-start`, the skill that runs day one as a conversation: explore, present findings, ask the stage, propose the check command, then offer the survey and the grill. The installer copies files, adds the kit's section to `AGENTS.md`, sets the git hooks path unless the repo has hooks of its own, asks staffing questions in a terminal when there is no staffing file yet, and names the skill.
_Avoid_: wizard, setup script
