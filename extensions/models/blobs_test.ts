/**
 * Tests of comparing one shared file's blob IDs across repos at commits, with
 * a stand-in gh: no test reads GitHub.
 *
 * Run with: make test
 */
import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1.0.19";
import {
  type BlobAnswer,
  compareBlobs,
  copiesOf,
  MAX_COPIES,
} from "./_lib/blobs.ts";
import type { Gh, GhResult } from "./_lib/gh.ts";

const C1 = "1".repeat(40);
const C2 = "2".repeat(40);
const C3 = "3".repeat(40);
const B1 = "a".repeat(40);
const B2 = "b".repeat(40);

/** A stand-in GitHub: repos, their commits, and each commit's files by path. */
type World = Record<string, Record<string, Record<string, string>>>;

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

/** A stand-in gh that answers the three calls the comparison makes, and counts them. */
function fakeGh(world: World, on?: (args: string[]) => GhResult | undefined) {
  const calls: string[][] = [];
  const gh: Gh = (args) => {
    calls.push(args);
    const given = on?.(args);
    if (given) return Promise.resolve(given);
    const m = /^repos\/([^/]+\/[^/]+)(?:\/(contents|commits)\/(.+))?$/.exec(
      args[1],
    );
    if (args[0] !== "api" || !m) return Promise.resolve(http(400, "bad call"));
    const [, repo, kind, rest] = m;
    const commits = world[repo];
    if (!commits) return Promise.resolve(http(404, "Not Found"));
    if (!kind) return Promise.resolve(ok({ full_name: repo }));
    if (kind === "commits") {
      return Promise.resolve(
        commits[rest] ? ok({ sha: rest }) : http(422, "No commit found"),
      );
    }
    const [path, ref] = rest.split("?ref=");
    const files = commits[ref];
    if (!files) {
      return Promise.resolve(http(404, "No commit found for the ref"));
    }
    const file = decodeURIComponent(path);
    if (files[file]) {
      return Promise.resolve(
        ok({ type: "file", sha: files[file], content: "c2VjcmV0", path: file }),
      );
    }
    if (Object.keys(files).some((f) => f.startsWith(`${file}/`))) {
      return Promise.resolve(ok([{ type: "file", name: "x" }]));
    }
    return Promise.resolve(http(404, "Not Found"));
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

Deno.test("AC1: three repos with the same blob at their commits all match, with the blob ID", async () => {
  const a = await compare(THREE, ALL);
  assertEquals(a.verdict, "all-match");
  assertEquals(a.groups, [{
    blob: B1,
    copies: [
      `acme/a@${C1.slice(0, 12)}:lib/shared.ts`,
      `acme/b@${C2.slice(0, 12)}:lib/shared.ts`,
      `acme/c@${C3.slice(0, 12)}:lib/shared.ts`,
    ],
    odd: false,
  }]);
  assertEquals(a.text, `All 3 copies match: blob ${B1}.`);
  // Each copy is read at its own commit, and nothing more is asked.
  assertEquals(a.calls, [
    ["api", `repos/acme/a/contents/lib/shared.ts?ref=${C1}`],
    ["api", `repos/acme/b/contents/lib/shared.ts?ref=${C2}`],
    ["api", `repos/acme/c/contents/lib/shared.ts?ref=${C3}`],
  ]);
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
  assertEquals(a.groups[1].copies, [`acme/b@${C2.slice(0, 12)}:lib/shared.ts`]);
  assertEquals(
    a.text,
    [
      "The copies differ: 2 blob IDs across 3 copies.",
      `blob ${B1}: acme/a@${C1.slice(0, 12)}:lib/shared.ts, acme/c@${
        C3.slice(0, 12)
      }:lib/shared.ts`,
      `blob ${B2} (odd one out): acme/b@${C2.slice(0, 12)}:lib/shared.ts`,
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
  assertEquals(a.calls[2], [
    "api",
    `repos/acme/c/contents/vendor/shared.ts?ref=${C3}`,
  ]);
});

Deno.test("AC3: a repo without the file at its commit is reported missing there", async () => {
  const world = structuredClone(THREE);
  world["acme/c"][C3] = { "other.ts": B2 };
  const a = await compare(world, ALL);
  assertEquals(a.verdict, "differ");
  assertEquals(a.copies[2].state, "missing");
  assertEquals(a.copies[2].blob, null);
  assertStringIncludes(
    a.text,
    `missing at its commit: acme/c@${C3.slice(0, 12)}:lib/shared.ts`,
  );
  assertEquals(a.groups.length, 1);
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

Deno.test("Other wrong input is refused before anything is read", () => {
  const cases: [string, ReturnType<typeof copy>[], string][] = [
    ["lib/x.ts", [], "at least one"],
    [
      "lib/x.ts",
      Array.from({ length: MAX_COPIES + 1 }, (_, i) => copy(`acme/r${i}`, C1)),
      "at most 20",
    ],
    ["lib/x.ts", [copy("acme", C1)], "owner/name"],
    ["lib/x.ts", [copy("--repo=x/y", C1)], "owner/name"],
    ["", [copy("acme/a", C1)], "give the file's path"],
    ["../x", [copy("acme/a", C1)], "not a file path"],
    ["/etc/passwd", [copy("acme/a", C1)], "not a file path"],
    ["a//b", [copy("acme/a", C1)], "not a file path"],
    ["lib/x.ts", [copy("acme/a", C1, "./x")], "not a file path"],
    ["lib/x.ts", [copy("acme/a", C1), copy("acme/a", C1)], "listed twice"],
  ];
  for (const [path, list, message] of cases) {
    assertThrows(() => copiesOf(path, list), Error, message);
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
});

Deno.test("AC5: an unreadable repo is unverifiable with the reason, never a match", async () => {
  const world = structuredClone(THREE);
  delete world["acme/c"];
  const a = await compare(world, ALL);
  assertEquals(a.verdict, "not-verified");
  assertEquals(a.copies[2].state, "unverifiable");
  assertEquals(a.copies[2].reason, "acme/c was not found, or gh can't read it");
  assertEquals(
    a.text.split("\n"),
    [
      "Not verified: 1 of 3 copies can't be read.",
      `blob ${B1}: acme/a@${C1.slice(0, 12)}:lib/shared.ts, acme/b@${
        C2.slice(0, 12)
      }:lib/shared.ts`,
      `unverifiable: acme/c@${
        C3.slice(0, 12)
      }:lib/shared.ts: acme/c was not found, or gh can't read it`,
    ],
  );
});

Deno.test("AC5: a commit the repo doesn't have is unverifiable, not missing", async () => {
  const world = structuredClone(THREE);
  const a = await compare(world, [copy("acme/a", C1), copy("acme/b", C3)]);
  assertEquals(a.copies[1].state, "unverifiable");
  assertEquals(a.copies[1].reason, `commit ${C3} is not in acme/b`);
  assertEquals(a.verdict, "not-verified");
});

Deno.test("AC5: a refusal, a rate limit or a timeout is unverifiable with gh's words", async () => {
  const cases: [GhResult, string][] = [
    [
      http(403, "Resource not accessible by integration"),
      "Resource not accessible",
    ],
    [http(403, "API rate limit exceeded"), "rate limit"],
    [{ code: null, stdout: "", stderr: "", timedOut: true }, "gh timed out"],
    [{ code: 0, stdout: "<html>", stderr: "", timedOut: false }, "not JSON"],
    [http(500, "Server Error"), "Server Error"],
  ];
  for (const [result, words] of cases) {
    const a = await compare(
      THREE,
      ALL,
      "lib/shared.ts",
      (args) => args[1].startsWith("repos/acme/b/") ? result : undefined,
    );
    assertEquals(a.copies[1].state, "unverifiable", words);
    assertStringIncludes(a.copies[1].reason ?? "", words);
    assertEquals(a.verdict, "not-verified", words);
    // Only a 404 asks further: any other failure is taken as it is.
    assertEquals(
      a.calls.filter((c) => c[1].startsWith("repos/acme/b")).length,
      1,
      words,
    );
  }
});

Deno.test("A folder or a submodule at the path is unverifiable, not a blob", async () => {
  const world = structuredClone(THREE);
  world["acme/b"][C2] = { "lib/shared.ts/inner.ts": B1 };
  const a = await compare(world, ALL);
  assertEquals(a.copies[1].state, "unverifiable");
  assertStringIncludes(a.copies[1].reason ?? "", "is a folder");
  const sub = await compare(
    THREE,
    ALL,
    "lib/shared.ts",
    (args) =>
      args[1].startsWith("repos/acme/b/")
        ? ok({ type: "submodule", sha: B2 })
        : undefined,
  );
  assertEquals(sub.copies[1].state, "unverifiable");
  assertEquals(sub.groups.map((g) => g.blob), [B1]);
});

Deno.test("Differences win over unreadable copies, and the record holds no file contents", async () => {
  const world = structuredClone(THREE);
  world["acme/b"][C2]["lib/shared.ts"] = B2;
  delete world["acme/c"];
  const a = await compare(world, ALL);
  assertEquals(a.verdict, "differ");
  // The stand-in sends base64 contents ("secret"); none of it is kept.
  const { calls: _, ...record } = a;
  const json = JSON.stringify(record);
  assert(!json.includes("c2VjcmV0") && !json.includes("secret"), json);
});
