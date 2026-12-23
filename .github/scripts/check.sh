#!/usr/bin/env bash
# Runs "eventschema check" for the GitHub Action, with the inputs of the action in variables.
set -euo pipefail

args=(check --github)
[[ -n "${REGISTRY:-}" ]] && args+=(--registry "$REGISTRY")
[[ "${STRICT:-}" == "true" ]] && args+=(--strict)
if [[ -n "${BASE:-}" ]]; then
  # A shallow checkout does not hold the target of the pull request.
  if ! git cat-file -e "$BASE^{commit}" 2>/dev/null; then
    git fetch --quiet --no-tags --depth=1 origin "$BASE"
  fi
  args+=(--base "$BASE")
fi
args+=(--)
while IFS= read -r file; do
  [[ -n "$file" ]] && args+=("$file")
done <<<"${FILES:-}"

status=0
node "$CLI" "${args[@]}" || status=$?
[[ $status -eq 0 ]] && passed=true || passed=false
echo "passed=$passed" >>"${GITHUB_OUTPUT:-/dev/null}"
exit $status
