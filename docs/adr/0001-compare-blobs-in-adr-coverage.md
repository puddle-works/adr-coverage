# 0001. Comparing a shared file at given commits belongs in adr-coverage

## Status

Accepted (request #754, spec version 1, choice T754-1 (a); version
2026.12.26.1). Amended in 2026.12.27.1 (review low L1): a folder listing with an
empty name or a name containing "/" is not trusted either.

## Context

Some code is copied into more than one repo, and a copy can drift. Checking it
meant looking up the file's Git blob ID in each repo at a named commit by hand.
adr-coverage was built for #163's cross-repo shared-file consistency, but its
`run` compares listed shared files on each repo's default branch only, against
one reference repo, and can't be pinned to commits.

## Decision

Add a second method, `compareBlobs`, to `@puddleworks/adr-coverage` rather than
make a new package. It takes one file path (or a path per copy) and up to 20
repos, each at a full commit ID. It reads each copy's blob ID from git's own
objects through gh: `repos/OWNER/NAME/git/commits/COMMIT`, whose answer must
name that commit and give its tree, then `git/trees/TREE` for each folder down
the path, matching entries by name. The file's entry must be a blob with a
regular file's mode, 100644 or 100755. A symlink (120000), a submodule (160000),
a folder or any other entry is reported unverifiable, so a link can't stand in
for its target. A folder listing with any entry that lacks a string name, type,
mode or ID, or whose name is empty or contains "/", is not trusted at all: the
copy is unverifiable, never missing or found from it. Only commit and tree IDs
go into the URLs. When the commit lookup answers 404 or 422, it asks for the
repo, and checks that the answer names that repo, to tell a commit the repo
doesn't have from a repo gh can't read. Unverifiable reasons are fixed phrases
with at most an HTTP status: nothing gh printed and nothing GitHub sent reaches
the record. It groups the copies by blob ID and writes its own `blobs` record.
`run` and its `result` record are unchanged, and `run` starts gh as it always
has (see ADR 0003). (The first build read the contents API; the review of
f18cca0 showed it could return a symlink's target and echo raw output, so it was
replaced.)

## Consequences

- Shared-file consistency stays in one package, with one gh wrapper.
- Comparing blob IDs needs no file contents, so the record holds repo names,
  commit IDs and blob IDs only, and no diff is made.
- Any copy that can't be read is reported unverifiable with its reason, and
  never counted as a match.
- Each copy takes one gh call for the commit and one per folder on the path,
  plus one for the repo when the commit can't be read; all are GETs, with at
  most 8 at once.
- A folder too big for GitHub to list in one answer makes that copy unverifiable
  rather than guessed.
