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

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
/** A full SHA-1 commit ID; nothing shorter, and no branch or tag name. */
const COMMIT = /^[0-9a-fA-F]{40}$/;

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
    if (!REPO.test(repo)) {
      throw new Error(
        `copy ${i + 1}: repo must be owner/name; got "${g.repo}".`,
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

function httpStatus(r: GhResult): number | null {
  const m = /\(HTTP (\d{3})\)/.exec(r.stderr);
  return m ? Number(m[1]) : null;
}

/** gh's own words for a failure, on one line. */
function said(r: GhResult): string {
  if (r.timedOut) return "gh timed out";
  const text = (r.stderr.trim() || r.stdout.trim() || `exit code ${r.code}`)
    .replace(/\s+/g, " ");
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

const encodePath = (p: string) =>
  p.split("/").map(encodeURIComponent).join("/");

/** One copy's blob ID, or why there is none. */
async function look(gh: Gh, c: Copy): Promise<CopyState> {
  const base = { ...c, blob: null, reason: null };
  const unverifiable = (reason: string): CopyState => ({
    ...base,
    state: "unverifiable",
    reason,
  });
  const r = await gh([
    "api",
    `repos/${c.repo}/contents/${encodePath(c.path)}?ref=${c.commit}`,
  ]);
  if (r.code === 0 && !r.timedOut) {
    let got: unknown;
    try {
      got = JSON.parse(r.stdout);
    } catch {
      return unverifiable("gh gave an answer that is not JSON");
    }
    if (Array.isArray(got)) {
      return unverifiable(`${c.path} is a folder at that commit, not a file`);
    }
    const { type, sha } = (got ?? {}) as { type?: unknown; sha?: unknown };
    if (
      type === "file" && typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha)
    ) {
      return { ...base, state: "found", blob: sha };
    }
    return unverifiable(
      `${c.path} is not a plain file at that commit (${String(type)})`,
    );
  }
  if (r.timedOut || httpStatus(r) !== 404) return unverifiable(said(r));
  // 404: the file, the commit or the repo isn't there. Find out which.
  const commit = await gh(["api", `repos/${c.repo}/commits/${c.commit}`]);
  if (commit.code === 0 && !commit.timedOut) {
    return { ...base, state: "missing" };
  }
  const status = httpStatus(commit);
  if (commit.timedOut || (status !== 404 && status !== 422)) {
    return unverifiable(said(commit));
  }
  const repo = await gh(["api", `repos/${c.repo}`]);
  if (repo.code === 0 && !repo.timedOut) {
    return unverifiable(`commit ${c.commit} is not in ${c.repo}`);
  }
  return unverifiable(
    httpStatus(repo) === 404
      ? `${c.repo} was not found, or gh can't read it`
      : said(repo),
  );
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
