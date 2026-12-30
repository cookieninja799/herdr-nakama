# No harness, provider or model is required

New models and harnesses arrive every few weeks, and a user typically pays for only one of them. So any one supported harness must be enough to run the whole workflow, from navigator to landing, and the kit only recommends which harness, provider or model fills a role; it never refuses one. Herdr is the one deliberate dependency: the kit is built on its panes, workspaces and machines.

## Considered options

- **Require one harness for coordinating.** Simpler guards, but a user without that subscription could not use the kit.
- **Refuse weak pairings, such as a model reviewing its own build.** Better reviews, but it shuts out a user with one model. The kit warns instead.

## Consequences

- A script that fails when run from a supported harness is a defect in the kit, never a limit to document.
- Guards may be weaker on some harnesses. The kit says so when the nakama starts.
- Rules about the work still refuse: a failed, missing or stale review does not land.
