/**
 * Tests of comparing one shared file's blob IDs across repos at commits, with
 * a stand-in gh: no test reads GitHub.
 *
 * Run with: make test
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1.0.19";
import { blobs } from "./adr_coverage.ts";
import {
  type BlobAnswer,
  compareBlobs,
  copiesOf,
  MAX_COPIES,
  REASONS,
} from "./_lib/blobs.ts";
import { type Gh, ghEnv, type GhResult, makeBlobGh } from "./_lib/gh.ts";

const C1 = "1".repeat(40);
const C2 = "2".repeat(40);
const C3 = "3".repeat(40);
const B1 = "a".repeat(40);
const B2 = "b".repeat(40);
const LINK = "c".repeat(40);
const SUB = "d".repeat(40);

/** One entry in a commit: a regular file's blob ID, or an entry of another mode. */
type Item = string | Record<string, unknown>;
/** A stand-in GitHub: repos, their commits, and each commit's entries by path. */
type World = Record<string, Record<string, Record<string, Item>>>;

const ok = (body: unknown): GhResult => ({
  code: 0,
  stdout: JSON.stringify(body),
  stderr: "",
  timedOut: false,
});
const http = (status: number, message: string): GhResult => ({
  code: 1,
  stdout: "",
  stderr: `gh: ${message} (HTTP ${status})`,
  timedOut: false,
});

/** A 40-hex ID made from text, standing in for a tree's ID. */
function treeId(text: string): string {
  let h = 0x811c9dc5;
  let out = "";
  for (let round = 0; out.length < 40; round++) {
    for (const ch of `${round}:${text}`) {
      h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    }
    out += h.toString(16).padStart(8, "0");
  }
  return out.slice(0, 40);
}

/**
 * A stand-in gh answering the git objects API: a repo, a commit with its root
 * tree, and each tree's entries, with folders as trees of their own.
 */
function fakeGh(world: World, on?: (args: string[]) => GhResult | undefined) {
  const calls: string[][] = [];
  const trees = new Map<
    string,
    { repo: string; commit: string; dir: string }
  >();
  const gh: Gh = (args) => {
    calls.push(args);
    const given = on?.(args);
    if (given) return Promise.resolve(given);
    const m = /^repos\/([^/]+\/[^/]+)(?:\/git\/(commits|trees)\/([0-9a-f]+))?$/
      .exec(args[1]);
    if (args[0] !== "api" || !m) return Promise.resolve(http(400, "bad call"));
    const [, repo, kind, id] = m;
    const commits = world[repo];
    if (!commits) return Promise.resolve(http(404, "Not Found"));
    if (!kind) return Promise.resolve(ok({ full_name: repo }));
    if (kind === "commits") {
      if (!commits[id]) return Promise.resolve(http(422, "No commit found"));
      const root = treeId(`${repo}@${id}:`);
      trees.set(root, { repo, commit: id, dir: "" });
      return Promise.resolve(ok({ sha: id, tree: { sha: root } }));
    }
    const at = trees.get(id);
    if (!at || at.repo !== repo) return Promise.resolve(http(404, "Not Found"));
    const prefix = at.dir ? `${at.dir}/` : "";
    const seen = new Map<string, unknown>();
    for (const [path, item] of Object.entries(commits[at.commit])) {
      if (!path.startsWith(prefix)) continue;
      const [name, ...rest] = path.slice(prefix.length).split("/");
      if (rest.length > 0) {
        const sub = treeId(`${repo}@${at.commit}:${prefix}${name}`);
        trees.set(sub, { repo, commit: at.commit, dir: `${prefix}${name}` });
        seen.set(name, { path: name, type: "tree", mode: "040000", sha: sub });
      } else {
        seen.set(
          name,
          typeof item === "string"
            ? { path: name, type: "blob", mode: "100644", sha: item }
            : { path: name, ...item },
        );
      }
    }
    return Promise.resolve(
      ok({ sha: id, tree: [...seen.values()], truncated: false }),
    );
  };
  return { gh, calls };
}

