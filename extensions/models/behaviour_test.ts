/**
 * Tests of adr-coverage's behaviour: `run` against a fake `gh` that serves a
 * small in-memory GitHub. Each reply has the shape of the real REST answer
 * for that endpoint, cut down to the fields adr-coverage reads.
 *
 * Run with: make test
 *
 * @module
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { encodeBase64 } from "jsr:@std/encoding@1.0.10/base64";
import { parse } from "jsr:@std/yaml@1";
import {
  type Answer,
  BlobArgsSchema,
  blobs,
  type Deps,
  DIFF_MS,
  type GlobalArgs,
  MAX_COMPARE_BYTES,
  run,
  type RunArgs,
  RunArgsSchema,
} from "./adr_coverage.ts";
import { type GhResult, makeRealGh } from "./_lib/gh.ts";
import type { Gap } from "./_lib/docs.ts";

// ------------------------------------------------------------ fake GitHub

interface FakeRepo {
  defaultBranch: string;
  files: Record<string, string | Uint8Array>;
  /** Paths that a folder listing shows as symlinks; reading one gives its file, as GitHub does. */
  symlinks?: string[];
}

function ok(out: unknown): GhResult {
  return { code: 0, stdout: JSON.stringify(out), stderr: "", timedOut: false };
}
function http(status: number, message = "Not Found"): GhResult {
  return {
    code: 1,
    stdout: JSON.stringify({ message, status: String(status) }),
    stderr: `gh: ${message} (HTTP ${status})\n`,
    timedOut: false,
  };
}

function bytes(v: string | Uint8Array): Uint8Array {
  return typeof v === "string" ? new TextEncoder().encode(v) : v;
}

/** git's blob hash of the bytes, as GitHub reports it in `sha`. */
async function blobSha(b: Uint8Array): Promise<string> {
  const head = new TextEncoder().encode(`blob ${b.length}\0`);
  const all = new Uint8Array(head.length + b.length);
  all.set(head);
  all.set(b, head.length);
  const digest = await crypto.subtle.digest("SHA-1", all);
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}

const ONE_MB = 1024 * 1024;

/**
 * A fake gh over these repos. `override` answers a call first when its
 * pattern matches. Every call is kept, as gh's arguments.
 */
function fakeGh(
  repos: Record<string, FakeRepo>,
  override: Array<[RegExp, GhResult]> = [],
) {
  const calls: string[][] = [];
  const blobs = new Map<string, Uint8Array>();
  const deps: Deps = {
    gh: async (args) => {
      calls.push(args);
      const cmd = args.join(" ");
      for (const [re, reply] of override) if (re.test(cmd)) return reply;
      if (args[0] !== "api" || args.length !== 2) {
        throw new Error(`fake gh does not take: gh ${cmd}`);
      }
      const url = new URL(args[1], "https://api.github.com/");
      const parts = url.pathname.slice(1).split("/").map(decodeURIComponent);
      if (parts[0] !== "repos") throw new Error(`no route: ${cmd}`);
      const name = `${parts[1]}/${parts[2]}`;
      const repo = repos[name];
      if (!repo) return http(404);
      if (parts.length === 3) return ok({ default_branch: repo.defaultBranch });
      if (parts[3] === "git" && parts[4] === "blobs") {
        const b = blobs.get(parts[5]);
        if (!b) return http(404);
        return ok({
          encoding: "base64",
          content: encodeBase64(b),
          size: b.length,
        });
      }
      if (parts[3] !== "contents") throw new Error(`no route: ${cmd}`);
      if (url.searchParams.get("ref") !== repo.defaultBranch) {
        throw new Error(`read off the default branch: ${cmd}`);
      }
      const path = parts.slice(4).join("/");
      const file = repo.files[path];
      if (file !== undefined) {
        const b = bytes(file);
        const sha = await blobSha(b);
        blobs.set(sha, b);
        const big = b.length > ONE_MB;
        return ok({
          type: "file",
          name: parts[parts.length - 1],
          path,
          sha,
          size: b.length,
          encoding: big ? "none" : "base64",
          content: big ? "" : encodeBase64(b),
        });
      }
      const prefix = path === "" ? "" : path + "/";
      const children = new Map<string, string>();
      for (const p of Object.keys(repo.files)) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        const slash = rest.indexOf("/");
        children.set(
          slash < 0 ? rest : rest.slice(0, slash),
          slash < 0 ? "file" : "dir",
        );
      }
      if (children.size === 0) return http(404);
      return ok(
        [...children].map(([n, type]) => ({
          name: n,
          path: prefix + n,
          type: repo.symlinks?.includes(prefix + n) ? "symlink" : type,
        })),
      );
    },
  };
  return { deps, calls };
}

