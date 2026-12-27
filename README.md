# Cross-repo docs and shared file consistency

For one GitHub repo, read from its default branch, report whether README.md is
present and not empty, which ADRs under docs/adr have a file name that is not
numbered, no title, no Status line, or a "rationale not recorded" or "Questions
for User" marker (with the line), and which listed shared files differ from, or
are missing against, a reference repo, with a unified diff for each.

It can also check that one shared file is the same in up to 20 repos, each at a
commit you name; see
[Is one shared file the same everywhere, at given commits?](#is-one-shared-file-the-same-everywhere-at-given-commits)

## For the user

Your builder will give you a one-line command to run it. It asks for the values
below.

| What to enter                                                                                                                                           | Kind   | Default  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- |
| The GitHub repo to check, as owner/name. It is read from its default branch.                                                                            | string | required |
| The repo, as owner/name, whose copies of the shared files are the reference, read from its default branch. Empty uses the defaultReferenceRepo setting. | string | empty    |
| Paths of the shared files to compare, separated by commas. Empty uses the defaultSharedFiles setting; when both are empty no shared files are compared. | string | empty    |

**You get:** One answer for the repo: its default branch; README.md present,
missing or empty (README.md at the root, any letter case; only whitespace counts
as empty); each ADR under docs/adr (Markdown files directly in it, README.md
skipped) with its problems: a file name that is not NNNN-title.md or
ADR-NNN-title.md (any case), no # title, no Status line (a ## Status heading
with text under it, or a line Status: ..., ## Status: ... or **Status:** ...,
also as a list item, or a | Status | ... | table row), and each "rationale not
recorded" or "Questions for User" marker, as whole words in any letter case,
with its line number and text; a repo with no docs/adr is not a gap; each shared
file as identical, differs, missing here or missing in the reference, compared
byte for byte, with a unified diff when a text file differs (a binary file is
reported without one); plus one text line per gap, by path, with each diff shown
up to 40 lines then "... N more lines" (the full diff kept in the data), which
is what the recipe shows. With no gaps the answer is "No docs gaps found." A
repo or reference repo that does not exist or gh cannot read gives the answer
"owner/name was not found.", not an error. It writes nothing but its own swamp
data, uses the existing gh login and calls no model. A shared file over
6,000,000 bytes, or two copies too different to diff within a second, is
reported as differing without a diff. A README.md or ADR that is a symlink to a
file is read as that file.

## Is one shared file the same everywhere, at given commits?

Some files are copied into several repos, and a copy can drift. The
`compareBlobs` method answers whether the copies are the same, each read at a
commit you name, so the answer can't change under you when someone pushes.

Git gives every version of a file a **blob ID**, a fingerprint of its exact
bytes. Two copies with the same blob ID are byte for byte the same. For each
repo it reads git's own record of that commit through `gh`, then each folder on
the path in turn, and takes the file's entry there. Only a regular file counts
(plain or executable). A symbolic link or a submodule at the path is never taken
as the file, even when it points at a copy. Then:

- **all-match**: every copy has the file, and they share one blob ID, which the
  answer gives;
- **differ**: there are two or more blob IDs, or some copies have the file and
  others don't. The copies are grouped by blob ID, and a group with fewer copies
  than the biggest one is marked "odd one out";
- **all-missing**: no copy has the file at its commit;
- **not-verified**: no difference was seen, but some copies couldn't be read.

A copy that can't be read is never counted as a match. It is listed as
"unverifiable" with one of a few fixed reasons: the repo isn't there or `gh`
can't read it, the commit isn't in that repo, the path is a folder, a link or a
submodule, a folder on the way is too big for GitHub to list, GitHub's answer
didn't match what was asked, GitHub's listing of a folder on the way had an
entry without a usable name, type, mode or ID, or with an empty name or one
containing "/" (then nothing in that listing is trusted, so the file is never
called missing from it), gh timed out, or GitHub answered with an HTTP error,
such as 403 for a rate limit. The record keeps only that reason and the HTTP
status: never gh's own messages or anything else GitHub sent, which could hold
file contents or a token. A file that isn't at its commit is listed as
"missing".

You give one path for all the copies and up to 20 repos, each with a **full
40-character commit ID**. A copy that lives at another path in its repo can give
its own. A short ID, a branch name or a tag is refused before anything is read,
because those can point somewhere else tomorrow.

A worked example. Save this as `blobs.yaml`:

```yaml
path: lib/shared.ts
copies:
  - repo: puddle-works/harvester
    commit: 0a8bad8c5e8f0a3d4b2c1e9f7a6b5c4d3e2f1a0b
  - repo: puddle-works/dredge
    commit: 5c6ef290a677ec71d196ce9ff9c501891a50170e
  - repo: puddle-works/capture
    commit: 3f2a9c1e5b7d4a6c8e0f1a2b3c4d5e6f7a8b9c0d
    path: vendor/shared.ts
```

and run:

```bash
swamp behavior run adr-coverage-model compareBlobs --input-file blobs.yaml
```

If the capture copy has drifted, the answer reads:

```text
The copies differ: 2 blob IDs across 3 copies.
blob 8f3c2a…: puddle-works/harvester@0a8bad8c5e8f:lib/shared.ts, puddle-works/dredge@5c6ef290a677:lib/shared.ts
blob 1b9d47… (odd one out): puddle-works/capture@3f2a9c1e5b7d:vendor/shared.ts
```

