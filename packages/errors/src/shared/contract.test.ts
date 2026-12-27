import { describe, expect, it } from "vitest";
import {
  BulkUpdateIssuesInputSchema,
  CreateProjectInputSchema,
  CreateTrackerIssueInputSchema,
  DEFAULT_PUBLIC_INGEST_HOST,
  IssueListQuerySchema,
  UpdateIssueStateInputSchema,
  buildProjectDsn,
} from "./contract.ts";
import {
  IssueIdentifierSchema,
  IssueRefSchema,
  formatIssueIdentifier,
  parseIssueIdentifier,
} from "./issue-identifier.ts";

describe("errors shared wire contracts", () => {
  it("formats public DSNs on logging.sjer.red and custom origins", () => {
    expect(buildProjectDsn("337945d2208840dca4a573be311a1bbb", 1)).toBe(
      "https://337945d2208840dca4a573be311a1bbb@logging.sjer.red/1",
    );
    expect(
      buildProjectDsn(
        "b8bedd02e8cf416692a4b550ab76bfc1",
        17,
        "https://bugsink.sjer.red/extra?ignored=1",
      ),
    ).toBe("https://b8bedd02e8cf416692a4b550ab76bfc1@bugsink.sjer.red/17");
    expect(DEFAULT_PUBLIC_INGEST_HOST).toBe("https://logging.sjer.red");
  });

  it("applies defaults on query, project creation, and Tracker triage schemas", () => {
    expect(IssueListQuerySchema.parse({})).toEqual({
      sort: "last_seen",
      order: "desc",
      limit: 50,
    });
    expect(CreateProjectInputSchema.parse({ name: "  New App  " })).toEqual({
      name: "New App",
      alertOnNewIssue: true,
      alertOnRegression: true,
      retentionMaxEvents: 200,
    });
    expect(CreateTrackerIssueInputSchema.parse({})).toEqual({
      urgency: "medium",
      impact: "medium",
      effort: "s",
    });
  });

  it("validates issue state transitions and rejects invalid slugs or limits", () => {
    expect(
      UpdateIssueStateInputSchema.parse({
        state: "RESOLVED_NEXT_RELEASE",
        resolvedInRelease: "1.2.3",
        expectedRevision: 3,
      }),
    ).toEqual({
      state: "RESOLVED_NEXT_RELEASE",
      resolvedInRelease: "1.2.3",
      expectedRevision: 3,
    });
    expect(() =>
      CreateProjectInputSchema.parse({
        name: "Bad",
        slug: "UPPERCASE SLUG!",
      }),
    ).toThrow();
    expect(() => IssueListQuerySchema.parse({ limit: 5000 })).toThrow();
  });

  it("formats and parses ERR-N short issue identifiers case-insensitively", () => {
    expect(formatIssueIdentifier(1)).toBe("ERR-1");
    expect(formatIssueIdentifier(42)).toBe("ERR-42");

    expect(parseIssueIdentifier("ERR-1")).toBe(1);
    expect(parseIssueIdentifier("err-42")).toBe(42);
    expect(parseIssueIdentifier("  Err-123  ")).toBe(123);

    for (const bad of [
      "",
      "ERR-0",
      "ERR-01",
      "ERR--5",
      "ERR-abc",
      "AI-42",
      "42",
    ]) {
      expect(parseIssueIdentifier(bad)).toBeNull();
    }

    expect(IssueIdentifierSchema.parse("ERR-42")).toBe("ERR-42");
    expect(() => IssueIdentifierSchema.parse("err-42")).toThrow();

    const uuid = "11111111-1111-4111-8111-111111111111";
    expect(IssueRefSchema.parse(uuid)).toBe(uuid);
    expect(IssueRefSchema.parse("ERR-42")).toBe("ERR-42");
    expect(IssueRefSchema.parse("err-42")).toBe("err-42");
    expect(() => IssueRefSchema.parse("not-an-issue")).toThrow();

    expect(
      BulkUpdateIssuesInputSchema.parse({
        ids: [uuid, "ERR-42", "err-7"],
        state: "MUTED",
      }),
    ).toEqual({
      ids: [uuid, "ERR-42", "err-7"],
      state: "MUTED",
    });
  });
});