const NO_SETTINGS: GlobalArgs = {
  defaultReferenceRepo: "",
  defaultSharedFiles: "",
};
const T = "puddle-works/puddle-template";

function args(over: Record<string, string>) {
  return RunArgsSchema.parse(over);
}
/** Runs once and gives the one answer. */
async function answer(
  a: RunArgs,
  s: GlobalArgs,
  deps: Deps,
): Promise<Answer> {
  const out = await run(a, s, deps);
  assertEquals(out.length, 1);
  return out[0];
}
/** Runs once and gives the answer's gaps. */
async function check(a: RunArgs, s: GlobalArgs, deps: Deps): Promise<Gap[]> {
  return (await answer(a, s, deps)).gaps;
}
function texts(gaps: Gap[]): string[] {
  return gaps.map((g) => g.text);
}

const GOOD_ADR = "# 0001. A decision\n\n## Status\n\nAccepted.\n\n## Context\n";

// --------------------------------------------------------------- AC1, AC2

Deno.test("AC1: a harvester-shaped repo lists each ADR gap with its line", async () => {
  const missingStatus = "# 0002. No status yet\n\n## Context\n\nText.\n";
  const withQuestions = [
    "# 0003. Open",
    "",
    "## Status",
    "",
    "Proposed.",
    "",
    "## Context",
    "",
    "Some context.",
    "",
    "## Notes",
    "Questions for User: is this right?",
  ].join("\n");
  const withRationale = GOOD_ADR + "\nWhy: rationale not recorded.\n";
  const { deps } = fakeGh({
    "puddle-works/harvester": {
      defaultBranch: "trunk",
      files: {
        "README.md": "# harvester\n",
        "docs/adr/0001-a.md": GOOD_ADR,
        "docs/adr/0002-b.md": missingStatus,
        "docs/adr/0003-c.md": withQuestions,
        "docs/adr/0004-d.md": withRationale,
      },
    },
  });
  const gaps = await check(
    args({ repo: "puddle-works/harvester" }),
    NO_SETTINGS,
    deps,
  );
  assertEquals(texts(gaps), [
    "docs/adr/0002-b.md: no Status line.",
    'docs/adr/0003-c.md:12: "Questions for User": Questions for User: is this right?',
    'docs/adr/0004-d.md:9: "rationale not recorded": Why: rationale not recorded.',
  ]);
  const marker = gaps[1];
  assertEquals([marker.kind, marker.line, marker.path], [
    "adr-marker",
    12,
    "docs/adr/0003-c.md",
  ]);
});

Deno.test("AC1: a missing or empty README is a gap", async () => {
  const missing = fakeGh({
    "o/missing": { defaultBranch: "main", files: { "x.txt": "x" } },
  });
  assertEquals(
    texts(await check(args({ repo: "o/missing" }), NO_SETTINGS, missing.deps)),
    ["README.md: missing."],
  );
  const empty = fakeGh({
    "o/empty": { defaultBranch: "main", files: { "readme.md": " \n\n" } },
  });
  assertEquals(
    texts(await check(args({ repo: "o/empty" }), NO_SETTINGS, empty.deps)),
    ["readme.md: empty."],
  );
});

Deno.test("AC2: a capture-shaped repo with both name styles has no ADR gaps", async () => {
  const { deps } = fakeGh({
    "puddle-works/puddleworks-capture": {
      defaultBranch: "main",
      files: {
        "README.md": "# Capture\n",
        "docs/adr/0021-spec-kind.md":
          "# ADR-0021: Kinds\n\n## Status\n\nProposed (2026-11-30).\n",
        "docs/adr/ADR-001-three-separate-apps.md":
          "# ADR-001: Three\n\n## Status: Accepted\n",
        "docs/adr/README.md": "Index, not an ADR.\n",
        "docs/adr/diagram.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0]),
        "docs/adr/old/0001-x.md": "no title, but in a folder\n",
        "docs/architecture/standalone.md": "not an ADR\n",
      },
    },
  });
  assertEquals(
    await check(
      args({ repo: "puddle-works/puddleworks-capture" }),
      NO_SETTINGS,
      deps,
    ),
    [],
  );
});

