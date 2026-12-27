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

/**
 * A local address or a home folder: the builder's machine, never a reader's.
 * Addresses count only where they stand as a host: a full IPv4 address with no
 * digit or dot running into it, a short loopback form or a `.local` name after
 * `//` or `@`, or a `.local` name with a port. So "127.5 MB", "gh 2.127.0" and
 * "settings.local.json" are ordinary text. The full addresses include the
 * shared range 100.64/10 that Tailscale and carrier NAT use; `0.0.0.0/0`, a
 * route, is not an address. `[::1]` counts unless a name or `]` runs into it,
 * so "arr[::1]" is code. A home folder is `/home/`, `/Users/` or `/root/`
 * unless a name runs into it, so a URL path such as "swamp.club/home/" is
 * ordinary text; `~/` only at the start of a word and not as
 * `~/.config/`, so the docs can name gh's own config folder; or a Windows
 * `C:\Users\` with one backslash or two, as a TS or JSON string writes it.
 */
const LOCAL = new RegExp(
  [
    String.raw`\blocalhost\b`,
    String
      .raw`(?<![\w.])(?:127(?:\.\d{1,3}){3}|0\.0\.0\.0(?!\/\d)|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})(?!\.?\d)`,
    String.raw`(?:\/\/|@)127(?:\.\d{1,3}){1,2}(?![.\d])`,
    String.raw`(?:\/\/|@)[\w-]+(?:\.[\w-]+)*\.local(?![\w-]|\.[\w-])`,
    String.raw`\b[\w-]+\.local:\d`,
    String.raw`(?<![\w\]])\[::1?\]`,
    String.raw`(?<![\w.-])\/(?:home|Users|root)\/`,
    String.raw`(?<![\w./~-])~\/(?!\.config\/)`,
    String.raw`\b[a-z]:\\{1,2}Users\\{1,2}`,
  ].join("|"),
  "i",
);

Deno.test("the local-address pattern finds a builder's addresses, not ordinary text", () => {
  const found = [
    "http://127.0.0.1:3002/requests/x",
    "http://127.0.0.2:3002",
    "http://127.1:3002/requests/x",
    "listen on 127.0.0.1",
    "http://0.0.0.0:3002",
    "http://LOCALHOST:3002",
    "http://builder-laptop.local:3002",
    "builder-laptop.local:3002",
    "http://[::1]:3002",
    "/home/builder/spec",
    "/Users/builder/spec",
    "/root/spec",
    "~/capture/spec",
    String.raw`C:\Users\builder\spec`,
    "http://192.168.1.20:3002",
    "http://10.0.4.7:3002",
    "http://172.16.0.9:3002",
    "http://172.31.255.1:3002",
    "C:\\\\Users\\\\b",
    "http://100.101.102.103:3002",
    "http://100.64.0.1:3002",
    "http://100.127.255.254:3002",
    "http://100.99.0.1:3002",
    "run it in `~/dev/x`",
    "(~/dev/x)",
    "HOME=~/dev/x",
    '"~/dev/x"',
    "~/.ssh/id_rsa",
    "file:///home/builder/spec",
    "C:/Users/builder/spec",
    "path=/home/builder",
    '"/Users/builder"',
    "listen on [::1]",
    "([::1]:3002)",
  ];
  const plain = [
    "a file of 127.5 MB",
    "gh 2.127.0 or later",
    "deno 1.127.3",
    "took 127.3 s",
    "line 127.0",
    "context.local is set",
    "this.local",
    "foo-bar.local.ts",
    "copy .claude/settings.local.json",
    "locale and local files",
    "v2026.12.7",
    "blob 127aef0",
    "deno 2.10.1.4",
    "http://172.32.0.1:3002",
    "http://192.169.1.1",
    "build 1.10.0.0.1",
    "10.0.0.1.5",
    "~/.config/gh",
    "backup~/old",
    "http://100.63.0.1:3002",
    "http://100.128.0.1:3002",
    "https://swamp.club/home/",
    "https://github.com/Users/foo",
    "see docs/home/x",
    "arr[::1]",
    "a 0.0.0.0/0 route",
  ];
  for (const t of found) assert(LOCAL.test(t), `should match: ${t}`);
  for (const t of plain) assert(!LOCAL.test(t), `should not match: ${t}`);
});

/**
 * The relative modules a source file imports: `from "./x.ts"` (import and
 * re-export), a side-effect `import "./x.ts"` and a dynamic `import("./x.ts")`,
 * in double or single quotes.
 */
function relativeImports(text: string): string[] {
  return [
    ...text.matchAll(
      /\b(?:from|import)\s*\(?\s*(["'])(\.{1,2}\/(?:(?!\1).)+)\1/g,
    ),
  ]
    .map((m) => m[2]);
}

Deno.test("the import walk follows every relative import form", () => {
  const text = [
    'import { a } from "./_lib/a.ts";',
    'import type { B } from "../b.ts";',
    'export { c } from "./_lib/c.ts";',
    'import "./_lib/d.ts";',
    'export const lazy = () => import("./_lib/e.ts");',
    'const f = await import( "./_lib/f.ts" );',
    'import { z } from "jsr:@std/assert@1";',
    "import { h } from './_lib/h.ts';",
    'const note = "see ./_lib/g.ts";',
  ].join("\n");
  assertEquals(relativeImports(text), [
    "./_lib/a.ts",
    "../b.ts",
    "./_lib/c.ts",
    "./_lib/d.ts",
    "./_lib/e.ts",
    "./_lib/f.ts",
    "./_lib/h.ts",
  ]);
});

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
    for (const spec of relativeImports(text)) {
      queue.push(
        new URL(spec, new URL(file, root)).href.slice(root.href.length),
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