const copy = (repo: string, commit: string, path = "") => ({
  repo,
  commit,
  path,
});

async function compare(
  world: World,
  list: ReturnType<typeof copy>[],
  path = "lib/shared.ts",
  on?: (args: string[]) => GhResult | undefined,
): Promise<BlobAnswer & { calls: string[][] }> {
  const f = fakeGh(world, on);
  return {
    ...(await compareBlobs(f.gh, copiesOf(path, list))),
    calls: f.calls,
  };
}

const THREE: World = {
  "acme/a": { [C1]: { "lib/shared.ts": B1 } },
  "acme/b": { [C2]: { "lib/shared.ts": B1 } },
  "acme/c": { [C3]: { "lib/shared.ts": B1 } },
};
const ALL = [copy("acme/a", C1), copy("acme/b", C2), copy("acme/c", C3)];
const short = (c: string) => c.slice(0, 12);

Deno.test("AC1: three repos with the same blob at their commits all match, with the blob ID", async () => {
  const a = await compare(THREE, ALL);
  assertEquals(a.verdict, "all-match");
  assertEquals(a.groups, [{
    blob: B1,
    copies: [
      `acme/a@${short(C1)}:lib/shared.ts`,
      `acme/b@${short(C2)}:lib/shared.ts`,
      `acme/c@${short(C3)}:lib/shared.ts`,
    ],
    odd: false,
  }]);
  assertEquals(a.text, `All 3 copies match: blob ${B1}.`);
  // Each copy is read from its own commit: the commit, then a tree per folder.
  const forA = a.calls.filter((c) => c[1].startsWith("repos/acme/a/"));
  assertEquals(forA.map((c) => c[1].replace(/[0-9a-f]{40}$/, "ID")), [
    "repos/acme/a/git/commits/ID",
    "repos/acme/a/git/trees/ID",
    "repos/acme/a/git/trees/ID",
  ]);
  assertEquals(forA[0][1], `repos/acme/a/git/commits/${C1}`);
});

Deno.test("AC1: the same file at another commit of the same repo is read at that commit", async () => {
  const world: World = {
    "acme/a": { [C1]: { "lib/shared.ts": B1 }, [C2]: { "lib/shared.ts": B2 } },
  };
  const a = await compare(world, [copy("acme/a", C1), copy("acme/a", C2)]);
  assertEquals(a.verdict, "differ");
  assertEquals(a.copies.map((c) => c.blob), [B1, B2]);
});

Deno.test("AC2: one copy that differs is grouped apart and named as the odd one", async () => {
  const world = structuredClone(THREE);
  world["acme/b"][C2]["lib/shared.ts"] = B2;
  const a = await compare(world, ALL);
  assertEquals(a.verdict, "differ");
  assertEquals(
    a.groups.map((g) => [g.blob, g.copies.length, g.odd]),
    [[B1, 2, false], [B2, 1, true]],
  );
  assertEquals(
    a.text,
    [
      "The copies differ: 2 blob IDs across 3 copies.",
      `blob ${B1}: acme/a@${short(C1)}:lib/shared.ts, acme/c@${
        short(C3)
      }:lib/shared.ts`,
      `blob ${B2} (odd one out): acme/b@${short(C2)}:lib/shared.ts`,
    ].join("\n"),
  );
});

Deno.test("AC2: with no copy in the majority, no group is called odd", async () => {
  const world: World = {
    "acme/a": { [C1]: { "lib/shared.ts": B1 } },
    "acme/b": { [C2]: { "lib/shared.ts": B2 } },
  };
  const a = await compare(world, [copy("acme/a", C1), copy("acme/b", C2)]);
  assertEquals(a.groups.map((g) => g.odd), [false, false]);
});

Deno.test("A copy at another path in its repo is read there", async () => {
  const world = structuredClone(THREE);
  world["acme/c"][C3] = { "vendor/shared.ts": B1 };
  const a = await compare(world, [
    copy("acme/a", C1),
    copy("acme/b", C2),
    copy("acme/c", C3, "vendor/shared.ts"),
  ]);
  assertEquals(a.verdict, "all-match");
});