Deno.test("ADR files that break the name rule are still checked", async () => {
  const { deps } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "docs/adr/notes.md": "plain text\n" },
    },
  });
  assertEquals(texts(await check(args({ repo: "o/r" }), NO_SETTINGS, deps)), [
    "docs/adr/notes.md: file name is not numbered.",
    "docs/adr/notes.md: no title.",
    "docs/adr/notes.md: no Status line.",
  ]);
});

Deno.test("a repo with no docs/adr has no ADR gap", async () => {
  const { deps } = fakeGh({
    "o/r": { defaultBranch: "main", files: { "README.md": "r" } },
  });
  assertEquals(await check(args({ repo: "o/r" }), NO_SETTINGS, deps), []);
});

// --------------------------------------------------------------------- AC3

const LICENSE = "MIT License\n\nCopyright (c) 2026 Puddle Works\n";
const CLAUDE_REF =
  Array.from({ length: 60 }, (_, i) => `rule ${i + 1}`).join("\n") + "\n";
const CLAUDE_HERE = CLAUDE_REF.replace("rule 2\n", "rule two\n").replace(
  "rule 50\n",
  "rule fifty\n",
);

function sharedRepos(): Record<string, FakeRepo> {
  return {
    "o/r": {
      defaultBranch: "main",
      files: {
        "README.md": "r",
        "LICENSE": LICENSE,
        "CLAUDE.md": CLAUDE_HERE,
        "only-here.txt": "x\n",
        "logo.png": new Uint8Array([1, 2, 0, 4]),
      },
    },
    [T]: {
      defaultBranch: "main",
      files: {
        "LICENSE": LICENSE,
        "CLAUDE.md": CLAUDE_REF,
        "puddle.mk": "include\n",
        "logo.png": new Uint8Array([1, 2, 0, 5, 6]),
      },
    },
  };
}

Deno.test("AC3: each shared file that isn't identical is listed, with a diff", async () => {
  const { deps } = fakeGh(sharedRepos());
  const gaps = await check(
    args({
      repo: "o/r",
      referenceRepo: T,
      sharedFiles:
        "LICENSE, CLAUDE.md,puddle.mk,only-here.txt,both-gone.txt,logo.png",
    }),
    NO_SETTINGS,
    deps,
  );
  assertEquals(gaps.map((g) => g.kind), [
    "shared-differs",
    "shared-missing-here",
    "shared-missing-in-reference",
    "shared-missing-both",
    "shared-differs",
  ]);
  const claude = gaps[0];
  assertEquals(claude.path, "CLAUDE.md");
  assertEquals(claude.referenceRepo, T);
  assert(claude.diff !== null);
  assertStringIncludes(claude.diff, `--- ${T}/CLAUDE.md`);
  assertStringIncludes(claude.diff, "+++ o/r/CLAUDE.md");
  assertStringIncludes(claude.diff, "-rule 2\n+rule two");
  assertStringIncludes(claude.diff, "-rule 50\n+rule fifty");
  const shown = claude.text.split("\n");
  assertEquals(shown[0], `CLAUDE.md: differs from ${T}.`);
  const full = claude.diff.trimEnd().split("\n").length;
  if (full > 40) {
    assertEquals(shown.length, 42);
    assertEquals(shown[41], `... ${full - 40} more lines`);
  } else {
    assertEquals(shown.length, full + 1);
  }
  assertEquals(texts(gaps).slice(1), [
    `puddle.mk: missing here (in ${T}).`,
    `only-here.txt: missing in ${T}.`,
    `both-gone.txt: missing here and in ${T}.`,
    `logo.png: differs from ${T} (binary, 4 vs 5 bytes).`,
  ]);
  assertEquals(gaps[4].diff, null);
});

Deno.test("AC3: a long diff is cut to 40 lines in the answer, kept whole in the data", async () => {
  const ref = Array.from({ length: 100 }, (_, i) => `a${i}`).join("\n") + "\n";
  const here = Array.from({ length: 100 }, (_, i) => `b${i}`).join("\n") + "\n";
  const { deps } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "f.txt": here },
    },
    [T]: { defaultBranch: "main", files: { "f.txt": ref } },
  });
  const [g] = await check(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: "f.txt" }),
    NO_SETTINGS,
    deps,
  );
  const full = g.diff!.trimEnd().split("\n");
  assert(full.length > 200);
  const shown = g.text.split("\n");
  assertEquals(shown.length, 42);
  assertEquals(shown.slice(1, 41), full.slice(0, 40));
  assertEquals(shown[41], `... ${full.length - 40} more lines`);
});

