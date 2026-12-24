import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  MergeIdSchema,
  MergeIncidentIdSchema,
} from "@shepherdjerred/ops-model/merge.ts";
import { MergeTrainIdSchema } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  entityRefPage,
  findEntityRefs,
  parseEntityLink,
  parseEntityRef,
} from "./index.ts";

const PR_12 = { kind: "pull-request", id: "shepherdjerred/monorepo#12" };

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
    expect(parseEntityRef(id)).toEqual({ kind, id });
    expect(parseEntityRef(` ${id.toLowerCase()} `)).toEqual({ kind, id });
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
    "other/repo#12",
    `AI-${"1".repeat(16)}`,
    "https://github.com/shepherdjerred/monorepo/pull/12",
  ])("rejects %j", (value) => {
    expect(parseEntityRef(value)).toBeNull();
  });
});

describe("parseEntityLink", () => {
  it("reads the kinds and spellings Agents stores", () => {
    expect(parseEntityLink("tracker_issue", "AI-12")?.id).toBe("AI-12");
    expect(parseEntityLink("forum_post", "FM-12")?.id).toBe("FM-12");
    expect(parseEntityLink("incident", "INC-12")?.id).toBe("INC-12");
    for (const ref of [
      "shepherdjerred/monorepo#12",
      "PR#12",
      "#12",
      "12",
      "https://github.com/shepherdjerred/monorepo/pull/12",
      "https://github.com/shepherdjerred/monorepo/pull/12#discussion_r1",
    ]) {
      expect(parseEntityLink("pr", ref), ref).toEqual(PR_12);
    }
  });

  it("reads the kinds and spellings Incidents stores", () => {
    expect(parseEntityLink("pr", "5145")?.id).toBe(
      "shepherdjerred/monorepo#5145",
    );
    expect(parseEntityLink("tracker-issue", "AI-123")?.id).toBe("AI-123");
    expect(parseEntityLink("forum-thread", "FM-12")?.id).toBe("FM-12");
  });

  it("rejects what the kind does not identify", () => {
    // Two teams share the kind, so a bare number names neither issue.
    expect(parseEntityLink("tracker-issue", "12")).toBeNull();
    expect(parseEntityLink("incident", "AI-12")).toBeNull();
    expect(parseEntityLink("pr", "other/repo#12")).toBeNull();
    expect(parseEntityLink("pr", "12;alert(1)")).toBeNull();
    expect(parseEntityLink("pipeline", "12")).toBeNull();
    expect(parseEntityLink("constructor", "12")).toBeNull();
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
    ["addresses", "AI-2@example.com me@AI-2 %20AI-2 AI-2%20"],
    ["URLs", "https://x.test/?q=(AI-2),AI-3 ssh://h/AI-4 www.x.test/(AI-5)"],
    ["fragments and queries", "page#AI-2 ?issue=AI-2"],
    ["lower case", "ai-2 fm-2 Ai-2 pr #2"],
    ["invalid numbers", `AI-0 AI-02 AI-${"1".repeat(16)}`],
    ["bare numbers", "#2 2 (#2) issue #2 PRs #2"],
    ["pull requests elsewhere", "other/repo#2 oven-sh/bun PR #2"],
    ["a typed pull request slug", "PR-2"],
  ])("does not match %s", (_name, text) => {
    expect(ids(text)).toEqual([]);
  });

  it("takes a slash that ends the last sentence for no repository", () => {
    expect(ids("restart build/prune. PR #2")).toEqual([
      "shepherdjerred/monorepo#2",
    ]);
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
    ];
    const started = performance.now();
    for (const input of inputs) findEntityRefs(input);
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
      page: { app: "hub", path: "/security/findings?q=SEC-1" },
      route: [HUB_SECURITY, "/security/findings"],
    },
  ] as const)("opens $id on a page its app serves", async (example) => {
    const { app, path } = example.page;
    const [file, route] = example.route;
    const ref = parseEntityRef(example.id);
    if (ref === null) throw new Error(`${example.id} did not parse`);
    const page = entityRefPage(ref);
    expect(page).toEqual({
      app,
      path,
      url: `https://${app}.tailnet-1a49.ts.net${path}`,
    });
    expect(await declaredRoute(file, new URL(page.url).pathname)).toBe(route);
  });

  it("opens a pull request on GitHub", () => {
    const ref = parseEntityRef("PR #12");
    if (ref === null) throw new Error("PR #12 did not parse");
    expect(entityRefPage(ref)).toEqual({
      app: null,
      path: "",
      url: "https://github.com/shepherdjerred/monorepo/pull/12",
    });
  });
});
