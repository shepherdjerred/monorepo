import { SERVICE_CATALOG } from "@shepherdjerred/ops-model/catalog.ts";
import type { SnapshotResponse } from "@shepherdjerred/ops-model/snapshot.ts";
import { describe, expect, test } from "vitest";

import {
  buildPeriodicElements,
  buildValleySegments,
  categoryCounts,
  colToTrack,
  elementMatchesFilter,
} from "./periodic-table-model.ts";
import { PERIODIC_ELEMENT_SPECS } from "./periodic-table-specs.ts";

function makeSnapshot(
  signals: SnapshotResponse["sections"][number]["signals"],
): SnapshotResponse {
  return {
    schemaVersion: 1,
    generatedAt: "2026-12-29T17:00:00.000Z",
    severity: "warning",
    summary: "Test snapshot",
    sources: [],
    sections: [
      {
        id: "platform",
        title: "Platform",
        severity: "warning",
        summary: "Test section",
        sources: ["argocd"],
        metrics: [],
        signals,
      },
    ],
    stale: false,
    ageMs: 1000,
    receivedAt: "2026-12-29T17:00:01.000Z",
    newSignalIds: [],
  };
}

describe("periodic-table-model", () => {
  test("maps every service in SERVICE_CATALOG with unique symbol, atomic number, grid cell, and short label", () => {
    const elements = buildPeriodicElements(undefined);
    expect(elements).toHaveLength(SERVICE_CATALOG.services.length);

    const symbols = new Set<string>();
    const atomicNumbers = new Set<number>();
    const cells = new Set<string>();

    for (const element of elements) {
      expect(PERIODIC_ELEMENT_SPECS[element.service.id]).toBeDefined();
      expect(symbols.has(element.symbol)).toBe(false);
      symbols.add(element.symbol);

      expect(atomicNumbers.has(element.atomicNumber)).toBe(false);
      atomicNumbers.add(element.atomicNumber);

      const cellKey =
        element.placement.kind === "main"
          ? `main:${String(element.placement.col)}:${String(element.placement.row)}`
          : `detached:${String(element.placement.detachedRow)}:${String(element.placement.col)}`;
      expect(cells.has(cellKey)).toBe(false);
      cells.add(cellKey);

      expect(element.shortName).not.toContain("...");
      expect(element.shortName).not.toContain("…");
      expect(element.shortName.length).toBeLessThanOrEqual(14);
      expect(element.toolkitCommand.startsWith("toolkit ")).toBe(true);
    }
  });

  test("maps logical columns 1..13 across the 2 zone gutters", () => {
    expect(colToTrack(1)).toBe(1);
    expect(colToTrack(4)).toBe(4);
    expect(colToTrack(5)).toBe(6);
    expect(colToTrack(10)).toBe(11);
    expect(colToTrack(11)).toBe(13);
    expect(colToTrack(13)).toBe(15);
  });

  test("computes live severities, valley segments, and category counts from snapshot signals", () => {
    const snapshot = makeSnapshot([
      {
        id: "sig-te",
        source: "bugsink",
        section: "errors",
        service: "test-engine",
        kind: "error-spike",
        severity: "error",
        needsMe: true,
        title: "Flake spike on verify tier",
        attributes: {},
        links: [],
      },
      {
        id: "sig-dl",
        source: "argocd",
        section: "delivery",
        service: "delivery",
        kind: "approval",
        severity: "warning",
        needsMe: true,
        title: "1 pending prod approval",
        attributes: {},
        links: [],
      },
      {
        id: "sig-ex",
        source: "experiments",
        section: "work",
        service: "experiments",
        kind: "review",
        severity: "info",
        needsMe: true,
        title: "Experiment due for review",
        attributes: {},
        links: [],
      },
    ]);

    const elements = buildPeriodicElements(snapshot);
    const counts = categoryCounts(elements);
    expect(counts).toEqual({
      all: SERVICE_CATALOG.services.length,
      console: 15,
      product: 17,
      storm: 5,
      platform: 12,
    });

    const te = elements.find((item) => item.service.id === "test-engine");
    expect(te?.severity).toBe("error");
    expect(te?.summaryNote).toBe("Flake spike on verify tier");

    const valley = buildValleySegments(elements);
    expect(valley.find((seg) => seg.severity === "error")).toMatchObject({
      count: 1,
      symbols: ["Te"],
    });
    expect(valley.find((seg) => seg.severity === "warning")).toMatchObject({
      count: 1,
      symbols: ["Dl"],
    });
    expect(valley.find((seg) => seg.severity === "info")).toMatchObject({
      count: 1,
      symbols: ["Ex"],
    });
    expect(valley.find((seg) => seg.severity === "ok")?.count).toBe(
      SERVICE_CATALOG.services.length - 3,
    );
    expect(valley.find((seg) => seg.severity === "unknown")).toBeUndefined();
  });

  test("filters elements by query, category, and severity", () => {
    const snapshot = makeSnapshot([
      {
        id: "sig-ci",
        source: "ci",
        section: "delivery",
        service: "ci",
        kind: "queue",
        severity: "warning",
        needsMe: false,
        title: "Queue depth 7 waiting on buildkitd",
        attributes: {},
        links: [],
      },
    ]);
    const elements = buildPeriodicElements(snapshot);

    const bySymbol = elements.filter((el) =>
      elementMatchesFilter(el, {
        query: "Te",
        category: "console",
        severity: null,
      }),
    );
    expect(bySymbol.some((el) => el.service.id === "test-engine")).toBe(true);

    const byWarn = elements.filter((el) =>
      elementMatchesFilter(el, {
        query: "",
        category: "all",
        severity: "warning",
      }),
    );
    expect(byWarn.map((el) => el.service.id)).toEqual(["ci"]);
  });
});
