<h1><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/poster-dark.svg">
  <img src="docs/images/poster-light.svg" alt="Herdr Nakama. You say what to build. One agent builds it. Another checks it." width="100%">
</picture></h1>

<div align="center">

**A kit for running a crew of AI coding agents on one project, inside [Herdr](https://herdr.dev). The agents can run in different programs, such as Claude Code and Codex, and use models from different companies.**

In plain words: you say what you want to build, one AI agent builds it a small piece at a time, and another one checks each piece before it goes in.

</div>

> [!IMPORTANT]
> **It's experimental.** Today it still suits people who are at home in a terminal (the window where you type commands). I haven't tested it with someone who doesn't program, so I can't promise you an easy ride. Still in? [Go to the Quickstart](#quickstart).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stop-1-dark.svg">
  <img src="docs/images/stop-1-light.svg" alt="Stop 1 on the route" width="100%">
</picture>

## What you'd do with it

You bring the problem. You know your own work better than any agent does.

<table>
<tr>
<td>

<img align="left" src="docs/images/step-1.svg" alt="Step 1" width="72"> **1.** Write one page about what you're building, who it's for and what it won't do.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/step-2.svg" alt="Step 2" width="72"> **2.** Talk to one agent, the navigator. It walks you through setup and offers to plan your first ticket (one small task).

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/step-3.svg" alt="Step 3" width="72"> **3.** Say when to start. One agent builds the ticket, and a second one reviews it before `land` pushes it to the main branch on `origin`.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/step-4.svg" alt="Step 4" width="72"> **4.** Look at what you got, and decide what comes next.

</td>
</tr>
</table>

![An animated drawing of how one ticket is meant to travel; it is not a record of a run. Ticket 12 starts as a paper boat at You, the captain, and sails past the navigator, who picks the next tickets, and the helmsman, who sends out the builders. The shipwright builds it into a real boat. The swordsman reviews it and sends it back once to be fixed. After a second review, land pushes it to the main branch on origin.](docs/images/ticket-voyage.svg)

<p align="center"><sub>The drawing shows how a ticket is meant to travel; it isn't a record of a run. You're the only person on it, and the others are coding agents.</sub></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stop-2-dark.svg">
  <img src="docs/images/stop-2-light.svg" alt="Stop 2 on the route" width="100%">
</picture>

## What it can't promise

<table>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> That it's better or cheaper than using one AI tool on its own. I haven't shown either.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> That the work is right. A review can miss things, so try what it built before you rely on it.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> That it's safe to leave alone. Agents run commands on your computer, and not all of them are sandboxed (fenced off from the rest of your machine) by default.

</td>
</tr>
</table>

I list more under [Known limits](#known-limits), near the end.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stop-3-dark.svg">
  <img src="docs/images/stop-3-light.svg" alt="Stop 3 on the route" width="100%">
</picture>

## What we have measured

One small pilot, on 2026-12-24. The same to-do app was built in three steps by the whole crew and by plain Claude Code, both on Claude Sonnet 5.6. **One run per side, which proves nothing either way.**

<img src="docs/images/pilot.svg" alt="One run per side. Cost at list price: plain Claude Code $0.53, the crew $6.53. Working time: 3.2 and 23.6 minutes. Checks passed at the last step: 34/34 both." width="100%">

| | Plain Claude Code | The crew |
| --- | --- | --- |
| Runs | 1 | 1 |
| Checks passed at the three steps | 16/16, 24/24, 34/34 | 16/16, 24/24, 34/34 |
| Cost at list price | $0.53 | $6.53 |
| Working time, not counting waiting for a person | 3.2 minutes | 23.6 minutes |
| Go-aheads from a person, to push and to start work (permission prompts were bypassed) | 0 | 3 |

So the crew passed the same checks, cost about twelve times as much and took about seven times the working time. List price is what the tokens (the units AI services count usage in) cost when you pay per use, so it isn't what a subscription charges. Setting up the crew cost another $0.62, not counted above.

Two caveats. The computer was busy during the crew's first step, so that step's time isn't a fair comparison. Each step was graded by a judge: separate checks that the builders couldn't see. The crew's tester happened to give one of its own scripts the same name as one of the judge's files. That name was on our list of reasons to throw a run out. I kept the run, because nothing showed that the crew had seen the judge's files.

It was a small app, and it says nothing about a large one that has to grow.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stop-4-dark.svg">
  <img src="docs/images/stop-4-light.svg" alt="Stop 4 on the route" width="100%">
</picture>

## Why this exists

This is my personal kit, and I'm sharing it for free. It's built on foundations other great devs laid.

I had just moved from Cursor and Claude Desktop to Herdr, and I was running a lot of agents from different providers on different machines. I was already using Matt Pocock's skills, so I adapted them to my setup. My first kit was basically one big prompt that shipped a whole workflow in one go. I wanted something that used fewer tokens and managed agents better.

So I had Claude, Cursor and Antigravity talk to each other. They played software ping-pong pretty naturally, but there was no real pattern to who did what. Then I studied Kun Chen's First Mate, and it inspired me to make something similar.

I modeled the crew off the Straw Hats because they work together and get things done, but no one follows anyone blindly. They all help with the task at hand, and they push back when Luffy or one of the others slips.

## Why the crew has roles

Studies find that giving a model a persona [doesn't reliably make it more accurate](https://arxiv.org/abs/2512.05858), and with newer models [one good agent often does as well as a team](https://arxiv.org/html/2612.28759) for less. So why did I still go with a crew?

Mostly because I enjoy it. That's a personal choice, and I haven't measured a benefit from it. I like watching the agents respond to each other, and it feels like a team instead of cogs in a machine. If I see a sniper running, I know something is being tested. When a bunch of unnamed agents spawn in, I have no idea what they're doing. I also like knowing who suggested what, and why.

My own crew has personalities and keeps diaries. After [the pilot](#what-we-have-measured) cost about twelve times as much as plain Claude Code, two of them wrote that they'd give up their own seat on small jobs. Each role comes with a short temperament. Panes show the job name by default. To choose a nickname, add `Nickname: <name>` to the role card. The personalities and diaries are yours to add.

Some of it is practical too:

- **A second look.** The agent that builds a ticket doesn't approve it. There's some support for a separate reviewer, but it's contested. In my experience a second agent catches things the first one missed. I feel like the personalities help with that, but I haven't tested it. I also just don't like one model checking its own work.
- **A clean start.** I'd rather give each job a written brief than rely on compression, so I can see what gets passed on.
- **The right model for the job.** You don't need Opus for everything. A small task can go to a lighter, faster model, and that can cost less. In my own setup, a local Qwen model builds some of the small, clearly written tickets. It does those just fine, it saves me money, and a stronger model still reviews the work. You can bring your own local model too, through pi (lightly tested).
- **Things only some models can do.** When I'm making animations, Gemini can take in the clip as a video file, while my Claude and Codex agents check still frames. (That's my own workflow, the kit doesn't ship it.)

You don't need nine roles for every job either. For something small, one agent is probably enough. Nine is just the crew I like working with.

## Where I think this is going

I'm a software engineer, and I'm kind of wary about the future. But I like that the barrier to entry is coming down, and I hope it keeps getting smaller until anyone can become a software engineer.

There are too many problems in the world, and most of the time the ones that get solved are the ones that bring in money. A lot of the ones that really matter to people get left behind. For a long time, software had to make sense as a business before anyone would build it.

I want people to be able to build things for their own problems, so they don't have to wait for someone else to make a solution. I hope software gets more personal too. My own copy of this kit is, and that's a big part of why I enjoy using it. The one here is the plain version, so change the crew, the models and the rules until it feels like yours.

Right now this is very much a dev tool for people who already write software. You need a terminal, Herdr and at least one AI subscription, or a local model through pi (lightly tested). Next I want to build a visual ship, so you can watch the crew pass work around without living in a terminal.

This kit may just be an intermediary step. The native AI tools might get so good that nobody needs it, and I'm fine with that. I don't know what the future looks like, but it's fun to build something like this now.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stop-5-dark.svg">
  <img src="docs/images/stop-5-light.svg" alt="Stop 5 on the route" width="100%">
</picture>

## What you need

- A terminal.
- [Herdr](https://herdr.dev), the program that runs your agents side by side in the terminal. Set it up first.
- An AI subscription you already have, used through Claude Code, Codex, Antigravity or Grok Build. A local model through pi works too. In one trial, Claude Code in auto mode took setup answers and go-aheads and landed one small ticket without a manual repair. Asking before each command is untested.

There's a bit more (git, Node and a git remote you can push to). [Quickstart](#quickstart) has the full list.

## Quickstart

Requirements: `git`, Bash on PATH, Node 22.20 or newer, [Herdr](https://herdr.dev) (`herdr` on PATH, with your repo open in the program that command starts; our docs call it classic Herdr. Herdr Core, the separate program behind the `hc` command, is not enough by itself) and a signed-in harness on PATH. `land` pushes to the main branch of a Git remote named `origin`, so you need permission to push there.

The repo needs a normal main checkout: the installer refuses a bare repository with worktrees, a submodule and a separate Git directory, where a ticket worktree cannot work. A first install also stops, and names the cause, when Git ignores the kit's files in `docs/` or `scripts/`, when a submodule sits where they go, or when the kit's commit hook would run and its plan check would block commits for files already in `docs/plans` (set `plans_dir` in `.nakama.conf`). An upgrade warns about these and goes on.

To install [Herdr](https://herdr.dev) on macOS or Linux, run `brew install herdr` or `curl -fsSL https://herdr.dev/install.sh | sh`. To start it with your repo open, run `herdr` inside your repo (or `herdr workspace create --cwd <your-repo>` if Herdr is already running).

Run the installer only in a repo you trust. `npx` looks at that repo's own packages and npm settings first.

### Sandbox and trust: read this before you start

<table>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> Give each builder its own branch and folder. For a local worktree, use `--worktree <branch> --cwd <new-folder>`. Codex needs a linked worktree. pi needs a fresh clone (`--clone`). On another machine, give the builder a separate checkout. That keeps code changes separate. It doesn’t limit what a builder can do on your computer. We recommend a sandbox.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> When `dispatch` starts builders, it requests a sandbox by default for Codex, Antigravity and Grok Build. Whether that sandbox holds on your system is untested. In one pane run of Antigravity 1.6.4 on macOS, a script that tried to leave the sandbox stopped and asked first. The git commands the kit allows are an exception: they can leave it without asking, and a `git commit` that does runs your commit hook outside it, along with any tests the hook runs. In our runs on Linux (WSL2), Antigravity’s sandbox stopped a builder from committing; someone else then has to commit its work. Antigravity’s own docs say its sandbox has no effect on some systems. For Claude Code and pi builders it requests no sandbox by default. You can enable Claude Code’s sandbox. pi has no built-in sandbox.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> In Codex, trusting the folder lets `dispatch` and `land` run outside its sandbox. `dispatch` starts crew members. `land` runs your check command if configured and lands finished work by pushing it to `origin/main`. That check runs the builder’s code outside the sandbox, so read the change before trusting it.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> `dispatch` watches for known folder-trust prompts for ten seconds by default. It can answer without asking you if the prompt is still visible. By default this covers every role but the navigator and the helmsman in a recorded ticket worktree or a clone it made in that run. A harness may save that trust for the whole repository. To widen that to a helmsman, and to later starts in a clone it recorded, run `node scripts/dispatch.mjs --trust-machines local` yourself, in your repo, in a Herdr pane with no agent in it (add other machines by their Herdr labels, comma-separated). Even then, a helmsman is answered only in such a worktree or clone, and only when the commit checked out there is already in your main branch’s history. `--trust-machines none` withdraws extra answers. The default answers and the harness’s saved trust stay. Until you grant extra permission, `dispatch` may print “No extra prompts will be answered by default”: “extra” means beyond the ones it answers without asking. For Grok Build and pi, `dispatch` answers no dialog, even with that permission. It passes Grok Build’s `--trust` only when it starts a role other than those two in a clone it made in that run.

In such a clone, Grok Build’s `--trust` can let project hooks run. A Claude Code review clone can run hook scripts from the branch. In a fresh clone made for a non-coordinator, pi loads the repo’s own extensions and settings without asking. It can also install missing packages listed in `.pi/settings.json` and start enabled MCP servers from `.pi/mcp.json`. `/reload` can save trust for the clone’s own folder in `~/.pi/agent/trust.json`. Everywhere else, you answer any pi trust dialog. Even before you say yes, pi reads context files such as `AGENTS.md` and makes its first `sessionDir` lookup in project settings (pi’s `docs/security.md`).

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> After the installer names your crew, open each staffed harness once by hand in the main checkout. Finish setup, sign in and trust the folder if you recognize it. Claude Code, for example, may show a theme picker, a sign-in and “Trust this folder?”. The kit sets no permission mode for Claude Code; which one you use is your choice. In manual mode, expect a permission box before the kit’s `node scripts/…` and git commands, and before it saves a file. The installer prints first-run tips only for staffed harnesses. It has tips for Antigravity, Claude Code, Codex and pi. If an agent is waiting, check its pane. Allow only what you recognize, once or for that exact command. You can always say no.

</td>
</tr>
</table>

1. Clone the kit, then run the installer from the root of the git repo you want the crew in:

   ```bash
   git clone <public-url>
   cd <your-repo>
   npx <path-to-this-checkout>
   ```

   **`herdr-nakama` isn't published to npm yet**, so clone it and run your copy as above. Once it is published, you can run it straight from npm instead:

   ```bash
   npx herdr-nakama
   ```

   To install one exact version, name it: `npx herdr-nakama@0.1.0` (not tested from npm).
2. Start your harness, then ask it to run navigator-start

   Start it with the start command the installer printed (`Start every navigator session with ...`), the first session too. With `--skip-skills`, ask it to read and follow `docs/agents/skills/navigator-start/SKILL.md` instead of using a shortcut. If the installer prints a different path after `Start your harness, then ask it to read and follow`, use that path instead.

   If you installed the shortcuts, use the one for your harness. In Claude Code run `claude --model <model>` and type `/navigator-start`. In Codex run `node docs/agents/adapters/codex/coordinate.mjs` and type `$navigator-start`. In Antigravity run `agy --model <model>`, in Grok Build `grok --model <model>` and in pi `pi --provider <backend> --model <model>`, then ask it to run navigator-start. These manual Antigravity, Grok Build and pi starts use your harness settings. `dispatch` adds role settings when it starts a pane.

   The navigator is meant to walk you through setup, offer to plan your first ticket and write a handoff. Trial runs showed the setup with Claude Code, Codex and Antigravity (Codex needed you to run a command for it); with pi it needed help, and with Grok Build it is not tested. When it says onboarding is done, open a new session in the repo.
3. Start that new session and every later session with the same start command; `node scripts/setup-crew.mjs --start-command` prints it again. It brings the model you staffed as navigator, where the harness takes one. With `--skip-skills`, ask it to read and follow `docs/agents/skills/navigator/SKILL.md` instead of using a shortcut. If the installer prints a different path after `For later sessions, read and follow`, use that path instead. If you installed the shortcuts, use the one for your harness. In Claude Code run `claude --model <model>` and type `/navigator`. In Codex run `node docs/agents/adapters/codex/coordinate.mjs` and type `$navigator`; a plain `codex` lacks the rules that let `dispatch` and `land` run, and the session uses the model set in Codex. In the others, ask it to run navigator: in Antigravity run `agy --model <model>`, in Grok Build run `grok --model <model>` and in pi run `pi --provider <backend> --model <model>`. The navigator checks the handoff, queue and open panes, reports what needs you and recommends a next step. Tell it when to start the first ticket.

> **Coming from Matt Pocock's skills?** `/navigator` takes the place of `/ea` (formerly `/chief-of-staff`) here. His is a general assistant that hands work to subagents and remembers what it learns. Ours, inspired by Kun Chen's First Mate, does one job: it runs a crew of coding agents on your repo, with set steps for building, reviewing and landing each ticket. His work is still underneath: the crew uses his skills for grilling, domain modeling, TDD, code review and bug diagnosis, and our retrospectives grew out of his `/retro`.

### What the installer asks you

The installer asks for a builder and a reviewer. Each question says what the role does and lists the models this machine can use, with one suggested. Move with the arrow keys and press Enter; on a terminal without arrow keys, type the number. Answers can also be piped in, one a line. The last entry takes a name you type. Codex, Antigravity, Grok Build and pi are asked for their model lists; for Claude Code, or when a list fails or is slow, you see the kit's dated starter list. An unclear answer is asked again. The same model is allowed; the installer warns. The installer fills the other roles and prints any seats it cannot start yet. The navigator handles a single ticket itself. With two or more, a helmsman runs them; if none can start, the navigator asks you before it runs them itself.

The installer copies only the bundled skills. These include 13 skills by Matt Pocock and team for planning, testing, code review and other crew work. Find the rest in [Matt’s repository](https://github.com/mattpocock/skills). If you skip skills, the navigator uses the questions in [the vision guide](docs/agents/vision-guide.md#without-the-grill-skills) and the reviewer follows the review steps on its role card.

### What has been tried, harness by harness

Trial installs into a clean setup have been run with Claude Code, Codex, Antigravity and pi; some needed a person's help. With Grok Build, install and first start are not tested.

In trials the installer has staffed a whole crew from Claude Code alone, Codex alone, Antigravity alone and pi alone. Choose Antigravity (`agy`), Claude Code (`claude`), Codex (`codex`), Grok Build (`grok`) or pi (`pi`). Antigravity, Grok Build and pi are lightly tested. No trial shows a crew of only Codex, only Antigravity or only pi finishing a ticket without help; a crew of only Grok Build is not tested. The pi adapter supports only local models and has no starter models, so a pi-only install stops unless you are at a terminal (or pipe in answers) and pi lists a local model to pick; otherwise write the staffing rows by hand. If only local models can review a builder's work, `check-staffing` warns you but still allows the setup. Trials are optional.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stop-6-dark.svg">
  <img src="docs/images/stop-6-light.svg" alt="Stop 6 on the route" width="100%">
</picture>

## How the crew is set up

Each agent on your project is a **nakama**, working in one **role**. The crew is the set of nakama on a project, a pirate crew of friends. It has a light chain of command, but every member matters: each nakama is told to push back on an unclear, impossible or bad order instead of following it blindly. How reliably they do is not tested.

You are the **captain**. You write the vision and order the queue. The rest of the crew works from there.

The roles are named after the jobs on the Straw Hat crew. The drawing above shows four of the nine:

| Role | What it does |
| --- | --- |
| navigator | The nakama you talk to. Plots the route through the queue, staffs the crew and briefs the others. |
| helmsman | Runs one wave of tickets: dispatches them, runs `land` (which pushes reviewed work to `origin/main`) and sets ticket status. |
| shipwright | Builds one ticket on its own branch, test-first. |
| swordsman | Reviews a shipwright's work independently, preferably using another provider or a different model from the same provider. |
| sniper | Tests a branch against the running app from outside the code, and scouts risky tickets. |
| doctor | Diagnoses a bug that resists a first look. |
| archaeologist | Pieces together what the field, other people's lessons and the project's own records show, and brings it to the crew before a decision, with sources. Also looks up single questions. |
| cook | Keeps the dev environment, logs, data sources and context supplied. |
| musician | Writes the handoff, retro notes and wiki. Makes no code changes. |

In a test run the builder worked in its own labeled Herdr pane and a separate reviewer checked its work. The crew's rule is that the one who builds a ticket never approves it. `land` refuses a branch without a recorded passing review of its newest commit. Later commits may change only plan files (tickets and specs); any other change, even to a README, needs a new review. A reviewer on the builder's model or provider is not refused: `land` only warns, and only when your staffing file lists a better reviewer.

Which **harness** (the program a nakama runs in) and which **model** fill each role is **staffing**, kept in one JSON file. A role card names neither, so staffing can change without touching the roles. Each harness has a small **adapter** that holds its start command, where its skills and instructions live, and how it is guarded.

[`GLOSSARY.md`](GLOSSARY.md) explains the crew's words.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/loop-whole-dark.png">
  <img src="docs/images/loop-whole-light.png" alt="Captain sets priorities. The Archaeologist reports to the Navigator, who keeps one ticket or briefs a Helmsman for a wave of two or more. Fix &amp; review. The Shipwright builds. If app behavior changes, the Sniper tests it before independent Swordsman review. A clear first FAIL returns to the same builder. Once fixed, the work gets fresh review. The Doctor finds the cause of unclear failures and flakes. On a repeat (second FAIL) the Archaeologist joins the Doctor before another fix. After three unsuccessful fixes, park the ticket for the captain. PASS leads to landing checks. Land only after the caller saves the verdicts, logs the result and checks pass. The Cook cleans up closed, landed work. At wave end the Musician records lessons for the next session." width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/loop-build-dark.png">
  <img src="docs/images/loop-build-light.png" alt="Fix &amp; review. The Shipwright builds. If app behavior changes, the Sniper tests it before independent Swordsman review. A clear first FAIL returns to the same builder. Once fixed, the work gets fresh review. The Doctor finds the cause of unclear failures and flakes. On a repeat (second FAIL) the Archaeologist joins the Doctor before another fix. After three unsuccessful fixes, park the ticket for the captain. PASS leads to landing checks." width="100%">
</picture>

<img src="docs/images/aboard.png" alt="All hands aboard: a drawing of what is planned, with sample data, coming soon. A cutaway ship with three decks and two ladders holds ten animal crew figures by role. On the open deck stand the Helmsman at the wheel, the Navigator and the Doctor, who both need the captain, the Captain (You), and the Sniper in the lookout, state unknown. Below, the chart room and the sick bay are empty because their crew are on deck. One Shipwright figure in the workshop, beside crate 41, stands for three: two working, one resting. The Swordsman is in the training loft, the Archaeologist in the library, the Cook resting in the galley and the Musician off duty in the music room. A side panel shows the selected card, the Swordsman working on ticket 41 on the desktop, above a sample ticket log." width="100%">

<p align="center"><sub>A drawing of what is planned. Sample data. Coming soon.</sub></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stop-7-dark.svg">
  <img src="docs/images/stop-7-light.svg" alt="Stop 7 on the route" width="100%">
</picture>

## Below deck

<details>
<summary><h3>Install reference</h3> &nbsp;·&nbsp; Every installer option, and what it writes</summary>

To take the kit out again, see [Remove the kit](#remove-the-kit).

The one command runs this kit's `install.sh` against the current folder, and passes its arguments through. You can run the installer directly instead, from the root of the repo you want the crew in:

```bash
<path-to-this-checkout>/install.sh --dry-run    # list what would change; writes nothing
<path-to-this-checkout>/install.sh              # install
```

Both forms take the same options. You need a harness for each role you staff, with its own login and quota. The target must be a git repository.

With no folder argument the installer works on the current directory; pass a folder to target another. Options:

- `--builder <harness:model>` and `--reviewer <harness:model>` answer the two questions. For example, `--builder codex:gpt-6.3-astra --reviewer claude-code:opus`. Without a terminal, the installer prints and uses the recommendations for any omitted answers; with no flags, lines piped in answer the questions instead.
- For a custom model on a harness with multiple providers, include the model maker in your answer or flag as `harness:model@provider`, for example `agy:claude-opus-4-6@anthropic`. Only a listed provider after the final `@` counts as the maker. Keep any model pin intact, as in `agy:claude-haiku-4-5@20251001@anthropic`.
- `--dry-run`: preview the crew without questions and write nothing. On first install it uses the suggested crew unless you pass staffing flags. It prints `create`, `update` and `skip` lines for the kit files, a `merge` line when staffed harness settings need updating and a `set core.hooksPath` line where it would set it. It installs no skills and prints `Kit skills: skipped (dry run).` If files would change, the `Would write` list for the crew and options shown can include `AGENTS.md`, `CLAUDE.md`, `.herdr-nakama/version`, `.herdr-nakama/manifest` and the skill folders (one line for all of them unless you add `--list`). When nothing would change, a dry run prints `skip` lines for the files, then `Nothing changed.`
- `--list`: name each skill folder in that closing list, on a dry run or a real install.
- `--skip-skills` skips all skills, including the 13 copies from Matt Pocock and team.
- `--help` or `-h`: print the options and stop.
- `--force`: overwrite edited kit files recorded in `.herdr-nakama/manifest`. Each one is first copied into a new folder under `nakama-replaced/` in the Git directory (`.git/` in a plain clone), and the run prints the path. If a copy fails, nothing is replaced. The files you fill in are left alone once you have edited them: `VISION.md`, `.nakama.conf`, and `environments.md`, `habits.md`, `standards.md` and `domain.md` in `docs/agents/`. To get a blank one back, delete it and run the installer. The run stops before writing anything if a file it would replace is a symbolic or hard link, or sits in a folder that links out of the repo. Your own files and staffing stay untouched.

What it does:

1. Checks the proposed crew before writing anything, generates `docs/agents/staffing.json` on first install and copies the kit's files into your repo (the guide to them is below).
2. If Claude Code is staffed, merges the Claude Code adapter's settings template (deny and ask rules, and a command-shape hook) into `.claude/settings.json`. If Codex is staffed, it adds the compact reminder to `.codex/hooks.json`. It adds the kit's section to `AGENTS.md`, between `herdr-nakama:start` and `herdr-nakama:end` markers, and leaves the rest of your `AGENTS.md` alone. It creates `CLAUDE.md` with the line `@AGENTS.md`, or adds that line to your own `CLAUDE.md` if it is missing.

3. Points `core.hooksPath` at the main checkout's `scripts/hooks` (the pre-commit guardrail) by absolute path, so a commit in a linked worktree runs the main checkout's hook and reads its `.nakama.conf`. After moving the repo, run the installer again: until then Git finds no hook and says nothing, so commits are not checked. The installer replaces the old value, and says so, when the kit was installed here before and the value is in the repo's local config, is an absolute path ending in `/scripts/hooks` and nothing exists there. Any other value stays. From a linked worktree it needs the kit, at this version, in the main checkout first; while the main checkout's hook is missing or older, a re-run over the kit's old `scripts/hooks` value stops without writing. It does this unless Git already sets it at any scope, the default hooks directory contains an executable hook other than a `.sample` file, or a hook manager is present ([Your other tools](#your-other-tools)). In each case the installer preserves your hooks. If your hooks live elsewhere, add

   <details>
   <summary><b>The line to add to your hook</b></summary>

   ```sh
   (exit $?) && /bin/sh -c 'cd -P "./$(unset GIT_DIR; git rev-parse --show-cdup 2>/dev/null)" || exit; set -- "$(k=scripts/hooks/pre-commit; c="$(git rev-parse --git-common-dir)" || exit; g="$(git rev-parse --git-dir)" || exit; if ! [ "$g" -ef "$c" ]; then m=; if [ "$c/../.git" -ef "$c" ]; then w="$(unset GIT_DIR GIT_WORK_TREE; git -C "$c/.." rev-parse --is-inside-work-tree)" || exit; [ "$w" != true ] || m="$c/../$k"; fi; if [ -x "$m" ] && grep -qs "nakama-hook: config-from-main" "$m.mjs"; then k="$m"; elif [ -n "$m" ] && [ -e "$m.mjs" ] || [ -e "$k" ] || [ -e "$m" ]; then echo "Nakama: no current kit pre-commit in the main checkout; update the main checkout" >&2; exit; fi; fi; [ -x "$k" ] || k=:; printf %s "$k")"; [ -n "$1" ] || exit; "$1"' || exit
   ```

   </details>

   as the last command in your pre-commit shell hook, but before a closing `exec` or `exit`; it keeps your hook's own result, runs the main checkout's copy, also from a linked worktree, and replaces an older kit line you added. If the command just before the line fails, even harmlessly (such as `grep -q x f && echo note`), the commit is refused and the line prints no message; end that command with `|| true`. If your hook changes to a folder inside the checkout, the line goes back to the top by itself. After a `cd` into another Git repo (a submodule, for one), into `.git` or out of the checkout, it can skip the kit's checks without a message. In a checkout opened with `git --git-dir ... --work-tree ...`, a `cd` even into a subfolder does the same. Put any such `cd` in brackets, as in `(cd vendor/lib && make)`. This skips the kit in repos without it and blocks the commit if the kit check fails. One exception: in a linked worktree, the line also blocks every commit in a repo without the kit that has its own `scripts/hooks/pre-commit`, because it takes that file for an older kit hook. If the kit's hooks folder is already configured, the installer lists any default hooks Git skips. A dry run reports the same decision.
4. Copies the kit's own skills (`implement-ticket`, `navigator-start` and `navigator`) and 13 by Matt Pocock and team (`code-review`, `codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grill-with-docs`, `grilling`, `improve-codebase-architecture`, `pr`, `prototype`, `research`, `tdd`, `wayfinder`, `writing-for-agents`) into `.agents/skills/` and links them from `.claude/skills/`. This fetches nothing. Existing outside skills and `skills-lock.json` stay untouched. Claude Code reads `.claude/skills/`. Codex, agy, Grok Build (`grok-build`) and pi read `.agents/skills/`. A skill that is already present is skipped.
5. Writes `.herdr-nakama/version` and `.herdr-nakama/manifest` (generated staffing is marked `generated` instead of storing its hash).

The installer never replaces an existing kit skill, even with `--force`. It names edited copies it keeps. If it reports an older kit skill, move both entries for that skill in `.agents/skills/` and `.claude/skills/` aside in the owning checkout, then rerun the installer. Keep your copies until you’ve checked the new skill. A dry run shows the same notices.

**Running it again** skips the questions and keeps valid staffing byte for byte. The installer updates untouched kit files and reports `skip <file> (edited)` for edits (line ends that Git changed are not an edit); `--force`, above, replaces them after a copy. A run that replaces the kit's section in `AGENTS.md`, with or without `--force`, first copies `AGENTS.md` into `nakama-replaced/` and prints the path. It records identical files and keeps your own documents. A differing file with no manifest entry counts as yours, including when the manifest is missing. If it conflicts with a script, adapter JSON, role card or `docs/agents/workflow.md`, or staffing is invalid, the installer stops before writing anything. The same applies if a directory or broken symlink occupies a kit file path, or a file or broken symlink blocks a required directory. Move or rename the listed paths or fix staffing, then rerun the same command. A dry run checks the same files. When nothing changed it prints `Nothing changed.` An installer older than the version in `.herdr-nakama/version` stops before writing anything, also with `--force`; to go back to an older kit on purpose, delete that file and run the same command again. The `VISION.md` template is written only when your repo has no vision file yet.

**Links** A first install or a later run stops, writing nothing, when a write would leave the repo through a link or go into the Git directory through one, or when two writes would land in one file. The installer's records in `.herdr-nakama/` also may not link to another place in the repo. A linked `docs` or `.claude` folder still installs, also when it leads out of the repo; `--force`, above, is stricter about the files it replaces.

### Your other tools

Prettier, ESLint and TypeScript may check the kit's files and fail on them. The installer reports Prettier and ESLint configs at the repo root and `checkJs` enabled in `tsconfig.json`. It leaves those configs alone.

Have your tool skip the files listed in `.herdr-nakama/manifest`. For Prettier, run this after installing the kit.

```sh
{ echo; cut -d' ' -f2- .herdr-nakama/manifest; } >> .prettierignore
```

The installer can also write to `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, `.codex/hooks.json`, `.agents/skills/` and `.claude/skills/`. These can hold your own text, so skip them only if you want to.

For ESLint's ignores or `exclude` in `tsconfig.json`, use these paths. Skipping a folder also skips your own files in it. Use individual paths from the manifest for folders you share with the kit.

```gitignore
VISION.md
docs/agents/
scripts/adapters/
scripts/hooks/
scripts/append-line.mjs
scripts/await-relay.mjs
scripts/call-log.mjs
scripts/check-adapters.mjs
scripts/check-freshness.mjs
scripts/check-plans.mjs
scripts/check-staffing.mjs
scripts/claims.mjs
scripts/conformance.mjs
scripts/context-size.mjs
scripts/crew-board.mjs
scripts/crew-render.mjs
scripts/crew-sidebar.mjs
scripts/crew-status.mjs
scripts/day-one-check.mjs
scripts/detect-check.mjs
scripts/detect-stage.mjs
scripts/dispatch-core.mjs
scripts/dispatch.mjs
scripts/fetch-back.mjs
scripts/guardrail-config.mjs
scripts/herdr-events.mjs
scripts/host-label.mjs
scripts/kit-paths.mjs
scripts/kit-self-check.mjs
scripts/land-decision.mjs
scripts/land.mjs
scripts/machine-facts.mjs
scripts/merge-settings.mjs
scripts/on-path.mjs
scripts/own-panes.mjs
scripts/plan-check.mjs
scripts/plans-dir.mjs
scripts/reconcile.mjs
scripts/relay-result.mjs
scripts/relieve.mjs
scripts/save-proposals.mjs
scripts/setup-crew.mjs
scripts/staffing.mjs
scripts/standards-sources.mjs
```

The installer leaves `core.hooksPath` unset when Husky, lefthook or pre-commit is in the repo but not set up yet, and prints the line for that tool to run. If `core.hooksPath` is already the kit's, it stays, and the installer warns and prints the same line. When `docs` or `.claude` is a link out of the repo, it names the folder the files go to.

</details>

<table>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> **After moving the repo**, run the installer again: until then Git finds no hook and says nothing, so commits are not checked.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> **If you add the kit’s line to your own hook**, a `cd` before it into another Git repo, into `.git` or out of the checkout can skip the kit’s checks without a message.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> **After cloning an installed repo**, run the installer once in the clone. Git does not copy `core.hooksPath`, so until then commits in the clone are not checked by that hook, and Git says nothing. `npx herdr-nakama@<version>`, with the version in `.herdr-nakama/version`, turns the check on without upgrading the kit (if npm can't find the package, run your checkout at that version). With a hook manager, follow the [hook instructions](#your-other-tools) instead. `node scripts/kit-self-check.mjs` says whether the check is on and prints that command. `land` runs the check command if configured, even if the commit hook is off.

</td>
</tr>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> When active, the Claude Code command-shape hook checks Bash calls in your own sessions as well as crew panes. Check that it’s enabled in each checkout. Claude Code before 2.1.295 can let a call through if the hook cannot start or times out. It wants one plain command per call, so it refuses `a && b`, as well as chains with `||`, `;` or `&`, pipes other than one trailing `less`, `more`, `head` or `tail`, command substitution, heredocs, multi-line commands, subshells, `pushd`/`popd` and a second shell such as `sh -c`. It also refuses `git commit -F`, `git commit --no-verify`, `git reset --hard`, a forced `git push`, `rm -rf`, a change to `core.hooksPath` and a few like them; [the check's code](kit/adapters/claude-code/command-shape.mjs) lists them at the top.

The command guard reads each command as text. It catches slips, not someone determined to get round it. Also block forced pushes on your Git host, which holds however the command is spelled.

</td>
</tr>
</table>

<details>
<summary><h3>First steps</h3> &nbsp;·&nbsp; From vision to the first ticket</summary>

1. **Write the vision.** Fill in `VISION.md` (a page: what the project is, who it is for, what good looks like, what it will not do). [`docs/agents/vision-guide.md`](kit/docs/agents/vision-guide.md) says why it comes first. The vision breaks ties when a spec is silent, so fewer questions reach you.
2. **Check the check command.** `/navigator-start` suggests your repo's own build-and-test command and saves it when you agree. To change it later, edit `check_command` in `.nakama.conf`. At commit and at landing, the check command still runs the branch’s own code. Review that code before running checks on an unfamiliar branch. A check that needs installed packages must install them first, because each ticket is checked in a new worktree.
3. **Commit the install.** Do this before any worktree is cut. A worktree cut earlier starts without the kit. `navigator-start` offers to make this commit.
4. **Change the crew if needed.** To add another supported harness later, install it, sign in and run `node scripts/setup-crew.mjs` from your repo root. Choose it for either default. For a manual change to any role, including navigator, edit `docs/agents/staffing.json`, run `node scripts/check-staffing.mjs`, then run `node scripts/setup-crew.mjs --sync-settings` before starting a new session. See the [staffing guide](kit/docs/agents/staffing-guide.md#overriding-a-default) for flags and the [adapter guide](kit/docs/agents/add-a-harness.md) for other harnesses.
5. **Order the queue.** Check `plans_dir` in `.nakama.conf`. If `plans_dir` is unset, use `docs/plans`. Create one folder per feature there. For example, with `plans_dir=docs/crew-plans`, write `docs/crew-plans/example/spec.md` and put one file per ticket in `docs/crew-plans/example/issues/`. List the tickets in the spec in the order you want them built. See `docs/agents/issue-tracker.md` for the format.
6. **Talk to the navigator.** After the navigator reports, tell it what to do next. It picks the first ticket that is `ready-for-agent` with every `Blocked by:` ticket done, briefs a nakama and hands over.

</details>

<details>
<summary><h3>How work moves</h3> &nbsp;·&nbsp; dispatch, review, land</summary>

[`docs/agents/workflow.md`](kit/docs/agents/workflow.md) is the full flow. In short:

- **`dispatch`** starts a nakama from its staffing row and a brief, through its harness adapter, in a labeled pane of a Herdr workspace it never guesses:

  ```bash
  node scripts/dispatch.mjs <role> <ticket> [--worktree BRANCH --cwd DIR] [--row N | --model M | --harness H] [--brief FILE] [--dry-run]
  ```

  Add `--dry-run` to see the start line without starting anything. [`docs/agents/dispatch.md`](kit/docs/agents/dispatch.md) lists every flag, the pane cap, the call log and the trust prompts.
- **`land`** pushes the reviewed work to the main branch on `origin`:

  ```bash
  node scripts/land.mjs <branch>
  ```

  It fast-forwards local main if needed, then rebases a copy of the ticket branch in a temporary worktree onto the main commit fetched from `origin`. It runs the configured check there or says it’s landing without a check. The push must be a fast-forward. `land` then tries to fast-forward the shared checkout. If the push succeeds but the shared checkout cannot follow, `land` tells you. The kit's tests show it refusing a diverged or already-rebased branch, a dirty tree, a failing check and a branch with no recorded review, saying the rule and the fix; a trial run showed the last one. `land` itself never force pushes, though a fix it prints may ask you to force push your ticket branch, with a lease. Its known gaps are under [Known limits](#known-limits).

  If your repo has no `origin` yet, create an empty repository on your Git host, run `git remote add origin <url>`, and push your main branch there (for example `git push -u origin main`).

  With `plans_dir` set to a folder other than `docs/plans`, `land` looks for the ticket in that folder on `origin/main`. If it isn't there, `land` won't land a numbered branch by its number alone. Pass `node <root>/scripts/land.mjs --ticket <path> <branch>`, or rename the branch. Commit `.nakama.conf` as a plain file: `land` reads the folder from the copy on `origin/main`. If that copy is a link, `land` refuses. If `origin/main` has no copy and the file on disk names another folder, `land` refuses to guess the ticket. `--ticket` takes a path from the shared checkout's root, or an absolute path inside that checkout, and any link in it must stay inside. The refusal prints a command for each ticket file with that number that meets this, which may be none. If a printed file is missing from your checkout, run the fast-forward the message gives first. If `origin/main` changes which ticket the branch means while `land` runs, `land` refuses: land again.
- A **call** is one nakama asking another to do a piece of work, with the method left to the callee; the callee answers `DONE` or `NEEDS`. A nakama that cannot do an order returns `NEEDS` with the reason and a suggested fix.

</details>

<table>
<tr>
<td>

<img align="left" src="docs/images/buoy.svg" alt="Warning buoy" width="44"> The crew’s rules ask a shipwright to build the ticket on its own branch, test-first, and run the check command, and a swordsman to review the branch on its own. One trial run showed that: a failing test first, then a passing one, then a separate review. The rules also ask a sniper to check the running app where the ticket changes behaviour, but do not count on it: in one trial no sniper was called on any of three tickets that changed the app, though in the to-do run a tester checked every ticket. The captain can choose the same model for both roles. `check-staffing` warns when the roles share a provider.

</td>
</tr>
</table>

<details>
<summary><h3>What gets installed</h3> &nbsp;·&nbsp; Paths the installer can write</summary>

If files would change, a dry run lists them under `Would write` for the crew and options shown.

| Path | What it is |
| --- | --- |
| `VISION.md` | Vision template, written only if you have no vision file. |
| `.nakama.conf` | Guardrail config: `check_command`, `main_branch`, `plans_dir`, `host`. |
| `.gitignore` | Adds `private/` so handoffs stay out of Git; leaves your existing lines unchanged. |
| `AGENTS.md`, `CLAUDE.md` | Your project instructions, with the kit's section merged into `AGENTS.md`; `CLAUDE.md` holds `@AGENTS.md`. |
| `.claude/settings.json` | If Claude Code is staffed, the kit’s deny and ask rules and hooks. |
| `.codex/hooks.json` | If Codex is staffed, a reminder after compaction. |
| `.agents/skills/`, `.claude/skills/` | The installer copies only the bundled skills into the first folder and links them from the second. It includes `implement-ticket`, `navigator-start`, `navigator` and the following skills by Matt Pocock and team. `code-review`, `codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grill-with-docs`, `grilling`, `improve-codebase-architecture`, `pr`, `prototype`, `research`, `tdd`, `wayfinder`, `writing-for-agents`. |
| `.herdr-nakama/version`, `.herdr-nakama/manifest` | Installed kit version and hashes of managed files for re-runs. Generated staffing is marked `generated`. |
| `docs/agents/workflow.md` | How work moves from queue to main. |
| `docs/agents/handoffs.md` | How a session hands work to the next. |
| `docs/agents/vision-guide.md` | How to write the vision. |
| `docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md` | Plan and ticket format, and the five triage labels. |
| `docs/agents/domain.md`, `docs/agents/standards.md` | How to read the glossary and ADRs, and an index of your repo's written rules. |
| `docs/agents/environments.md` | What each machine can run; written only when absent. |
| `docs/agents/habits.md` | Shared habits, the captain’s choices and lessons from retros. |
| `docs/agents/staffing.json`, `docs/agents/staffing-guide.md` | Who fills each role, and the rungs. |
| `docs/agents/dispatch.md` | The `dispatch` reference. |
| `docs/agents/adapter-contract.md`, `docs/agents/add-a-harness.md` | What an adapter must hold, and how to add a harness. |
| `docs/agents/adapters/claude-code/` | Claude Code adapter: `adapter.json`, `README.md` and `settings.template.json`. |
| `docs/agents/adapters/codex/`, `scripts/adapters/codex/user-rules.mjs` | Codex adapter: `adapter.json`, `README.md` and `coordinate.mjs`, which starts a Codex navigator, and its check for user settings the kit's flags would drop. |
| `docs/agents/adapters/grok-build/`, `scripts/adapters/grok-build/user-rules.mjs` | Grok Build adapter: `adapter.json` and `README.md`, and its check for a user sandbox profile the kit's flag would replace. |
| `docs/agents/adapters/pi/` | Pi adapter: `adapter.json`, `README.md` and `coordinate-guard.ts`. |
| `docs/agents/adapters/agy/`, `scripts/adapters/agy/user-rules.mjs` | `agy` adapter: `adapter.json`, `README.md` and `reviewer-settings.json`, and its check for project files that name programs agy would run. |
| `docs/agents/roles/README.md` | The shared rules for every role card. |
| `docs/agents/roles/<role>.md` | One card for each of the nine roles: navigator, helmsman, shipwright, swordsman, sniper, doctor, archaeologist, cook, musician. |
| `docs/agents/roles/briefs/` | Brief templates: `shipwright.md`, `sniper.md`, `swordsman.md`, `wave-helmsman.md` and `archaeologist-survey.md`. |
| `docs/agents/skills/navigator/SKILL.md` | A copy of the returning-session skill’s source. |
| `docs/agents/skills/navigator-start/SKILL.md` | A copy of the first-session skill's source. |
| `scripts/dispatch.mjs`, `dispatch-core.mjs`, `relay-result.mjs`, `await-relay.mjs`, `kit-paths.mjs` | `dispatch`, its core, relaying a done line back and waiting for it, and the path lookup the other scripts share. |
| `scripts/call-log.mjs`, `host-label.mjs` | Build and read the call log `dispatch` appends to, and the host label it stamps. |
| `scripts/append-line.mjs` | Appends one line to the call log or a claim file, and checks it can be read back. |
| `scripts/staffing.mjs`, `check-staffing.mjs` | Loads the staffing file; checks it. |
| `scripts/setup-crew.mjs`, `merge-settings.mjs` | Proposes and changes the crew; adds settings without removing yours. |
| `scripts/on-path.mjs` | The one check for whether a program is on this machine: found, hidden or missing. |
| `scripts/detect-check.mjs`, `detect-stage.mjs`, `day-one-check.mjs`, `kit-self-check.mjs`, `standards-sources.mjs`, `machine-facts.mjs` | First-session helpers: find your check command and repo stage, try the command, check the kit, list standards files and describe the machine. |
| `scripts/save-proposals.mjs` | Saves the texts you approved in the first session when the navigator’s sandbox cannot write them: lists the files, then writes them. |
| `scripts/check-adapters.mjs` | Checks the adapters. |
| `scripts/land.mjs`, `land-decision.mjs` | `land`, and the rules it refuses by. |
| `scripts/fetch-back.mjs` | Brings a candidate's branch back from a clone. |
| `scripts/plan-check.mjs`, `check-plans.mjs`, `check-freshness.mjs` | Plan, ticket and freshness checks. |
| `scripts/guardrail-config.mjs` | Reads `.nakama.conf`. |
| `scripts/plans-dir.mjs` | Checks the `plans_dir` setting for `land` and the kit check. |
| `scripts/hooks/pre-commit`, `scripts/hooks/pre-commit.mjs` | The guardrail: plan check, then your check command. |
| `scripts/hooks/.gitattributes` | Keeps LF line ends in `scripts/hooks/pre-commit`, which cannot run with CRLF. It names no other file. |
| `scripts/crew-status.mjs`, `claims.mjs`, `reconcile.mjs` | A nakama's claim about its own state, and the reconciler that merges claims with ticket status, the call log and Herdr's agent list. |
| `scripts/crew-board.mjs`, `crew-render.mjs`, `herdr-events.mjs`, `crew-sidebar.mjs` | The crew table from that snapshot, kept live by Herdr's events with `--live`, and suggested Herdr sidebar rows. |
| `scripts/own-panes.mjs` | Lists this repo’s panes for the returning navigator: pane id, name and status, nothing of another repo. |
| `scripts/conformance.mjs` | Read-only rates of house-rule breaks over the call log. |
| `scripts/relieve.mjs` | The part of `dispatch --relieve`, which replaces a full helmsman: finds the old one, checks its handoff and words what its successor is told. The successor starts on the old one's machine. At the default limits a relief works on this machine only; a named machine needs `maxPerModel` 2, or a `--row` with another model. |
| `scripts/context-size.mjs` | Shows the current context size and warns the helmsman once at the handover mark. |
| `scripts/adapters/claude-code/context-size.mjs`, `scripts/adapters/codex/context-size.mjs` | Read the latest context size recorded by Claude Code or Codex. |
| `scripts/adapters/claude-code/` | Claude Code's command-shape hook (`command-shape.mjs`, `command-shape-hook.mjs`) and status line (`statusline.mjs`, `statusline-settings.json`). |

</details>

<details>
<summary><h3>Remove the kit</h3> &nbsp;·&nbsp; Taking it out again, step by step</summary>

Finish or stop the crew's work first, and close its panes. Then run these steps from the root of the main checkout, on the branch that holds the install, with nothing uncommitted. Save a copy of your edits before reverting the commits that brought the kit in. If you can't tell whether something left over is yours or the kit's, keep it.

**Never committed the install?** These steps undo commits, so they have nothing to undo yet. Start at [Remove an install you never committed](#remove-an-install-you-never-committed), which brings you back here.

**If a step says stop, skip all remaining commands.** Automatic removal needs a version record in the current commit or, for an uncommitted install, a new version file marked in the installer’s index copy. If Git ignored the record, use the manual steps below.

**To remove the kit by hand**, back up your files and staged changes. Compare `git diff`, `git diff --cached` and `git status --ignored --short --untracked-files=all` with the installer’s file list or a pre-install copy. For committed files, use `git log -p -- <file>` to separate the install from later edits. Check `core.hooksPath` as described in step 1 and restore its previous value only if the installer changed it. Remove the kit’s harness hooks before removing their scripts. In shared files, undo only the kit’s additions. Check the leftovers below, including ignored files. Keep your edits and anything you cannot identify.

1. Give Git its own hooks back. The installer may have pointed `core.hooksPath` at the kit's `scripts/hooks`. If that value outlives the folder, Git skips your own `.git/hooks` without a message. Clearing it means Git stops running the hooks in `scripts/hooks`, so if you keep hooks of your own there, skip this command: Git goes on using that folder. This clears the value only when it names that folder:

   ```bash
   record=.herdr-nakama/version
   preview=$(git rev-parse --git-path herdr-nakama-diff-index)
   if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
     echo 'Stop. Fetch the full history with git fetch --unshallow and start again.' >&2
     false
   elif git cat-file blob HEAD:.herdr-nakama/version 2>/dev/null | grep -q . ||
        { [ -f "$preview" ] && [ -s "$record" ] && git diff --cached --quiet &&
          [ "$(git ls-files --others --exclude-standard -- "$record")" = "$record" ] &&
          [ "$(GIT_INDEX_FILE="$preview" git diff --name-only --diff-filter=A -- "$record")" = "$record" ]; }; then
     case "$(git config --local --get core.hooksPath; echo end)" in
       scripts/hooks$'\n'end | "$(git rev-parse --show-toplevel)/scripts/hooks"$'\n'end) git config --local --unset core.hooksPath ;;
     esac
   else
     printf '%s\n' 'Stop. Remove the kit by hand.' \
       'Compare git diff and git diff --cached with your backup or the installer file list.' \
       'Run git status --ignored --short --untracked-files=all. Check .herdr-nakama/, AGENTS.md and CLAUDE.md.' \
       'Review committed edits with git log -p -- <file>. Restore core.hooksPath only if the installer changed it.' \
       'Remove only verified kit hooks, then kit files and edits. Keep your own work and anything uncertain.' >&2
     false
   fi
   ```

   A value that stays is yours, or names the repo's old folder if you moved it. Look with `git config --local --get core.hooksPath`, and clear an old one with `git config --local --unset core.hooksPath` if it is the kit's. If yours was the relative `scripts/hooks`, the installer made it a full path. If you added the kit's line to your own pre-commit hook, delete that line.
2. A shallow clone can make an unrelated commit look like the install. If Git reports a shallow clone, run `git fetch --unshallow` and start again. List every file changed by each commit that touched an install record. If you removed the kit before, `last` is that removal, and only newer commits count:

   ```bash
   if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
     echo 'Stop. Fetch the full history with git fetch --unshallow and start again.' >&2
     false
   elif git cat-file blob HEAD:.herdr-nakama/version 2>/dev/null | grep -q .; then
     last=$(git log -1 --format=%H --diff-filter=D -- .herdr-nakama/version) &&
       git log --stat --full-diff ${last:+$last..}HEAD -- .herdr-nakama/version .herdr-nakama/manifest
   else
     echo 'Stop. Remove the kit by hand. Check git diff, git diff --cached and git status --ignored --short --untracked-files=all against your backup. Remove only verified kit changes. Keep unrelated work.' >&2
     false
   fi
   ```

   **Check every change.** For each listed commit, run `git show --patch <id>` with its full ID and review the whole patch. A revert undoes the whole commit. If any commit mixes kit changes with your own work, or ownership is unclear, stop before step 3. Undo only verified kit changes by hand. Keep everything uncertain.

3. Revert only the commits you checked, newest first.

   ```bash
   if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
     echo 'Stop. Fetch the full history with git fetch --unshallow and start again.' >&2
     false
   elif git cat-file blob HEAD:.herdr-nakama/version 2>/dev/null | grep -q .; then
     last=$(git log -1 --format=%H --diff-filter=D -- .herdr-nakama/version) &&
       ids=$(git log --format=%H ${last:+$last..}HEAD -- .herdr-nakama/version .herdr-nakama/manifest) &&
       [ -n "$ids" ] && git revert --no-edit $(printf '%s\n' "$ids")
   else
     echo 'Stop. Remove the kit by hand. Check git diff, git diff --cached and git status --ignored --short --untracked-files=all against your backup. Remove only verified kit changes. Keep unrelated work.' >&2
     false
   fi
   ```

   If Git stops on a conflict, check the file against your saved copy. Cut it down to your own lines, then keep it with `git add <file>`, or remove it with `git rm <file>` if none are yours. Then run `git revert --continue`.

   If you already reverted a mixed commit, `git show <commit>:<file>` prints the old one, where `<commit>` is the last one before the reverts. Copy back only your own lines, because `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json` and `.codex/hooks.json` can hold the kit’s part too. If you keep `private/`, check that `.gitignore` still lists it before your next commit, so your notes don't get committed.

Even with a clean `git status`, check for `.herdr-nakama/version` and the file of managed paths and hashes. Run `git status --ignored --short --untracked-files=all -- .herdr-nakama/` to see their names, then compare them with [Install reference](#install-reference). Remove only records you recognize as the kit’s.

**Ignored instruction files.** After step 3, inspect both files even if the revert succeeded and the tree looks clean. Plain `git status` omits ignored files, and a revert cannot restore them. Run `git status --ignored --short --untracked-files=all -- AGENTS.md CLAUDE.md` and open each file marked `!!`.

Before editing, compare each file with your saved copy from before installation. If ownership or marker boundaries are unclear, leave the uncertain lines alone. Keep your own rules and later edits. Do not stage ignored files.

- In `AGENTS.md`, remove only the kit’s section from `herdr-nakama:start` through `herdr-nakama:end`, including both markers.
- In `CLAUDE.md`, remove the `@AGENTS.md` line only if this install added it. Keep an earlier import.

In either file, remove the blank line just before the removed section or import only if your saved copy confirms this install added it.

What these steps leave behind ("the Git directory" is the folder `git rev-parse --git-common-dir` prints):

- **May hold your own work:** `private/` (handoffs and notes, not in Git, so a deleted file is gone), `docs/plans/` (your specs and tickets), `handoffs/` in the Git directory, `nakama-replaced/` there too (copies of files a run replaced; a clone does not carry them), any document you wrote with the crew, and the crew's branches, worktrees and clones. Read each one before you delete anything.
- **May be yours or the kit's:** skills in `.agents/skills/` and `.claude/skills/`, `skills-lock.json` and harness settings, when Git ignores them or you committed them separately. A name alone doesn’t tell you who added a skill or rule. If Claude Code’s command-shape hook stays active after `command-shape-hook.mjs` is gone, it refuses every Bash command. Check the main checkout and each linked worktree. Remove any remaining kit hooks that call `command-shape-hook.mjs` or `compact-reminder.mjs` in `.claude/settings.json`, and the `compact-reminder.mjs` hook in `.codex/hooks.json`. Keep your own settings.
- **The kit's own records:** `briefs/`, `claims/`, `relays/`, `transcripts/`, `calls.jsonl`, `crew-snapshot.json`, `machine-overlay.json`, `dispatch-*.json`, and `herdr-nakama-diff-index` in the Git directory (an install run from a linked worktree leaves the last one in `worktrees/<name>/` there). `dispatch-worktrees.json` and `dispatch-clones.json` say where the crew's worktrees and clones are. Codex can also leave `.nakama/` in the repo and `nakama-build-*.config.toml` files in your Codex home folder, which your other repos may still use.

</details>

<details>
<summary><h3>Remove an install you never committed</h3> &nbsp;·&nbsp; For an install that is not in a commit yet</summary>

From the root of the main checkout, check that `git diff --cached` prints nothing. If you have staged changes, leave them intact and use the manual steps in [Remove the kit](#remove-the-kit).

**Check before staging.** Use this block if you ran the installer only once, it finished successfully and it reported `Created a removal index for this first install: herdr-nakama-diff-index.` Compare the current files with the installer’s `Files and skill folders written` list. The block below stages whole files, including later edits.

If there is no fresh removal index, the copy is missing, you ran the installer again, Git ignored the version record or you are unsure about any edits, skip the block. Check `git status --ignored --short --untracked-files=all` and follow the manual steps above.

Otherwise run step 1 of [Remove the kit](#remove-the-kit) first. If it stops, leave the index and hooks alone.

The first command stages new files the installer marked in its index copy. The second looks for the kit’s additions to tracked instructions, ignore rules and hooks.

```bash
record=.herdr-nakama/version
preview=$(git rev-parse --git-path herdr-nakama-diff-index)
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
  echo 'Stop. Fetch the full history with git fetch --unshallow and start again.' >&2
  false
elif [ -f "$preview" ] && [ -s "$record" ] && git diff --cached --quiet &&
     [ "$(git ls-files --others --exclude-standard -- "$record")" = "$record" ] &&
     [ "$(GIT_INDEX_FILE="$preview" git diff --name-only --diff-filter=A -- "$record")" = "$record" ]; then
  GIT_INDEX_FILE="$preview" git diff --name-only --diff-filter=A -z | GIT_LITERAL_PATHSPECS=1 xargs -0 git add --
  {
    kit_addition() {
      if git diff --no-color --diff-filter=M -- "$1" | grep -E "^[+]${2}" >/dev/null; then
        printf '%s\0' "$1"
      fi
    }
    kit_addition AGENTS.md '<!-- herdr-nakama:start -->'
    kit_addition CLAUDE.md '@AGENTS[.]md[[:space:]]*$'
    kit_addition .gitignore 'private/[[:space:]]*$'
    kit_addition .claude/settings.json '.*adapters/claude-code/(compact-reminder|command-shape-hook)[.]mjs'
    kit_addition .codex/hooks.json '.*adapters/claude-code/compact-reminder[.]mjs'
  } | GIT_LITERAL_PATHSPECS=1 xargs -0 git add --
else
  printf '%s\n' 'Stop. Remove the kit by hand.' \
    'Compare git diff and git diff --cached with your backup or the installer file list.' \
    'Run git status --ignored --short --untracked-files=all. Check .herdr-nakama/, AGENTS.md and CLAUDE.md.' \
    'Remove only verified kit hooks, then kit files and edits. Keep your own work and anything uncertain.' >&2
  false
fi
```

Review `git diff --cached` before committing. With the index copy, your own untracked files stay out of the commit. Leave ignored files out. For `AGENTS.md` and `CLAUDE.md`, follow **Ignored instruction files** in [Remove the kit](#remove-the-kit) after step 3. If the staged changes include anything unrelated or the version record is missing, stop and use the manual steps. If the commit fails, stop.

```bash
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
  echo 'Stop. Fetch the full history with git fetch --unshallow and start again.' >&2
  false
elif [ "$(git diff --cached --name-only --diff-filter=A -- .herdr-nakama/version)" = .herdr-nakama/version ] &&
     git cat-file blob :.herdr-nakama/version 2>/dev/null | grep -q .; then
  git commit -m 'Herdr Nakama install'
else
  echo 'Stop. Remove the kit by hand. Check git diff, git diff --cached and git status --ignored --short --untracked-files=all against your backup. Remove only verified kit changes. Keep unrelated work.' >&2
  false
fi
```

Inspect ignored records in `.herdr-nakama/` even if Git reports a clean tree. Before steps 2 and 3 of [Remove the kit](#remove-the-kit), check two things.

- Check any pre-existing untracked files and ignored files such as `.codex/hooks.json`. Remove only the kit’s additions by hand.
- If you included uncommitted edits of yours, stop before step 3 and undo only the kit’s changes by hand.

</details>

<details>
<summary><h3>For this repo's own work</h3> &nbsp;·&nbsp; Working on the kit itself</summary>

```bash
npm test                      # the whole suite, including the personal-data check
npx skills install            # restore Matt's skills from skills-lock.json after cloning
scripts/worktree-setup.sh <worktree-path>   # in an agent worktree, link skills and private/
```

The kit's own source sits under `kit/`; the installer copies it into an adopting repo as listed above. Never commit `private/`, and keep personal data out of every committed file.

</details>

## Antigravity, role by role

Antigravity (`agy`) is lightly tested. This is what runs have shown with it, one role at a time, mostly from one run each. It does not show that a crew made of Antigravity alone finishes a ticket without help.

| Role | Shown with Antigravity |
| --- | --- |
| navigator | In one run with earlier start settings, in a mixed crew with a Claude Code reviewer on a copy of a web app, two tickets landed where, after setup, the person only trusted folders; a third needed more help. That account let Antigravity run any command without asking. The kit does not stop an Antigravity navigator from editing product files. |
| helmsman | Stopped at a command prompt. |
| shipwright | In several runs with earlier start settings, built and committed small tickets on real panes. With the current settings, in one run on Linux (WSL2), it built the ticket but its sandbox stopped the commit. |
| swordsman | In several runs, returned review verdicts. In some it stopped to ask before it ran a command. |
| sniper | In one practice run, tested a small change. On one real ticket its sandbox stopped it from running the test. |
| doctor | Found the cause of a planted bug. |
| archaeologist | Command permissions blocked the lookup. |
| cook | Prepared the sample file but could not commit it. |
| musician | Wrote a handoff after a read prompt was answered. |

## Known limits

- Before it starts a run of two or more tickets, the navigator gives a price in plain words: who it will start, whose allowance each one uses, and what is left where that can be read. Treat it as a rough guess at the work, not an amount of money or a share of your allowance.
- The kit doesn’t show how many tokens a Claude Code or Codex call used or what it cost.
- In Claude Code, the command guard refuses chained commands such as `a && b`, so you’ll see agents get refused and try again.
- After the navigator starts a helmsman, its wait can end while the helmsman is only waiting for builders. A crew member stuck at a prompt may then be reported late (the kit’s notice for a blocked one takes 20 minutes), so look at the panes now and then.
- The kit doesn’t install a browser. To check a web page, the sniper (the hands-on tester) needs one it can use, for example through Playwright. I’ve seen testers on Codex and on Antigravity stopped by their sandboxes, which blocked the browser or the local page. One Antigravity run worked after it asked to run its test script outside the sandbox, and the navigator read the script and approved it once with my yes.
- Crews on two projects at once on one computer can slow down if they compete for processor time or memory. If both use the same AI accounts, they share those allowances too.
- I’ve seen a cook on Codex blocked by its sandbox from listing Herdr panes, so it couldn’t clean up. Give that job to another harness.
- Codex may stop at “Hooks need review” in a new folder. The kit leaves that prompt to you. Read the hooks before you trust them, because a trusted hook runs outside the sandbox.
- When a session ends, the helmsman and builders can stay open. Ask the navigator which ones are left.
- Setting up a second computer and changing who does which job later still take some work by hand.
- With Grok Build, the shipwright, sniper and swordsman have run on real panes on this kit's own repo (2026-12-18 and 12-19). The musician is not tested. `dispatch` refuses to turn on the wider trust answering (`--trust-machines` with machine names) from an agent's own Herdr pane; that has been checked in Claude Code, Codex, Antigravity and pi, not in Grok Build. It does not stop an agent that types into a plain pane through Herdr, or writes the saved file itself.
- Do not rewrite main while `land` runs. A rewrite between the last fetch and the push can bring removed commits back.
- Stay on `main` in the main checkout while `land` runs: it may switch the checkout back. It deletes a branch named `land/<branch>`, yours included.
- An `eol=crlf` rule in the Git directory's `info/attributes` beats the kit's `scripts/hooks/.gitattributes` (`/pre-commit text eol=lf`). Git then writes the commit hook with CRLF line ends, and commits fail. Take the rule out and run the installer again.

## Credits

Built on top of [Matt Pocock and team](https://github.com/mattpocock/skills)'s agent skills. The kit ships 13 unchanged skill folders from [the pinned commit](https://github.com/mattpocock/skills/tree/abeeaf95660ba9e8b7c753eb38f441ca707a8823) with the MIT license in each. The following files also use his work under that license.

- `kit/skills/implement-ticket/SKILL.md`, from his `/implement`
- `kit/docs/agents/domain.md`
- `kit/docs/agents/issue-tracker.md`
- `kit/docs/agents/triage-labels.md`

Lauren Tan (poteto) is an inspiration: her talks and [pstack](https://github.com/cursor/plugins/tree/main/pstack) shaped several of the kit's checking habits; no code or text is copied. See [`CREDITS.md`](CREDITS.md).

## License

MIT. See [`LICENSE`](LICENSE).
