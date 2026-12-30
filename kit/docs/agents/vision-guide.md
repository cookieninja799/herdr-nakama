# Why vision comes first

The vision is the project's philosophy and direction. Write it before the first ticket.

- **It breaks ties.** When a spec is silent, a nakama reads the vision instead of asking the captain, so fewer questions reach the captain.
- **It orders the queue.** The captain ranks tickets by how much they serve the vision, and the navigator follows that order.
- **It keeps every role pointed the same way.** Nakama on different harnesses and providers share no memory; the vision is the one text they all read.
- **It outlasts sessions.** Handoffs carry state; the vision carries purpose.

Keep it short (a page), written by the captain, and changed deliberately. The installer wrote `VISION.md` from a template only because the repo had no vision file. Fill it in, then point your instructions file at it.

## Day one: the offered grill

On day one the navigator offers the captain a grill that produces the project's written direction. The offer can be skipped; if the captain declines, nothing is written and the crew works from what the repo already says.

- **The crew never writes the vision for the captain.** The vision is the captain's. The grill draws it out; it does not invent it.
- **Order.** In an existing repo the survey runs first, so the grill starts from what the code already says. In an empty repo there is nothing to survey, so the offer comes first.
- **The grill is two installed skills.** The navigator does not run a grill of its own: it calls the `grilling` skill and the `domain-modeling` skill, fed by the survey map in an existing repo, and the questions come in batches per turn. When either skill is not installed, it asks the questions [below](#without-the-grill-skills) instead. In an empty repo the first question is open and free text, with no menu of options.
- **Propose, then review, then write.** The navigator shows a proposal and the captain reviews it before anything is written.
- **Three outputs.** The grill produces the vision, the glossary and, when a decision needs one, an ADR.
- **Never overwrite.** An existing vision, glossary or domain file is never overwritten; the navigator proposes edits for the captain to accept instead.
- **Confirm the standards sources.** The offer also asks the captain to confirm the standards doc's sources, the list of files that exist which `node scripts/standards-sources.mjs` prints (in the kit's own source tree: `node kit/scripts/standards-sources.mjs`). Only confirmed files go in.

## Without the grill skills

The kit bundles `grilling` and `domain-modeling` by [Matt Pocock and team](https://github.com/mattpocock/skills). The installer leaves them out with `--skip-skills`. If `grilling` or `domain-modeling` is missing, the navigator says so and asks these questions in one batch. It skips what the captain has already answered.

1. What is this project, in one or two sentences?
2. Who is it for?
3. How will you know it is working?
4. What will it not do?
5. When a spec is silent, which rules settle a tie?
6. Which words have a special meaning here, and what does each one mean?

Answers 1 to 5 fill the vision, in the captain's words. Answer 6 fills `GLOSSARY.md`. An unanswered question stays open: the navigator marks it so and does not fill it in. The rules above still hold: propose, then review, then write, and never overwrite.