Deno.test("AC3: the settings are used when the inputs are empty, and inputs win", async () => {
  const { deps } = fakeGh(sharedRepos());
  const fromSettings = await check(args({ repo: "o/r" }), {
    defaultReferenceRepo: T,
    defaultSharedFiles: "puddle.mk",
  }, deps);
  assertEquals(texts(fromSettings), [`puddle.mk: missing here (in ${T}).`]);
  const fromInputs = await check(
    args({ repo: "o/r", sharedFiles: "only-here.txt" }),
    { defaultReferenceRepo: T, defaultSharedFiles: "puddle.mk" },
    deps,
  );
  assertEquals(texts(fromInputs), [`only-here.txt: missing in ${T}.`]);
});

Deno.test("AC3: nothing is compared without both a reference repo and files", async () => {
  const { deps, calls } = fakeGh(sharedRepos());
  assertEquals(
    await check(
      args({ repo: "o/r", sharedFiles: "puddle.mk" }),
      NO_SETTINGS,
      deps,
    ),
    [],
  );
  assertEquals(
    await check(args({ repo: "o/r", referenceRepo: T }), NO_SETTINGS, deps),
    [],
  );
  assert(!calls.some((c) => c.join(" ").includes(T)));
});

Deno.test("AC3: identical files are found by their blob hash, without reading them", async () => {
  const { deps, calls } = fakeGh(sharedRepos());
  assertEquals(
    await check(
      args({ repo: "o/r", referenceRepo: T, sharedFiles: "LICENSE" }),
      NO_SETTINGS,
      deps,
    ),
    [],
  );
  assert(!calls.some((c) => c.join(" ").includes("git/blobs")));
});

Deno.test("AC3: a file over 1 MB is read through the blobs API", async () => {
  const big = "x".repeat(ONE_MB + 10) + "\n";
  const { deps, calls } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "big.txt": big + "y\n" },
    },
    [T]: { defaultBranch: "main", files: { "big.txt": big } },
  });
  const [g] = await check(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: "big.txt" }),
    NO_SETTINGS,
    deps,
  );
  assertEquals(g.kind, "shared-differs");
  assertStringIncludes(g.diff!, "+y");
  assertEquals(
    calls.filter((c) => c.join(" ").includes("git/blobs")).length,
    2,
  );
});

Deno.test("AC3: a folder or other non-file at a shared path counts as missing", async () => {
  const { deps } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "docs/a.md": "a" },
    },
    [T]: { defaultBranch: "main", files: { "docs": "a file here" } },
  });
  assertEquals(
    texts(
      await check(
        args({ repo: "o/r", referenceRepo: T, sharedFiles: "docs" }),
        NO_SETTINGS,
        deps,
      ),
    ),
    [`docs: missing here (in ${T}).`],
  );
});

// --------------------------------------------------------------------- AC4

Deno.test("AC4: no gaps gives no items, and the recipe then says the agreed words", async () => {
  const { deps } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "docs/adr/0001-a.md": GOOD_ADR },
    },
  });
  assertEquals(await check(args({ repo: "o/r" }), NO_SETTINGS, deps), []);
  const recipe = parse(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-adr-coverage-recipe.yaml",
        import.meta.url,
      ),
    ),
  ) as { tags: { puddlerouterRecipe: string } };
  const tag = JSON.parse(recipe.tags.puddlerouterRecipe);
  assertEquals(tag.empty, "No docs gaps found.");
  assertEquals(tag.each, { path: "items.0.shown", line: "{text}" });
  assertEquals(tag.template, "{lines}");
  const re = new RegExp(tag.pattern);
  for (
    const phrase of [
      "docs check puddle-works/harvester",
      "docs check puddle-works/puddleworks-capture",
    ]
  ) {
    const m = re.exec(phrase);
    assert(m, phrase);
    assertEquals(
      m[tag.inputs.repo.capture],
      phrase.slice("docs check ".length),
    );
  }
});

// --------------------------------------------------------------------- AC5

Deno.test("AC5: a repo that doesn't exist is reported as not found", async () => {
  for (const status of [404, 403]) {
    const { deps, calls } = fakeGh({}, [[/repos\/o\/gone$/, http(status)]]);
    const gaps = await check(args({ repo: "o/gone" }), NO_SETTINGS, deps);
    assertEquals(texts(gaps), ["o/gone was not found."]);
    assertEquals(gaps[0].kind, "repo-not-found");
    assertEquals(gaps[0].path, null);
    assertEquals(calls.length, 1);
  }
});

