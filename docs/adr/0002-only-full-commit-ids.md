# 0002. compareBlobs takes only full 40-character commit IDs

## Status

Accepted (request #754, spec version 1, choice T754-2 (a); version
2026.12.26.1).

## Context

A short commit ID can become ambiguous as a repo grows, and a branch or tag name
can point at another commit tomorrow. An answer about drift is only worth
keeping if it says exactly which versions were compared.

## Decision

Each copy must give a full 40-character hexadecimal commit ID. Anything else,
including a short ID, a branch name, a tag or a 41-character string, is refused
before any gh call, with a message saying short IDs and branch names can move.
Upper-case hex is taken and stored in lower case.

## Consequences

- Each answer names exactly the commits it compared, and can be repeated.
- Callers resolve a branch to its commit first, for example with `git rev-parse`
  or `gh api repos/OWNER/NAME/commits/BRANCH --jq .sha`.
- Repos that use SHA-256 object IDs (64 characters) are not taken; none of the
  repos it is for use them.
