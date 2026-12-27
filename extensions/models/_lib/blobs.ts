/**
 * One shared file in several repos, each at a full commit ID: its Git blob ID
 * in each, read through gh, and whether they all match. Only GET calls; file
 * contents are never kept, only blob IDs.
 *
 * @module
 */
import type { Gh, GhResult } from "./gh.ts";

/** One copy to look at: a repo, a full commit ID, and the file's path there. */
export interface Copy {
  repo: string;
  commit: string;
  path: string;
}

/** What was found for one copy. */
export interface CopyState {
  repo: string;
  commit: string;
  path: string;
  /** found: `blob` is set; missing: no such file at that commit; unverifiable: see `reason`. */
  state: "found" | "missing" | "unverifiable";
  blob: string | null;
  reason: string | null;
}

/** Copies that share one blob ID. */
export interface Group {
  blob: string;
  copies: string[];
  /** True when another group has more copies than this one. */
  odd: boolean;
}

/** The answer for one shared file. */
export interface BlobAnswer {
  /**
   * all-match: every copy found, with one blob ID. differ: two blob IDs, or a
   * copy found and another missing. all-missing: no copy has the file.
   * not-verified: no difference seen, but some copies can't be read.
   */
  verdict: "all-match" | "differ" | "all-missing" | "not-verified";
  copies: CopyState[];
  groups: Group[];
  text: string;
}

/** The most copies one run compares. */
export const MAX_COPIES = 20;

/** A GitHub owner: letters, digits and single hyphens, not starting with one. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?!-))*$/;
/** A GitHub repo name. */
const NAME = /^[\w.-]{1,100}$/;
/** A full SHA-1 ID; nothing shorter, and no branch or tag name. */
const COMMIT = /^[0-9a-fA-F]{40}$/;
const SHA = /^[0-9a-f]{40}$/;

/** Whether text is a GitHub owner/name, with no `.` or `..` part. */
function isRepo(text: string): boolean {
  const parts = text.split("/");
  if (parts.length !== 2) return false;
  const [owner, name] = parts;
  return owner.length <= 39 && OWNER.test(owner) && NAME.test(name) &&
    name !== "." && name !== ".." && !name.startsWith("-");
}

/** Refuses a path that isn't plainly inside a repo. */
function checkPath(path: string): string {
  const p = path.trim();
  if (
    p === "" || p.startsWith("/") || p.startsWith("-") ||
    p.split("/").some((s) => s === "" || s === "." || s === "..")
  ) {
    throw new Error(
      `"${path}" is not a file path inside a repo, such as LICENSE or .github/workflows/ci.yml.`,
    );
  }
  return p;
}

/**
 * The copies to read, from one shared path and the per-copy paths that
 * override it. Refuses anything wrong before anything is read.
 */
export function copiesOf(
  path: string,
  given: { repo: string; commit: string; path: string }[],
): Copy[] {
  if (given.length === 0) throw new Error("give at least one repo and commit.");
  if (given.length > MAX_COPIES) {
    throw new Error(
      `at most ${MAX_COPIES} repos at a time; got ${given.length}.`,
    );
  }
  const seen = new Set<string>();
  return given.map((g, i) => {
    const repo = g.repo.trim();
    const commit = g.commit.trim();
    if (!isRepo(repo)) {
      throw new Error(
        `copy ${i + 1}: repo must be a GitHub owner/name; got "${g.repo}".`,
      );
    }
    if (!COMMIT.test(commit)) {
      throw new Error(
        `copy ${
          i + 1
        }: "${g.commit}" is not a full 40-character commit ID; short IDs and branch names can move.`,
      );
    }
    const file = g.path.trim() || path.trim();
    if (file === "") {
      throw new Error(
        `copy ${i + 1}: give the file's path, or one path for all.`,
      );
    }
    const copy = {
      repo,
      commit: commit.toLowerCase(),
      path: checkPath(file),
    };
    const key = `${copy.repo.toLowerCase()}@${copy.commit}:${copy.path}`;
    if (seen.has(key)) throw new Error(`copy ${i + 1} is listed twice.`);
    seen.add(key);
    return copy;
  });
}

