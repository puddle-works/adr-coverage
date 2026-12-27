/**
 * @puddleworks/adr-coverage — Cross-repo docs and shared file consistency
 *
 * For one GitHub repo, read from its default branch, report whether README.md is present and not empty, which ADRs under docs/adr have a file name that is not numbered, no title, no Status line, or a "rationale not recorded" or "Questions for User" marker (with the line), and which listed shared files differ from, or are missing against, a reference repo, with a unified diff for each.
 *
 * Output: One answer for the repo: its default branch, the README's state, each ADR under docs/adr with its problems, each shared file's state against the reference repo, and every gap with one line each ("No docs gaps found." when there are none).
 *
 * `compareBlobs` takes one shared file and up to 20 repos, each at a full
 * commit ID, reads the file's Git blob ID in each through gh, and says whether
 * they all match, grouping the repos by blob ID (#754; docs/adr/0001, 0002).
 *
 * Out of scope:
 * - Writing or fixing READMEs, ADRs or shared files
 * - Collecting decision history (see #143)
 * - Checking several repos' docs in one run (compareBlobs compares one file)
 * - Short commit IDs or branch names for compareBlobs, which can move
 *
 * Built from the app spec `adr-coverage` (spec/app-spec.json), from a draft
 * that puddleworks-factory generated.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { createTwoFilesPatch } from "npm:diff@8.0.4";
import { type Gh, type GhResult, makeBlobGh, makeRealGh } from "./_lib/gh.ts";
import { adrGaps, cutDiff, type Gap, gap, readmeState } from "./_lib/docs.ts";
import { compareBlobs, copiesOf, MAX_COPIES } from "./_lib/blobs.ts";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  defaultReferenceRepo: z.string().default("").describe(
    "Reference repo (owner/name) used when a run gives no referenceRepo, so the recipe compares shared files. Empty by default.",
  ),
  defaultSharedFiles: z.string().default("").describe(
    "Shared file paths, separated by commas, used when a run gives no sharedFiles. Empty by default, so nothing is compared until it is set.",
  ),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  repo: z.string().min(1).describe(
    "The GitHub repo to check, as owner/name. It is read from its default branch.",
  ),
  referenceRepo: z.string().default("").describe(
    "The repo, as owner/name, whose copies of the shared files are the reference, read from its default branch. Empty uses the defaultReferenceRepo setting.",
  ),
  sharedFiles: z.string().default("").describe(
    "Paths of the shared files to compare, separated by commas. Empty uses the defaultSharedFiles setting; when both are empty no shared files are compared.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** One gap in the answer; the recipe shows its `text`. */
export const GapSchema = z.object({
  repo: z.string(),
  kind: z.enum([
    "repo-not-found",
    "readme-missing",
    "readme-empty",
    "adr-not-numbered",
    "adr-no-title",
    "adr-no-status",
    "adr-marker",
    "reference-not-found",
    "shared-missing-here",
    "shared-missing-in-reference",
    "shared-missing-both",
    "shared-differs",
  ]),
  path: z.string().nullable(),
  line: z.number().int().nullable(),
  marker: z.string().nullable(),
  referenceRepo: z.string().nullable(),
  diff: z.string().nullable(),
  text: z.string(),
});

/** One shared file's state against the reference repo. */
export const SharedStateSchema = z.enum([
  "identical",
  "differs",
  "missing-here",
  "missing-in-reference",
  "missing-both",
]);

/** The one answer a run gives for its repo. */
export const AnswerSchema = z.object({
  repo: z.string(),
  found: z.boolean(),
  defaultBranch: z.string().nullable(),
  readme: z.enum(["present", "missing", "empty"]).nullable(),
  adrs: z.array(z.object({ path: z.string(), problems: z.array(z.string()) })),
  referenceRepo: z.string().nullable(),
  referenceFound: z.boolean().nullable(),
  sharedFiles: z.array(
    z.object({ path: z.string(), state: SharedStateSchema }),
  ),
  gaps: z.array(GapSchema),
  shown: z.array(z.object({ text: z.string() })),
  text: z.string(),
});
/** The one answer a run gives for its repo. */
export type Answer = z.infer<typeof AnswerSchema>;

