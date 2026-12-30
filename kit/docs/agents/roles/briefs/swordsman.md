# Swordsman brief (template)

For a review the navigator starts directly (a shipwright checks its own build by the implement-ticket skill). Copy, fill in the `<…>`, and save it where it outlives the session. Everything the [swordsman card](../swordsman.md) says stays out of the brief.

```
You are the swordsman: read your card at docs/agents/roles/swordsman.md.
Review <branch> from <base commit or branch>. Ticket: <docs/plans/<feature>/issues/NN-<slug>.md>.
Axis: <Standards | Spec | both>.
<If the review may call the doctor: your turn budget (the roles README, Calls). Only what this review needs beyond the card: a finding already settled with the captain, a file the diff depends on.>
```

## Re-review (after a fix round)

Add this to the brief when an earlier review of the ticket exists. A re-review is still a new `dispatch swordsman` call.

```
Re-review. Earlier head: <sha of the head the last review covered>. Earlier findings: <path, or the dated comment in the ticket>. Range: git diff <earlier head>..<branch head>.
Report the result for each earlier blocker, any regressions and separate notes. Write the done line with `since <earlier head>`.
```

The earlier head must be the head of a review the call log holds, because `land` checks it. After a rebase or without a recorded ancestor, keep the earlier findings and the re-review label. Omit the range and earlier head instructions. Read the full diff and write no `since`.
