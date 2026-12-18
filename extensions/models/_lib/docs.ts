/**
 * The docs rules, as pure functions: whether a README counts, whether an ADR
 * is numbered, has a title and a Status line, which unfinished markers it
 * holds, and the text of each gap. Nothing here reads GitHub.
 *
 * @module
 */

/** What kind of gap one item reports. */
export type GapKind =
  | "repo-not-found"
  | "readme-missing"
  | "readme-empty"
  | "adr-not-numbered"
  | "adr-no-title"
  | "adr-no-status"
  | "adr-marker"
  | "reference-not-found"
  | "shared-missing-here"
  | "shared-missing-in-reference"
  | "shared-missing-both"
  | "shared-differs";

/** One gap: what the answer lists, one per line. */
export interface Gap {
  /** The repo checked, owner/name. */
  repo: string;
  /** What kind of gap it is. */
  kind: GapKind;
  /** The file it is about; null when the gap is a repo that was not found. */
  path: string | null;
  /** The 1-based line of a marker; null for every other kind. */
  line: number | null;
  /** The marker found, as the spec writes it; null for every other kind. */
  marker: string | null;
  /** The reference repo of a shared-file gap; null for every other kind. */
  referenceRepo: string | null;
  /** The full unified diff of a text file that differs; null otherwise. */
  diff: string | null;
  /** The line the answer shows (a differing file's diff follows, cut). */
  text: string;
}

/** The unfinished markers, as the spec writes them. */
export const MARKERS = [
  "rationale not recorded",
  "Questions for User",
] as const;

/** The most diff lines the answer shows for one file. */
export const DIFF_LINES = 40;

/** The most characters of a marker's line the answer shows. */
export const MARKER_LINE_CHARS = 200;

/** A gap with every optional field empty, to fill in. */
export function gap(
  repo: string,
  kind: GapKind,
  path: string | null,
  text: string,
  extra: Partial<Gap> = {},
): Gap {
  return {
    repo,
    kind,
    path,
    line: null,
    marker: null,
    referenceRepo: null,
    diff: null,
    text,
    ...extra,
  };
}

/** Whether a README is missing (null), only whitespace, or has text. */
export function readmeState(
  text: string | null,
): "missing" | "empty" | "present" {
  if (text === null) return "missing";
  return text.trim() === "" ? "empty" : "present";
}

/** Whether an ADR file name is NNNN-title.md or ADR-NNN-title.md, any case. */
export function isNumbered(name: string): boolean {
  return /^(adr-)?\d+-.+\.md$/i.test(name);
}

function lines(text: string): string[] {
  return text.split(/\r?\n/);
}

/** Each line with whether it sits inside a ``` or ~~~ fence (the fences too). */
function fenced(text: string): Array<{ line: string; inFence: boolean }> {
  const out: Array<{ line: string; inFence: boolean }> = [];
  let fence: string | null = null;
  for (const line of lines(text)) {
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null && open) {
      fence = open[1];
      out.push({ line, inFence: true });
    } else if (fence !== null) {
      out.push({ line, inFence: true });
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (
        close && close[1][0] === fence[0] && close[1].length >= fence.length
      ) {
        fence = null;
      }
    } else {
      out.push({ line, inFence: false });
    }
  }
  return out;
}

/** Whether the text has a `# title` heading outside code fences. */
export function hasTitle(text: string): boolean {
  return fenced(text).some(({ line, inFence }) =>
    !inFence && /^\s{0,3}#[ \t]+\S/.test(line)
  );
}

/**
 * Whether the text has a Status line: a Status heading with text after it or
 * a non-blank line under it before the next heading, or a line
 * `Status: X`, `**Status:** X` or `**Status**: X`. Code fences don't count.
 */
export function hasStatus(text: string): boolean {
  const all = fenced(text);
  for (let i = 0; i < all.length; i++) {
    const { line, inFence } = all[i];
    if (inFence) continue;
    const heading =
      /^\s{0,3}#{1,6}[ \t]+status[ \t]*(?:[:\-\u2013\u2014][ \t]*(.*?))?[ \t#]*$/i
        .exec(line);
    if (heading) {
      if ((heading[1] ?? "").trim() !== "") return true;
      for (let j = i + 1; j < all.length; j++) {
        if (all[j].inFence) return true;
        if (/^\s{0,3}#{1,6}(\s|$)/.test(all[j].line)) break;
        if (all[j].line.trim() !== "") return true;
      }
      continue;
    }
    const row = /^\s*\|\s*(?:\*\*)?status(?:\*\*)?\s*\|([^|]*)\|/i.exec(line);
    if (row && row[1].trim() !== "") return true;
    const plain =
      /^\s*(?:[-*+][ \t]+)?(?:\*\*status:\*\*|\*\*status\*\*:|status:)(.*)$/i
        .exec(line);
    if (plain && plain[1].trim() !== "") return true;
  }
  return false;
}

/** One marker found on one line. */
export interface MarkerHit {
  /** The 1-based line number. */
  line: number;
  /** The marker, as the spec writes it. */
  marker: (typeof MARKERS)[number];
  /** The line, trimmed and cut to {@link MARKER_LINE_CHARS} characters. */
  text: string;
}

function cutLine(line: string): string {
  const t = line.trim();
  return t.length <= MARKER_LINE_CHARS
    ? t
    : t.slice(0, MARKER_LINE_CHARS - 3) + "...";
}

/** Each marker as a whole word: no letter or digit right before or after it. */
const MARKER_PATTERNS = Object.fromEntries(
  MARKERS.map((
    m,
  ) => [
    m,
    new RegExp(
      `(?<![\\p{L}\\p{N}])${m.replaceAll(" ", "\\s+")}(?![\\p{L}\\p{N}])`,
      "iu",
    ),
  ]),
) as Record<(typeof MARKERS)[number], RegExp>;

/** Every marker on every line (code fences included), in line order. */
export function findMarkers(text: string): MarkerHit[] {
  const hits: MarkerHit[] = [];
  lines(text).forEach((line, i) => {
    for (const marker of MARKERS) {
      if (MARKER_PATTERNS[marker].test(line)) {
        hits.push({ line: i + 1, marker, text: cutLine(line) });
      }
    }
  });
  return hits;
}

/** The gaps of one ADR: its name, title, Status line and markers, in that order. */
export function adrGaps(repo: string, path: string, text: string): Gap[] {
  const gaps: Gap[] = [];
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!isNumbered(name)) {
    gaps.push(
      gap(
        repo,
        "adr-not-numbered",
        path,
        `${path}: file name is not numbered.`,
      ),
    );
  }
  if (!hasTitle(text)) {
    gaps.push(gap(repo, "adr-no-title", path, `${path}: no title.`));
  }
  if (!hasStatus(text)) {
    gaps.push(gap(repo, "adr-no-status", path, `${path}: no Status line.`));
  }
  for (const hit of findMarkers(text)) {
    gaps.push(
      gap(
        repo,
        "adr-marker",
        path,
        `${path}:${hit.line}: "${hit.marker}": ${hit.text}`,
        { line: hit.line, marker: hit.marker },
      ),
    );
  }
  return gaps;
}

/** A diff cut to {@link DIFF_LINES} lines, with "... N more lines" after. */
export function cutDiff(diff: string): string {
  const all = diff.endsWith("\n")
    ? diff.slice(0, -1).split("\n")
    : diff.split("\n");
  if (all.length <= DIFF_LINES) return all.join("\n");
  const more = all.length - DIFF_LINES;
  return [
    ...all.slice(0, DIFF_LINES),
    `... ${more} more line${more === 1 ? "" : "s"}`,
  ].join("\n");
}
