# 0003. gh reads github.com with its own sign-in, and nothing else of the caller's

## Status

Accepted (review of f18cca0, finding F3; version 2026.12.26.1).

## Context

adr-coverage reaches GitHub only through the gh CLI. Up to f18cca0 gh inherited
the caller's whole environment. Then `GH_HOST` could send its calls to another
host, `GH_ENTERPRISE_TOKEN` could sign it in somewhere else, `GH_DEBUG` could
print its requests, and a pager could take its output. The package has to keep
gh's own sign-in working, and must never show or store a token.

## Decision

gh runs with a cleared environment. It keeps only what it needs to find its own
sign-in, `HOME`, `XDG_CONFIG_HOME`, `GH_CONFIG_DIR`, `GH_TOKEN` and
`GITHUB_TOKEN`, plus `PATH`. These are the variables @puddleworks/rollout-check
lets through, without `GH_HOST`, the enterprise tokens and `SSH_AUTH_SOCK`,
which a read through `gh api` doesn't need. It sets `GH_PROMPT_DISABLED=1`,
`NO_COLOR=1`, `GH_NO_UPDATE_NOTIFIER=1` and `GH_PAGER=cat`. Every `gh api` call
is given `--hostname github.com`. This applies to `run` and `compareBlobs`
alike, through the one runner in `_lib/gh.ts`.

## Consequences

- A stray or hostile `GH_HOST`, enterprise token, `GH_DEBUG`, pager or proxy
  variable can't change where gh reads or what it prints.
- Someone signed in with `gh auth login`, or with `GH_TOKEN` or `GITHUB_TOKEN`,
  keeps working unchanged.
- GitHub Enterprise hosts can't be read. Neither method was meant for them.
- A sign-in that depends on another variable, such as a proxy, stops working and
  must be set in gh's own config instead.
