import { describe, expect, it } from "vitest";

import type { SessionTurn } from "#modules/llm/reports/schema.ts";
import type { TraceArchiveRow } from "#modules/llm/schema.ts";

import { formatMs } from "#modules/llm/workbench/format.ts";

import { receiptGap } from "./cost-receipt.tsx";
import { buildCurl } from "./curl.ts";
import { factsFromTurn, promptSplit } from "./request-facts.ts";
import { archiveRowsForTurn } from "./session-inspector.tsx";

const TURN: SessionTurn = {
  id: "e1",
  created_at: "2026-12-16T10:00:00Z",
  provider: "openai",
  model: "gpt-5.4",
  billing_mode: "api",
  caller: "hermes",
  host: "macbook",
  status_code: 200,
  duration_ms: 1000,
  ttft_ms: 100,
  service_tier: null,
  input_tokens: 1000,
  cached_input_tokens: 600,
  cache_read_tokens: 0,
  cache_write_tokens: 100,
  output_tokens: 50,
  reasoning_tokens: 0,
  cost_usd: 0,
  cost_basis: "unknown",
  cost_basis_model: null,
  gross_catalog_cost_usd: null,
  complimentary_discount_usd: 0,
  trace_id: "aaaa1111bbbb2222cccc3333dddd4444",
  span_id: null,
  archive_key: null,
  session_id: "s1",
  launch_id: null,
  agent_key: null,
  hc_terminal: null,
  response_model: null,
  fallback_count: 0,
};

function row(
  span: string,
  patch: Partial<TraceArchiveRow> = {},
): TraceArchiveRow {
  return {
    trace_id: TURN.trace_id ?? "",
    span_id: span,
    parent_span_id: null,
    archive_bucket: "llm-archive",
    archive_key: span,
    sha256: "0".repeat(64),
    compressed_bytes: 1,
    uncompressed_bytes: 1,
    started_at: "2026-12-16T09:59:59Z",
    caller: "hermes",
    host: "macbook",
    session_id: "s1",
    subject_kind: null,
    subject_id: null,
    provider: "openai",
    model: "gpt-5.4",
    billing_mode: "api",
    input_tokens: 1000,
    output_tokens: 50,
    cost_usd: 0,
    status_code: 200,
    ...patch,
  };
}

describe("request facts", () => {
  it("shows an unpriced turn as unknown, not as free", () => {
    expect(factsFromTurn(TURN).costUsd).toBeNull();
    expect(
      factsFromTurn({ ...TURN, cost_basis: "exact", cost_usd: 0 }).costUsd,
    ).toBe(0);
  });

  it("counts cache writes inside OpenAI's input and beside Anthropic's", () => {
    expect(promptSplit(factsFromTurn(TURN))).toEqual({
      uncached: 300,
      cached: 600,
      written: 100,
      hitRate: 0.6,
    });
    expect(
      promptSplit(
        factsFromTurn({
          ...TURN,
          provider: "anthropic",
          input_tokens: 100,
          cached_input_tokens: 0,
          cache_read_tokens: 800,
        }),
      ),
    ).toEqual({ uncached: 100, cached: 800, written: 100, hitRate: 0.8 });
  });
});

describe("archiveRowsForTurn", () => {
  it("keeps every request that fits, so that a doubt shows", () => {
    const rows = [
      row("other", { output_tokens: 51 }),
      row("later", { started_at: "2026-12-16T11:00:00Z" }),
      row("own"),
    ];
    expect(archiveRowsForTurn(rows, TURN).map((own) => own.span_id)).toEqual([
      "later",
      "own",
    ]);
    expect(
      archiveRowsForTurn([row("other", { status_code: 500 })], TURN),
    ).toEqual([]);
  });
});

describe("receiptGap", () => {
  const line = { label: "Input", tokens: 1_000_000, rate: 2 };
  const gap = (
    patch: { readonly rate?: number | null; readonly loading?: boolean },
    gross: number | null = 3,
  ) =>
    receiptGap({
      lines: [{ ...line, rate: patch.rate === undefined ? 2 : patch.rate }],
      gross,
      loading: patch.loading ?? false,
    });

  it("names causes only when list prices were found, and as possibilities", () => {
    expect(gap({})).toContain("a price change since the request can cause");
    for (const text of [
      gap({ rate: null }),
      gap({ rate: null, loading: true }),
    ]) {
      expect(text).not.toBeNull();
      expect(text).not.toContain("surcharge");
    }
    expect(gap({ rate: null })).toContain("not available");
  });

  it("says nothing when the lines add up, or there is no total", () => {
    expect(gap({}, 2)).toBeNull();
    expect(gap({}, null)).toBeNull();
  });
});

describe("formatMs", () => {
  it("carries a rounded unit into the next one", () => {
    const shown = [999.6, 59_996, 119_700, 3_599_700, 90_000].map((ms) =>
      formatMs(ms),
    );
    expect(shown).toEqual(["1.00s", "1m 0s", "2m 0s", "1h 0m", "1m 30s"]);
  });
});

/** The arguments that curl would get if the command were pasted into a shell. */
function pastedArguments(command: string): string[] {
  const shell = Bun.spawnSync(
    [
      "/bin/sh",
      "-c",
      String.raw`curl() { printf '%s\0' "$@"; }` + `\n${command}\n`,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env: { LLM_GATEWAY_URL: "http://gateway.test", LLM_GATEWAY_KEY: "key" },
    },
  );
  expect(shell.stderr.toString("utf8")).toBe("");
  return shell.stdout.toString("utf8").split("\0").slice(0, -1);
}

describe("buildCurl", () => {
  it("names no address or key, and sends the archived body", () => {
    const body = { input: `it's $(id) \`id\` "${String.raw`a\b\'`}"\n` };
    const command = buildCurl({ endpoint: "openai/v1/responses", body });
    const args = pastedArguments(command);
    expect(command).not.toContain("gateway.test");
    expect(args).toContain("http://gateway.test/openai/v1/responses");
    expect(args).toContain("authorization: Bearer key");
    expect(JSON.parse(args.at(-1) ?? "")).toEqual(body);
    // Fish would halve a pair of backslashes, even inside single quotes.
    expect(command).not.toContain(String.raw`\\`);
  });

  it.each([
    "$(echo INJECTED >&2)",
    "`echo INJECTED >&2`",
    `"; echo INJECTED >&2; "`,
    `'; echo INJECTED >&2; '`,
    String.raw`\'; echo INJECTED >&2; '`,
    "x y\n&& echo INJECTED >&2",
    "a?b#c%20[1-3]{d,e}/../f",
  ])("asks for the same path, and runs nothing, for %s", (name) => {
    const endpoint = `/openai/v1/${name}`;
    const url = pastedArguments(buildCurl({ endpoint, body: {} }))[1] ?? "";
    const path = url.slice("http://gateway.test".length);
    expect(path).toMatch(/^[\w/!$&'()*+,.:;=@~%-]+$/u);
    expect(decodeURIComponent(path)).toBe(endpoint);
  });
});
