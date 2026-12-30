#!/usr/bin/env bash
# Link the git-ignored dirs (.claude/skills, .agents/skills, private) from the
# main checkout into an agent worktree. Idempotent; skips anything missing.
# Usage: scripts/worktree-setup.sh <worktree-path>
set -euo pipefail

[ $# -eq 1 ] || { echo "usage: $0 <worktree-path>" >&2; exit 2; }
wt=$(cd "$1" && pwd)
# The main checkout is the parent of the shared .git dir, which every linked
# worktree points back to. Fall back to this script's checkout when $wt is not
# inside a git repo.
main=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# --git-common-dir is relative to $wt in the main checkout and absolute in a linked
# worktree; cd handles both (--path-format=absolute needs git 2.31, older gits lack it).
if gitdir=$(cd "$wt" && git rev-parse --git-common-dir 2>/dev/null) && [ -n "$gitdir" ]; then
  common=$(cd "$wt" && cd "$gitdir" && pwd)
  main=$(dirname "$common")
fi

for rel in .claude/skills .agents/skills private; do
  src="$main/$rel"
  dest="$wt/$rel"
  if [ "$wt" = "$main" ]; then continue; fi
  if [ ! -e "$src" ]; then echo "skip $rel (missing in main checkout)"; continue; fi
  if [ -L "$dest" ]; then echo "ok   $rel (already linked)"; continue; fi
  if [ -e "$dest" ]; then echo "skip $rel (exists in worktree)"; continue; fi
  mkdir -p "$(dirname "$dest")"
  ln -s "$src" "$dest"
  echo "link $rel"
done
