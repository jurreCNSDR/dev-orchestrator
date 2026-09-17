#!/bin/sh
# Test double for slow `git`/`codex` binaries. Repository identity discovery
# (`rev-parse --show-toplevel` etc. and `worktree list`) is delegated to the
# real git found elsewhere on PATH so validation can complete; every other
# invocation hangs past SIGTERM to exercise shutdown ownership.
self=$(dirname "$0")
rest=$(printf '%s' "$PATH" | tr ':' '\n' | grep -v "^${self}$" | paste -sd: -)
discovery=0
saw_worktree=0
for arg in "$@"; do
  case "$arg" in
    --show-toplevel|--absolute-git-dir|--git-common-dir|--is-inside-work-tree) discovery=1 ;;
    worktree) saw_worktree=1 ;;
    list) [ "$saw_worktree" -eq 1 ] && discovery=1 ;;
  esac
done
if [ "$discovery" -eq 1 ]; then
  PATH="$rest" exec git "$@"
fi
exec node -e 'process.on("SIGTERM",()=>{});require("node:fs").writeFileSync("tool-ready",String(process.pid));console.log("CHILD_READY");setInterval(()=>{},1000)'
