#!/usr/bin/env bash
# Run a test command with TMPDIR set to a fresh empty folder, then list what is
# left there. Exits 1 when anything but node's own compile cache remains,
# and 2 when the test command fails or the folder cannot be made or listed.
# `npm test` checks itself (scripts/test.mjs); this finds the test file that leaks.
# Usage: scripts/check-temp-leaks.sh [test command...]   (default: npm test)
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# One folder of our own holds both the TMPDIR and the log, so neither can be someone else's.
own=$(mktemp -d) && trap 'rm -rf "$own"' EXIT && mkdir "$own/t" || {
  echo "check-temp-leaks: cannot make a temp folder; nothing was checked" >&2
  exit 2
}
tmp=$own/t

if [ $# -eq 0 ]; then set -- npm test; fi
TMPDIR="$tmp" "$@" >"$own/log" 2>&1
status=$?
tail -n 12 "$own/log"
if [ "$status" -ne 0 ]; then
  echo "check-temp-leaks: the test command failed (exit $status); leak count not trusted" >&2
  exit 2
fi

left=$(find "$tmp" -mindepth 1 -maxdepth 1 ! -name 'node-compile-cache' | sort) || {
  echo "check-temp-leaks: cannot list $tmp; leak count not trusted" >&2
  exit 2
}
if [ -n "$left" ]; then
  count=$(printf '%s\n' "$left" | wc -l)
  echo "check-temp-leaks: $count top-level entries left in TMPDIR:" >&2
  printf '%s\n' "$left" | sed "s|^$tmp/||" | head -20 >&2
  exit 1
fi
echo "check-temp-leaks: TMPDIR is clean"