/**
 * One run's result. One answer for the repo: its default branch, the README's state, each ADR under docs/adr with its problems, each shared file's state against the reference repo, and every gap with one line each ("No docs gaps found." when there are none).
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(AnswerSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** What `run` reaches the world through; tests pass a fake `gh`. */
export interface Deps {
  /** Runs the gh CLI. */
  gh: Gh;
}

/** The most gh calls in flight at once. */
const PARALLEL = 8;

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** A repo the run can't read: gh answered 404 or 403. `repo` is the owner/name it was reading. */
class NotFound extends Error {
  constructor(message: string, readonly repo: string) {
    super(message);
  }
}

/** The owner/name an endpoint reads (repos/OWNER/NAME/...). */
function repoOf(endpoint: string): string {
  return endpoint.split(/[/?]/).slice(1, 3).join("/");
}

function httpStatus(r: GhResult): number | null {
  const m = /\(HTTP (\d{3})\)/.exec(r.stderr);
  return m ? Number(m[1]) : null;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** gh's reason for a 403 that is not about the repo: a rate limit or an SSO block. */
const REFUSED = /rate limit|SAML|single sign-on|\bSSO\b/i;

/**
 * One GET through gh api. A 404 gives null. A 403 gives NotFound, unless gh
 * says it is a rate limit or an SSO block: that, a 429 and every other
 * failure fail the run with gh's message.
 */
async function getJson(gh: Gh, endpoint: string): Promise<unknown | null> {
  const r = await gh(["api", endpoint]);
  if (r.timedOut) throw new Error(`gh api ${endpoint} timed out.`);
  if (r.code === 0) {
    try {
      return JSON.parse(r.stdout);
    } catch {
      throw new Error(`gh api ${endpoint} gave an answer that is not JSON.`);
    }
  }
  const status = httpStatus(r);
  const said = r.stderr.trim() || r.stdout.trim() || `exit code ${r.code}`;
  if (status === 404) return null;
  if (status === 403 && !REFUSED.test(`${r.stderr}\n${r.stdout}`)) {
    throw new NotFound(
      `gh api ${endpoint} was refused: ${said}`,
      repoOf(endpoint),
    );
  }
  throw new Error(`gh api ${endpoint} failed: ${said}`);
}

/** The same gh, with at most `most` calls in flight at once; the rest wait their turn. */
function limited(gh: Gh, most: number): Gh {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (args, options) => {
    // A finished call hands its place straight to the next one waiting, so
    // a new call can never slip in between and make it most + 1.
    if (running < most) running++;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await gh(args, options);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/** Runs each task with at most {@link PARALLEL} in flight, keeping order. */
async function inTurn<T, U>(
  items: T[],
  task: (t: T) => Promise<U>,
): Promise<U[]> {
  const out: U[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await task(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, worker),
  );
  return out;
}

interface Entry {
  name: string;
  path: string;
  type: string;
}

interface FileMeta {
  sha: string;
  size: number;
  encoding?: string;
  content?: string;
}

function decodeBase64(text: string): Uint8Array {
  const bin = atob(text.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** One repo on its default branch, read through gh. */
class Repo {
  constructor(
    readonly gh: Gh,
    readonly name: string,
    readonly branch: string,
  ) {}

  /** Opens owner/name; NotFound when gh can't see it. */
  static async open(gh: Gh, name: string): Promise<Repo> {
    const info = await getJson(gh, `repos/${name}`) as
      | { default_branch?: string }
      | null;
    if (info === null || typeof info.default_branch !== "string") {
      throw new NotFound(name, name);
    }
    return new Repo(gh, name, info.default_branch);
  }

  private contents(path: string): Promise<unknown | null> {
    const at = path === "" ? "contents" : `contents/${encodePath(path)}`;
    return getJson(
      this.gh,
      `repos/${this.name}/${at}?ref=${encodeURIComponent(this.branch)}`,
    );
  }

  /** The entries of a folder; empty when it isn't there or isn't a folder. */
  async list(path: string): Promise<Entry[]> {
    const got = await this.contents(path);
    return Array.isArray(got) ? got as Entry[] : [];
  }

  /** A file's sha and contents (when GitHub sends them); null if it isn't a file. */
  async meta(path: string): Promise<FileMeta | null> {
    const got = await this.contents(path) as
      | (FileMeta & { type?: string })
      | null;
    if (got === null || Array.isArray(got) || got.type !== "file") return null;
    return got;
  }

  /** A file's bytes, from its metadata or, above 1 MB, the blobs API. */
  async bytes(meta: FileMeta): Promise<Uint8Array> {
    if (meta.encoding === "base64" && typeof meta.content === "string") {
      return decodeBase64(meta.content);
    }
    const blob = await getJson(
      this.gh,
      `repos/${this.name}/git/blobs/${meta.sha}`,
    ) as { content?: string } | null;
    if (blob === null || typeof blob.content !== "string") {
      throw new Error(
        `gh api could not read blob ${meta.sha} of ${this.name}.`,
      );
    }
    return decodeBase64(blob.content);
  }

  async text(meta: FileMeta): Promise<string> {
    return new TextDecoder().decode(await this.bytes(meta));
  }
}

/** The bytes as text, or null when they look binary (a NUL, or not UTF-8). */
function asText(b: Uint8Array): string | null {
  if (b.includes(0)) return null;
  try {
    // ignoreBOM keeps a leading BOM (U+FEFF), so a file that differs only
    // by one shows that in its diff.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
  } catch {
    return null;
  }
}

/** The shared paths: split on commas, trimmed, blanks and repeats dropped. */
function sharedPaths(list: string): string[] {
  const paths: string[] = [];
  for (const raw of list.split(",")) {
    const p = raw.trim();
    if (p === "" || paths.includes(p)) continue;
    if (
      p.startsWith("/") ||
      p.split("/").some((s) => s === "" || s === "." || s === "..")
    ) {
      throw new Error(
        `"${p}" is not a path inside a repo: give paths like LICENSE or .github/workflows/ci.yml.`,
      );
    }
    paths.push(p);
  }
  return paths;
}

/** The most bytes of one shared file read to compare as text (the runner keeps 8 MiB of base64). */
export const MAX_COMPARE_BYTES = 6_000_000;

/** The longest one text diff may take, in milliseconds, before the file is reported without one. */
export const DIFF_MS = 1000;

/**
 * A folder entry that may be a file: a file, or a symlink, which GitHub lists
 * as such and reads as its target (meta gives null when that isn't a file).
 */
function isFile(e: Entry): boolean {
  return e.type === "file" || e.type === "symlink";
}

async function readme(
  repo: Repo,
): Promise<{ state: "present" | "missing" | "empty"; gaps: Gap[] }> {
  const entry = (await repo.list("")).find((e) =>
    isFile(e) && e.name.toLowerCase() === "readme.md"
  );
  const meta = entry ? await repo.meta(entry.path) : null;
  const state = readmeState(meta === null ? null : await repo.text(meta));
  if (state === "present") return { state, gaps: [] };
  if (state === "missing") {
    return {
      state,
      gaps: [
        gap(repo.name, "readme-missing", "README.md", "README.md: missing."),
      ],
    };
  }
  const path = entry!.path;
  return {
    state,
    gaps: [gap(repo.name, "readme-empty", path, `${path}: empty.`)],
  };
}

async function adrFolder(
  repo: Repo,
): Promise<Array<{ path: string; gaps: Gap[] }>> {
  const adrs = (await repo.list("docs/adr"))
    .filter((e) =>
      isFile(e) && e.name.toLowerCase().endsWith(".md") &&
      e.name.toLowerCase() !== "readme.md"
    )
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return await inTurn(adrs, async (e) => {
    const meta = await repo.meta(e.path);
    return {
      path: e.path,
      gaps: meta === null
        ? []
        : adrGaps(repo.name, e.path, await repo.text(meta)),
    };
  });
}

type SharedState =
  | "identical"
  | "differs"
  | "missing-here"
  | "missing-in-reference"
  | "missing-both";

async function shared(
  repo: Repo,
  ref: Repo,
  path: string,
): Promise<{ path: string; state: SharedState; gaps: Gap[] }> {
  const [here, there] = await Promise.all([repo.meta(path), ref.meta(path)]);
  const extra = { referenceRepo: ref.name };
  const one = (state: SharedState, g: Gap) => ({ path, state, gaps: [g] });
  if (here === null && there === null) {
    return one(
      "missing-both",
      gap(
        repo.name,
        "shared-missing-both",
        path,
        `${path}: missing here and in ${ref.name}.`,
        extra,
      ),
    );
  }
  if (here === null) {
    return one(
      "missing-here",
      gap(
        repo.name,
        "shared-missing-here",
        path,
        `${path}: missing here (in ${ref.name}).`,
        extra,
      ),
    );
  }
  if (there === null) {
    return one(
      "missing-in-reference",
      gap(
        repo.name,
        "shared-missing-in-reference",
        path,
        `${path}: missing in ${ref.name}.`,
        extra,
      ),
    );
  }
  if (here.sha === there.sha) return { path, state: "identical", gaps: [] };
  const differs = (why: string, diff: string | null = null) =>
    one(
      "differs",
      gap(
        repo.name,
        "shared-differs",
        path,
        `${path}: differs from ${ref.name}${why}`,
        { ...extra, diff },
      ),
    );
  if (here.size > MAX_COMPARE_BYTES || there.size > MAX_COMPARE_BYTES) {
    return differs(
      ` (too large to diff, ${here.size} vs ${there.size} bytes).`,
    );
  }
  const [mine, theirs] = await Promise.all([
    repo.bytes(here),
    ref.bytes(there),
  ]);
  const [a, b] = [asText(theirs), asText(mine)];
  if (a === null || b === null) {
    return differs(` (binary, ${mine.length} vs ${theirs.length} bytes).`);
  }
  const patch = createTwoFilesPatch(
    `${ref.name}/${path}`,
    `${repo.name}/${path}`,
    a,
    b,
    undefined,
    undefined,
    { context: 3, timeout: DIFF_MS },
  );
  // The diff library gives up, and returns undefined, past DIFF_MS.
  if (patch === undefined) return differs(" (too different to diff).");
  const diff = patch.replace(/^=+\n/, "");
  return differs(`.\n${cutDiff(diff)}`, diff);
}

/** The answer, finished: the whole text, and what the recipe shows. */
function answer(a: Omit<Answer, "text" | "shown">): Answer {
  const text = a.gaps.length === 0
    ? NO_GAPS
    : a.gaps.map((g) => g.text).join("\n");
  return { ...a, text, shown: a.gaps.length === 0 ? [] : [{ text }] };
}

/** What the answer says when there are no gaps, as agreed. */
export const NO_GAPS = "No docs gaps found.";

/**
 * For one GitHub repo, read from its default branch, give one answer: the
 * default branch, the README's state, each ADR under docs/adr with its
 * problems, each shared file's state against the reference repo, and every
 * gap (README.md missing or empty; an ADR whose name isn't numbered, with no
 * title or no Status line; each unfinished marker with its line; each shared
 * file that isn't byte-identical, with a unified diff). `text` is every gap's
 * line, or "No docs gaps found."; `shown` holds that text for the recipe only
 * when there are gaps. A repo gh can't see (404, or a 403 that isn't a rate
 * limit or SSO block) is the one gap "owner/name was not found.". Only GET
 * calls through gh; nothing is written.
 */
export async function run(
  args: RunArgs,
  settings: GlobalArgs,
  deps: Deps = { gh: makeRealGh() },
): Promise<Answer[]> {
  if (!REPO.test(args.repo)) {
    throw new Error(
      `repo must be owner/name, such as puddle-works/harvester; got "${args.repo}".`,
    );
  }
  const refName = args.referenceRepo.trim() ||
    settings.defaultReferenceRepo.trim();
  const list = args.sharedFiles.trim() !== ""
    ? args.sharedFiles
    : settings.defaultSharedFiles;
  const paths = sharedPaths(list);
  const compare = refName !== "" && paths.length > 0;
  if (refName !== "" && !REPO.test(refName)) {
    throw new Error(
      `referenceRepo must be owner/name, such as puddle-works/puddle-template; got "${refName}".`,
    );
  }
  const gh = limited(deps.gh, PARALLEL);
  const base = {
    repo: args.repo,
    referenceRepo: compare ? refName : null,
    referenceFound: null as boolean | null,
    sharedFiles: [] as Answer["sharedFiles"],
  };

  const repoNotFound = () => [answer({
    ...base,
    found: false,
    defaultBranch: null,
    readme: null,
    adrs: [],
    gaps: [
      gap(args.repo, "repo-not-found", null, `${args.repo} was not found.`),
    ],
  })];
  const unreadable = (error: unknown, name: string) =>
    error instanceof NotFound && error.repo === name;

  let repo: Repo;
  let rd: Awaited<ReturnType<typeof readme>>;
  let adrs: Awaited<ReturnType<typeof adrFolder>>;
  try {
    repo = await Repo.open(gh, args.repo);
    [rd, adrs] = await Promise.all([readme(repo), adrFolder(repo)]);
  } catch (error) {
    // gh may open a repo yet refuse its files: that is a repo it can't read too.
    if (unreadable(error, args.repo)) return repoNotFound();
    throw error;
  }
  const gaps = [...rd.gaps, ...adrs.flatMap((a) => a.gaps)];
  const found = {
    ...base,
    found: true,
    defaultBranch: repo.branch,
    readme: rd.state,
    adrs: adrs.map((a) => ({
      path: a.path,
      problems: a.gaps.map((g) => g.text),
    })),
  };
  if (!compare) return [answer({ ...found, gaps })];

  const refNotFound = () => {
    gaps.push(
      gap(args.repo, "reference-not-found", null, `${refName} was not found.`, {
        referenceRepo: refName,
      }),
    );
    return [answer({ ...found, referenceFound: false, gaps })];
  };
  let each: Awaited<ReturnType<typeof shared>>[];
  try {
    const ref = await Repo.open(gh, refName);
    each = await inTurn(paths, (p) => shared(repo, ref, p));
  } catch (error) {
    if (unreadable(error, refName)) return refNotFound();
    if (unreadable(error, args.repo)) return repoNotFound();
    throw error;
  }
  return [answer({
    ...found,
    referenceFound: true,
    sharedFiles: each.map((s) => ({ path: s.path, state: s.state })),
    gaps: [...gaps, ...each.flatMap((s) => s.gaps)],
  })];
}

/** Arguments for `compareBlobs`. */
export const BlobArgsSchema = z.object({
  path: z.string().default("").describe(
    "The shared file's path in each repo, such as lib/shared.ts. A copy can give its own path when it lives elsewhere.",
  ),
  copies: z.array(z.object({
    repo: z.string().describe("The repo, as owner/name."),
    commit: z.string().describe(
      "The full 40-character commit ID to read it at. Short IDs and branch names are refused.",
    ),
    path: z.string().default("").describe(
      "This copy's path, when it isn't the shared path.",
    ),
  })).min(1).max(MAX_COPIES).describe(
    `Up to ${MAX_COPIES} repos, each at a full commit ID.`,
  ),
});
/** The inputs of one comparison. */
export type BlobArgs = z.infer<typeof BlobArgsSchema>;

/** The answer for one shared file across repos at commits. */
export const BlobAnswerSchema = z.object({
  verdict: z.enum(["all-match", "differ", "all-missing", "not-verified"]),
  copies: z.array(z.object({
    repo: z.string(),
    commit: z.string(),
    path: z.string(),
    state: z.enum(["found", "missing", "unverifiable"]),
    blob: z.string().nullable(),
    reason: z.string().nullable(),
  })),
  groups: z.array(z.object({
    blob: z.string(),
    copies: z.array(z.string()),
    odd: z.boolean(),
  })),
  text: z.string(),
});
/** The answer for one shared file. */
export type BlobAnswer = z.infer<typeof BlobAnswerSchema>;

/** One comparison's result, as written to the blobs resource. */
export const BlobResultSchema = z.object({
  args: BlobArgsSchema,
  answer: BlobAnswerSchema,
  ranAt: z.iso.datetime(),
});
/** One comparison's result. */
export type BlobResult = z.infer<typeof BlobResultSchema>;

/**
 * For one shared file and up to 20 repos, each at a full commit ID, reads the
 * file's Git blob ID in each through gh and says whether they all match,
 * grouping the copies by blob ID. Everything given is checked before gh is
 * called. Only GET calls; no file contents are kept.
 */
export async function blobs(
  args: BlobArgs,
  deps: Deps = { gh: makeBlobGh() },
): Promise<BlobAnswer> {
  const copies = copiesOf(args.path, args.copies);
  return await compareBlobs(limited(deps.gh, PARALLEL), copies);
}

/** What the two methods call: `run` for run and `blobs` for compareBlobs. Tests swap them here to check the wiring without the real behaviour. */
export const behaviour = { run, blobs };

interface MethodContext {
  globalArgs: GlobalArgs;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/adr-coverage` model: `run` writes one result, and `compareBlobs` writes one blobs record. */
export const model = {
  type: "@puddleworks/adr-coverage",
  version: "2026.12.27.2",
  upgrades: [
    {
      toVersion: "2026.12.26.1",
      description:
        "Adds the compareBlobs method and its blobs record; no settings changed",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.27.1",
      description:
        "A folder listing with an empty or slash-containing name is unverifiable; no settings changed",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.27.2",
      description:
        "Tests and docs only: wider local-address checks on packaged files, and the CI dry-run gap documented; no settings changed",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        "One answer for the repo: its default branch, the README's state, each ADR under docs/adr with its problems, each shared file's state against the reference repo, and every gap with one line each (\"No docs gaps found.\" when there are none).",
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    blobs: {
      description:
        "One shared file across repos, each at a full commit ID: each copy's Git blob ID, or missing, or unverifiable with the reason; the copies grouped by blob ID with the odd ones marked; and a verdict of all-match, differ, all-missing or not-verified. Holds repo names, commit IDs and blob IDs, never file contents.",
      schema: BlobResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        'For one GitHub repo, read from its default branch, report whether README.md is present and not empty, which ADRs under docs/adr have a file name that is not numbered, no title, no Status line, or a "rationale not recorded" or "Questions for User" marker (with the line), and which listed shared files differ from, or are missing against, a reference repo, with a unified diff for each.',
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        const items = await behaviour.run(args, context.globalArgs);
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        return { dataHandles: [handle] };
      },
    },
    compareBlobs: {
      description:
        "For one shared file and up to 20 GitHub repos, each at a full 40-character commit ID, read the file's Git blob ID in each through gh and say whether they all match, grouping the repos by blob ID and naming any where the file is missing or that can't be read. Read-only.",
      arguments: BlobArgsSchema,
      execute: async (args: BlobArgs, context: MethodContext) => {
        const answer = await behaviour.blobs(args);
        const result: BlobResult = {
          args,
          answer,
          ranAt: new Date().toISOString(),
        };
        const handle = await context.writeResource("blobs", "blobs", result);
        return { dataHandles: [handle] };
      },
    },
  },
};
