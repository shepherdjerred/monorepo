import { gzipSync } from "node:zlib";
import { Pool } from "pg";
import { describe, expect, test, vi } from "vitest";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";
import {
  parseControlledArgs,
  parsePreflightArgs,
  runControlledPosthogCatchup,
} from "./posthog-catchup-cli.ts";

const db = vi.hoisted(() => ({
  query: vi.fn(() => Promise.resolve({ rows: [] })),
  release: vi.fn(),
}));
vi.mock("pg", () => ({
  Pool: class {
    connect() {
      return Promise.resolve(db);
    }
  },
}));

const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const start = "2026-12-06T00:00:00Z";
const end = "2026-12-07T00:00:00Z";
describe("PostHog catch-up preflight arguments", () => {
  test("controlled creation accepts bounds but never a caller-provided run id", () => {
    expect(parseControlledArgs(["--start", start, "--end", end])).toEqual({
      range: { start, end },
      projectId: 549_883,
    });
    expect(() =>
      parseControlledArgs(["--start", start, "--end", end, "--run-id", runId]),
    ).toThrow();
  });
  test("requires an explicit run id and fixed UTC bounds", () => {
    expect(
      parsePreflightArgs(["--run-id", runId, "--start", start, "--end", end]),
    ).toEqual({
      runId,
      range: { start, end },
      projectId: 549_883,
    });
    for (const args of [
      [],
      ["--run-id", runId],
      ["--run-id", "not-a-uuid", "--start", start, "--end", end],
      ["--run-id", runId, "--start", end, "--end", start],
      [
        "--run-id",
        runId,
        "--start",
        "2026-12-06T00:00:00.000001Z",
        "--end",
        end,
      ],
      ["--run-id", runId, "--start", start, "--end", end, "--apply", "yes"],
      ["--run-id", runId, "--start", start, "--start", start, "--end", end],
      [
        "--run-id",
        runId,
        "--start",
        start,
        "--end",
        end,
        "--project-id",
        "1e3",
      ],
    ]) {
      expect(() => parsePreflightArgs(args)).toThrow();
    }
  });
});

test("controlled preflight creates once, waits, downloads without forwarding credentials, and compares", async () => {
  const partId = "11111111-1111-4111-8111-111111111111";
  const source = {
    uuid: "00000000-0000-0000-0000-000000000001",
    event: "guild_installed",
    distinct_id: "fixture-person",
    timestamp: "2026-12-06 13:30:10.123456+00:00",
    _inserted_at: "2026-12-06 13:30:10.123456+00:00",
    properties: { site_key: "site", source: "backend" },
  };
  const requests: { url: string; init?: RequestInit | undefined }[] = [];
  const fetchFn = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    requests.push({ url, init });
    switch (requests.length) {
      case 1:
        return Promise.resolve(Response.json({ id: runId }, { status: 202 }));
      case 2:
        return Promise.resolve(Response.json({ status: "Running" }));
      case 3:
        return Promise.resolve(Response.json({ status: "Completed" }));
      case 4:
        return Promise.resolve(
          Response.json({
            status: "Completed",
            files: [partId],
            records_completed: 1,
          }),
        );
      case 5:
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: {
              location:
                "https://bucket.s3.amazonaws.com/file?signature=fixture",
            },
          }),
        );
      case 6:
        return Promise.resolve(
          new Response(gzipSync(`${JSON.stringify(source)}\n`)),
        );
      case 7:
        return Promise.resolve(
          Response.json({
            columns: [
              "id",
              "batch_export_on_demand_id",
              "data_interval_start",
              "data_interval_end",
              "status",
              "records_completed",
            ],
            results: [
              [
                runId,
                "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                start,
                end,
                "Completed",
                1,
              ],
            ],
          }),
        );
      case 8:
        return Promise.resolve(
          Response.json({
            columns: ["id", "model", "filters", "deleted", "source_id"],
            results: [
              ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "events", null, 0, null],
            ],
          }),
        );
      default:
        throw new Error("unexpected request");
    }
  });
  const pool = new Pool();
  const catalog: ResolvedSitesCatalog = {
    sites: [],
    allowedHosts: new Set(),
    allowedOrigins: new Set(),
    hostToSiteKey: new Map(),
    siteKeyToHostname: new Map([["site", "site.test"]]),
    projectToken: null,
  };
  const created = vi.fn(() => expect(requests).toHaveLength(1));
  const result = await runControlledPosthogCatchup({
    projectId: 1,
    range: { start, end },
    apiKey: "fixture-token",
    pool,
    catalog,
    fetchFn,
    signal: new AbortController().signal,
    delay: () => Promise.resolve(),
    onCreated: created,
  });
  expect(
    requests.filter(
      (request) =>
        request.init?.method === "POST" &&
        request.url.includes("/file_download_batch_exports/"),
    ),
  ).toHaveLength(1);
  expect(created).toHaveBeenCalledExactlyOnceWith(runId);
  expect(new Headers(requests[0]?.init?.headers).get("authorization")).toBe(
    "Bearer fixture-token",
  );
  expect(new Headers(requests[5]?.init?.headers).has("authorization")).toBe(
    false,
  );
  expect(requests[5]?.init).toMatchObject({
    redirect: "error",
    credentials: "omit",
  });
  expect(result).toMatchObject({
    runId,
    requestControlled: true,
    scopeVerified: true,
    sourceCompletenessVerified: false,
    exportRecords: 1,
    missing: 1,
    exact: 0,
    conflict: 0,
    ambiguous: 0,
  });
  expect(db.query).toHaveBeenCalledWith(
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
  expect(db.query).toHaveBeenCalledWith("ROLLBACK");
  expect(db.release).toHaveBeenCalledExactlyOnceWith(false);
});
