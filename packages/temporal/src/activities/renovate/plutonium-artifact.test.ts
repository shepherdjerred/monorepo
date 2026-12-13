import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  isRenovateUpdateEligible,
  RenovateRankingSnapshotSchema,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { hasManualOnlyTarget } from "./manual-only.ts";
import { candidatesForDispatch } from "./dispatch-state.ts";
import {
  checkPlutoniumArtifact,
  mergeArtifactCheck,
  retainStaleArtifactReminder,
} from "./plutonium-artifact.ts";

const URL = "https://cdn.plutonium.pw/updater/plutonium.exe";
const CONTENT = "official updater fixture";
const SHA = createHash("sha256").update(CONTENT).digest("hex");
const roots: string[] = [];

async function checkout(pin: { bytes: number; sha256: string }) {
  const root = await mkdtemp(path.join(tmpdir(), "plutonium-check-"));
  roots.push(root);
  const dir = path.join(root, "packages/glitter-boys-launcher");
  await mkdir(dir, { recursive: true });
  await Bun.write(
    path.join(dir, "catalog.json"),
    JSON.stringify({
      plutonium: { url: URL, ...pin },
    }),
  );
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("Plutonium updater artifact check", () => {
  test("compares the actual body with the checked-out catalog", async () => {
    const root = await checkout({ bytes: CONTENT.length, sha256: SHA });
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(CONTENT)));
    expect(await checkPlutoniumArtifact(root, { fetchImpl })).toEqual({
      status: "matched",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      URL,
      expect.objectContaining({ redirect: "error" }),
    );
  });

  test("produces stable, strictly manual reminders for a changed digest or size", async () => {
    const root = await checkout({
      bytes: CONTENT.length + 1,
      sha256: "0".repeat(64),
    });
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(CONTENT)));
    const first = await checkPlutoniumArtifact(root, { fetchImpl });
    const second = await checkPlutoniumArtifact(root, { fetchImpl });
    expect(first).toEqual(second);
    expect(first.status).toBe("changed");
    if (first.status !== "changed")
      throw new Error("Expected a changed artifact");
    expect(first.candidate.targets[0]).toMatchObject({
      currentDigest: "0".repeat(64),
      digest: SHA,
    });
    expect(first.candidate.targets[0]?.targetValue).toContain(
      `${String(CONTENT.length)} bytes`,
    );
    expect(first.candidate.ecosystem).toBe("artifact digest check");
    expect(hasManualOnlyTarget(first.candidate)).toBe(true);
    expect(isRenovateUpdateEligible(first.candidate, Date.now())).toBe(false);
    const merged = mergeArtifactCheck(
      {
        scannedAt: "2026-12-03T00:00:00.000Z",
        baseSha: "a".repeat(40),
        coverage: "complete",
        warnings: [],
        candidates: [],
      },
      first,
    );
    expect(RenovateRankingSnapshotSchema.parse(merged).candidates).toEqual([
      first.candidate,
    ]);
    const misleadingReady = {
      ...first.candidate,
      blockers: [],
      effort: "s" as const,
      bake: { state: "ready" as const, eligibleAt: null, reason: "fixture" },
    };
    expect(
      candidatesForDispatch(
        { ...merged, candidates: [misleadingReady] },
        { value: { dispositions: {}, publications: {} } },
        Date.now(),
      ),
    ).toEqual([]);

    const sizeOnly = await checkout({ bytes: CONTENT.length + 1, sha256: SHA });
    const sizeResult = await checkPlutoniumArtifact(sizeOnly, { fetchImpl });
    expect(sizeResult.status).toBe("changed");
  });

  test("treats HTTP failures, empty bodies and oversized streams as unavailable", async () => {
    const root = await checkout({ bytes: CONTENT.length, sha256: SHA });
    for (const response of [
      new Response(null, { status: 503 }),
      new Response(""),
      new Response("x", {
        headers: { "content-length": String(64 * 1024 * 1024 + 1) },
      }),
    ]) {
      const fetchImpl = vi.fn(() => Promise.resolve(response));
      const result = await checkPlutoniumArtifact(root, { fetchImpl });
      expect(result.status).toBe("unavailable");
    }
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ === 65) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(oversized)));
    const result = await checkPlutoniumArtifact(root, { fetchImpl });
    expect(result.status).toBe("unavailable");
  });

  test("marks a successful Renovate snapshot partial when the artifact lookup fails", () => {
    const snapshot = {
      scannedAt: "2026-12-03T00:00:00.000Z",
      baseSha: "a".repeat(40),
      coverage: "complete" as const,
      warnings: [],
      candidates: [],
    };
    const merged = mergeArtifactCheck(snapshot, {
      status: "unavailable",
      warning: "Artifact lookup failed.",
      pinned: { bytes: CONTENT.length, sha256: SHA },
    });
    expect(merged.coverage).toBe("partial");
    expect(merged.warnings).toEqual(["Artifact lookup failed."]);
  });
});

