#!/bin/bash
# Asks the swamp registry whether manifest.yaml's exact version is already
# published, and writes already=true or already=false to $GITHUB_OUTPUT.
# The publish dry run refuses a version that is already published, so CI
# skips it only on already=true. Any registry answer other than 200 or 404,
# or no answer within 30 s, fails, so the publish job is never skipped on a
# guess. Run from the repository root.
set -euo pipefail
name=$(sed -n 's/^name: *"\(.*\)"$/\1/p' manifest.yaml)
version=$(sed -n 's/^version: *"\(.*\)"$/\1/p' manifest.yaml)
if [ -z "$name" ] || [ -z "$version" ]; then
  echo "::error::could not read name and version from manifest.yaml"
  exit 1
fi
encoded=$(printf '%s' "$name" | sed 's/@/%40/g; s#/#%2F#g')
answer=$(curl -sS --max-time 30 -w '\n%{http_code}' \
  "https://swamp-club.com/api/v1/extensions/${encoded}/latest")
code=${answer##*$'\n'}
body=${answer%$'\n'*}
if [ "$code" = 404 ]; then
  latest=""
elif [ "$code" = 200 ]; then
  latest=$(printf '%s' "$body" | jq -r '.latestVersion // ""')
else
  echo "::error::the registry answered $code for $name"
  exit 1
fi
if [ "$latest" = "$version" ]; then
  echo "::notice::$name $version is already published; skipping the publish dry run."
  echo "already=true" >> "$GITHUB_OUTPUT"
else
  echo "$name $version is not published (registry latest: ${latest:-none}); running the publish dry run."
  echo "already=false" >> "$GITHUB_OUTPUT"
fi
