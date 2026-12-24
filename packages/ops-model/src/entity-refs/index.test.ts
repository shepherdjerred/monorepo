import { readFile } from "node:fs/promises";
import { normalizePullRequestRef } from "@shepherdjerred/agent-identity/pr-ownership-contract";
import { describe, expect, it } from "vitest";
import {
  MergeIdSchema,
  MergeIncidentIdSchema,
} from "@shepherdjerred/ops-model/merge.ts";
import { MergeTrainIdSchema } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  ENTITY_PREFIXES,
  entityRefPage,
  entityRefSpellings,
  findEntityRefs,
  parseEntityLink,
  parseEntityRef,
  type EntityRef,
} from "./index.ts";

const PR_12 = {
  kind: "pull-request",
  id: "shepherdjerred/monorepo#12",
  number: 12,
  repo: "shepherdjerred/monorepo",
};

function parse(value: string): EntityRef {
  const ref = parseEntityRef(value);
  if (ref === null) throw new Error(`${value} did not parse`);
  return ref;
}

/** The source spelling and canonical id of every reference found. */
function found(text: string): [string, string][] {
  return findEntityRefs(text).map(({ ref, start, end }) => [
    text.slice(start, end),
    ref.id,
  ]);
}
function ids(text: string): string[] {
  return found(text).map(([, id]) => id);
}

describe("parseEntityRef", () => {
  it.each([
    ["AI-123", "tracker-issue"],
    ["SJ-7", "tracker-issue"],
    ["FM-12", "forum-thread"],
    ["INC-4", "incident"],
    ["MB-9", "merge-batch"],
    ["MT-3", "merge-train"],
    ["SEC-5", "security-finding"],
  ])("reads %s in either case", (id, kind) => {
    const ref = { kind, id, number: Number(id.split("-")[1]) };
    expect(parseEntityRef(id)).toEqual(ref);
    expect(parseEntityRef(` ${id.toLowerCase()} `)).toEqual(ref);
  });

  it("gives every spelling of a pull request one canonical id", () => {
    for (const spelling of [
      "PR-12",
      "pr-12",
      "PR#12",
      "PR #12",
      "shepherdjerred/monorepo#12",
      "Shepherdjerred/Monorepo#12",
    ]) {
      expect(parseEntityRef(spelling), spelling).toEqual(PR_12);
    }
  });

  it("keeps the repository of a pull request elsewhere", () => {
    expect(parseEntityRef("Oven-sh/bun#12")).toEqual({
      kind: "pull-request",
      id: "oven-sh/bun#12",
      number: 12,
      repo: "oven-sh/bun",
    });
  });

  it("agrees with the ids Merge already validates", () => {
    expect(MergeIdSchema.parse("MB-9")).toBe(parseEntityRef("mb-9")?.id);
    expect(MergeTrainIdSchema.parse("MT-3")).toBe(parseEntityRef("mt-3")?.id);
    expect(MergeIncidentIdSchema.parse("INC-4")).toBe(
      parseEntityRef("inc-4")?.id,
    );
  });

  it.each([
    "",
    "12",
    "#12",
    "AI",
    "AI-",
    "AI-0",
    "AI-012",
    "AI 12",
    "AI-12 and more",
    "SHA-256",
    "EXP-1",
    "ERR-1",
    "a/b/c#12",
    `AI-${"1".repeat(16)}`,
    "https://github.com/shepherdjerred/monorepo/pull/12",
  ])("rejects %j", (value) => {
    expect(parseEntityRef(value)).toBeNull();
  });
});

