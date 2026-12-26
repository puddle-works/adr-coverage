/**
 * Tests for @puddleworks/adr-coverage.
 *
 * Run with the "Test it" command in README.md.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import {
  behaviour,
  type GlobalArgs,
  GlobalArgsSchema,
  model,
  ResultSchema,
  RunArgsSchema,
} from "./adr_coverage.ts";

/** Values for the required inputs. */
const REQUIRED = { repo: "example" };

/**
 * Placeholders that only need to pass the schema: these tests stub `run`.
 * Tests of the real behaviour call `run` with working settings of their own.
 */
const SETTINGS: GlobalArgs = {
  defaultReferenceRepo: "example",
  defaultSharedFiles: "example",
};

Deno.test("model type matches the app spec", () => {
  assertEquals(model.type, "@puddleworks/adr-coverage");
});

Deno.test("run arguments are exactly the specification inputs", () => {
  assertEquals(Object.keys(RunArgsSchema.shape).sort(), [
    "referenceRepo",
    "repo",
    "sharedFiles",
  ]);
});

Deno.test("run arguments apply the specification defaults", () => {
  assertEquals(RunArgsSchema.parse(REQUIRED), {
    ...REQUIRED,
    referenceRepo: "",
    sharedFiles: "",
  });
});

Deno.test("run arguments require repo", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, repo: undefined }).success,
    false,
  );
});

Deno.test("run arguments reject values of the wrong type", () => {
  const wrong: Array<[string, unknown]> = [
    ["repo", 1],
    ["referenceRepo", 1],
    ["sharedFiles", 1],
  ];
  for (const [name, value] of wrong) {
    assertEquals(
      RunArgsSchema.safeParse({ ...REQUIRED, [name]: value }).success,
      false,
      name,
    );
  }
});

Deno.test("settings are empty by default", () => {
  assertEquals(GlobalArgsSchema.parse({}), {
    defaultReferenceRepo: "",
    defaultSharedFiles: "",
  });
  assertEquals(GlobalArgsSchema.safeParse(SETTINGS).success, true);
});

Deno.test("run writes one result resource with the arguments it ran with", async () => {
  using runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const args = RunArgsSchema.parse(REQUIRED);
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  const out = await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, data) => {
      writes.push({ specName, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(out.dataHandles.length, 1);
  assertSpyCallArgs(runStub, 0, [args, SETTINGS]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "result");
  assertEquals(writes[0].data.args, args);
  assertEquals(ResultSchema.safeParse(writes[0].data).success, true);
});

// ---- compareBlobs ----

const SHA = (c: string) => c.repeat(40);

Deno.test("compareBlobs refuses a short commit or a branch before gh is called", async () => {
  const { BlobArgsSchema, blobs } = await import("./adr_coverage.ts");
  for (const commit of [SHA("1").slice(0, 7), "main"]) {
    let calls = 0;
    const gh = () => {
      calls++;
      return Promise.resolve({
        code: 0,
        stdout: "{}",
        stderr: "",
        timedOut: false,
      });
    };
    const args = BlobArgsSchema.parse({
      path: "LICENSE",
      copies: [{ repo: "acme/a", commit: SHA("1") }, {
        repo: "acme/b",
        commit,
      }],
    });
    let refused = "";
    try {
      await blobs(args, { gh });
    } catch (error) {
      refused = String(error);
    }
    assertEquals([refused.includes("full 40-character commit ID"), calls], [
      true,
      0,
    ]);
  }
});

Deno.test("compareBlobs takes 1 to 20 copies", async () => {
  const { BlobArgsSchema } = await import("./adr_coverage.ts");
  const one = { repo: "acme/a", commit: SHA("1") };
  assertEquals(BlobArgsSchema.safeParse({ copies: [] }).success, false);
  assertEquals(
    BlobArgsSchema.safeParse({ copies: Array(21).fill(one) }).success,
    false,
  );
  assertEquals(BlobArgsSchema.parse({ copies: [one] }), {
    path: "",
    copies: [{ ...one, path: "" }],
  });
});

Deno.test("compareBlobs writes one blobs record that fits its schema", async () => {
  const { BlobArgsSchema, BlobResultSchema } = await import(
    "./adr_coverage.ts"
  );
  const answer = {
    verdict: "all-match" as const,
    copies: [{
      repo: "acme/a",
      commit: SHA("1"),
      path: "LICENSE",
      state: "found" as const,
      blob: SHA("a"),
      reason: null,
    }],
    groups: [{ blob: SHA("a"), copies: ["acme/a"], odd: false }],
    text: `All 1 copies match: blob ${SHA("a")}.`,
  };
  using _ = stub(behaviour, "blobs", () => Promise.resolve(answer));
  const written: unknown[][] = [];
  const args = BlobArgsSchema.parse({
    path: "LICENSE",
    copies: [{ repo: "acme/a", commit: SHA("1") }],
  });
  const out = await model.methods.compareBlobs.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (
      spec: string,
      name: string,
      data: Record<string, unknown>,
    ) => {
      written.push([spec, name, data]);
      return Promise.resolve({ name });
    },
  });
  assertEquals(out, { dataHandles: [{ name: "blobs" }] });
  assertEquals(written[0].slice(0, 2), ["blobs", "blobs"]);
  const record = BlobResultSchema.parse(written[0][2]);
  assertEquals(record.answer, answer);
});