Deno.test("AC5: a reference repo that doesn't exist is reported, and the repo is still checked", async () => {
  const { deps } = fakeGh({
    "o/r": { defaultBranch: "main", files: { "x": "x" } },
  });
  assertEquals(
    texts(
      await check(
        args({ repo: "o/r", referenceRepo: "o/gone", sharedFiles: "x" }),
        NO_SETTINGS,
        deps,
      ),
    ),
    ["README.md: missing.", "o/gone was not found."],
  );
});

Deno.test("AC5: other gh failures fail the run with gh's message", async () => {
  const cases: Array<[GhResult, string]> = [
    [{
      code: 4,
      stdout: "",
      stderr: "To get started with GitHub CLI, please run:  gh auth login\n",
      timedOut: false,
    }, "gh auth login"],
    [http(500, "Server Error"), "HTTP 500"],
    [{ code: null, stdout: "", stderr: "", timedOut: true }, "timed out"],
  ];
  for (const [reply, says] of cases) {
    const { deps } = fakeGh({}, [[/./, reply]]);
    const err = await assertRejects(() =>
      run(args({ repo: "o/r" }), NO_SETTINGS, deps)
    );
    assertStringIncludes((err as Error).message, says);
  }
});

// --------------------------------------------------------------------- AC6

Deno.test("AC6: every gh call is a plain GET through gh api, and nothing is written", async () => {
  // The tests run without --allow-write, so a write anywhere in run would
  // fail this test with NotCapable.
  assertEquals(
    (await Deno.permissions.query({ name: "write" })).state,
    "prompt",
  );
  const { deps, calls } = fakeGh(sharedRepos());
  await check(
    args({
      repo: "o/r",
      referenceRepo: T,
      sharedFiles: "LICENSE,CLAUDE.md,logo.png",
    }),
    NO_SETTINGS,
    deps,
  );
  assert(calls.length > 0);
  for (const c of calls) {
    assertEquals(c[0], "api", c.join(" "));
    assertEquals(c.length, 2, c.join(" "));
    assert(!c[1].startsWith("-"), c.join(" "));
  }
});

// ------------------------------------------------------------ input checks

Deno.test("inputs are checked before any gh call", async () => {
  const bad: Array<[Record<string, string>, string]> = [
    [{ repo: "not-a-repo" }, "repo"],
    [{ repo: "o/r/x" }, "repo"],
    [{ repo: "o/r", referenceRepo: "nope", sharedFiles: "a" }, "referenceRepo"],
    [{ repo: "o/r", referenceRepo: T, sharedFiles: "../x" }, "../x"],
    [
      { repo: "o/r", referenceRepo: T, sharedFiles: "/etc/passwd" },
      "/etc/passwd",
    ],
    [{ repo: "o/r", referenceRepo: T, sharedFiles: "a/./b" }, "a/./b"],
    [{ repo: "o/r", referenceRepo: T, sharedFiles: "a//b" }, "a//b"],
  ];
  for (const [input, says] of bad) {
    const { deps, calls } = fakeGh(sharedRepos());
    const err = await assertRejects(() =>
      check(args(input), NO_SETTINGS, deps)
    );
    assertStringIncludes((err as Error).message, says);
    assertEquals(calls, []);
  }
});

Deno.test("blank and repeated shared paths are dropped", async () => {
  const { deps } = fakeGh(sharedRepos());
  assertEquals(
    texts(
      await check(
        args({
          repo: "o/r",
          referenceRepo: T,
          sharedFiles: " puddle.mk, ,puddle.mk,,",
        }),
        NO_SETTINGS,
        deps,
      ),
    ),
    [`puddle.mk: missing here (in ${T}).`],
  );
});

Deno.test("path segments are encoded in each call", async () => {
  const name = "dir with space/a#b?.md";
  const { deps, calls } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", [name]: "1\n" },
    },
    [T]: { defaultBranch: "main", files: { [name]: "1\n" } },
  });
  assertEquals(
    await check(
      args({ repo: "o/r", referenceRepo: T, sharedFiles: name }),
      NO_SETTINGS,
      deps,
    ),
    [],
  );
  assert(
    calls.some((c) =>
      c[1] === "repos/o/r/contents/dir%20with%20space/a%23b%3F.md?ref=main"
    ),
  );
});

// ------------------------------------------------- plan review round 1

