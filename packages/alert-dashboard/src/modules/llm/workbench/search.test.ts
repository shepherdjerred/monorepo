import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import {
  TOTALS_FILTERS,
  aliasSelection,
  applicableFilters,
  hostSelection,
  llmWorkbenchSearch,
  keySelection,
  modelSelection,
  parseSelection,
  rangeDays,
  sessionSelection,
  traceSelection,
} from "./search.ts";

describe("the shared URL state", () => {
  it("drops values that no filter knows", () => {
    expect(
      llmWorkbenchSearch({ provider: "nobody", range: "2y", turn: "0" }),
    ).toEqual({});
    expect(llmWorkbenchSearch({ provider: "groq", turn: "3" })).toEqual({
      provider: "groq",
      turn: 3,
    });
  });

  it("defaults the range and leaves out filters a view cannot apply", () => {
    expect(
      applicableFilters({ provider: "xai", status: "error" }, TOTALS_FILTERS),
    ).toEqual({ range: "7d", provider: "xai" });
  });

  it("covers whole UTC days, also for month to date", () => {
    const now = Temporal.Instant.from("2026-12-16T01:00:00Z");
    expect(rangeDays("mtd", now)).toEqual({
      since: "2026-12-01",
      until: "2026-12-16",
    });
    expect(rangeDays("24h", now).since).toBe("2026-12-15");
  });

  it("reads models and hosts, and rejects empty ones", () => {
    expect(parseSelection({ selected: modelSelection("gpt-5.4") })).toEqual({
      kind: "model",
      id: "gpt-5.4",
    });
    expect(parseSelection({ selected: hostSelection("macbook") })).toEqual({
      kind: "host",
      name: "macbook",
    });
    expect(parseSelection({ selected: "model:" })).toBeNull();
    expect(parseSelection({ selected: "host:" })).toBeNull();
  });

  it("reads sessions with colons, traces, and inbound trace links", () => {
    expect(parseSelection({ selected: sessionSelection("a:b") })).toEqual({
      kind: "session",
      key: "a:b",
    });
    expect(parseSelection({ selected: traceSelection("t", "s") })).toEqual({
      kind: "trace",
      traceId: "t",
      spanId: "s",
    });
    expect(parseSelection({ traceId: "t" })).toEqual({
      kind: "trace",
      traceId: "t",
      spanId: null,
    });
    expect(parseSelection({ selected: "session:" })).toBeNull();
    expect(parseSelection({ selected: "nothing:1" })).toBeNull();
  });

  it("reads an empty key or alias as a new one", () => {
    expect(parseSelection({ selected: keySelection(null) })).toEqual({
      kind: "key",
      id: null,
    });
    expect(parseSelection({ selected: keySelection("k1") })).toEqual({
      kind: "key",
      id: "k1",
    });
    expect(parseSelection({ selected: aliasSelection("smart") })).toEqual({
      kind: "alias",
      name: "smart",
    });
  });
});
