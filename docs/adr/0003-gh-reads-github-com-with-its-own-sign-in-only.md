# 0003. compareBlobs' gh reads github.com with its own sign-in; run's gh is unchanged

## Status

Accepted (review of f18cca0, finding F3; version 2026.12.26.1). Amended after
the review of 1ed7cd6 (findings C1 and C2, owner's choice Y564 (a)): `run` keeps
its original gh, proxy and certificate settings reach `compareBlobs`' gh, and
gh's own config is trusted as the caller's. Wording corrected in 2026.12.27.1
(review lows L2 and L3): the proxy variables are passed on, not promised to
work, and only token and config-folder sign-ins are claimed to reach gh.

## Context

adr-coverage reaches GitHub only through the gh CLI. Up to f18cca0 gh inherited
the caller's whole environment. Then `GH_HOST` could send its calls to another
host, `GH_ENTERPRISE_TOKEN` could sign it in somewhere else, `GH_DEBUG` could
print its requests, and a pager could take its output. The package has to keep
gh's own sign-in working, and must never show or store a token.

## Decision

`compareBlobs` runs gh with a cleared environment. It keeps only what it needs
to find its own sign-in, `HOME`, `XDG_CONFIG_HOME`, `GH_CONFIG_DIR`, `GH_TOKEN`
and `GITHUB_TOKEN`, plus `PATH`, and the proxy and certificate variables
`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` (each in either letter
case), `SSL_CERT_FILE` and `SSL_CERT_DIR`. They are passed on unchanged; which
of them gh acts on is gh's own behaviour, and adr-coverage has not checked that
a proxy set only in `ALL_PROXY` is used. It drops `GH_HOST`, the enterprise
tokens and `SSH_AUTH_SOCK`, which a read through `gh api` doesn't need. It sets
`GH_PROMPT_DISABLED=1`, `NO_COLOR=1`, `GH_NO_UPDATE_NOTIFIER=1` and
`GH_PAGER=cat`, and gives every `gh api` call `--hostname github.com`.

`run` keeps the gh it had before `compareBlobs` was added: the caller's whole
environment, with `GH_PROMPT_DISABLED=1`, `NO_COLOR=1` and
`GH_NO_UPDATE_NOTIFIER=1`, and its arguments as given. Adding `compareBlobs`
does not change how `run` reaches GitHub (owner's choice Y564 (a)).

gh's own configuration, in the caller's config folder, is the caller's and is
trusted as theirs, for both methods. Its settings, such as `api_host` or
`http_unix_socket`, can still change where gh sends a call; adr-coverage does
not inspect or override them.

## Consequences

- For `compareBlobs`, a stray or hostile `GH_HOST`, enterprise token, `GH_DEBUG`
  or pager variable can't change where gh reads or what it prints.
- A sign-in given in `GH_TOKEN` or `GITHUB_TOKEN`, or kept in gh's config folder
  (found through `GH_CONFIG_DIR`, `XDG_CONFIG_HOME` or `HOME`), reaches gh
  unchanged, and so do the proxy and certificate variables above.
- A sign-in gh keeps elsewhere, such as in a system keyring, may need variables
  the cleared environment drops (for example a desktop session's bus address, or
  Windows' own folder variables). That has not been tried here. If gh can't sign
  in, gh fails and each copy is reported unverifiable, never missing or matched.
- `run` behaves exactly as before, including the variables it passes gh.
- A gh config that points gh elsewhere (`api_host`, `http_unix_socket`) is
  followed by both methods. Whoever can change that config can already use the
  caller's gh sign-in, so this is not treated as an attack to defend against.
- GitHub Enterprise hosts can't be read by `compareBlobs`.