Deno.test("F1: the answer records the branch, README, every ADR and every shared file", async () => {
  const repos = sharedRepos();
  repos["o/r"].defaultBranch = "trunk";
  repos["o/r"].files["docs/adr/0001-a.md"] = GOOD_ADR;
  repos["o/r"].files["docs/adr/0002-b.md"] = "# B\n";
  const fake = fakeGh(repos);
  const a = await answer(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: "LICENSE,puddle.mk" }),
    NO_SETTINGS,
    fake.deps,
  );
  assertEquals(a.found, true);
  assertEquals(a.defaultBranch, "trunk");
  assertEquals(a.readme, "present");
  assertEquals(a.adrs, [
    { path: "docs/adr/0001-a.md", problems: [] },
    {
      path: "docs/adr/0002-b.md",
      problems: ["docs/adr/0002-b.md: no Status line."],
    },
  ]);
  assertEquals([a.referenceRepo, a.referenceFound], [T, true]);
  assertEquals(a.sharedFiles, [
    { path: "LICENSE", state: "identical" },
    { path: "puddle.mk", state: "missing-here" },
  ]);
  assertEquals(
    a.text,
    [
      "docs/adr/0002-b.md: no Status line.",
      `puddle.mk: missing here (in ${T}).`,
    ].join("\n"),
  );
  assertEquals(a.shown, [{ text: a.text }]);
});

Deno.test("F1: with no gaps the answer still records what was checked, and shows nothing", async () => {
  const { deps } = fakeGh(sharedRepos());
  const a = await answer(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: "LICENSE" }),
    NO_SETTINGS,
    deps,
  );
  assertEquals(a.readme, "present");
  assertEquals(a.sharedFiles, [{ path: "LICENSE", state: "identical" }]);
  assertEquals(a.gaps, []);
  assertEquals(a.text, "No docs gaps found.");
  assertEquals(a.shown, []);
});

Deno.test("F2: more than 20 gaps all reach the recipe, in one shown item", async () => {
  const files: Record<string, string> = { "README.md": "r" };
  for (let i = 1; i <= 12; i++) {
    files[`docs/adr/${String(i).padStart(4, "0")}-x.md`] =
      "no title, no status\n";
  }
  const { deps } = fakeGh({ "o/r": { defaultBranch: "main", files } });
  const a = await answer(args({ repo: "o/r" }), NO_SETTINGS, deps);
  assertEquals(a.gaps.length, 24);
  assertEquals(a.shown.length, 1);
  assertEquals(a.shown[0].text.split("\n").length, 24);
});

Deno.test("F3: a 403 for a rate limit or SSO block fails the run, not 'not found'", async () => {
  const limits = [
    "gh: API rate limit exceeded for user ID 1. (HTTP 403)\n",
    "gh: You have exceeded a secondary rate limit. (HTTP 403)\n",
    "gh: Resource protected by organization SAML enforcement. (HTTP 403)\n",
  ];
  for (const stderr of limits) {
    const { deps } = fakeGh({}, [[/./, {
      code: 1,
      stdout: "{}",
      stderr,
      timedOut: false,
    }]]);
    const err = await assertRejects(() =>
      check(args({ repo: "o/r" }), NO_SETTINGS, deps)
    );
    assertStringIncludes((err as Error).message, stderr.trim());
  }
  const { deps } = fakeGh({}, [[/./, http(429, "Too Many Requests")]]);
  await assertRejects(() => check(args({ repo: "o/r" }), NO_SETTINGS, deps));
  const ref = fakeGh(
    { "o/r": { defaultBranch: "main", files: { "README.md": "r" } } },
    [[/repos\/o\/ref$/, {
      code: 1,
      stdout: "{}",
      stderr: limits[0],
      timedOut: false,
    }]],
  );
  await assertRejects(() =>
    check(
      args({ repo: "o/r", referenceRepo: "o/ref", sharedFiles: "x" }),
      NO_SETTINGS,
      ref.deps,
    )
  );
});

Deno.test("F4: an empty repo (no commits) has a missing README and nothing else", async () => {
  const { deps } = fakeGh({ "o/empty": { defaultBranch: "main", files: {} } });
  assertEquals(
    texts(await check(args({ repo: "o/empty" }), NO_SETTINGS, deps)),
    [
      "README.md: missing.",
    ],
  );
});

Deno.test("F5: the default branch is encoded in each contents call", async () => {
  const { deps, calls } = fakeGh({
    "o/r": { defaultBranch: "a#b&c", files: { "README.md": "r" } },
  });
  assertEquals(await check(args({ repo: "o/r" }), NO_SETTINGS, deps), []);
  assert(calls.some((c) => c[1] === "repos/o/r/contents?ref=a%23b%26c"));
});

