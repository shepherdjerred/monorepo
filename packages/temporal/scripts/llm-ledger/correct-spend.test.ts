import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import {
  correctSpend,
  parseList,
  type Row,
  type CorrectOptions,
} from "./correct-spend.ts";

const BodySchema = z.object({
  action: z.string(),
  dry_run: z.boolean(),
  rows: z.array(z.object({ id: z.string(), cost_usd: z.number() })),
});
type Body = z.infer<typeof BodySchema>;

function rows(count: number): Row[] {
  return Array.from({ length: count }, () => ({
    id: crypto.randomUUID(),
    duplicate_of: crypto.randomUUID(),
    input_tokens: 10,
    output_tokens: 1,
    cost_usd: 0.01,
  }));
}

function gateway(refuse: (body: Body) => boolean = () => false) {
  const requests: Body[] = [];
  const urls: string[] = [];
  const fetcher = (url: string, init: RequestInit) => {
    const body = BodySchema.parse(JSON.parse(z.string().parse(init.body)));
    urls.push(url);
    requests.push(body);
    const refused = refuse(body)
      ? [{ id: body.rows[0]?.id, reason: "no such turn" }]
      : [];
    return Promise.resolve(
      Response.json({
        dry_run: body.dry_run,
        changed: body.rows.length - refused.length,
        unchanged: 0,
        changed_usd: body.rows.reduce((sum, row) => sum + row.cost_usd, 0),
        refused,
      }),
    );
  };
  return { requests, urls, fetcher };
}

function options(overrides: Partial<CorrectOptions>): CorrectOptions {
  return {
    rows: rows(600),
    kind: "duplicates",
    undo: false,
    apply: false,
    expectRows: 600,
    expectUsd: 6,
    adminUrl: "http://gateway.test/admin/v1",
    token: "t",
    log: vi.fn(),
    ...overrides,
  };
}

describe("correctSpend", () => {
  it("only checks unless told to apply", async () => {
    const { requests, fetcher } = gateway();
    const totals = await correctSpend(options({ fetcher }));
    expect(totals.changed).toBe(600);
    expect(totals.changedUsd).toBeCloseTo(6);
    expect(requests.map((body) => body.rows.length)).toEqual([250, 250, 100]);
    expect(requests.every((body) => body.dry_run)).toBe(true);
  });

  it("checks the whole list before the first change", async () => {
    const { requests, fetcher } = gateway();
    await correctSpend(options({ fetcher, apply: true, undo: true }));
    expect(requests.map((body) => body.dry_run)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
    expect(requests.every((body) => body.action === "unmark")).toBe(true);
  });

  it("sends billing modes to their own endpoint", async () => {
    const line = {
      id: crypto.randomUUID(),
      provider: "anthropic",
      input_tokens: 10,
      output_tokens: 1,
      cost_usd: 0.5,
    };
    const list = parseList("billing-mode", JSON.stringify(line));
    for (const undo of [false, true]) {
      const { requests, urls, fetcher } = gateway();
      await correctSpend(
        options({
          kind: "billing-mode",
          rows: list,
          expectRows: 1,
          expectUsd: 0.5,
          undo,
          apply: true,
          fetcher,
        }),
      );
      expect(new Set(urls)).toEqual(
        new Set(["http://gateway.test/admin/v1/finance/billing-mode"]),
      );
      expect(requests.map((body) => [body.action, body.dry_run])).toEqual([
        [undo ? "undo" : "correct", true],
        [undo ? "undo" : "correct", false],
      ]);
    }
  });

  it("changes nothing when a later batch is refused", async () => {
    const { requests, fetcher } = gateway((body) => body.rows.length === 100);
    await expect(
      correctSpend(options({ fetcher, apply: true })),
    ).rejects.toThrow("no such turn");
    expect(requests.every((body) => body.dry_run)).toBe(true);
  });

  it("sends nothing when the list is not the expected one", async () => {
    const { requests, fetcher } = gateway();
    await expect(
      correctSpend(options({ fetcher, expectRows: 599 })),
    ).rejects.toThrow("not what was expected");
    await expect(
      correctSpend(options({ fetcher, expectUsd: 6.02 })),
    ).rejects.toThrow("not what was expected");
    const [first] = rows(1);
    if (first === undefined) throw new Error("no row");
    await expect(
      correctSpend(
        options({
          fetcher,
          rows: [first, first],
          expectRows: 2,
          expectUsd: 0.02,
        }),
      ),
    ).rejects.toThrow("twice");
    expect(requests).toEqual([]);
  });
});

describe("parseList", () => {
  it("reads one row per line and refuses unknown fields", () => {
    const [row] = rows(1);
    expect(parseList("duplicates", `${JSON.stringify(row)}\n\n`)).toEqual([
      row,
    ]);
    expect(() =>
      parseList("duplicates", JSON.stringify({ ...row, caller: "someone" })),
    ).toThrow();
    // A list of one kind is not a list of the other.
    expect(() => parseList("billing-mode", JSON.stringify(row))).toThrow();
  });
});
