# Change plan: adr-coverage, spec version 1 to 2

Request: http://127.0.0.1:3002/requests/a03f2781-8f24-4d85-a10f-fefe1526b2fb

Why it changed: The app must not name the owner: the unfinished marker it looks for is "Questions for User" (any letter case) instead of one that named the owner; existing markers of that kind are no longer flagged, which the owner accepts.

## What changed

- problemStatement, changed: To check a project's docs I look by hand for a README, read each ADR under docs/adr for a title, status and unfinished markers such as "rationale not recorded" or "Questions for User", and compare files that should be identical across repos against their GitHub copies with cmp. It is slow across many repos and drift goes unnoticed. (was: To check a project's docs I look by hand for a README, read each ADR under docs/adr for a title, status and unfinished markers such as "rationale not recorded" or "Questions for [the owner's name]", and compare files that should be identical across repos against their GitHub copies with cmp. It is slow across many repos and drift goes unnoticed.)
- scope.in, added: Each ADR file under docs/adr: numbered file name, a title, a Status line, and no "rationale not recorded" or "Questions for User" markers
- scope.in, removed: Each ADR file under docs/adr: numbered file name, a title, a Status line, and no "rationale not recorded" or "Questions for [the owner's name]" markers
- acceptanceCriteria, changed: AC1: Asked "docs check puddle-works/harvester", it reports whether the repo has a README and lists each ADR missing a title or status or containing "rationale not recorded" or "Questions for User", with the line (was: AC1: Asked "docs check puddle-works/harvester", it reports whether the repo has a README and lists each ADR missing a title or status or containing "rationale not recorded" or "Questions for [the owner's name]", with the line)

## What it affects

- problemStatement: Check the app's CLAUDE.md purpose and README still say what it is for.
- scope.in: New work in scope needs code and tests; work taken out of scope needs its code and tests removed.
- acceptanceCriteria: Write a test (or a manual check) for each added or changed criterion first, and drop the tests of a removed one. The acceptance map beside this request's outcome spec (acceptance.json) is rewritten in review.

## Every revision

- Agree with the user any change to inputs, settings, output or delivery in spec/app-spec.json; do not guess.
- Update the app's section of CLAUDE.md (purpose, inputs, settings, out of scope) and the README to match.
- Keep adr-coverage.app-definition.json, at the repo's root, in step with the app's settings: it lists each one and whether it is secret, ships in the package (the manifest's additionalFiles), and readiness checks it against the type. An app built before app definitions has none: write it as docs/contracts/app-definition.md in the Factory says, and list it in additionalFiles.
- Bump the manifest's version.
- Change the finished code only where this plan says; keep everything else as it is.