Deno.test("F5: a path with spaces, # and ? is found by name, and never goes into a URL", async () => {
  const path = "odd dir/a #1?.ts";
  const world: World = {
    "acme/a": { [C1]: { [path]: B1 } },
    "acme/b": { [C2]: { [path]: B1, "odd dir/a": B2 } },
  };
  const a = await compare(
    world,
    [copy("acme/a", C1), copy("acme/b", C2)],
    path,
  );
  assertEquals(a.verdict, "all-match");
  for (const c of a.calls) {
    assertEquals(c.length, 2, c.join(" "));
    assert(
      /^repos\/acme\/[ab](?:\/git\/(?:commits|trees)\/[0-9a-f]{40})?$/.test(
        c[1],
      ),
      c[1],
    );
  }
});

Deno.test("AC3: a repo without the file at its commit is reported missing there", async () => {
  const world = structuredClone(THREE);
  world["acme/c"][C3] = { "lib/other.ts": B2 };
  const a = await compare(world, ALL);
  assertEquals(a.verdict, "differ");
  assertEquals([a.copies[2].state, a.copies[2].blob], ["missing", null]);
  assertStringIncludes(
    a.text,
    `missing at its commit: acme/c@${short(C3)}:lib/shared.ts`,
  );
  // A missing folder, and a file where the path needs a folder, are missing too.
  world["acme/c"][C3] = { "other/shared.ts": B1 };
  assertEquals((await compare(world, ALL)).copies[2].state, "missing");
  world["acme/c"][C3] = { "lib": B1 };
  assertEquals((await compare(world, ALL)).copies[2].state, "missing");
});

Deno.test("AC3: no copy with the file at all is all-missing, not a match", async () => {
  const world: World = { "acme/a": { [C1]: {} }, "acme/b": { [C2]: {} } };
  const a = await compare(world, [copy("acme/a", C1), copy("acme/b", C2)]);
  assertEquals(a.verdict, "all-missing");
  assertEquals(a.copies.map((c) => c.state), ["missing", "missing"]);
});

Deno.test("AC4: a short commit ID or a branch name is refused before anything is read", () => {
  for (
    const commit of [
      C1.slice(0, 7),
      C1.slice(0, 39),
      `${C1}0`,
      "main",
      "refs/heads/main",
      "v1.2.3",
      `${C1.slice(0, 39)}g`,
      "",
      `-${C1.slice(1)}`,
    ]
  ) {
    assertThrows(
      () =>
        copiesOf("lib/shared.ts", [copy("acme/a", C1), copy("acme/b", commit)]),
      Error,
      "copy 2",
    );
  }
});

