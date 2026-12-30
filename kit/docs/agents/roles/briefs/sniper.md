# Sniper brief (template)

Copy, fill in the `<…>`, delete lines that don't apply, and save it where it outlives the session: the repo's handoffs folder or `.git/briefs/`. Everything the [sniper card](../sniper.md) says stays out of the brief.

```
You are the sniper: read your card at docs/agents/roles/sniper.md.
Ticket: <docs/plans/<feature>/issues/NN-<slug>.md>, shipwright's branch <branch>, tested in the shipwright's worktree <path>, read-only.
Behaviours to check: <the ticket's acceptance criteria, plus any the captain added today>.
The test starts from the report's Not verified list; answer each line with the real run or a NEEDS.
Artifacts go in: <folder the report links>.
<Only what this ticket needs beyond the card: a related ticket, a file to read first, a decision the captain made today.>
```

## Re-test round

A re-test brief may add behaviours but never narrows an acceptance criterion; to drop one, edit the ticket. Send re-test rounds to the same sniper's pane.
