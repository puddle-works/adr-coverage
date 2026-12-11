/**
 * Tests of the pure docs rules: README state, ADR names, titles, Status
 * lines, markers and the text of each gap.
 *
 * Run with: make test
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import {
  adrGaps,
  cutDiff,
  findMarkers,
  hasStatus,
  hasTitle,
  isNumbered,
  readmeState,
} from "./_lib/docs.ts";

Deno.test("README: missing, empty or present", () => {
  assertEquals(readmeState(null), "missing");
  assertEquals(readmeState(""), "empty");
  assertEquals(readmeState("  \n\t\r\n "), "empty");
  assertEquals(readmeState("# harvester\n"), "present");
});

Deno.test("ADR names: NNNN-title.md or ADR-NNN-title.md, any case", () => {
  for (const name of ["0001-x.md", "ADR-001-x.md", "adr-12-x.MD", "7-a-b.md"]) {
    assertEquals(isNumbered(name), true, name);
  }
  for (
    const name of ["notes.md", "0001.md", "ADR-x.md", "x-0001.md", "0001-.md"]
  ) {
    assertEquals(isNumbered(name), false, name);
  }
});

Deno.test("title: a # heading with text, outside code fences", () => {
  assertEquals(hasTitle("# 0001. Inspection\n\n## Status\n"), true);
  assertEquals(hasTitle("intro\n# ADR-0021: A spec\n"), true);
  assertEquals(hasTitle("## Only a second level\n"), false);
  assertEquals(hasTitle("#NoSpace\n"), false);
  assertEquals(hasTitle("# \n#   \n"), false);
  assertEquals(hasTitle("```\n# in a fence\n```\n"), false);
  assertEquals(hasTitle("~~~md\n# in a fence\n~~~\n"), false);
});

const HARVESTER = [
  "# 0001. Inspection",
  "",
  "## Status",
  "",
  "Accepted, 1 December 2026.",
  "",
  "## Context",
].join("\n");

Deno.test("Status: the forms the repos use are accepted", () => {
  assertEquals(hasStatus(HARVESTER), true);
  assertEquals(hasStatus("# A\n\n## Status: Accepted\n"), true);
  assertEquals(hasStatus("# A\n\n## status: superseded by B\n"), true);
  assertEquals(hasStatus("# A\nStatus: Proposed\n"), true);
  assertEquals(hasStatus("# A\n**Status:** Accepted\n"), true);
  assertEquals(hasStatus("# A\n**Status**: Accepted\n"), true);
  assertEquals(hasStatus("# A\r\n\r\n## Status\r\n\r\nAccepted\r\n"), true);
});

Deno.test("Status: a heading with nothing under it, or prose, is not one", () => {
  assertEquals(hasStatus("# A\n\n## Status\n\n## Context\nText\n"), false);
  assertEquals(hasStatus("# A\n\n## Status\n\n"), false);
  assertEquals(hasStatus("# A\nStatus:\n"), false);
  assertEquals(hasStatus("# A\n**Status:**   \n"), false);
  assertEquals(hasStatus("# A\nThe status of this is unclear.\n"), false);
  assertEquals(hasStatus("# A\n```\nStatus: Accepted\n```\n"), false);
  assertEquals(hasStatus("# A\n```\n## Status\nAccepted\n```\n"), false);
});

Deno.test("markers: each one, any case, with its 1-based line", () => {
  const text = [
    "# A",
    "## Status",
    "Accepted",
    "Why: rationale NOT recorded.",
    "## questions for user",
    "Both: Rationale not recorded; Questions For User",
  ].join("\r\n");
  assertEquals(findMarkers(text), [
    {
      line: 4,
      marker: "rationale not recorded",
      text: "Why: rationale NOT recorded.",
    },
    { line: 5, marker: "Questions for User", text: "## questions for user" },
    {
      line: 6,
      marker: "rationale not recorded",
      text: "Both: Rationale not recorded; Questions For User",
    },
    {
      line: 6,
      marker: "Questions for User",
      text: "Both: Rationale not recorded; Questions For User",
    },
  ]);
});

Deno.test("markers: found inside fences too, and a long line is cut at 200", () => {
  const long = "x".repeat(250) + " questions for user";
  const found = findMarkers("```\nrationale not recorded\n```\n" + long);
  assertEquals(found.length, 2);
  assertEquals(found[0].line, 2);
  assertEquals(found[1].text.length, 200);
  assertEquals(found[1].text.endsWith("..."), true);
});

Deno.test("ADR gaps: name, title, Status and markers, with their text", () => {
  const gaps = adrGaps(
    "o/r",
    "docs/adr/notes.md",
    "No title here.\nQuestions for User: which one?\n",
  );
  assertEquals(gaps.map((g) => [g.kind, g.text]), [
    ["adr-not-numbered", "docs/adr/notes.md: file name is not numbered."],
    ["adr-no-title", "docs/adr/notes.md: no title."],
    ["adr-no-status", "docs/adr/notes.md: no Status line."],
    [
      "adr-marker",
      'docs/adr/notes.md:2: "Questions for User": Questions for User: which one?',
    ],
  ]);
  assertEquals(gaps[3].line, 2);
  assertEquals(gaps[3].marker, "Questions for User");
  assertEquals(adrGaps("o/r", "docs/adr/0001-a.md", HARVESTER), []);
});

Deno.test("diffs are cut at 40 lines, with how many more", () => {
  const forty = Array.from({ length: 40 }, (_, i) => `l${i + 1}`).join("\n");
  assertEquals(cutDiff(forty), forty);
  const fortyTwo = forty + "\nl41\nl42";
  assertEquals(cutDiff(fortyTwo), forty + "\n... 2 more lines");
  assertEquals(cutDiff(forty + "\nl41\n"), forty + "\n... 1 more line");
});

Deno.test("Status: list items and a table row count (plan review round 2)", () => {
  assertEquals(hasStatus("# T\n\n* Status: accepted\n"), true);
  assertEquals(hasStatus("# T\n\n- Status: Accepted\n"), true);
  assertEquals(hasStatus("# T\n\n+ **Status:** Accepted\n"), true);
  assertEquals(hasStatus("# T\n\n| Status | Accepted |\n"), true);
  assertEquals(hasStatus("# T\n\n- Status:\n"), false);
  assertEquals(hasStatus("# T\n\n| Status | |\n"), false);
});

Deno.test("Status: a heading that only starts with the word is not one", () => {
  assertEquals(hasStatus("# T\n\n## Status quo\n\nText.\n"), false);
  assertEquals(hasStatus("# T\n\n## Statuses\n\nText.\n"), false);
  assertEquals(hasStatus("# T\n\n## Status — Accepted\n"), true);
});

Deno.test("markers: only the agreed words, as whole words", () => {
  assertEquals(findMarkers("Questions for Product: still open?\n"), []);
  assertEquals(findMarkers("Questions for Username lookups\n"), []);
  assertEquals(findMarkers("rationale not recordeds\n"), []);
  assertEquals(findMarkers("questions for user.\n").map((h) => h.marker), [
    "Questions for User",
  ]);
  assertEquals(findMarkers("(Questions for User)\n").length, 1);
});