describe("stale artifact reminder", () => {
  test("retains a stale observation across outages and reconciles the current catalog", async () => {
    const initial = await checkout({
      bytes: CONTENT.length + 1,
      sha256: "0".repeat(64),
    });
    const changed = await checkPlutoniumArtifact(initial, {
      fetchImpl: () => Promise.resolve(new Response(CONTENT)),
    });
    if (changed.status !== "changed")
      throw new Error("Expected a changed artifact");
    const snapshot = {
      scannedAt: "2026-12-03T00:00:00.000Z",
      baseSha: "a".repeat(40),
      coverage: "complete" as const,
      warnings: [],
      candidates: [],
    };
    const previous = mergeArtifactCheck(snapshot, changed);
    const unavailable = await checkPlutoniumArtifact(initial, {
      fetchImpl: () => Promise.reject(new Error("offline")),
    });
    if (unavailable.status !== "unavailable")
      throw new Error("Expected an outage");
    const current = {
      ...snapshot,
      scannedAt: "2026-12-04T00:00:00.000Z",
      baseSha: "b".repeat(40),
    };
    const partial = mergeArtifactCheck(current, unavailable);
    expect(
      retainStaleArtifactReminder(partial, unavailable, undefined).candidates,
    ).toEqual([]);
    const retained = retainStaleArtifactReminder(
      partial,
      unavailable,
      previous,
    );
    expect(retained.baseSha).toBe(current.baseSha);
    expect(retained.coverage).toBe("partial");
    expect(retained.candidates).toHaveLength(1);
    expect(retained.candidates[0]?.rationale).toContain("stale");
    expect(retained.candidates[0]?.targets[0]?.digest).toBe(SHA);
    expect(hasManualOnlyTarget(retained.candidates[0]!)).toBe(true);
    expect(RenovateRankingSnapshotSchema.parse(retained)).toEqual(retained);
    expect(
      retainStaleArtifactReminder(partial, unavailable, retained).candidates,
    ).toHaveLength(1);

    const updatedPin = { bytes: CONTENT.length + 2, sha256: "1".repeat(64) };
    const different = retainStaleArtifactReminder(
      partial,
      { ...unavailable, pinned: updatedPin },
      previous,
    );
    expect(different.candidates[0]?.targets[0]).toMatchObject({
      currentDigest: updatedPin.sha256,
      currentValue: `${updatedPin.sha256} (${String(updatedPin.bytes)} bytes)`,
      digest: SHA,
    });
    expect(different.candidates[0]?.id).not.toBe(changed.candidate.id);

    const resolved = retainStaleArtifactReminder(
      partial,
      {
        ...unavailable,
        pinned: { bytes: CONTENT.length, sha256: SHA },
      },
      previous,
    );
    expect(resolved.candidates).toEqual([]);
    const sameHashWrongSize = retainStaleArtifactReminder(
      partial,
      {
        ...unavailable,
        pinned: { bytes: CONTENT.length + 1, sha256: SHA },
      },
      previous,
    );
    expect(sameHashWrongSize.candidates).toHaveLength(1);
  });

  test("propagates cancellation and rejects invalid catalog data", async () => {
    const root = await checkout({ bytes: CONTENT.length, sha256: SHA });
    const controller = new AbortController();
    controller.abort();
    await expect(
      checkPlutoniumArtifact(root, { signal: controller.signal }),
    ).rejects.toThrow();
    const inflight = new AbortController();
    const fetchImpl = vi.fn((_url: string, init: RequestInit) => {
      inflight.abort();
      init.signal?.throwIfAborted();
      return Promise.resolve(new Response(CONTENT));
    });
    await expect(
      checkPlutoniumArtifact(root, {
        signal: inflight.signal,
        fetchImpl,
      }),
    ).rejects.toThrow();
    const invalid = await checkout({ bytes: CONTENT.length, sha256: "bad" });
    await expect(checkPlutoniumArtifact(invalid)).rejects.toThrow();
  });
});
