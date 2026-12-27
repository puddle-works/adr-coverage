# 0004. CI skips the publish dry run for a version that is already published

## Status

Accepted (manager's CI-FIX after the 2026.12.26.1 publish; version
2026.12.27.1). Consequences amended in 2026.12.27.2 to state the gap found in
review (AC754L-1); the skip itself is unchanged.

## Context

CI's publish job runs a publish dry run on every push to main. The dry run
refuses a version the registry already has. After 2026.12.26.1 was published
from main, the next CI run on main passed its tests and then failed with
"Version 2026.12.26.1 already exists", and every run would keep failing until
the next version bump. puddle-works/verified-install met the same problem and
added a registry check before its dry run.

## Decision

A `published` job runs `.github/scripts/published-check.sh` before the publish
job. The script reads the name and version from manifest.yaml and asks the swamp
registry for the extension's latest version, with a 30-second limit. Only a 200
answer whose latest version is exactly the manifest's version sets
`already=true`, and only then is the publish job skipped. A 404, or a 200 with
another or no version, sets `already=false` and the publish job runs as before.
Any other answer, or none, fails the `published` job, so CI fails rather than
skipping on a guess. The publish job itself is unchanged, so a failed dry run
still fails CI.

## Consequences

- Main stays green after a release until the next change, without a bump just to
  quiet CI.
- A new version is still dry-run on every push, and its failures still show.
- The skip looks only at the version string. After a release, every push that
  doesn't bump the version skips the dry run, so CI stays green even when the
  dry run (bundling, swamp's checks and the publish tests) would fail. That
  covers a change to packaged code and also a change to the publish job itself,
  such as its visibility input in ci.yml. The failure shows when the next
  version is dry-run, before anything is published, but not on the push that
  caused it. Closing the gap would mean skipping only when the packaged files
  and `.github/workflows/ci.yml` are unchanged since the commit that set the
  version; that was left for later.
- CI now depends on the registry answering; when it doesn't, CI fails and has to
  be rerun.
- The script's behaviour is tested with a stand-in curl
  (extensions/models/ci_test.ts); the registry's real address and answer shape
  are taken from verified-install's check and are not tested offline.
