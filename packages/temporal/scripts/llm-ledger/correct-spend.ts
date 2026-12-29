#!/usr/bin/env bun
/**
 * Correct recorded llm-gateway turns, or undo such a correction.
 *
 *   LLM_GATEWAY_ADMIN_TOKEN=... bun scripts/llm-ledger/correct-spend.ts \
 *     --kind duplicates|billing-mode --list FILE --expect-rows N --expect-usd USD \
 *     [--undo] [--apply]
 *
 * `duplicates` marks turns that repeat another turn. `billing-mode` corrects
 * turns that a subscription paid for but that say `api`.
 *
 * FILE has one JSON object per line and describes real use, so never commit it.
 * Every run checks the whole list first. `--apply` then changes it in batches,
 * and only if the check found what was expected. A run that stopped halfway can
 * be repeated: turns that are done already count as expected.
 */
import { parseArgs } from "node:util";
import { z } from "zod/v4";

const DEFAULT_ADMIN_URL = "https://llm-gateway.tailnet-1a49.ts.net/admin/v1";
const BATCH_SIZE = 250;
const SAME_USD = 0.005;

const turn = {
  id: z.uuid(),
  input_tokens: z.int().nonnegative(),
  output_tokens: z.int().nonnegative(),
  cost_usd: z.number().nonnegative(),
};

const KINDS = {
  duplicates: {
    row: z.strictObject({ ...turn, duplicate_of: z.uuid() }),
    apply: "mark",
    undo: "unmark",
  },
  "billing-mode": {
    row: z.strictObject({ ...turn, provider: z.string().min(1) }),
    apply: "correct",
    undo: "undo",
  },
} as const;
const KindSchema = z.enum(["duplicates", "billing-mode"]);
export type Kind = z.infer<typeof KindSchema>;
export type Row = z.infer<(typeof KINDS)[Kind]["row"]>;

const ReportSchema = z.object({
  dry_run: z.boolean(),
  changed: z.int().nonnegative(),
  unchanged: z.int().nonnegative(),
  changed_usd: z.number(),
  refused: z.array(z.object({ id: z.uuid(), reason: z.string() })),
});

type Totals = { changed: number; unchanged: number; changedUsd: number };

export type CorrectOptions = {
  readonly kind: Kind;
  readonly rows: readonly Row[];
  readonly undo: boolean;
  readonly apply: boolean;
  readonly expectRows: number;
  readonly expectUsd: number;
  readonly adminUrl: string;
  readonly token: string;
  readonly fetcher?: (url: string, init: RequestInit) => Promise<Response>;
  readonly log: (line: string) => void;
};

export function parseList(kind: Kind, text: string): Row[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => KINDS[kind].row.parse(JSON.parse(line)));
}

async function send(
  options: CorrectOptions,
  rows: readonly Row[],
  dryRun: boolean,
) {
  const kind = KINDS[options.kind];
  const response = await (options.fetcher ?? fetch)(
    `${options.adminUrl}/finance/${options.kind}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: options.undo ? kind.undo : kind.apply,
        dry_run: dryRun,
        rows,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(
      `The gateway answered HTTP ${String(response.status)}: ${detail.slice(0, 400)}`,
    );
  }
  const report = ReportSchema.parse(await response.json());
  if (report.dry_run !== dryRun) {
    throw new Error("The gateway did not run in the requested mode");
  }
  const refused = report.refused[0];
  if (refused !== undefined) {
    throw new Error(
      `The gateway refused ${String(report.refused.length)} rows, first ${refused.id}: ${refused.reason}`,
    );
  }
  if (report.changed + report.unchanged !== rows.length) {
    throw new Error("The gateway counted a different number of rows");
  }
  return report;
}

async function sendAll(
  options: CorrectOptions,
  dryRun: boolean,
): Promise<Totals> {
  const totals: Totals = { changed: 0, unchanged: 0, changedUsd: 0 };
  for (let start = 0; start < options.rows.length; start += BATCH_SIZE) {
    const batch = options.rows.slice(start, start + BATCH_SIZE);
    const report = await send(options, batch, dryRun);
    totals.changed += report.changed;
    totals.unchanged += report.unchanged;
    totals.changedUsd += report.changed_usd;
    options.log(
      `${dryRun ? "checked" : "changed"} ${String(start + batch.length)} of ${String(options.rows.length)}`,
    );
  }
  return totals;
}

export async function correctSpend(options: CorrectOptions): Promise<Totals> {
  const listedUsd = options.rows.reduce((sum, row) => sum + row.cost_usd, 0);
  if (
    options.rows.length !== options.expectRows ||
    Math.abs(listedUsd - options.expectUsd) > SAME_USD
  ) {
    throw new Error(
      `The list has ${String(options.rows.length)} rows and $${listedUsd.toFixed(2)}, which is not what was expected`,
    );
  }
  if (new Set(options.rows.map((row) => row.id)).size !== options.rows.length) {
    throw new Error("The list names a turn twice");
  }
  const checked = await sendAll(options, true);
  if (!options.apply) return checked;
  return await sendAll(options, false);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      kind: { type: "string" },
      list: { type: "string" },
      "expect-rows": { type: "string" },
      "expect-usd": { type: "string" },
      undo: { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
    },
  });
  const token = Bun.env["LLM_GATEWAY_ADMIN_TOKEN"]?.trim();
  if (token === undefined || token === "") {
    throw new Error("LLM_GATEWAY_ADMIN_TOKEN is required");
  }
  const expected = z
    .object({
      kind: KindSchema,
      list: z.string().min(1),
      rows: z.string(),
      usd: z.string(),
    })
    .parse({
      kind: values.kind,
      list: values.list,
      rows: values["expect-rows"],
      usd: values["expect-usd"],
    });
  const totals = await correctSpend({
    kind: expected.kind,
    rows: parseList(expected.kind, await Bun.file(expected.list).text()),
    undo: values.undo,
    apply: values.apply,
    expectRows: z.coerce.number().int().positive().parse(expected.rows),
    expectUsd: z.coerce.number().nonnegative().parse(expected.usd),
    adminUrl: Bun.env["LLM_GATEWAY_ADMIN_URL"]?.trim() ?? DEFAULT_ADMIN_URL,
    token,
    log: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
  process.stdout.write(
    `${JSON.stringify({ mode: values.apply ? "apply" : "dry-run", ...totals })}\n`,
  );
}
