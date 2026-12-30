import { describe, expect, test } from "vitest";
import {
  entityRefToExperimentLink,
  entityRefToIncidentLink,
  resolveEntityLink,
} from "./index.ts";

describe("entityRefToIncidentLink", () => {
  test.each([
    [
      "AI-123",
      {
        kind: "tracker-issue",
        ref: "AI-123",
        url: "https://tracker.tailnet-1a49.ts.net/issues/AI-123",
      },
    ],
    [
      "sj-42",
      {
        kind: "tracker-issue",
        ref: "SJ-42",
        url: "https://tracker.tailnet-1a49.ts.net/issues/SJ-42",
      },
    ],
    [
      "FM-1125",
      {
        kind: "forum-thread",
        ref: "FM-1125",
        url: "https://tracker.tailnet-1a49.ts.net/forum/FM-1125",
      },
    ],
    [
      "PR-7895",
      {
        kind: "pr",
        ref: "7895",
        url: "https://github.com/shepherdjerred/monorepo/pull/7895",
      },
    ],
    [
      "PR #7895",
      {
        kind: "pr",
        ref: "7895",
        url: "https://github.com/shepherdjerred/monorepo/pull/7895",
      },
    ],
    [
      "oven-sh/bun#42",
      {
        kind: "pr",
        ref: "oven-sh/bun#42",
        url: "https://github.com/oven-sh/bun/pull/42",
      },
    ],
    [
      "INC-45",
      {
        kind: "url",
        ref: "INC-45",
        url: "https://hub.tailnet-1a49.ts.net/incidents/INC-45",
      },
    ],
    [
      "EXP-7",
      {
        kind: "url",
        ref: "EXP-7",
        url: "https://hub.tailnet-1a49.ts.net/experiments/EXP-7",
      },
    ],
    [
      "ERR-9",
      {
        kind: "url",
        ref: "ERR-9",
        url: "https://errors.tailnet-1a49.ts.net/issues/ERR-9",
      },
    ],
    [
      "SEC-3",
      {
        kind: "url",
        ref: "SEC-3",
        url: "https://hub.tailnet-1a49.ts.net/security/findings?q=SEC-3&focus=0",
      },
    ],
    [
      "MB-1216",
      {
        kind: "url",
        ref: "MB-1216",
        url: "https://hub.tailnet-1a49.ts.net/merge",
      },
    ],
    [
      "go/foo",
      {
        kind: "url",
        ref: "go/foo",
        url: "https://go.tailnet-1a49.ts.net/foo",
      },
    ],
  ])("maps %s to canonical IncidentLinkInput", (input, expected) => {
    expect(entityRefToIncidentLink(input)).toEqual(expected);
  });

  test.each([
    "",
    "5144",
    "#5144",
    "SHA-256",
    "go/",
    "go/../etc",
    "go/foo/",
    "pr=5144",
  ])("returns null for non-entity ref %j", (input) => {
    expect(entityRefToIncidentLink(input)).toBeNull();
  });
});

describe("entityRefToExperimentLink", () => {
  test("maps tracker issues to tracker links", () => {
    expect(entityRefToExperimentLink("ai-123")).toEqual({
      kind: "tracker",
      issue: "AI-123",
    });
    expect(entityRefToExperimentLink("SJ-42")).toEqual({
      kind: "tracker",
      issue: "SJ-42",
    });
  });

  test("maps non-tracker entity refs to URL links with canonical label and URL", () => {
    expect(entityRefToExperimentLink("INC-45")).toEqual({
      kind: "url",
      label: "INC-45",
      url: "https://hub.tailnet-1a49.ts.net/incidents/INC-45",
    });
    expect(entityRefToExperimentLink("PR-7895")).toEqual({
      kind: "url",
      label: "PR #7895",
      url: "https://github.com/shepherdjerred/monorepo/pull/7895",
    });
    expect(entityRefToExperimentLink("FM-1125")).toEqual({
      kind: "url",
      label: "FM-1125",
      url: "https://tracker.tailnet-1a49.ts.net/forum/FM-1125",
    });
    expect(entityRefToExperimentLink("EXP-7")).toEqual({
      kind: "url",
      label: "EXP-7",
      url: "https://hub.tailnet-1a49.ts.net/experiments/EXP-7",
    });
    expect(entityRefToExperimentLink("ERR-9")).toEqual({
      kind: "url",
      label: "ERR-9",
      url: "https://errors.tailnet-1a49.ts.net/issues/ERR-9",
    });
    expect(entityRefToExperimentLink("SEC-3")).toEqual({
      kind: "url",
      label: "SEC-3",
      url: "https://hub.tailnet-1a49.ts.net/security/findings?q=SEC-3&focus=0",
    });
    expect(entityRefToExperimentLink("MB-1216")).toEqual({
      kind: "url",
      label: "MB-1216",
      url: "https://hub.tailnet-1a49.ts.net/merge",
    });
    expect(entityRefToExperimentLink("go/foo")).toEqual({
      kind: "url",
      label: "go/foo",
      url: "https://go.tailnet-1a49.ts.net/foo",
    });
  });

  test("honors labelOverride for URL links", () => {
    expect(entityRefToExperimentLink("INC-45", "Storage outage")).toEqual({
      kind: "url",
      label: "Storage outage",
      url: "https://hub.tailnet-1a49.ts.net/incidents/INC-45",
    });
  });

  test("returns null for invalid refs", () => {
    expect(resolveEntityLink("not-an-entity")).toBeNull();
    expect(entityRefToExperimentLink("not-an-entity")).toBeNull();
  });
});
