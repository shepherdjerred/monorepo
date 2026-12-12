import { brotliCompressSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";
import { createPosthogExportSource } from "./posthog-catchup-export.ts";
import { planPosthogCatchup } from "./posthog-catchup.ts";

const range = { start: "2026-12-06T00:00:00Z", end: "2026-12-07T00:00:00Z" };
const catalog: ResolvedSitesCatalog = {
  sites: [],
  allowedHosts: new Set(),
  allowedOrigins: new Set(),
  hostToSiteKey: new Map(),
  siteKeyToHostname: new Map([["site", "site.test"]]),
  projectToken: null,
};
function exported(n: number, properties?: Record<string, unknown>) {
  return {
    uuid: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
    event: "guild_installed",
    distinct_id: `anonymous-fixture-${String(n)}`,
    timestamp: "2026-12-06 13:30:10.123456+00:00",
    _inserted_at: "2026-12-06 13:30:10.123456+00:00",
    properties: properties ?? { site_key: "site", source: "backend" },
  };
}
function receipt(rows: readonly unknown[]) {
  const bytes = new TextEncoder().encode(
    rows.map((item) => JSON.stringify(item)).join("\n") +
      (rows.length > 0 ? "\n" : ""),
  );
  return {
    parts: [{ id: "11111111-1111-4111-8111-111111111111", bytes }],
    receipt: {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      status: {
        status: "Completed",
        files: ["11111111-1111-4111-8111-111111111111"],
        records_completed: rows.length,
      },
      range,
    },
    catalog,
  };
}
describe("PostHog completed JSONL export adapter", () => {
  test("refuses brotli input with supported encoding guidance", () => {
    const input = receipt([exported(1)]);
    const part = input.parts[0];
    if (part === undefined) throw new Error("missing fixture");
    expect(() =>
      createPosthogExportSource({
        ...input,
        parts: [{ ...part, bytes: brotliCompressSync(part.bytes) }],
      }),
    ).toThrow("brotli is unsupported");
  });
  test("verifies bytes and count, sorts by precise timestamp and uuid, normalizes without actions", async () => {
    const input = receipt([exported(2), exported(1)]);
    const source = createPosthogExportSource(input);
    const plan = await planPosthogCatchup({
      range,
      source,
      target: { candidates: (events) => Promise.resolve(events.map(() => [])) },
    });
    expect(plan.decisions.map((decision) => decision.uuid)).toEqual([
      exported(1).uuid,
      exported(2).uuid,
    ]);
    expect(plan.decisions[0]?.event.occurredAt.toISOString()).toBe(
      "2026-12-06T13:30:10.123Z",
    );
    expect(plan.decisions[0]?.event.insertId).toBe(`ph_${exported(1).uuid}`);
    expect(
      plan.decisions.every((decision) => !Object.hasOwn(decision, "action")),
    ).toBe(true);
  });
  test("rejects missing parts, count mismatch, unknown site, malformed properties, and outside rows", () => {
    const input = receipt([exported(1)]);
    expect(() =>
      createPosthogExportSource({
        ...input,
        parts: [],
      }),
    ).toThrow("parts");
    expect(() =>
      createPosthogExportSource({
        ...input,
        receipt: {
          ...input.receipt,
          status: { ...input.receipt.status, records_completed: 2 },
        },
      }),
    ).toThrow("count");
    expect(() =>
      createPosthogExportSource(
        receipt([exported(1, { site_key: "other", source: "backend" })]),
      ),
    ).toThrow("unknown site");
    expect(() =>
      createPosthogExportSource(
        receipt([{ ...exported(1), properties: "{broken" }]),
      ),
    ).toThrow("properties");
    expect(() =>
      createPosthogExportSource(
        receipt([
          { ...exported(1), _inserted_at: "2026-12-07 00:00:00+00:00" },
        ]),
      ),
    ).toThrow("outside");
  });
  test("rejects repeated source UUID and arbitrary cursor", async () => {
    const source = createPosthogExportSource(
      receipt([exported(1), exported(1)]),
    );
    await expect(
      planPosthogCatchup({
        range,
        source,
        target: {
          candidates: (events) => Promise.resolve(events.map(() => [])),
        },
      }),
    ).rejects.toThrow("cursor");
    expect(() =>
      source.page(range, {
        timestamp: "2026-12-06T00:00:01Z",
        uuid: exported(1).uuid,
      }),
    ).toThrow("cursor");
  });
  test("requires every unique file listed in the completed status", async () => {
    const first = receipt([exported(1)]);
    const second = receipt([exported(2)]);
    const secondId = "22222222-2222-4222-8222-222222222222";
    const firstPart = first.parts[0];
    const secondBytes = second.parts[0]?.bytes;
    if (firstPart === undefined || secondBytes === undefined)
      throw new Error("missing test part");
    const input = {
      ...first,
      parts: [...first.parts, { id: secondId, bytes: secondBytes }],
      receipt: {
        ...first.receipt,
        status: {
          ...first.receipt.status,
          files: [firstPart.id, secondId],
          records_completed: 2,
        },
      },
    };
    const src = createPosthogExportSource(input);
    const plan = await planPosthogCatchup({
      range,
      source: src,
      target: { candidates: (events) => Promise.resolve(events.map(() => [])) },
    });
    expect(plan.decisions).toHaveLength(2);
    expect(() =>
      createPosthogExportSource({ ...input, parts: input.parts.slice(0, 1) }),
    ).toThrow("parts");
    expect(() =>
      createPosthogExportSource({ ...input, parts: [firstPart, firstPart] }),
    ).toThrow("parts");
  });
});