(blob IDs are shortened here; the answer gives them in full). The `blobs` record
keeps each copy's repo, commit, path, state, blob ID and reason, and the groups.
It never keeps file contents. It only reads, through `gh api`, with the `gh`
login you already have; it never shows or stores the token. See
[ADR 0001](docs/adr/0001-compare-blobs-in-adr-coverage.md) and
[ADR 0002](docs/adr/0002-only-full-commit-ids.md).

## For the builder

First draft generated by puddleworks-factory from the app spec `adr-coverage`.
See [CLAUDE.md](CLAUDE.md) for the bounded purpose and what is out of scope.

Spec: version 2, hash
`6a4cc54691c3d24c31ef2b91db7d7f75c33d4248ca9866c24b1eb270334b14cb`, copied in
[`spec/requests/a03f2781-8f24-4d85-a10f-fefe1526b2fb/`](spec/requests/a03f2781-8f24-4d85-a10f-fefe1526b2fb/).
The request link inside those copies points at the Capture on the machine where
the spec was agreed, so it can't be opened from here; the copies are kept
exactly as exported, as the record of what was agreed.

`compareBlobs` comes from request de972293-b3ae-4060-ac43-9ba228df3bbe (#754),
spec version 1, hash
`60c7bd8349784152c7eec5292db204f6aef41bd402789451699fc49ffb2f8071`, copied in
`spec/requests/de972293-b3ae-4060-ac43-9ba228df3bbe/`.

- Extension: `@puddleworks/adr-coverage` in `extensions/models/adr_coverage.ts`
- Entry point: workflow `@puddleworks/adr-coverage` in
  `workflows/workflow-adr-coverage.yaml`
- Delivery method: `packaged_script`

Create the model instance the workflow runs:

```bash
swamp model create @puddleworks/adr-coverage adr-coverage-model \
  --global-arg defaultReferenceRepo=puddle-works/puddle-template \
  --global-arg defaultSharedFiles=LICENSE
```

Both settings may be left out: they are empty by default, and then no shared
files are compared unless a run gives `referenceRepo` and `sharedFiles`. The
values above are the ones the Puddleworks desk uses. `defaultSharedFiles` is a
list of paths separated by commas, such as `LICENSE,.github/workflows/ci.yml`.

It needs the GitHub CLI, `gh`, signed in with read access to the repos it
checks. It only reads them, through `gh api`, and writes nothing but its own
result.

The two methods start `gh` differently:

- `run` (the docs check) starts gh as it always has: with your whole
  environment, with prompts, colour and the update notice turned off.
- `compareBlobs` gives each `gh api` call `--hostname github.com`, whatever
  `GH_HOST` says. gh gets only what it needs to find its own sign-in (`HOME`,
  `XDG_CONFIG_HOME`, `GH_CONFIG_DIR`, `GH_TOKEN`, `GITHUB_TOKEN`), the `PATH`,
  and the proxy and certificate variables `HTTPS_PROXY`, `HTTP_PROXY`,
  `ALL_PROXY` and `NO_PROXY` (in either letter case), `SSL_CERT_FILE` and
  `SSL_CERT_DIR`. These are passed on unchanged; which of them gh acts on is up
  to gh, and adr-coverage has not checked that a proxy set only in `ALL_PROXY`
  is used. Nothing else in your environment reaches it, including `GH_HOST`, the
  enterprise tokens, `GH_DEBUG` and any pager; its pager is set to `cat`. A
  sign-in that gh keeps outside its config folder, such as in a system keyring,
  may need variables that are dropped here; if gh can't sign in, each copy is
  reported unverifiable, never missing or matched.

**Your own gh configuration is trusted as yours.** Both methods read gh's config
in your config folder, as gh always does. A setting there, such as `api_host` or
`http_unix_socket`, can send gh's calls somewhere other than github.com, and
adr-coverage does not stop that: whoever can change your gh config can already
use your gh sign-in. See
[ADR 0003](docs/adr/0003-gh-reads-github-com-with-its-own-sign-in-only.md).

Run it:

```bash
swamp workflow run @puddleworks/adr-coverage --input repo=<repo>
```

Test it:

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/adr_coverage.ts
$DENO test --allow-read --allow-run --allow-env extensions/models/
```

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The dry
run needs two repository secrets, `SWAMP_API_KEY` and `SWAMP_SIGNIN_TOKEN`:
`swamp auth token create` prints both. Before the dry run, CI asks the registry
for the extension's latest published version, with a 30-second limit
(`.github/scripts/published-check.sh`):

- a 200 whose latest version is exactly the manifest version skips the dry run
  with an "already published" notice, since the dry run would refuse that
  version anyway (but see below);
- a 404, or a 200 with a different or missing version, runs the dry run, and a
  failed dry run still fails CI;
- any other answer, or no answer, fails CI.

The skip looks only at the version. So after a release, any change that doesn't
bump the version also skips the dry run, whether it changes the packaged files
or CI's own publish step, and CI stays green even if the dry run would fail on
it. That failure shows as soon as the version is bumped for the next release,
because a new version is always dry-run, so nothing that fails the dry run can
be published, but CI won't flag it until then.

See
[ADR 0004](docs/adr/0004-skip-the-publish-dry-run-for-a-published-version.md).
