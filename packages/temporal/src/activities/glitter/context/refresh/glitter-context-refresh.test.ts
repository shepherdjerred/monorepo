import { describe, expect, test } from "vitest";
import { loadSyntheticGlitterContext } from "@shepherdjerred/glitter-context/fixtures";
import { GlitterContextRefreshInputSchema } from "./glitter-context-refresh.ts";
import {
  diffGlitterContextBundles,
  loadGlitterContextFromCorpusStore,
  publishGlitterContextToCorpusStore,
} from "#activities/glitter/context/glitter-context-s3-store.ts";
import { memoryStore } from "#activities/discord-archive/testing/memory-store.ts";
import { isAllowedGlitterContextRefreshPath } from "./glitter-context-refresh-paths.ts";
import { shouldFailRefreshRun } from "./glitter-context-refresh-state.ts";
import {
  glitterContextProposalChecksum,
  glitterContextRunIdentity,
} from "./glitter-context-refresh-identity.ts";

describe("Glitter context proposal checksum", () => {
  test("is stable across changed-file ordering and changes with file bytes", () => {
    const first = glitterContextProposalChecksum([
      { path: "b.json", bytes: new TextEncoder().encode("two") },
      { path: "a.json", bytes: new TextEncoder().encode("one") },
    ]);
    const reordered = glitterContextProposalChecksum([
      { path: "a.json", bytes: new TextEncoder().encode("one") },
      { path: "b.json", bytes: new TextEncoder().encode("two") },
    ]);
    const changed = glitterContextProposalChecksum([
      { path: "a.json", bytes: new TextEncoder().encode("changed") },
      { path: "b.json", bytes: new TextEncoder().encode("two") },
    ]);

    expect(first).toBe(reordered);
    expect(changed).not.toBe(first);
  });

  test("distinguishes a deletion from an empty file", () => {
    expect(
      glitterContextProposalChecksum([{ path: "a.json", bytes: null }]),
    ).not.toBe(
      glitterContextProposalChecksum([
        { path: "a.json", bytes: new Uint8Array() },
      ]),
    );
  });
});

describe("Glitter context activity retry identity", () => {
  test("derives a stable snapshot version and prefix from the workflow run ID", () => {
    const runId = "00000000-0000-4000-8000-000000000123";

    expect(glitterContextRunIdentity(runId)).toEqual(
      glitterContextRunIdentity(runId),
    );
    expect(glitterContextRunIdentity(runId)).toEqual({
      runId,
      snapshotVersion: runId,
      snapshotPrefix: `context/snapshots/${runId}`,
    });
  });
});

describe("Glitter context snapshot pin input", () => {
  test("requires a complete immutable snapshot identity", () => {
    const snapshotId = "00000000-0000-4000-8000-000000000001";
    const snapshotSha256 = "a".repeat(64);

    expect(
      GlitterContextRefreshInputSchema.parse({
        dryRun: true,
        snapshot: { snapshotId, snapshotSha256 },
      }),
    ).toEqual({
      dryRun: true,
      maxEstimatedCostUsd: 10,
      snapshot: { snapshotId, snapshotSha256 },
    });
    expect(() =>
      GlitterContextRefreshInputSchema.parse({
        dryRun: true,
        snapshot: { snapshotId },
      }),
    ).toThrow();
    expect(() =>
      GlitterContextRefreshInputSchema.parse({
        dryRun: true,
        snapshot: { snapshotSha256 },
      }),
    ).toThrow();
  });
});

describe("Glitter refresh run outcome", () => {
  test("ships a partial refresh but fails when nobody was refreshed", () => {
    expect(shouldFailRefreshRun({ candidateCount: 3, refreshedCount: 2 })).toBe(
      false,
    );
    expect(shouldFailRefreshRun({ candidateCount: 3, refreshedCount: 0 })).toBe(
      true,
    );
    expect(shouldFailRefreshRun({ candidateCount: 0, refreshedCount: 0 })).toBe(
      false,
    );
  });
});

describe("Glitter context S3 diff, allowlist, and store round-trip", () => {
  test("allows only generation state, relationships, and style cards to change", async () => {
    expect(isAllowedGlitterContextRefreshPath("generation-state.json")).toBe(
      true,
    );
    expect(isAllowedGlitterContextRefreshPath("relationships.json")).toBe(true);
    expect(
      isAllowedGlitterContextRefreshPath("style-cards/alice_style.json"),
    ).toBe(true);
    expect(isAllowedGlitterContextRefreshPath("people.json")).toBe(false);
    expect(isAllowedGlitterContextRefreshPath("lore.json")).toBe(false);
    expect(
      isAllowedGlitterContextRefreshPath("packages/temporal/package.json"),
    ).toBe(false);

    const fixture = await loadSyntheticGlitterContext();
    const before = {
      peopleDocument: fixture.peopleDocument,
      relationshipsDocument: fixture.relationshipsDocument,
      loreDocument: fixture.loreDocument,
      generationStateDocument: fixture.generationStateDocument,
      styleCards: fixture.styleCards,
    };
    const noDiff = diffGlitterContextBundles(before, before);
    expect(noDiff.changedFiles).toEqual([]);

    const withStateUpdate = {
      ...before,
      generationStateDocument: {
        ...fixture.generationStateDocument,
        relationshipRefreshedAt: "2026-12-30T00:00:00.000Z",
      },
    };
    const diff = diffGlitterContextBundles(before, withStateUpdate);
    expect(diff.changedFiles).toEqual(["generation-state.json"]);
    expect(diff.proposalSha256).not.toBe(noDiff.proposalSha256);

    const withLoreMutation = {
      ...before,
      loreDocument: {
        ...fixture.loreDocument,
        historyMarkdown: "# Tampered lore\n",
      },
    };
    expect(() => diffGlitterContextBundles(before, withLoreMutation)).toThrow(
      "disallowed path: lore.json",
    );
  });

  test("publishes validated refreshes to private S3 snapshots + current and reads them back", async () => {
    const fixture = await loadSyntheticGlitterContext();
    const backing = memoryStore("glitter");
    const runId = "00000000-0000-4000-8000-000000000456";

    const published = await publishGlitterContextToCorpusStore({
      store: backing.store,
      bundle: {
        peopleDocument: fixture.peopleDocument,
        relationshipsDocument: fixture.relationshipsDocument,
        loreDocument: fixture.loreDocument,
        generationStateDocument: fixture.generationStateDocument,
        styleCards: fixture.styleCards,
      },
      version: runId,
      uploadedAt: "2026-12-30T00:00:00.000Z",
      source: "temporal-glitter-context-refresh",
    });

    expect(published.snapshotPrefix).toBe(`context/snapshots/${runId}`);
    expect(published.currentPrefix).toBe("context/current");

    const loaded = await loadGlitterContextFromCorpusStore(backing.store);
    expect(loaded.manifest.version).toBe(runId);
    expect(loaded.listStyleCardNames()).toEqual(["alice", "bob"]);
    expect(loaded.people).toEqual(fixture.people);
  });
});
