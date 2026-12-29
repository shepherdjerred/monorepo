import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import {
  TRAFFIC_FILTERS,
  aliasSelection,
  applicableFilters,
  hostSelection,
  llmWorkbenchSearch,
  keySelection,
  lensHref,
  modelSelection,
  parseSelection,
  rangeDays,
  sessionSelection,
  traceSelection,
} from "./search.ts";
import { splitValues, toggleValue } from "./value-list.ts";

describe("the shared URL state", () => {
  it("drops values that no filter knows", () => {
    expect(
      llmWorkbenchSearch({
        provider: "nobody",
        range: "2y",
        turn: "0",
        status: "error",
      }),
    ).toEqual({});
    expect(llmWorkbenchSearch({ provider: "nobody,xai" })).toEqual({
      provider: "xai",
    });
    expect(llmWorkbenchSearch({ provider: "groq", turn: "3" })).toEqual({
      provider: "groq",
      turn: 3,
    });
  });

  it("defaults the range and leaves out filters a view cannot apply", () => {
    const search = { provider: ["xai" as const], status: ["5xx" as const] };
    expect(applicableFilters(search, new Set(["provider"]))).toEqual({
      range: "24h",
      provider: ["xai"],
    });
    expect(applicableFilters(search, TRAFFIC_FILTERS)).toEqual({
      range: "24h",
      ...search,
    });
  });

  it("writes a link that reads back as the same filters", () => {
    const host = ["a,b", String.raw`back\slash`, "plain"];
    const href = lensHref("/llm/traces", {
      range: "24h",
      host,
      status: ["4xx", "5xx"],
      view: "flat",
    });
    expect(href).not.toContain("range");
    const read = llmWorkbenchSearch(
      Object.fromEntries(new URL(href, "http://hub.test").searchParams),
    );
    expect(read).toMatchObject({ status: "4xx,5xx", view: "flat" });
    expect(splitValues(read.host ?? "")).toEqual(host);
  });

  it("reads a repeated name, and keeps one order whatever is ticked first", () => {
    expect(llmWorkbenchSearch({ host: ["b", "a", "b"] }).host).toBe("a,b");
    expect(toggleValue(["b"], "a")).toBe("a,b");
    expect(toggleValue(["a", "b"], "a")).toBe("b");
    expect(toggleValue(["a"], "a")).toBeUndefined();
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
