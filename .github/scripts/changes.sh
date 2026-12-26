#!/usr/bin/env bash
# Decides which CI jobs a change needs. EVENT is the GitHub event, BASE the commit to compare HEAD with.
# Prints deploy=<true|false> and browser=<true|false> for $GITHUB_OUTPUT.
deploy=true
browser=true
# --no-renames lists both names of a renamed file. An unknown or all-zero base runs everything.
if files=$(git diff --no-renames --name-only "$BASE" HEAD) && [ -n "$files" ]; then
  grep -q '^deploy/' <<<"$files" || deploy=false
  # Name the paths that cannot reach the browser tests: a new folder then runs them.
  if [ "$EVENT" = pull_request ] && ! grep -qvE '^(deploy/|docs/|\.factory/|[^/]*\.md$)' <<<"$files"; then
    browser=false
  fi
fi
printf 'deploy=%s\nbrowser=%s\n' "$deploy" "$browser"
