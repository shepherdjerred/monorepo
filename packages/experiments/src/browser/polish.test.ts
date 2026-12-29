import { describe, expect, it, vi } from "vitest";

import type { ExperimentSummary } from "@shepherdjerred/experiments/contract";
import { formDrafts } from "./form-drafts.tsx";
import { experimentStatusLabel } from "./presentation.tsx";
import { experimentShortcuts } from "./shortcuts.ts";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function memoryStorage(): DraftStorage & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function keyEvent(key: string) {
  return {
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
  };
}

function makeSummary(
  overrides: Partial<ExperimentSummary> = {},
): ExperimentSummary {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    revision: 1,
    title: "Test experiment",
    owner: "jerred",
    status: "running",
    reviewDate: "2026-12-31",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    startedAt: "2026-12-01T00:00:00Z",
    decidedAt: null,
    isDue: false,
    decision: null,
    ...overrides,
  };
}

describe("experiments console polish", () => {
  it("builds toolkit experiments show commands preferring EXP-N over UUID", () => {
    expect(
      experimentShortcuts.showCommand({
        id: "00000000-0000-4000-8000-000000000001",
        identifier: "EXP-42",
      }),
    ).toBe("toolkit experiments show EXP-42");

    expect(
      experimentShortcuts.showCommand({
        id: "00000000-0000-4000-8000-000000000001",
      }),
    ).toBe("toolkit experiments show 00000000-0000-4000-8000-000000000001");
  });

  it("registers global shortcuts on per-shell registries and cleans up on unregister", () => {
    const registry = experimentShortcuts.createRegistry();
    const navigate = vi.fn();
    const focusSearch = vi.fn();
    const openShortcuts = vi.fn();

    const cleanup = experimentShortcuts.register(registry, {
      navigate,
      focusSearch,
      openShortcuts,
    });

    const bindings = registry.active();
    expect(bindings.map((entry) => entry.keys)).toEqual([
      "g a",
      "g d",
      "g r",
      "g f",
      "n",
      "j",
      "k",
      "Enter",
      "/",
      "Mod+K",
      "?",
    ]);
    expect(registry.sheet().map((entry) => entry.group)).toEqual([
      "Navigation",
      "List",
      "General",
    ]);

    registry.handleKeyDown(keyEvent("g"));
    registry.handleKeyDown(keyEvent("d"));
    registry.handleKeyDown(keyEvent("n"));
    registry.handleKeyDown(keyEvent("/"));
    registry.handleKeyDown(keyEvent("?"));

    expect(navigate).toHaveBeenCalledWith("/experiments?view=due");
    expect(navigate).toHaveBeenCalledWith("/experiments/new");
    expect(focusSearch).toHaveBeenCalledTimes(1);
    expect(openShortcuts).toHaveBeenCalledTimes(1);

    cleanup();
    expect(registry.active()).toEqual([]);
  });

  it("persists, restores, and clears sessionStorage form drafts", () => {
    const storage = memoryStorage();
    const newKey = formDrafts.draftKey();
    const editKey = formDrafts.draftKey("exp-1");
    const evidenceKey = formDrafts.actionKey("exp-1", "evidence");
    const reviewKey = formDrafts.actionKey("exp-1", "review");

    expect(newKey).toBe("experiments.draft.new");
    expect(editKey).toBe("experiments.draft.edit.exp-1");
    expect(evidenceKey).toBe("experiments.draft.evidence.exp-1");
    expect(reviewKey).toBe("experiments.draft.review.exp-1");

    formDrafts.write(
      newKey,
      { title: "Cache warmups", owner: "jerred" },
      { title: "", owner: "" },
      storage,
    );
    expect(formDrafts.read(newKey, storage)).toEqual({
      title: "Cache warmups",
      owner: "jerred",
    });

    // Matching baseline removes the stored draft.
    formDrafts.write(
      newKey,
      { title: "", owner: "" },
      { title: "", owner: "" },
      storage,
    );
    expect(formDrafts.read(newKey, storage)).toBeUndefined();
    expect(storage.data.has(newKey)).toBe(false);

    // Explicit clear removes saved evidence/review drafts.
    formDrafts.write(evidenceKey, { note: "Latency dropped 18%" }, {}, storage);
    expect(formDrafts.read(evidenceKey, storage)).toEqual({
      note: "Latency dropped 18%",
    });
    formDrafts.clear(evidenceKey, storage);
    expect(formDrafts.read(evidenceKey, storage)).toBeUndefined();
  });

  it("drops corrupt JSON and handles restricted storage without throwing", () => {
    const storage = memoryStorage();
    storage.data.set("experiments.draft.new", "{not-json");
    expect(formDrafts.read("experiments.draft.new", storage)).toBeUndefined();
    expect(storage.data.has("experiments.draft.new")).toBe(false);

    const throwing: DraftStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(formDrafts.read("experiments.draft.new", throwing)).toBeUndefined();
    expect(() => {
      formDrafts.write("experiments.draft.new", { title: "x" }, {}, throwing);
      formDrafts.clear("experiments.draft.new", throwing);
    }).not.toThrow();
  });

  it("formats status labels consistently for table sorting and export", () => {
    expect(experimentStatusLabel(makeSummary({ isDue: true }))).toBe(
      "Review due",
    );
    expect(
      experimentStatusLabel(
        makeSummary({ status: "decided", decision: "keep" }),
      ),
    ).toBe("Keep");
    expect(experimentStatusLabel(makeSummary({ status: "discarded" }))).toBe(
      "Discarded",
    );
    expect(experimentStatusLabel(makeSummary({ status: "draft" }))).toBe(
      "Draft",
    );
    expect(experimentStatusLabel(makeSummary({ status: "running" }))).toBe(
      "Running",
    );
  });
});
