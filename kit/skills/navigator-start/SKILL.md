---
name: navigator-start
description: Run the first session in an installed repo — explore, present findings, ask the stage, propose and run the check command once, offer the survey and the vision grill — in the navigator's seat.
---

# navigator-start

**Before any work or helper call in an installed repo**, even after a saved launch command, check the harness you are running. Find the `adapter.json` under `docs/agents/adapters/` whose `name` matches the program running this session. Replace `HARNESS` with its exact `harness` value. Use the path for your harness under “The guarded start line” in `docs/agents/dispatch.md`.

- Relative path from the repo root — `node scripts/dispatch.mjs --check navigator --harness HARNESS`
- Absolute path — `node <root>/scripts/dispatch.mjs --check navigator --harness HARNESS`, replacing `<root>` with the absolute repo path.

Read the whole result. If several rows match and dispatch asks you to choose or shows a different model, replace `--harness HARNESS` with `--row N` for your running model and repeat the check. If no navigator row matches your harness, warn the captain and continue.

Stop on any other failure or a settings warning, even after `ok`. Show the result and ask the captain to run the indicated repair in their terminal at the repo root. After repair, restart with the same guarded command that launched this session and check again. Use `node scripts/setup-crew.mjs --start-command` only for the first row.

The first session of a repo that just installed the kit. The installer sets up the files and the commit hook; this skill is the conversation that follows. It runs in the navigator's seat, in the order below. The order follows the Stages section of `docs/agents/workflow.md`; the stage from step 2 picks which steps run and in what order.

Every step is safe to run twice: re-running a step re-proposes, it never re-writes. The skill never writes a file the captain has not seen as a proposal.

One shell command per call, in the shape the harness allows: the rule of that name in `docs/agents/workflow.md` holds the reason. A chained command is refused, so run each command on its own.

Show the progress label before each step, including skipped steps. Say why you skipped a step.

## When a write is refused

Some sandboxes let the navigator write the plans folder and the Git directory, but not the rest of the project. When the write of an approved text in step 3, 6, 7 or 8 is refused, keep the text and go on. Do not ask for wider access, and do not ask the captain to run anything yet.

1. Write the whole new file as a draft in a temporary folder.
2. Read the project's file again. If it is no longer what the captain's approved text was based on, propose again first.
3. Run `node scripts/save-proposals.mjs --add=PATH --from=DRAFT`, with PATH counted from the repo root. It keeps the text in the Git directory and takes only Markdown files and `.gitignore`. Another `--add` for the same path replaces the earlier one.

Until the save, read a kept text from its draft. Step 8 saves them all with one command. If the captain stops onboarding earlier, do that save before you close. The check settings in step 3 are the exception: `day-one-check.mjs` prints its own command for them.

## Steps

1. **Explore and present.** **Step 1 of 8.** First, read your card, `docs/agents/roles/navigator.md`; its rules hold for the whole session. Then read the repo before asking anything: package scripts, a Makefile, the CI workflows, the existing instruction file, the docs folder, other tools' rule files. Present what you found, with a source cited for each claim.
   Mention once that nicknames are optional. The captain can add a line reading `Nickname: <name>` below the title of a role card in `docs/agents/roles/`.
   Done when the captain has seen the findings, or said to skip them. Re-running re-reads and re-presents; nothing is written.

2. **Detect the stage and ask.** **Step 2 of 8.** In steps 2 and 3, replace each `<root>` with the absolute checkout path named by the launcher. If you started at the repo root, use its absolute path. Keep both paths quoted, even when running from the coordinator folder. Run `node "<root>/scripts/detect-stage.mjs" "<root>"` and read its suggestion. Never set the stage silently: state the suggestion and its evidence, and ask the captain to confirm it. When the detector says `ask`, ask "is this live with real users?" Treat an unanswered question as `established`. Each time you ask, say that the first release has no live-app guards, that they come later, and that `live` behaves as `established` until then. Offer no live guards.
   Done when the captain has answered, or the answer has timed out to `established`. Re-running re-detects and re-asks; carry the confirmed stage into step 3 so the settings are saved together.