/**
 * Why a copy can't be read. Only these fixed reasons, with an HTTP status
 * where there is one, reach the record: never gh's output or anything from
 * GitHub's answer, which could hold file contents or a token.
 */
export const REASONS = {
  timedOut: "gh timed out",
  notStarted: "gh could not start",
  notJson: "GitHub's answer was not JSON",
  commitMismatch: "GitHub's answer for the commit did not match it",
  repoMismatch: "GitHub's answer for the repo did not match it",
  treeMismatch: "GitHub's answer for a folder on the path did not match it",
  malformedTree:
    "GitHub's listing of a folder on the path had an entry without a usable path, type, mode or ID",
  truncated: "a folder on the path is too big for GitHub to list in full",
  commitNotInRepo: "the commit is not in the repo",
  repoNotFound: "the repo was not found, or gh can't read it",
  folder: "the path is a folder at that commit, not a file",
  notRegular:
    "the path is not a regular file at that commit (a symlink, a submodule or another kind of entry)",
  throughLink:
    "a folder on the path is a symlink or a submodule at that commit",
} as const;

/** A failed gh call as a fixed reason: its HTTP status, or how it failed. */
function failure(r: GhResult): { status: number | null; reason: string } {
  if (r.timedOut) return { status: null, reason: REASONS.timedOut };
  if (r.code === null) return { status: null, reason: REASONS.notStarted };
  const m = /\(HTTP (\d{3})\)/.exec(r.stderr);
  const status = m ? Number(m[1]) : null;
  return {
    status,
    reason: status === null
      ? `gh failed with exit code ${r.code}`
      : `GitHub answered HTTP ${status}`,
  };
}

type Got =
  | { ok: true; body: unknown }
  | { ok: false; status: number | null; reason: string };

/** One GET through gh api: the parsed answer, or a fixed reason. */
async function get(gh: Gh, endpoint: string): Promise<Got> {
  const r = await gh(["api", endpoint]);
  if (r.timedOut || r.code !== 0) return { ok: false, ...failure(r) };
  try {
    return { ok: true, body: JSON.parse(r.stdout) };
  } catch {
    return { ok: false, status: null, reason: REASONS.notJson };
  }
}

const field = (v: unknown, k: string): unknown =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)[k]
    : undefined;

/** A tree entry as the git trees API gives it. */
interface Entry {
  path: string;
  type: string;
  mode: string;
  sha: string;
}

/**
 * The listing's entries; null when it has no list, and "malformed" when any
 * entry lacks a string path, type, mode or ID, or has a name no folder can
 * hold: empty, or with a "/" in it. One such entry makes the whole listing
 * untrusted: absence from it can't mean the file is missing.
 */
function entries(body: unknown): Entry[] | null | "malformed" {
  const list = field(body, "tree");
  if (!Array.isArray(list)) return null;
  const found: Entry[] = [];
  for (const e of list) {
    const [path, type, mode, sha] = ["path", "type", "mode", "sha"].map((k) =>
      field(e, k)
    );
    if (
      typeof path !== "string" || typeof type !== "string" ||
      typeof mode !== "string" || typeof sha !== "string" ||
      path === "" || path.includes("/")
    ) return "malformed";
    found.push({ path, type, mode, sha });
  }
  return found;
}

/** Modes of a regular file in git: plain or executable. */
const REGULAR = new Set(["100644", "100755"]);

/**
 * One copy's blob ID, read from git's own objects at the commit: the commit,
 * then each folder's tree down the path, then the file's entry, which must be
 * a regular file. Only commit and tree IDs go into the URLs.
 */