Deno.test("F5: other wrong input, such as acme/.. or acme/., is refused before anything is read", async () => {
  const cases: [string, ReturnType<typeof copy>[], string][] = [
    ["lib/x.ts", [], "at least one"],
    [
      "lib/x.ts",
      Array.from({ length: MAX_COPIES + 1 }, (_, i) => copy(`acme/r${i}`, C1)),
      "at most 20",
    ],
    ["lib/x.ts", [copy("acme", C1)], "owner/name"],
    ["lib/x.ts", [copy("acme/..", C1)], "owner/name"],
    ["lib/x.ts", [copy("acme/.", C1)], "owner/name"],
    ["lib/x.ts", [copy("../x", C1)], "owner/name"],
    ["lib/x.ts", [copy("acme/-x", C1)], "owner/name"],
    ["lib/x.ts", [copy("-acme/x", C1)], "owner/name"],
    ["lib/x.ts", [copy("ac--me/x", C1)], "owner/name"],
    ["lib/x.ts", [copy("a/b/c", C1)], "owner/name"],
    ["lib/x.ts", [copy(`${"o".repeat(40)}/x`, C1)], "owner/name"],
    ["lib/x.ts", [copy("--repo=x/y", C1)], "owner/name"],
    ["", [copy("acme/a", C1)], "give the file's path"],
    ["../x", [copy("acme/a", C1)], "not a file path"],
    ["/etc/passwd", [copy("acme/a", C1)], "not a file path"],
    ["a//b", [copy("acme/a", C1)], "not a file path"],
    ["lib/x.ts", [copy("acme/a", C1, "./x")], "not a file path"],
    ["lib/x.ts", [copy("acme/a", C1), copy("acme/a", C1)], "listed twice"],
  ];
  for (const [path, list, message] of cases) {
    // Through the method's own entry point: refused before any gh call.
    const f = fakeGh(THREE);
    await assertRejects(
      () => blobs({ path, copies: list }, { gh: f.gh }),
      Error,
      message,
      `${path} ${JSON.stringify(list.slice(0, 1))}`,
    );
    assertEquals(f.calls, []);
  }
  // 20 is allowed, and an upper-case commit is taken as the same commit.
  assertEquals(
    copiesOf(
      "x",
      Array.from({ length: MAX_COPIES }, (_, i) => copy(`a/r${i}`, C1)),
    )
      .length,
    MAX_COPIES,
  );
  assertEquals(
    copiesOf("x", [copy("a/b", "A".repeat(40))])[0].commit,
    "a".repeat(40),
  );
  assertEquals(
    copiesOf("x", [copy("my-org/repo.js", C1)])[0].repo,
    "my-org/repo.js",
  );
});

Deno.test("AC5: an unreadable repo is unverifiable with the reason, never a match", async () => {
  const world = structuredClone(THREE);
  delete world["acme/c"];
  const a = await compare(world, ALL);
  assertEquals(a.verdict, "not-verified");
  assertEquals([a.copies[2].state, a.copies[2].reason], [
    "unverifiable",
    REASONS.repoNotFound,
  ]);
  assertEquals(a.text.split("\n"), [
    "Not verified: 1 of 3 copies can't be read.",
    `blob ${B1}: acme/a@${short(C1)}:lib/shared.ts, acme/b@${
      short(C2)
    }:lib/shared.ts`,
    `unverifiable: acme/c@${short(C3)}:lib/shared.ts: ${REASONS.repoNotFound}`,
  ]);
});

Deno.test("AC5: a commit the repo doesn't have is unverifiable, not missing", async () => {
  const a = await compare(THREE, [copy("acme/a", C1), copy("acme/b", C3)]);
  assertEquals([a.copies[1].state, a.copies[1].reason], [
    "unverifiable",
    REASONS.commitNotInRepo,
  ]);
  assertEquals(a.verdict, "not-verified");
});

/** Made at run time, so no token-shaped string sits in the source. */
const TOKEN = "ghp" + "_" + "Zx9Kq2Lm7Np4Rs6Tv8Wy1Ab3Cd5Ef0Gh2Ij4";
const CONTENTS = "export const secret = 'file contents here';";

Deno.test("F1: gh's own words and GitHub's fields never reach the record, only fixed reasons", async () => {
  const cases: [GhResult, string][] = [
    [
      http(403, `rate limit for ${TOKEN}: ${CONTENTS}`),
      "GitHub answered HTTP 403",
    ],
    [http(500, CONTENTS), "GitHub answered HTTP 500"],
    [
      { code: 2, stdout: CONTENTS, stderr: TOKEN, timedOut: false },
      "gh failed with exit code 2",
    ],
    [
      { code: null, stdout: CONTENTS, stderr: TOKEN, timedOut: true },
      REASONS.timedOut,
    ],
    [{
      code: null,
      stdout: "",
      stderr: `could not start: ${TOKEN}`,
      timedOut: false,
    }, REASONS.notStarted],
    [
      { code: 0, stdout: `<html>${CONTENTS}`, stderr: TOKEN, timedOut: false },
      REASONS.notJson,
    ],
  ];
  for (const [result, reason] of cases) {
    for (const at of ["/git/commits/", "/git/trees/"]) {
      const a = await compare(
        THREE,
        ALL,
        "lib/shared.ts",
        (args) =>
          args[1].startsWith("repos/acme/b/") && args[1].includes(at)
            ? result
            : undefined,
      );
      assertEquals([a.copies[1].state, a.copies[1].reason], [
        "unverifiable",
        reason,
      ], `${at} ${reason}`);
      const { calls: _, ...record } = a;
      const json = JSON.stringify(record);
      for (const leak of [TOKEN, "file contents", "<html>", "rate limit"]) {
        assert(!json.includes(leak), `${leak} in ${json}`);
      }
    }
  }
  // A strange entry type or mode is not echoed either.
  const world = structuredClone(THREE);
  world["acme/b"][C2]["lib/shared.ts"] = {
    sha: B1,
    mode: TOKEN,
    type: `${CONTENTS}<script>`,
  };
  const a = await compare(world, ALL);
  assertEquals([a.copies[1].state, a.copies[1].reason], [
    "unverifiable",
    REASONS.notRegular,
  ]);
  const json = JSON.stringify({ ...a, calls: undefined });
  assert(!json.includes(TOKEN) && !json.includes("<script>"), json);
});

