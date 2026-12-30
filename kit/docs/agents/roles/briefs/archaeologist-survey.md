# Archaeologist survey brief (template)

Copy, fill in the `<…>`, delete lines that don't apply, and save it where it outlives the session: the repo's handoffs folder or `.git/briefs/`. Everything the [archaeologist card](../archaeologist.md) says stays out of the brief. This is a brief template, not a new role: the survey is one standing question with a fixed output.

```
You are the archaeologist: read your card at docs/agents/roles/archaeologist.md.
Question: what is in this repo, and how do the crew run, test and change it? This is the day-one survey of an adopted repo.
Area for this pass: <one folder or layer, or "the repo root">.
Tools: read-only. The survey decides nothing and changes no source.
Return the repo map as your report, in the shape below. Do not write the file.
```

## What the survey returns

Three outputs, each in its own section of the report:

1. **The repo map:** layout, entry points, how to run, test and lint, and the repo's conventions. Every claim carries a source: the file (and line or heading) that shows it.
2. **Pointers to the repo's own docs:** README, contributing guide, style guide and ADRs, each as a path with one line on what it covers. The map points at them and does not restate or copy them.
3. **Open questions:** everything the survey cannot answer from files, as a list for the captain.

## Rules for the survey

- **Read-only.** The tool set reads and searches; it changes no source, runs no repo command that writes, and decides nothing.
- **Cite every claim.** A finding with no file behind it is not a finding; it goes under the open questions.
- **One area at a time.** A folder or layer per pass; name what lies beyond it and stop there.
- **Only what the files show.** Do not infer intent, guess a convention from one example, or fill a gap with what a repo like this usually does. What the files cannot answer goes under the open questions.
- **Other tools' rule files** (for example an editor's or an assistant's rule file), when present, are read and listed as sources. They are never rules the kit adopts; the captain decides what, if anything, to carry over.

## Where the map goes

- The path is `docs/agents/repo-map.md`, the docs folder the kit already uses. It is committed in the adopting repo.
- The size budget is 6 KiB (proposed; the captain may change it). Over budget, cut detail and point at the file instead.
- The archaeologist returns the map as its report. The navigator writes the file only after the captain has seen it as a proposal.
- A re-run of the survey proposes a fresh version, so the map is regenerable.
- The map says what is in this repo. The whole-picture page (see the archaeologist card) says what is known around it. The survey does not write or refresh that page.
- The captain may delete the map at any time; nothing in the kit requires it to exist.
