/**
 * Checks across the repo's workflow files. swamp only loads a workflow whose
 * file is named workflow-*.yaml and that has an id. It skips any other file
 * without a word, so `swamp workflow validate` and `workflow run` would not
 * see it.
 *
 * Run with: make test
 */
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1";

const dir = new URL("../../workflows/", import.meta.url);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

Deno.test("every workflow has its own UUID id", async () => {
  const ids: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.name.endsWith(".yaml")) continue;
    assertMatch(
      entry.name,
      /^workflow-/,
      `${entry.name} is not workflow-*.yaml`,
    );
    const wf = parse(await Deno.readTextFile(new URL(entry.name, dir))) as {
      id?: string;
    };
    assert(wf.id, `${entry.name} has no id`);
    assertMatch(wf.id, uuid, `${entry.name} id is not a UUID`);
    ids.push(wf.id);
  }
  assert(ids.length > 0, "no workflows found");
  assertEquals(new Set(ids).size, ids.length, "two workflows share an id");
});

/** A local address or a home folder: the builder's machine, never a reader's. */
const LOCAL =
  /\b(?:localhost|127(?:\.\d{1,3}){1,3}|0\.0\.0\.0|[\w-]+\.local)\b|\[::1?\]|\/(?:home|Users)\//i;

/** The files the package holds: the manifest, what it lists, and each model's own imports. */
async function packaged(): Promise<string[]> {
  const root = new URL("../../", import.meta.url);
  const manifest = parse(
    await Deno.readTextFile(new URL("manifest.yaml", root)),
  ) as { additionalFiles?: string[]; models?: string[]; workflows?: string[] };
  const files = new Set<string>([
    "manifest.yaml",
    ...(manifest.additionalFiles ?? []),
    ...(manifest.workflows ?? []).map((w) => `workflows/${w}`),
  ]);
  const queue = (manifest.models ?? []).map((m) => `extensions/models/${m}`);
  while (queue.length) {
    const file = queue.shift()!;
    if (files.has(file)) continue;
    files.add(file);
    const text = await Deno.readTextFile(new URL(file, root));
    for (const m of text.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) {
      queue.push(
        new URL(m[1], new URL(file, root)).href.slice(root.href.length),
      );
    }
  }
  return [...files];
}

Deno.test("no packaged file names a local address or a home folder, and the recipe has no source", async () => {
  // The package is published, so nothing in it can point at a Capture or a
  // folder on the builder's machine. The router accepts only an https or
  // local http source url, and drops any other; the agreed spec is copied
  // under spec/requests/ instead (README, "For the builder"). The copies
  // there aren't packaged and keep the address they were agreed with.
  const files = await packaged();
  for (const want of ["README.md", "extensions/models/_lib/docs.ts"]) {
    assert(files.includes(want), `${want} is not among ${files}`);
  }
  const root = new URL("../../", import.meta.url);
  for (const file of files) {
    const lines = (await Deno.readTextFile(new URL(file, root))).split("\n");
    const at = lines.findIndex((l) => LOCAL.test(l));
    assertEquals(
      at,
      -1,
      `${file}:${at + 1} names a local address or home folder`,
    );
  }
  const wf = parse(
    await Deno.readTextFile(
      new URL("workflow-adr-coverage-recipe.yaml", dir),
    ),
  ) as { tags: { puddlerouterRecipe: string } };
  const recipe = JSON.parse(wf.tags.puddlerouterRecipe);
  assertEquals(recipe.id, "adr-coverage");
  assertEquals(Object.hasOwn(recipe, "source"), false);
});