Deno.test("F2: a symlink or a submodule is refused, even when it points at the same blob", async () => {
  const world: World = {
    "acme/a": { [C1]: { "lib/shared.ts": B1 } },
    "acme/b": {
      [C2]: {
        "lib/shared.ts": { sha: LINK, mode: "120000", type: "blob" },
        "lib/real.ts": B1,
      },
    },
    "acme/c": {
      [C3]: { "lib/shared.ts": { sha: SUB, mode: "160000", type: "commit" } },
    },
  };
  const a = await compare(world, ALL);
  assertEquals(a.copies.map((c) => [c.state, c.blob, c.reason]), [
    ["found", B1, null],
    ["unverifiable", null, REASONS.notRegular],
    ["unverifiable", null, REASONS.notRegular],
  ]);
  assertEquals(a.verdict, "not-verified");
  // The regular file beside the link is found as itself.
  const real = await compare(world, [
    copy("acme/a", C1),
    copy("acme/b", C2, "lib/real.ts"),
  ]);
  assertEquals(real.verdict, "all-match");
  // A submodule given as type blob, or a blob with mode 160000, is still refused.
  world["acme/c"][C3]["lib/shared.ts"] = {
    sha: B1,
    mode: "160000",
    type: "blob",
  };
  assertEquals(
    (await compare(world, ALL)).copies[2].reason,
    REASONS.notRegular,
  );
  // A regular mode on an entry that isn't a blob is refused too.
  world["acme/c"][C3]["lib/shared.ts"] = {
    sha: B1,
    mode: "100644",
    type: "commit",
  };
  assertEquals(
    (await compare(world, ALL)).copies[2].reason,
    REASONS.notRegular,
  );
  // An executable file is a regular file.
  world["acme/c"][C3]["lib/shared.ts"] = {
    sha: B1,
    mode: "100755",
    type: "blob",
  };
  assertEquals((await compare(world, ALL)).copies[2].state, "found");
});

Deno.test("F2: a folder, or a path through a symlink or submodule, is not a blob", async () => {
  const world = structuredClone(THREE);
  world["acme/b"][C2] = { "lib/shared.ts/inner.ts": B1 };
  world["acme/c"][C3] = { "lib": { sha: LINK, mode: "120000", type: "blob" } };
  const a = await compare(world, ALL);
  assertEquals(a.copies.slice(1).map((c) => c.reason), [
    REASONS.folder,
    REASONS.throughLink,
  ]);
});