Deno.test("F6: a shared file too large to diff is reported without reading it", async () => {
  const size = MAX_COMPARE_BYTES + 1;
  const { deps, calls } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "big.bin": "a".repeat(size) },
    },
    [T]: { defaultBranch: "main", files: { "big.bin": "b".repeat(10) } },
  });
  assertEquals(
    texts(
      await check(
        args({ repo: "o/r", referenceRepo: T, sharedFiles: "big.bin" }),
        NO_SETTINGS,
        deps,
      ),
    ),
    [`big.bin: differs from ${T} (too large to diff, ${size} vs 10 bytes).`],
  );
  assert(!calls.some((c) => c[1].includes("git/blobs")));
});

// ------------------------------------------------- plan review round 2

Deno.test("R2-F1: the real runner runs gh, returns its output and exit code, and kills it at the time limit", async () => {
  const gh = new URL("../../testdata/fake-gh", import.meta.url).pathname;
  const real = makeRealGh(gh);
  assertEquals(await real(["api", "repos/a/b"]), {
    code: 3,
    stdout: "args:api repos/a/b\n",
    stderr: "err\n",
    timedOut: false,
  });
  const slow = await real(["sleep"], { timeoutMs: 200 });
  assertEquals([slow.timedOut, slow.code], [true, null]);
  const missing = await makeRealGh(`${gh}-nothing`)(["x"]);
  assertEquals(missing.code, null);
  assertStringIncludes(missing.stderr, "could not start");
});

Deno.test("R2-F3: a phrase ending in a full stop leaves it out of the repo", async () => {
  const recipe = parse(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-adr-coverage-recipe.yaml",
        import.meta.url,
      ),
    ),
  ) as { tags: { puddlerouterRecipe: string } };
  const tag = JSON.parse(recipe.tags.puddlerouterRecipe);
  const re = new RegExp(`^(?:${tag.pattern})$`, "i");
  for (const end of [".", "?", "!", " ?", "..."]) {
    const m = re.exec(`docs check puddle-works/harvester${end}`);
    assert(m, end);
    assertEquals(m[1], "puddle-works/harvester", end);
  }
  assertEquals(re.exec("docs check o/a.b")?.[1], "o/a.b");
});

Deno.test("R2-F4: at most 8 gh calls are in flight at once", async () => {
  const files: Record<string, string> = { "README.md": "r" };
  const shared: string[] = [];
  for (let i = 1; i <= 20; i++) {
    files[`docs/adr/${String(i).padStart(4, "0")}-x.md`] = GOOD_ADR;
    files[`s${i}.txt`] = `here ${i}\n`;
    shared.push(`s${i}.txt`);
  }
  const ref: Record<string, string> = {};
  for (const p of shared) ref[p] = "there\n";
  const inner = fakeGh({
    "o/r": { defaultBranch: "main", files },
    [T]: { defaultBranch: "main", files: ref },
  });
  let now = 0;
  let most = 0;
  const deps: Deps = {
    gh: async (a, o) => {
      now++;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 2));
      try {
        return await inner.deps.gh(a, o);
      } finally {
        now--;
      }
    },
  };
  const gaps = await check(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: shared.join(",") }),
    NO_SETTINGS,
    deps,
  );
  assertEquals(gaps.length, 20);
  assert(most <= 8, `most in flight: ${most}`);
  assert(most > 1, "calls should still run side by side");
});

Deno.test("R2-F4: a reference repo that isn't owner/name is refused even with no files", async () => {
  const { deps, calls } = fakeGh({});
  const err = await assertRejects(() =>
    check(args({ repo: "o/r", referenceRepo: "nope" }), NO_SETTINGS, deps)
  );
  assertStringIncludes((err as Error).message, "referenceRepo");
  assertEquals(calls, []);
});

Deno.test("R2-F5: an answer that isn't JSON fails naming the call", async () => {
  const { deps } = fakeGh({}, [[/./, {
    code: 0,
    stdout: "<html>",
    stderr: "",
    timedOut: false,
  }]]);
  const err = await assertRejects(() =>
    check(args({ repo: "o/r" }), NO_SETTINGS, deps)
  );
  assertStringIncludes(
    (err as Error).message,
    "gh api repos/o/r gave an answer that is not JSON",
  );
});

// ------------------------------------------------- code review round 1