describe("parseEntityLink", () => {
  // Agents stores and looks up pull requests with the other function.
  it.each([
    ["12", PR_12.id],
    ["#12", PR_12.id],
    ["#012", PR_12.id],
    ["PR12", PR_12.id],
    ["pr#12", PR_12.id],
    ["PR #12", PR_12.id],
    ["PR-12", PR_12.id],
    [" PR#12 ", PR_12.id],
    ["Shepherdjerred/Monorepo#12", PR_12.id],
    ["oven-sh/bun#12", "oven-sh/bun#12"],
    ["https://github.com/shepherdjerred/monorepo/pull/12", PR_12.id],
    ["http://github.com/shepherdjerred/monorepo/pull/12/files", PR_12.id],
    ["https://github.com/oven-sh/bun/pull/12#issue-1", "oven-sh/bun#12"],
    ["", null],
    ["0", null],
    ["#0", null],
    ["9007199254740993", null],
    ["12a", null],
    ["PR 12", null],
    ["AI-12", null],
    ["12;alert(1)", null],
    ["https://github.com/oven-sh/bun/issues/12", null],
    ["https://github.com/oven-sh/bun/pull/12x", null],
    ["https://github.com.evil.test/oven-sh/bun/pull/12", null],
  ])("reads the pull request %j as normalizePullRequestRef does", (ref, id) => {
    const link = parseEntityLink("pr", ref);
    expect(link?.id ?? null).toBe(id);
    const other = normalizePullRequestRef(ref);
    expect(other?.refId ?? null).toBe(id);
    expect(other?.number).toBe(link?.number);
  });

  it("reads the kind names Agents and Incidents store", () => {
    for (const kind of ["tracker_issue", "tracker-issue"])
      expect(parseEntityLink(kind, "AI-12")?.id).toBe("AI-12");
    for (const kind of ["forum_post", "forum-thread"])
      expect(parseEntityLink(kind, "FM-12")?.id).toBe("FM-12");
    expect(parseEntityLink("incident", "INC-12")?.id).toBe("INC-12");
    expect(parseEntityLink("incident", "12")?.id).toBe("INC-12");
  });

  it("rejects what the kind does not identify", () => {
    // Two teams share the kind, so a bare number names neither issue.
    expect(parseEntityLink("tracker-issue", "12")).toBeNull();
    expect(parseEntityLink("incident", "AI-12")).toBeNull();
    expect(parseEntityLink("pipeline", "12")).toBeNull();
    expect(parseEntityLink("constructor", "12")).toBeNull();
  });
});

describe("entityRefSpellings", () => {
  it("lists spellings that read back as the same reference", () => {
    const refs = [
      ...[...ENTITY_PREFIXES.keys()].map((prefix) => parse(`${prefix}-12`)),
      parse("oven-sh/bun#12"),
    ];
    for (const ref of refs) {
      const { typed, linked } = entityRefSpellings(ref);
      expect(typed[0]).toBe(ref.id);
      for (const spelling of typed)
        expect(parseEntityRef(spelling), spelling).toEqual(ref);
      for (const spelling of [...typed, ...linked])
        expect(parseEntityLink(ref.kind, spelling), spelling).toEqual(ref);
    }
  });

  it("keeps the spellings that need a kind apart", () => {
    expect(entityRefSpellings(parse("PR-12"))).toEqual({
      typed: ["shepherdjerred/monorepo#12", "PR #12", "PR#12", "PR-12"],
      linked: [
        "https://github.com/shepherdjerred/monorepo/pull/12",
        "PR12",
        "#12",
        "12",
      ],
    });
    expect(entityRefSpellings(parse("AI-12"))).toEqual({
      typed: ["AI-12"],
      linked: [],
    });
  });
});