Deno.test("F4: an answer that doesn't match what was asked is unverifiable", async () => {
  const cases: [(args: string[]) => GhResult | undefined, string][] = [
    [
      (a) =>
        a[1].endsWith(`/git/commits/${C2}`)
          ? ok({ sha: C1, tree: { sha: B1 } })
          : undefined,
      REASONS.commitMismatch,
    ],
    [
      (a) => a[1].endsWith(`/git/commits/${C2}`) ? ok({ sha: C2 }) : undefined,
      REASONS.commitMismatch,
    ],
    [
      (a) => a[1].endsWith(`/git/commits/${C2}`) ? ok([]) : undefined,
      REASONS.commitMismatch,
    ],
    [
      (a) =>
        a[1].startsWith("repos/acme/b/git/trees/")
          ? ok({ sha: B2, tree: [] })
          : undefined,
      REASONS.treeMismatch,
    ],
    [
      (a) =>
        a[1].startsWith("repos/acme/b/git/trees/")
          ? ok({ sha: "x" })
          : undefined,
      REASONS.treeMismatch,
    ],
  ];
  for (const [on, reason] of cases) {
    const a = await compare(THREE, ALL, "lib/shared.ts", on);
    assertEquals([a.copies[1].state, a.copies[1].reason], [
      "unverifiable",
      reason,
    ], reason);
  }
  // A truncated listing is not read as complete.
  const f = fakeGh(THREE);
  const truncating: Gh = async (args) => {
    const r = await f.gh(args);
    if (!args[1].startsWith("repos/acme/b/git/trees/")) return r;
    return ok({ ...JSON.parse(r.stdout), truncated: true });
  };
  const t = await compareBlobs(truncating, copiesOf("lib/shared.ts", ALL));
  assertEquals(t.copies[1].reason, REASONS.truncated);
  // When the commit is missing, a repo answer under another name, or not an object, proves nothing.
  for (const body of [{ full_name: "evil/b" }, {}, [1]]) {
    const a = await compare(
      THREE,
      [copy("acme/a", C1), copy("acme/b", C3)],
      "lib/shared.ts",
      (args) => args[1] === "repos/acme/b" ? ok(body) : undefined,
    );
    assertEquals(
      a.copies[1].reason,
      REASONS.repoMismatch,
      JSON.stringify(body),
    );
  }
  // The repo answer matching in another letter case is the same repo.
  const cased = await compare(
    THREE,
    [copy("acme/a", C1), copy("acme/b", C3)],
    "lib/shared.ts",
    (args) =>
      args[1] === "repos/acme/b" ? ok({ full_name: "Acme/B" }) : undefined,
  );
  assertEquals(cased.copies[1].reason, REASONS.commitNotInRepo);
});

Deno.test("Differences win over unreadable copies", async () => {
  const world = structuredClone(THREE);
  world["acme/b"][C2]["lib/shared.ts"] = B2;
  delete world["acme/c"];
  const a = await compare(world, ALL);
  assertEquals(a.verdict, "differ");
});

// ---- the real gh runner ----

/**
 * A hostile caller's environment. Each value is built at run time from its
 * name, so it is distinct and easy to spot in what the stand-in prints, and no
 * token-shaped string sits in the source.
 */
const marker = (name: string) =>
  `${name.toLowerCase().replaceAll("_", "-")}-${
    name === name.toLowerCase() ? "lower" : "x"
  }`;
/** The proxy and certificate variables compareBlobs' gh is given. */
const PASSED_ON = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

const HOSTILE: Record<string, string> = {
  ...Object.fromEntries(
    [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "GH_HOST",
      "GH_ENTERPRISE_TOKEN",
      "GITHUB_ENTERPRISE_TOKEN",
      "GH_DEBUG",
      "DEBUG",
      "GH_PAGER",
      "PAGER",
      "GH_REPO",
      ...PASSED_ON,
      "AWS_SECRET_ACCESS_KEY",
    ].map((k) => [k, marker(k)]),
  ),
  PATH: "/usr/bin:/bin",
  HOME: "/home/someone",
  XDG_CONFIG_HOME: "/home/someone/.config",
  GH_CONFIG_DIR: "/home/someone/.config/gh",
};