3. **Propose the check command, ask once, run once.** **Step 3 of 8.** The script's list decides which check this is: the repo's own commands, or the kit self-check when the repo has no code yet. Run `node "<root>/scripts/day-one-check.mjs" "<root>"` and show the candidates, each with its source, and the main branch with its source. Ask the captain once which check to accept and whether that branch is right — no other ask before running it. On acceptance run `node "<root>/scripts/day-one-check.mjs" "<root>" --accept=N --stage=STAGE --main-branch=NAME` in the main checkout, substituting the chosen number, confirmed stage and confirmed branch. Omit the stage flag if unconfirmed. Always pass the branch, `main` too: the script writes a line only when one is needed. This saves the settings together and runs the check once. If they go without a check, run `node "<root>/scripts/day-one-check.mjs" "<root>" --no-check --stage=STAGE --main-branch=NAME` instead. Where this skill says `main`, use the confirmed branch.
   **Name a missing remote.** If the script says the repo has no remote named `origin`, tell the captain now that crews can build and review tickets but not land them, and show what it prints about adding one. Leave adding it to the captain, and record in the handoff that it is missing.
   If the script lists no candidate, ask the captain which command runs the project's tests, and run `node "<root>/scripts/day-one-check.mjs" "<root>" --command='COMMAND' --stage=STAGE --main-branch=NAME` instead of `--accept=N`. It saves and runs the typed command the same way.
   If the script cannot write `.nakama.conf`, give the captain the one command it prints to run in their own terminal. Wait for them to run it. Never save the settings on a ticket branch.
   After any save, read `<root>/.nakama.conf` back in the main checkout. Do not dispatch the first ticket until it shows the confirmed `stage` (if given) and `main_branch` (no line means `main`), and either it shows the accepted `check_command` or the captain explicitly chose to work without a check. The terminal command only saves settings: if the file now shows a `check_command`, run `node "<root>/scripts/day-one-check.mjs" "<root>" --run` once.
   **Settle a failing check.** Any failure of the saved check, in the day-one run or in the commit hook, leaves a saved command that makes the commit hook refuse the install commit. Report the finding, then ask the captain to choose, before you go on: a different or narrower command (`--command='COMMAND'`); fix the failure first, the captain saying who does, then `--run` until it is green; or go without a check for now, with `node "<root>/scripts/day-one-check.mjs" "<root>" --no-check`, and say so in the handoff. If the new command or the rerun fails too, ask again: the finding is settled only by a green run, or by `--no-check` and a read of `.nakama.conf` that shows no `check_command`. The hook stays on. After `--no-check` or `--command`, stage the file again with `git add .nakama.conf` before the install commit: an earlier stage-all still holds the old setting. After the commit, check that `git status --short .nakama.conf` prints nothing; if it prints a line, HEAD does not hold the captain's choice, so stage and commit that file before any push.
   **Choose habits.** Before the install commit, even if the captain skipped the check, read `docs/agents/habits.md`. Show the current choice and the seven optional habits (4–10), each with its reason. Explain that the first three already apply to everyone. Ask once, “`all` for all seven, numbers for some, or `none`?” With no answer or a request to keep the choice, leave the page unchanged. Clarify invalid choices. On a later request to change habits, repeat just this part.

   Show the proposed Chosen numbers line. For an accepted choice, run this in the main checkout, replacing CHOICE with `""` for `all`, `none`, or validated comma-separated numbers such as `4,7,10`. Read back the page to confirm the change. If the write is refused, follow [When a write is refused](#when-a-write-is-refused): the install commit then holds the page as installed, and the choice is read back and committed in step 8.

   ```sh
   node -e 'const fs = require("node:fs"), path = "docs/agents/habits.md", choice = process.argv[1] === "" ? "4,5,6,7,8,9,10" : process.argv[1]
   if (!/^(none|(?:[4-9]|10)(?:,(?:[4-9]|10))*)$/.test(choice)) throw Error("Invalid choice")
   const page = fs.readFileSync(path, "utf8")
   fs.writeFileSync(path, page.replace(/^Chosen numbers: .*$/m, "Chosen numbers: " + choice))' CHOICE
   ```

   On later changes, ask the captain whether to commit only `docs/agents/habits.md` and whether to push `main`. Name the remote and what would go up. Commit only with approval and push only with separate approval.

   On first install, once the check has run green, or a read of `.nakama.conf` shows no `check_command` because the captain opted out, offer to commit the install (the kit files, including the chosen habits page, and the hook the installer wrote) as one commit and to push it, and ask first, in one question for the commit and the push: a worktree cut before that commit holds none of them, so a first ticket built too early starts without the kit. With no `origin`, ask about the commit only. The question names the remote (its name and address, from `git remote -v`) and what goes up with the first push of `main`: the kit files, the skills, the plans, and any commit already on `main` that the remote lacks. A yes to a commit is not a yes to publishing, so the captain may accept the commit only. The question also says that a no to the push leaves everything local, and that landing needs that push.
   Done when the saved settings are verified, and the check has run green or the captain explicitly opted out and `.nakama.conf` shows no `check_command`. Re-running proposes again and writes nothing until accepted.

4. **Report green or findings.** **Step 4 of 8.** Read the check's output and report: `Result: green.`, or the findings with the failing files. A failure in files the install did not write is a finding to report to the captain, not something to fix on day one.
   Done when the report is delivered. Re-running re-runs the check (`--run`) and re-reports.

5. **Offer this machine's facts.** **Step 5 of 8.** Run `node scripts/machine-facts.mjs` (it writes nothing) and offer its Markdown for the captain to paste into the environments doc, `docs/agents/environments.md`. The captain edits; the skill never writes the file.
   Done when the captain has pasted, declined, or skipped. Re-running re-prints the facts.

**Folder trust.** Before offering the survey, check folder trust in every repo, including new and empty ones. A declined survey does not skip this question. Check `dispatch-trust.json` in the common Git directory. A missing file or an old empty list without `"declined":true` is unanswered. Skip this question for a recorded answer (approved labels or an explicit decline).

If unanswered, tell the captain the question and command before the first crew start. “May dispatch answer checked folder trust prompts in folders it made for this project? Which machines do you approve? A harness may save trust for the entire repository, including the main checkout and linked worktrees.” Only the captain can opt in. In a Herdr pane with no agent in it, in this repository, they run `node scripts/dispatch.mjs --trust-machines <labels>`, replacing `<labels>` with only the comma-separated machine labels they approve. Include `local` only if they approve this machine. For a remote alone, use its label alone, for example `box-a`. On an explicit no, run `node scripts/dispatch.mjs --trust-machines none`. Silence leaves the question open. Never treat silence as `none`.

6. **Offer the survey.** **Step 6 of 8.** In an existing repo, offer the day-one survey: dispatch an archaeologist on the brief at `docs/agents/roles/briefs/archaeologist-survey.md`. The survey has no ticket, so the brief is passed as both the ticket file and the brief. If your harness's rules accept only the absolute path, use that. The command: `node scripts/dispatch.mjs archaeologist docs/agents/roles/briefs/archaeologist-survey.md --brief docs/agents/roles/briefs/archaeologist-survey.md`. The repo map comes back as a proposal; the navigator writes `docs/agents/repo-map.md` only after the captain has seen it, then reads it back and offers to commit it. If the write is refused, follow [When a write is refused](#when-a-write-is-refused); the map is read back and committed in step 8. Skip it for `new` (no survey) and for an empty repo.
   Done when the map is committed, or kept for the save in step 8, or the captain declined. A re-run proposes a fresh map version.

7. **Offer the vision and glossary grill.** **Step 7 of 8.** For `new` there is no survey, so the grill directly follows the machine facts; for `established` it comes after the survey (survey before grill). The offer can be skipped; if the captain declines, nothing is written and the crew works from what the repo already says. The crew never writes the vision for the captain. For `new`, the first question is open and free text, in plain words: "What do you want to build, and what are your goals?" It has no menu of options and no recommended-answer label, so the captain describes the project in their own words before the navigator proposes anything; the grill continues from that answer. For `established`, after the survey map is written, call the `grilling` skill and then the `domain-modeling` skill together (the docs-aware grill, never a plain grill), giving them the repo map as context; the captain's words, not the folder name, seed the recommended answers. The questions come in a batch per turn, as the `grilling` skill asks them. The grill produces the vision, the glossary and, when a decision needs one, an ADR: propose, then review, then write, and never overwrite an existing file; the guide in `docs/agents/vision-guide.md` holds those rules and the standards-sources check. Read each written file back, then offer to commit them. If a write is refused, follow [When a write is refused](#when-a-write-is-refused); the files are read back and committed in step 8.
   **Without the two skills.** Before the grill, check that both `grilling` and `domain-modeling` are installed. If either is missing, tell the captain so. The kit bundles both skills from Matt Pocock and team. If either is unavailable, ask the questions under "Without the grill skills" in `docs/agents/vision-guide.md` instead, and go on with propose, review, write. For `new`, the open first question above still comes first.
   Done when the captain finished, declined or paused the offer. Re-running re-opens the grill where it stopped.

8. **Plan the first ticket.** **Step 8 of 8.** After the grill offer, ask the captain what to build first, in one question. Then plan it: propose a `ready-for-agent` ticket in the shape `docs/agents/issue-tracker.md` gives and write it after the captain has seen it. If they decline, skip the ticket and still hand over. Reuse an existing ticket for the same answer.

   Leave the first dispatch for the new session on the captain's order. Point the next navigator to `docs/agents/workflow.md` for the steps; this step does not copy them. Record for that ticket what the push question in step 3 named and the captain's answer. Include these instructions for the next session in the handoff: Push `main` before `land`, and push it only after the captain said yes to the push. If no yes named the commits that would go up, ask first. After a no, keep everything local and tell the captain that `land` refuses until `main` is pushed.

   First pick the handoff folder by the rule in `docs/agents/handoffs.md`. For `private/handoffs/` only, if the repo does not already ignore `private/`, propose the change and add `private/` to `.gitignore` before writing. If that write is refused, follow [When a write is refused](#when-a-write-is-refused). After a direct write, ask the captain whether to commit `.gitignore` alone before you say onboarding is done, telling them first if it already held uncommitted edits, which the commit would take too; commit it only on a yes, and leave any push to the push decision from step 3, which does not cover this commit.

   **Save what was kept.** If any text was kept, run `node scripts/save-proposals.mjs`. Show the captain its file list and the one command it prints, and wait for them to run that command in their own terminal. Then read every listed file back and compare it with the approved text. If the command refuses, nothing was written: read the file it names, propose that text again, and give the command once more. When the files are right, ask in one question whether to commit exactly those files and whether to push `main`, naming the remote and what would go up. A yes to the commit is not a yes to the push.

   Then propose and write the handoff in that folder, by default `private/handoffs/YYYY-MM-DD-navigator.md`, using today's date. Include setup choices, check outcome, what was pushed, by commit and remote, and that a later push needs a new yes (a standing yes only if the captain said in words that it stands), outstanding decisions and the first ticket path if any. Verify the file before announcing completion.

   End with one plain message, filling in the brackets for this harness. “Onboarding is done. Set up: [settings, files and check result]. Review with [diff command]. Handoff: [actual path]. Start a new session in this repo with the same start command. [Next instruction]” If the navigator shortcut is missing, or this session started from a page in `docs/agents/skills` (even if a shortcut exists), use “Ask your harness to read and follow `docs/agents/skills/navigator/SKILL.md`.” For a session started from a page, keep the exact filename, change the folder from `navigator-start` to `navigator` and spell out the resolved path in the message. Otherwise, tell the captain to type `/navigator` for slash commands or `$navigator` for dollar-prefixed skills, giving only the one for this harness.
   Stop here. Do not start any crew.

## Done when

- [ ] The captain has seen the exploration, the stage answer, the check result, the machine facts, the survey map (skipped for `new` or an empty repo) and the grill offer, in this order.
- [ ] The first ticket was planned and written, or the captain declined to name one.
- [ ] The session ends with: the files written, the diff command that shows them, the handoff path and the new session command. Keep the repo map under its size budget.
- [ ] The accepted check ran green, or the captain opted out and `.nakama.conf` shows no `check_command`.