describe("findEntityRefs", () => {
  it("finds every kind, with its place in the text", () => {
    const text =
      "AI-1, SJ-2, FM-3, INC-4, MB-5, MT-6, SEC-7, PR #8, PR#9 and shepherdjerred/monorepo#10";
    expect(found(text)).toEqual([
      ["AI-1", "AI-1"],
      ["SJ-2", "SJ-2"],
      ["FM-3", "FM-3"],
      ["INC-4", "INC-4"],
      ["MB-5", "MB-5"],
      ["MT-6", "MT-6"],
      ["SEC-7", "SEC-7"],
      ["PR #8", "shepherdjerred/monorepo#8"],
      ["PR#9", "shepherdjerred/monorepo#9"],
      ["shepherdjerred/monorepo#10", "shepherdjerred/monorepo#10"],
    ]);
  });

  it.each([
    "AI-12.",
    "AI-12, then",
    "(AI-12)",
    "[AI-12]",
    '"AI-12"',
    "AI-12's",
    "AI-12: done",
    "AI-12?!",
    "AI-12...",
    "...then—AI-12—done",
    "AI-12- ",
    "AI-12(note)",
    "build/prune AI-12",
  ])("allows punctuation around a reference: %j", (text) => {
    expect(ids(text)).toEqual(["AI-12"]);
  });

  it.each([
    ["AI-1/AI-2", ["AI-1", "AI-2"]],
    ["INC-171/172 track it", ["INC-171"]],
    ["AI-1629/#6618, Velero", ["AI-1629"]],
    ["PR #1/PR #2", ["shepherdjerred/monorepo#1", "shepherdjerred/monorepo#2"]],
  ])("reads a slash-separated run: %j", (text, expected) => {
    expect(ids(text)).toEqual(expected);
  });

  it.each([
    ["other standards", "UTF-8 SHA-256 GPT-5 CVE-2026 ISO-8601 T6-1"],
    ["kinds that have no pages yet", "EXP-1 ERR-1"],
    ["longer words", "XAI-2 MAI-2 AI-2x AI-2_x _AI-2 éAI-2 AI-2é"],
    ["hyphenated words", "post-AI-2 AI-2-fix MT-2-a1 non-PR#2"],
    ["versions", "AI-2.1 AI-2.1.0 v1.AI-2 AI-2+build"],
    [
      "file paths",
      String.raw`docs/AI-2 AI-2/notes.md AI-2.md a\AI-2 AI-2\b ./AI-2`,
    ],
    ["paths that look like a run", "AI-2/3/notes AI-2/AI-3/notes.md"],
    ["addresses", "AI-2@example.com me@AI-2 %AI-2 AI-2%20"],
    ["URLs", "https://x.test/?q=(AI-2),AI-3 ssh://h/AI-4 www.x.test/(AI-5)"],
    ["fragments and queries", "page#AI-2 ?issue=AI-2"],
    ["lower case", "ai-2 fm-2 Ai-2 pr #2"],
    ["invalid numbers", `AI-0 AI-02 AI-${"1".repeat(16)}`],
    ["bare numbers", "#2 2 (#2) issue #2 PRs #2"],
    ["pull requests elsewhere", "other/repo#2 oven-sh/bun PR #2"],
    ["a run of pull requests elsewhere", "oven-sh/bun PR #2/PR #3"],
    ["a separated repository", "oven-sh/bun / PR #2"],
    ["a repository address", "https://github.com/oven-sh/bun PR #2"],
    ["a repository too long to read whole", `x/${"a".repeat(300)} PR #2`],
    ["a typed pull request slug", "PR-2"],
  ])("does not match %s", (_name, text) => {
    expect(ids(text)).toEqual([]);
  });

  it.each([
    "restart build/prune. Then PR #2",
    "shepherdjerred/monorepo PR #2",
    "(https://github.com/shepherdjerred/monorepo PR #2",
    "CI/CD PR #2",
    "origin/main PR #2",
    "the queue / PR #2",
    "a/b, c PR #2",
  ])("links a pull request here: %j", (text) => {
    expect(ids(text)).toEqual(["shepherdjerred/monorepo#2"]);
  });

  it("reads the text held before for a repository", () => {
    expect(findEntityRefs(" PR #2", { before: "oven-sh/bun" })).toEqual([]);
    expect(findEntityRefs("PR #2", { before: "oven-sh/bun " })).toEqual([]);
    expect(findEntityRefs(" PR #2", { before: "the" })).toHaveLength(1);
  });

  it("reads our own addresses only when asked", () => {
    const text =
      "https://github.com/shepherdjerred/monorepo/pull/12/files?x=AI-9 (https://tracker.tailnet-1a49.ts.net/issues/AI-3). https://tracker.tailnet-1a49.ts.net/forum/FM-4#r1 and SJ-5";
    expect(ids(text)).toEqual(["SJ-5"]);
    expect(
      findEntityRefs(text, { urls: true }).map(({ ref, start, end }) => [
        ref.id,
        text.slice(start, end),
      ]),
    ).toEqual([
      [PR_12.id, "https://github.com/shepherdjerred/monorepo/pull/12"],
      ["AI-3", "https://tracker.tailnet-1a49.ts.net/issues/AI-3"],
      ["FM-4", "https://tracker.tailnet-1a49.ts.net/forum/FM-4"],
      ["SJ-5", "SJ-5"],
    ]);
  });

  it.each([
    "https://github.com/oven-sh/bun/pull/12",
    "https://github.com/shepherdjerred/monorepo/issues/12",
    "https://github.com/shepherdjerred/monorepo/pull/12x",
    "https://evil.test/?u=https://github.com/shepherdjerred/monorepo/pull/12",
    "https://trackerxtailnet-1a49.ts.net/issues/AI-3",
    "https://tracker.tailnet-1a49.ts.net/issues/UTF-8",
    "https://tracker.tailnet-1a49.ts.net/issues/AI-3-draft",
  ])("does not read %s as ours", (text) => {
    expect(findEntityRefs(text, { urls: true })).toEqual([]);
  });

  it("resumes after a URL", () => {
    expect(ids("see https://x.test/AI-1 and AI-2")).toEqual(["AI-2"]);
  });

  it("stays linear on hostile input", () => {
    const size = 200_000;
    const inputs = [
      "AI-1/".repeat(size),
      "AI-".repeat(size),
      `AI-${"1".repeat(size)}`,
      "/".repeat(size),
      "://".repeat(size),
      "www.".repeat(size),
      "a/b ".repeat(size),
      `/${"a".repeat(size)} PR #1`,
      "PR ".repeat(size),
      "PR #1/".repeat(size),
      "shepherdjerred/monorepo".repeat(size / 10),
      " ".repeat(size),
      // The word before every match is read, so this needs that read's cap.
      "PR #1 ".repeat(size),
      "https://github.com/shepherdjerred/monorepo/pull/".repeat(size / 10),
    ];
    const started = performance.now();
    for (const input of inputs) findEntityRefs(input, { urls: true });
    // Linear work takes well under a second; quadratic would take minutes.
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

/** The path pattern a router source declares for `path`, or undefined. */
async function declaredRoute(file: string, path: string) {
  const source = await readFile(
    new URL(`../../../${file}`, import.meta.url),
    "utf8",
  );
  const segments = path.split("/");
  return [
    ...source.matchAll(
      /(?:\b(?:route|pageRoute)\(\s*|\bpath:\s*)"(?<path>\/[^"]*)"/gu,
    ),
  ]
    .map((match) => match.groups?.["path"] ?? "")
    .find((pattern) => {
      const parts = pattern.split("/");
      return (
        parts.length === segments.length &&
        parts.every(
          (part, index) => part.startsWith("$") || part === segments[index],
        )
      );
    });
}

describe("entityRefPage", () => {
  const TRACKER = "tracker/src/client/router.tsx";
  const HUB = "alert-dashboard/src/client/router.tsx";
  const HUB_SECURITY = "alert-dashboard/src/client/security-routes.tsx";

  // The router files are Turbo inputs of this test (turbo.json).
  it.each([
    {
      id: "AI-1",
      page: { app: "tracker", path: "/issues/AI-1" },
      route: [TRACKER, "/issues/$identifier"],
    },
    {
      id: "FM-1",
      page: { app: "tracker", path: "/forum/FM-1" },
      route: [TRACKER, "/forum/$identifier"],
    },
    {
      id: "INC-1",
      page: { app: "hub", path: "/incidents/INC-1" },
      route: [HUB, "/incidents/$ref"],
    },
    {
      id: "MB-1",
      page: { app: "hub", path: "/merge" },
      route: [HUB, "/merge"],
    },
    {
      id: "MT-1",
      page: { app: "hub", path: "/merge" },
      route: [HUB, "/merge"],
    },
    {
      id: "SEC-1",
      page: { app: "hub", path: "/security/findings?q=SEC-1&focus=0" },
      route: [HUB_SECURITY, "/security/findings"],
    },
  ] as const)("opens $id on a page its app serves", async (example) => {
    const { app, path } = example.page;
    const showsItem = !example.id.startsWith("M");
    const [file, route] = example.route;
    const page = entityRefPage(parse(example.id));
    expect(page).toEqual({
      app,
      path,
      url: `https://${app}.tailnet-1a49.ts.net${path}`,
      showsItem,
    });
    expect(await declaredRoute(file, new URL(page.url).pathname)).toBe(route);
  });

  it("opens a pull request in its own repository", () => {
    expect(entityRefPage(parse("PR #12"))).toEqual({
      app: null,
      path: "",
      url: "https://github.com/shepherdjerred/monorepo/pull/12",
      showsItem: true,
    });
    expect(entityRefPage(parse("oven-sh/bun#12")).url).toBe(
      "https://github.com/oven-sh/bun/pull/12",
    );
  });
});
