# Staffing Guide

How to staff any role with any harness or model in [staffing.json](staffing.json). Check the file any time with `node scripts/check-staffing.mjs`.

## The file

`roles` maps each role (`navigator`, `helmsman`, `shipwright`, `sniper`, `swordsman`, `musician`, `cook`, `doctor`, `archaeologist`) to one or more rows. A row has:

- `harness`: the program the nakama runs in (for example `claude-code`, `grok-build`).
- `model`: the model slug that harness accepts.
- `provider`: the model's maker, not the app running it (Claude through any harness is `anthropic`).
- `rung`: the trust rung (below).
- `when`: a note on when to pick this row.
- Optional `acceptLosses` lists distinct rule names reported by an adapter's user rules check. For example, `"acceptLosses": ["sandbox_mode=\"read-only\""]` lets this row start despite that specific loss. No wildcard applies. Omit the field to refuse all losses. Accepting `config-uncertain` lets this row start even when the check cannot tell which protections might be lost.
- `note` or `warn`: text you write; the kit hard-codes no provider preference, and `check-staffing` shows both.
- `lane` (optional): a plain name, unique in the file; it names where the row runs.
- `maxConcurrent` (optional): a whole number 1 or more; how many runs of the row's model one machine holds at once. Left out, [the machine's limit](#lanes-and-the-machine-overlay) counts.
- `backend` (optional): the model backend a harness such as pi needs (text).
- `effort` (optional): how hard the model works, as one of the level names in the adapter's `effort.levels` (for example `high`). Left out, the row starts at whatever the harness or its tool set uses. A level the adapter does not list is refused. A harness whose adapter has no `effort` field starts as before and `dispatch` says so; Antigravity and Grok Build rows carry the effort in the model name instead. Levels are per model, so one name on two models is not the same amount of work.
- `reviews` (swordsman rows only): the shipwright providers this row may review.
- `preferred` (optional): `true` marks the row `--harness` alone takes; see [below](#a-preferred-row-for-a-harness).

Every report names its harness and model. The file is a plan until a run confirms what actually ran, so never copy a model name from it into a report without confirming it was the one used.

## A preferred row for a harness

A role may staff several models on one harness. Mark one of those rows `"preferred": true`, and `dispatch <role> <ticket> --harness agy` takes it, wherever it sits in the file. The mark is for one role and one harness: each role marks its own rows, and `check-staffing` refuses a second mark for the same pair. With no mark, that start is refused and the message gives each row's selectors. The shipped [staffing.json](staffing.json) marks no row by default: the choice is yours.

The mark changes nothing else. A start with no selector still takes the role's first row, and `--row N` names a row outright. To pick a different model, give both selectors: `--harness agy --model gemini-helium-medium`. A model ID can be staffed on more than one harness, so `--model` alone may match several rows; `--harness` with `--model` says which one. When two rows share both, only `--row` tells them apart.

## Rungs

Each rung recommends how much supervision a harness and model need. Rungs and model pairings are recommendations. You have the final say on which harness and model run each role.

| Rung | Meaning |
| --- | --- |
| `trial` | Newly added. Small, well-specified tickets only; every change reviewed; watched in a visible pane. |
| `supervised` | Proven on small work. Ordinary tickets; reviewed; watched. |
| `standard` | Trusted with ordinary tickets and normal review. |
| `trusted` | May take hard tickets and run unwatched. |

- **Up:** after 5 clean landings, the captain decides.
- **Down:** one rung, at once, on an escape, a breach of the role card's Rules, or a skipped check.
- Quota, slowness or losing a comparison never demote a row.
- Trials are optional. The installer and `setup-crew` write new rows at `standard`, including model ids you type. You can choose a lower rung for extra supervision. When you add a new model row, skim the role cards' rules and drop any rule whose "Why:" no longer holds for that model.

## Picking a model for a role

- **Helmsman** runs a wave of tickets (dispatch, merge, ticket status) and may halt it; the navigator keeps the plan. Pick a long-running, dependable, mid-priced model and start at `standard`; promote after a good first wave.
- **Shipwright** builds one ticket test-first. It may have several rows; each row's `when` says which tickets it is for.
- **Musician** keeps the record (handoff, retro notes, wiki) and changes no code. Pick the cheapest model that writes clearly.
- **Sniper** tests the shipwright's branch in the shipwright's worktree, read-only; the roles README says who calls it.

## The doctor's rows

Give the doctor a row a step above your builder: a higher effort first, a stronger model when the effort is already at the top, a different model when you have nothing stronger. The kit does not rank models, so whoever starts the doctor picks the row. When the row runs the builder's model at the same or a lower effort, `dispatch` warns and starts it anyway. `setup-crew` gives a new crew's doctor an effort above the middle of its harness's levels, where the adapter lists them. It never changes a doctor row you already have, so add an `effort` to an older one yourself.

## The `calls` section

`calls` in [staffing.json](staffing.json) maps each role to the roles it may call. It is the one place to read who may call whom, and it never says who must. The cook, doctor and archaeologist are leaves; the archaeologist's call to itself (read-only fan-out) is the one allowed self-call. Nobody calls the navigator. `node scripts/check-staffing.mjs` refuses an unknown role, a role with a malformed list and any cycle, so a call chain always ends. The captain is not bound by the table. Call rules are in [roles/README.md](roles/README.md).

## Overriding a default

From the repo root, run `node scripts/setup-crew.mjs`. Choose the builder and reviewer by typing `harness:model` or press Enter to keep each current choice. To add a supported harness, install it and sign in first. Selecting it merges its settings if it has a template. The script shows the proposed crew before writing. Reinstalling the kit always keeps your file.

For a custom model on a harness with multiple providers, include the model maker in your answer or flag as `harness:model@provider`, for example `agy:claude-opus-4-6@anthropic`. Only a listed provider after the final `@` counts as the maker. Keep any model pin intact, as in `agy:claude-haiku-4-5@20251001@anthropic`.

To preview a change to one row, run `node scripts/setup-crew.mjs --dry-run --builder codex:gpt-6.3-astra`. Remove `--dry-run` to apply it. Use `--reviewer` for the swordsman. Without a terminal, omitted answers keep the current defaults. A new builder provider may also change the default reviewer's coverage.

For any role, including navigator, you can edit its row in `docs/agents/staffing.json`. Run `node scripts/check-staffing.mjs`, then `node scripts/setup-crew.mjs --sync-settings` from the repo root. This adds missing settings for all staffed harnesses without changing staffing or asking for models. Add `--dry-run` to preview. If a value keeps rules out, resolve it and repeat before starting work.

Keep the settings with the staffing change so new worktrees and clones get both. If dispatch warns about settings, run the printed repair from the root of the affected checkout, then repeat the same row check. For example, `node scripts/setup-crew.mjs --sync-settings --harness claude-code` repairs only Claude Code, even in an independent clone whose staffing still omits it.

In a linked worktree, sync and `--start-command` read staffing, adapters and templates from the main checkout and check settings in the worktree. Sync writes only there. Both commands stop if Git cannot verify the main checkout. For the first navigator row, run `node scripts/setup-crew.mjs --start-command` and start a fresh session with the command it prints. For a later row, restart with that row’s original guarded launch command. The [navigator card](roles/navigator.md) checks the running harness. If no navigator row matches, it warns and continues.

## Before the first wave

Get one ticket through the gates by hand: a build on a branch, a test of the running app, a review, then `land`. Then start a wave. Why: a gap in the checks or the staffing shows up on one ticket, where it is cheap to fix, instead of across a wave.

## Onboarding a new harness

For extra supervision you can start on the lowest rung (`trial`).

1. Confirm the CLI is installed and authenticated, and that its launch command accepts a model.
2. Confirm it loads `AGENTS.md` (or add a pointer file) and finds the kit's skills.
3. Confirm it stays inside the terminal session that started it (no detached daemon).
4. Add a row to `staffing.json` with `"rung": "standard"` or your chosen rung and follow the [staffing checks above](#overriding-a-default).
5. Run one small ticket end to end and check the report names the harness and model.

Then promote by rung as above.

## Provider rules

- **Prefer a different provider than the build.** If you have access to one, a reviewer from another provider is best practice because the models may miss different mistakes. With one subscription, try two models if available. One model can fill both roles. The swordsman still reviews the shipwright's work separately.
- **Keep every build covered.** Each shipwright provider must appear in a swordsman row's `reviews`. Setup and `check-staffing` warn about shared models and providers. During a ticket, `dispatch` and `land` suggest a different reviewer only when a better row is already staffed.
- **Do not stack one provider across the navigator and the shipwrights.** They share one quota pool and run out of quota together. When every non-local shipwright row shares the navigator's provider, the loader still loads the file and returns a warning naming the shared provider and the quota risk.
- **A single-provider crew gets a warning.** You can keep the crew and plan builds around the shared quota.
- **`local` is a reserved `provider` value** for a model running on the captain's own hardware, whoever made it.
- **A `local` model can be the only reviewer.** The staffing check warns when only local rows cover a build. If capacity limits the review, consider a non-local swordsman when available.
- **`local` shipwright rows are left out of the don't-stack warning.** They neither trigger nor clear the warning against stacking one provider across the navigator and shipwrights.
- **Load weight.** A `local` row counts 1 toward load (panes per ticket, runs per machine) and 0 toward any provider share.

## Lanes and the machine overlay

A `lane` says where a row runs. The file itself stays provider-agnostic: which machine a lane runs on is a machine label in Herdr, and it lives in a local overlay file in the git common directory, beside the saved briefs, so worktrees share it and git never sees it. The overlay shape is:

```json
{ "lanes": { "<lane>": { "machine": "<label>" } } }
```

`<label>` is the saved-machine label in Herdr. The loader merges the overlay into the rows that name the lane and refuses an entry for a lane no row names, a duplicate lane name, a `maxConcurrent` that is not a whole number 1 or more, and a non-text `backend`. `check-staffing` reads the overlay when present, says where it looked, and shows every row's `note` or `warn`. With no overlay, every row is local.

A machine holds one run of each model at once. To let a bigger machine hold more, give it a `maxPerModel`, a whole number of 1 or more, in the same overlay:

```json
{ "machines": { "<label>": { "maxPerModel": 3 } } }
```

`lanes` and `machines` may stand together or alone. Keep one `machines` object with an entry for each machine: a second one in the file replaces the first. The limit counts for a machine a lane maps to and for one named with `--machine`. A row's own `maxConcurrent` wins over it, lower or higher. `check-staffing` prints each machine's limit.

A committed file never holds a machine label; if you see one in a diff, remove it before committing.

## Roles and tool sets

The loader exports a fixed role-to-tool-set table; `toolSetFor` returns the set below for each crew role:

| Role | Tool set |
| --- | --- |
| archaeologist | `read-only` |
| swordsman | `review` |
| shipwright | `build` |
| sniper | `build` |
| musician | `build` |
| navigator | `coordinate` |
| helmsman | `coordinate` |
| doctor | `build` |
| cook | `build` |

`coordinate` is the tool set that allows running dispatch and git on the guarded start line. The doctor gets `build` to write repro scripts and run tests, though its card forbids writing the fix; the cook gets `build` to set up supplies. For a name that is not a crew role, `toolSetFor` returns `null`.

## Changing a role's model

1. Find the exact slug your harness accepts.
2. Edit the row's `model` (and `provider` if the maker changed) in `docs/agents/staffing.json`. Choose the supervision it needs.
3. Run `node scripts/check-staffing.mjs`.

## Cost and usage trade-offs

- Spend high-judgment tokens on coordination and hard problems: the navigator and the doctor.
- Send well-specified implementation to the cheaper shipwright row, and keep the other provider's allowance for the navigator and reviews.
- Watch allowance burn rates. When one provider runs low, use a row for another provider whose `when` allows it.
- Scale swordsman models to risk: a cheaper swordsman for plain diffs, a stronger one for migrations and public contract changes. If a cheap swordsman misses a real bug, move that row up.
