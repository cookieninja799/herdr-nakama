# Standards

The written rules of this repo, for the review skill to read. This file holds pointers, not copies: each standard names the files that state it.

## Index

One line per standard: its name and what it covers. Load a standard only when its line matches the task.

- **(none yet)**: standards are added one area at a time, from files that exist.

## How to fill this in

1. **Evidence only.** List what the repo already has by running `node scripts/standards-sources.mjs` (in the kit's own source tree: `node kit/scripts/standards-sources.mjs`). It prints only files that exist: the agent instructions (`AGENTS.md`, `CLAUDE.md`), a contributing guide, a style or lint config, the glossary, the vision. Never write a standard from memory or from a guess about the language.
2. **One area at a time.** An area is a folder or layer the day-one survey names. Run `node scripts/standards-sources.mjs --area <folder>` for it and read those files before writing its standards.
3. **Every entry cites a file.** A standard with no file behind it is deleted. Cite the path, so a reviewer can check the claim.
4. **Leave out the obvious.** A standard a newcomer would guess anyway does not belong here.
5. **Keep the index in step.** Each standard added gets one index line above, and the line says what the standard covers, not where it lives.

## Standards

Each standard is a short section: a heading with its name, what it requires in a sentence or two, and a `Source:` line listing the files it came from.