Deno.test("F3: gh keeps its own sign-in and the caller's proxy and CA, and nothing else", () => {
  const values = Object.values(HOSTILE);
  assertEquals(new Set(values).size, values.length, "values must be distinct");
  assert(values.every((v) => v !== ""), "values must not be empty");
  assertEquals(ghEnv(HOSTILE), {
    PATH: "/usr/bin:/bin",
    HOME: "/home/someone",
    XDG_CONFIG_HOME: "/home/someone/.config",
    GH_CONFIG_DIR: "/home/someone/.config/gh",
    GH_TOKEN: HOSTILE.GH_TOKEN,
    GITHUB_TOKEN: HOSTILE.GITHUB_TOKEN,
    ...Object.fromEntries(PASSED_ON.map((k) => [k, HOSTILE[k]])),
    GH_PROMPT_DISABLED: "1",
    NO_COLOR: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_PAGER: "cat",
  });
});

Deno.test("F3: compareBlobs' runner pins github.com and passes only gh's environment", async () => {
  {
    const gh = new URL("../../testdata/fake-gh-env", import.meta.url).pathname;
    // Set in this process too: gh must not inherit it from here either.
    Deno.env.set("ADR_COVERAGE_PROBE", "inherited");
    const r = await makeBlobGh(gh, () => HOSTILE)(["api", "repos/a/b"])
      .finally(() => Deno.env.delete("ADR_COVERAGE_PROBE"));
    assertEquals(r.code, 0, r.stderr);
    const [first, ...rest] = r.stdout.trim().split("\n");
    assertEquals(first, "args:api --hostname github.com repos/a/b");
    const env = Object.fromEntries(
      rest.map((
        l,
      ) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    for (
      const k of [
        "GH_HOST",
        "GH_ENTERPRISE_TOKEN",
        "GITHUB_ENTERPRISE_TOKEN",
        "GH_DEBUG",
        "DEBUG",
        "PAGER",
        "GH_REPO",
        "AWS_SECRET_ACCESS_KEY",
        "ADR_COVERAGE_PROBE",
      ]
    ) {
      assertEquals(env[k], undefined, k);
      // Not under any other name either.
      assert(!r.stdout.includes(HOSTILE[k]), k);
    }
    assertEquals(
      [
        env.GH_TOKEN,
        env.GH_CONFIG_DIR,
        env.GH_PAGER,
        env.HTTPS_PROXY,
        env.SSL_CERT_FILE,
      ],
      [
        HOSTILE.GH_TOKEN,
        "/home/someone/.config/gh",
        "cat",
        HOSTILE.HTTPS_PROXY,
        HOSTILE.SSL_CERT_FILE,
      ],
    );
  }
});

// ------------------------------------------------- Y564 (a): C3

Deno.test("C3: a tree listing with a malformed entry is unverifiable, never missing or found", async () => {
  const bad: Record<string, unknown>[] = [
    { mode: "100644", sha: B1 },
    { type: "blob", mode: "100644" },
    { type: "blob", mode: null, sha: B1 },
    { type: 7, mode: "100644", sha: B1 },
    { type: "blob", mode: "100644", sha: 12 },
    { path: null, type: "blob", mode: "100644", sha: B1 },
    // L1: a name git can't hold in one folder, empty or with a slash in it.
    { path: "", type: "blob", mode: "100644", sha: B1 },
    { path: "x/shared.ts", type: "blob", mode: "100644", sha: B1 },
    { path: "shared.ts/", type: "blob", mode: "100644", sha: B1 },
  ];
  for (const item of bad) {
    const shapes: Record<string, Item>[] = [
      // The entry for the file itself is malformed.
      { "lib/shared.ts": item },
      // Another entry beside it is, with the file absent or present.
      { "lib/other.ts": item },
      { "lib/shared.ts": B1, "lib/other.ts": item },
    ];
    for (const files of shapes) {
      const a = await compare({ "acme/a": { [C1]: files } }, [
        copy("acme/a", C1),
      ]);
      const what = `${JSON.stringify(item)} in ${Object.keys(files)}`;
      assertEquals(
        [a.copies[0].state, a.copies[0].reason],
        ["unverifiable", REASONS.malformedTree],
        what,
      );
      assertEquals(a.verdict, "not-verified", what);
    }
  }
});