Deno.test("CR2: a repo that opens but whose files gh can't read is not found, not an error", async () => {
  const { deps } = fakeGh(
    { "o/r": { defaultBranch: "main", files: { "README.md": "r" } } },
    [[
      /repos\/o\/r\/contents/,
      http(403, "Resource not accessible by integration"),
    ]],
  );
  const a = await answer(args({ repo: "o/r" }), NO_SETTINGS, deps);
  assertEquals(a.found, false);
  assertEquals(texts(a.gaps), ["o/r was not found."]);
});

Deno.test("CR2: a reference repo whose files gh can't read is reported, and the repo is still checked", async () => {
  const { deps } = fakeGh(
    {
      "o/r": {
        defaultBranch: "main",
        files: { "README.md": "r", LICENSE: "x" },
      },
      [T]: { defaultBranch: "main", files: { LICENSE: "x" } },
    },
    [[new RegExp(`repos/${T}/contents`), http(403, "Forbidden")]],
  );
  const a = await answer(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: "LICENSE" }),
    NO_SETTINGS,
    deps,
  );
  assertEquals(a.found, true);
  assertEquals(a.readme, "present");
  assertEquals(a.referenceFound, false);
  assertEquals(texts(a.gaps), [`${T} was not found.`]);
});

Deno.test("CR3: two large, very different text files are reported without a diff, in bounded time", async () => {
  const many = (tag: string) =>
    Array.from(
      { length: 12000 },
      (_, i) => `${tag} line ${i} ${i * 7919 % 10007}`,
    )
      .join("\n") + "\n";
  const { deps } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "big.lock": many("here") },
    },
    [T]: { defaultBranch: "main", files: { "big.lock": many("there") } },
  });
  const t = performance.now();
  const gaps = await check(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: "big.lock" }),
    NO_SETTINGS,
    deps,
  );
  const took = performance.now() - t;
  assertEquals(gaps.length, 1);
  assertStringIncludes(gaps[0].text, "too different to diff");
  assertEquals(gaps[0].diff, null);
  assert(took < DIFF_MS + 3000, `took ${Math.round(took)} ms`);
});

Deno.test("CR4: files that differ only by a BOM (U+FEFF) show it in the diff", async () => {
  const { deps } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: { "README.md": "r", "a.txt": "\uFEFFsame\n" },
    },
    [T]: { defaultBranch: "main", files: { "a.txt": "same\n" } },
  });
  const gaps = await check(
    args({ repo: "o/r", referenceRepo: T, sharedFiles: "a.txt" }),
    NO_SETTINGS,
    deps,
  );
  assertEquals(gaps.length, 1);
  assertStringIncludes(gaps[0].diff ?? "", "-same\n+\uFEFFsame");
});

Deno.test("CR5: a README.md or an ADR that is a symlink to a file is read", async () => {
  const { deps } = fakeGh({
    "o/r": {
      defaultBranch: "main",
      files: {
        "README.md": "r",
        "docs/adr/0001-a.md": "# 0001. A\n\nNo status here.\n",
      },
      symlinks: ["README.md", "docs/adr/0001-a.md"],
    },
  });
  const a = await answer(args({ repo: "o/r" }), NO_SETTINGS, deps);
  assertEquals(a.readme, "present");
  assertEquals(a.adrs.map((x) => x.path), ["docs/adr/0001-a.md"]);
  assertEquals(texts(a.gaps), ["docs/adr/0001-a.md: no Status line."]);
});

// ------------------------------------------------- Y564 (a): C2

Deno.test("C2: run keeps its original gh, and compareBlobs a hardened one with the caller's proxy and CA", async () => {
  const dir = new URL("../../testdata/path-gh", import.meta.url).pathname;
  const set = {
    PATH: `${dir}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}`,
    GH_HOST: "ghe.example",
    HTTPS_PROXY: "http://proxy.example:3128",
    SSL_CERT_FILE: "/etc/ssl/own-ca.pem",
  };
  const saved = Object.fromEntries(
    Object.keys(set).map((k) => [k, Deno.env.get(k)]),
  );
  for (const [k, v] of Object.entries(set)) Deno.env.set(k, v);
  try {
    const ran = await run(args({ repo: "o/r" }), NO_SETTINGS).then(
      (out) => out.flatMap((a) => texts(a.gaps)),
      (e) => [String(e)],
    );
    assertEquals(ran, ["o/r was not found."]);
    const compared = await blobs(BlobArgsSchema.parse({
      path: "lib/shared.ts",
      copies: [{ repo: "acme/a", commit: "1".repeat(40) }],
    }));
    assertEquals(compared.copies[0].reason, "GitHub answered HTTP 418");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
});
