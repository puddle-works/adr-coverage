# 0001. Comparing a shared file at given commits belongs in adr-coverage

## Status

Accepted (request #754, spec version 1, choice T754-1 (a); version
2026.12.26.1).

## Context

Some code is copied into more than one repo, and a copy can drift. Checking it
meant looking up the file's Git blob ID in each repo at a named commit by hand.
adr-coverage was built for #163's cross-repo shared-file consistency, but its
`run` compares listed shared files on each repo's default branch only, against
one reference repo, and can't be pinned to commits.

## Decision

Add a second method, `compareBlobs`, to `@puddleworks/adr-coverage` rather than
make a new package. It takes one file path (or a path per copy) and up to 20
repos, each at a full commit ID. It reads each copy's blob ID through
`gh api repos/OWNER/NAME/contents/PATH?ref=COMMIT`. When that answers 404, it
asks for the commit and then the repo to tell a missing file from a missing
commit or an unreadable repo. It groups the copies by blob ID and writes its own
`blobs` record. `run` and its `result` record are unchanged.

## Consequences

- Shared-file consistency stays in one package, with one gh wrapper.
- Comparing blob IDs needs no file contents, so the record holds repo names,
  commit IDs and blob IDs only, and no diff is made.
- Any copy that can't be read is reported unverifiable with its reason, and
  never counted as a match.
- At most three gh calls are made per copy, all GETs, with at most 8 at once.