async function look(gh: Gh, c: Copy): Promise<CopyState> {
  const base = { ...c, blob: null, reason: null };
  const unverifiable = (reason: string): CopyState => ({
    ...base,
    state: "unverifiable",
    reason,
  });
  const missing: CopyState = { ...base, state: "missing" };
  const commit = await get(gh, `repos/${c.repo}/git/commits/${c.commit}`);
  if (!commit.ok) {
    if (commit.status !== 404 && commit.status !== 422) {
      return unverifiable(commit.reason);
    }
    // The commit or the repo isn't there. Find out which.
    const repo = await get(gh, `repos/${c.repo}`);
    if (repo.ok) {
      const name = field(repo.body, "full_name");
      return unverifiable(
        typeof name === "string" && name.toLowerCase() === c.repo.toLowerCase()
          ? REASONS.commitNotInRepo
          : REASONS.repoMismatch,
      );
    }
    return unverifiable(
      repo.status === 404 ? REASONS.repoNotFound : repo.reason,
    );
  }
  let tree = field(field(commit.body, "tree"), "sha");
  if (
    field(commit.body, "sha") !== c.commit || typeof tree !== "string" ||
    !SHA.test(tree)
  ) {
    return unverifiable(REASONS.commitMismatch);
  }
  const parts = c.path.split("/");
  for (const [i, part] of parts.entries()) {
    const listed = await get(gh, `repos/${c.repo}/git/trees/${tree}`);
    if (!listed.ok) return unverifiable(listed.reason);
    const list = entries(listed.body);
    if (field(listed.body, "sha") !== tree || list === null) {
      return unverifiable(REASONS.treeMismatch);
    }
    if (list === "malformed") return unverifiable(REASONS.malformedTree);
    if (field(listed.body, "truncated") === true) {
      return unverifiable(REASONS.truncated);
    }
    const entry = list.find((e) => e.path === part);
    if (!entry) return missing;
    if (i === parts.length - 1) {
      if (entry.type === "tree") return unverifiable(REASONS.folder);
      if (
        entry.type === "blob" && REGULAR.has(entry.mode) && SHA.test(entry.sha)
      ) {
        return { ...base, state: "found", blob: entry.sha };
      }
      return unverifiable(REASONS.notRegular);
    }
    if (
      entry.type === "tree" && entry.mode === "040000" && SHA.test(entry.sha)
    ) {
      tree = entry.sha;
    } else if (entry.type === "blob" && REGULAR.has(entry.mode)) {
      return missing; // A file where the path needs a folder.
    } else {
      return unverifiable(REASONS.throughLink);
    }
  }
  return missing;
}

const label = (c: Copy) =>
  `${c.repo}@${c.commit.slice(0, 12)}${c.path ? `:${c.path}` : ""}`;

/** Reads each copy's blob ID through gh and compares them. */
export async function compareBlobs(
  gh: Gh,
  copies: Copy[],
): Promise<BlobAnswer> {
  const states = await Promise.all(copies.map((c) => look(gh, c)));
  const byBlob = new Map<string, string[]>();
  for (const s of states) {
    if (s.state !== "found") continue;
    byBlob.set(s.blob!, [...(byBlob.get(s.blob!) ?? []), label(s)]);
  }
  const most = Math.max(0, ...[...byBlob.values()].map((v) => v.length));
  const groups: Group[] = [...byBlob]
    .map(([blob, list]) => ({ blob, copies: list, odd: list.length < most }))
    .sort((a, b) =>
      b.copies.length - a.copies.length || (a.blob < b.blob ? -1 : 1)
    );
  const missing = states.filter((s) => s.state === "missing");
  const unread = states.filter((s) => s.state === "unverifiable");
  const verdict: BlobAnswer["verdict"] =
    groups.length > 1 || (groups.length === 1 && missing.length > 0)
      ? "differ"
      : unread.length > 0
      ? "not-verified"
      : groups.length === 0
      ? "all-missing"
      : "all-match";
  const lines: string[] = [];
  if (verdict === "all-match") {
    lines.push(`All ${states.length} copies match: blob ${groups[0].blob}.`);
  } else if (verdict === "all-missing") {
    lines.push(`No copy has the file at its commit.`);
  } else {
    lines.push(
      verdict === "differ"
        ? `The copies differ: ${groups.length} blob ID${
          groups.length === 1 ? "" : "s"
        } across ${states.length} copies.`
        : `Not verified: ${unread.length} of ${states.length} copies can't be read.`,
    );
    for (const g of groups) {
      lines.push(
        `blob ${g.blob}${g.odd ? " (odd one out)" : ""}: ${
          g.copies.join(", ")
        }`,
      );
    }
  }
  for (const s of missing) lines.push(`missing at its commit: ${label(s)}`);
  for (const s of unread) lines.push(`unverifiable: ${label(s)}: ${s.reason}`);
  return { verdict, copies: states, groups, text: lines.join("\n") };
}
