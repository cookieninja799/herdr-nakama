# Credits

## Matt Pocock and team

Herdr Nakama builds on the agent skills of **Matt Pocock and team**: [github.com/mattpocock/skills](https://github.com/mattpocock/skills), MIT licensed ([license](https://github.com/mattpocock/skills/blob/main/LICENSE)). The kit leans on his skills for building tickets test-first, review, diagnosis, domain modeling, prototyping, research and writing for agents, and on his habit of writing plans down as files.

The kit ships 13 skills copied unchanged from [mattpocock/skills at abeeaf95](https://github.com/mattpocock/skills/tree/abeeaf95660ba9e8b7c753eb38f441ca707a8823). Each folder under `kit/skills/` includes the upstream MIT copyright and license in `LICENSE`. The installer copies them locally. This repository’s own `skills-lock.json` remains for contributors.

- `kit/skills/code-review/`
- `kit/skills/codebase-design/`
- `kit/skills/diagnosing-bugs/`
- `kit/skills/domain-modeling/`
- `kit/skills/grill-with-docs/`
- `kit/skills/grilling/`
- `kit/skills/improve-codebase-architecture/`
- `kit/skills/pr/`
- `kit/skills/prototype/`
- `kit/skills/research/`
- `kit/skills/tdd/`
- `kit/skills/wayfinder/`
- `kit/skills/writing-for-agents/`

The crew's retrospectives, held before a handover, were inspired by his `/retro` skill.

## Adapted files

These files in this kit are copied or adapted from his work. His MIT copyright and permission notice goes with each into the repos that install it.

The three docs below come from his `setup-matt-pocock-skills` skill, and carry the notice at the end of the file. This repo's own copies under `docs/agents/` are identical to them.

- `kit/docs/agents/domain.md`, an unchanged copy of his `domain.md`, with only the notice added.
- `kit/docs/agents/issue-tracker.md`, adapted from his `issue-tracker-local.md`: plans live under `docs/plans/`, with the kit's ticket fields, ticket table and checks.
- `kit/docs/agents/triage-labels.md`, adapted from his `triage-labels.md`: the labels are status words in a ticket file, plus `done`.
- `kit/skills/implement-ticket/SKILL.md`, adapted from his `/implement` skill. His MIT copyright and permission notice is in [`LICENSE`](kit/skills/implement-ticket/LICENSE) beside it, and installs with it. Changes:
  - It is a project skill an agent may start itself, so ticket sessions run on any harness without the captain typing the command.
  - It works as the shipwright, and reads the role card and the roles README for the rules instead of restating them: commit author, no merge or push, the ticket file left alone, the done line.
  - It reads the ticket from the local plan folder (`docs/plans/<feature>/issues/`) and names it in each commit.
  - It walks the current build before coding, and leaves a missing piece that a later ticket owns to that ticket.
  - It runs the repo's check command from `.nakama.conf` once at the end.
  - It prefers a reviewer on a different provider, picked from the staffing file's swordsman rows, and falls back to a different model or a fresh session.
  - It names other skills by path, with a fallback when the harness does not list them or has no subagents.
  - It stops on a product question with an `Open question (captain):` line, or logs a `Decided without the captain:` line.
  - It leaves the ticket's status, checkboxes and spec table to the navigator at landing.
  - It reports under the shipwright's five headings with an `Interventions:` line, ending on a `DONE` or `NEEDS` line.

## Kun Chen: firstmate

[firstmate](https://github.com/kunchenguid/firstmate) by Kun Chen is an inspiration: it led to staffing agents as a crew, and ideas in the kit, such as the states `crew-status` reports, came from it. No code or prose is copied.

## Lauren Tan: talks and pstack

Lauren Tan (poteto) is an inspiration: her talks and [pstack](https://github.com/cursor/plugins/tree/main/pstack) shaped several of the kit's checking habits. No code or text is copied.
