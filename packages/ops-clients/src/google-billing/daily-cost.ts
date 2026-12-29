import {
  DEFAULT_TOKEN_URI,
  exchangeServiceAccountToken,
  parseServiceAccountKey,
} from "@shepherdjerred/ops-clients/web-insights/gsc-auth.ts";
import { z } from "zod";

// Promotional credits fund bills; applying them here and again in the gateway
// ledger would understate spend. Include only known usage discounts.
const DAILY_GOOGLE_COST_SQL_PARTS = [
  `SELECT DATE(usage_start_time) AS day, currency,
           SUM(cost + COALESCE((
             SELECT SUM(credit.amount)
             FROM UNNEST(credits) AS credit
             WHERE credit.type IN ('FREE_TIER', 'DISCOUNT', 'SUSTAINED_USAGE_DISCOUNT')
           ), 0)) AS billed_usd
    FROM `,
  `
    WHERE usage_start_time >= @start
      AND project.id = @project
      AND service.id = 'AEFD-7695-64FA'
      AND cost_type = 'regular'
    GROUP BY day, currency
    ORDER BY day`,
];

const GoogleBillingBootstrapSchema = z.object({
  GOOGLE_LLM_BILLING_EXPORT_TABLE: z
    .string()
    .regex(/^[a-z][a-z0-9-]{4,29}\.\w+\.\w+$/u),
  GOOGLE_LLM_BILLING_PROJECT: z.string().regex(/^[a-z][a-z0-9-]{4,29}$/u),
  GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON: z.string().min(1),
});

const QueryResponseSchema = z.object({
  jobComplete: z.literal(true),
  pageToken: z.never().optional(),
  rows: z
    .array(
      z.object({
        f: z.tuple([
          z.object({ v: z.iso.date() }),
          z.object({ v: z.literal("USD") }),
          z.object({ v: z.string().trim().min(1).pipe(z.coerce.number()) }),
        ]),
      }),
    )
    .default([]),
});

export async function readGoogleBilling(
  env: Readonly<Record<string, string | undefined>>,
  start: Date,
  signal: AbortSignal,
) {
  const configured =
    env["GOOGLE_LLM_BILLING_EXPORT_TABLE"] !== undefined ||
    env["GOOGLE_LLM_BILLING_PROJECT"] !== undefined ||
    env["GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON"] !== undefined;
  if (!configured) return [];
  const config = GoogleBillingBootstrapSchema.safeParse(env);
  if (!config.success)
    throw new Error("Incomplete Google Cloud Billing export bootstrap");
  const table = config.data.GOOGLE_LLM_BILLING_EXPORT_TABLE;
  const jobProject = table.slice(0, table.indexOf("."));
  const project = config.data.GOOGLE_LLM_BILLING_PROJECT;
  const credentials = parseServiceAccountKey(
    config.data.GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON,
  );
  if (credentials.token_uri !== DEFAULT_TOKEN_URI) {
    throw new Error(
      "Google Cloud Billing export token URI is not Google's OAuth endpoint",
    );
  }
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const { accessToken } = await exchangeServiceAccountToken(credentials, {
    scope: "https://www.googleapis.com/auth/bigquery",
    fetchImpl: Object.assign(
      (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        fetch(input, { ...init, redirect: "error", signal: requestSignal }),
      fetch,
    ),
  });
  const response = await fetch(
    `https://bigquery.googleapis.com/bigquery/v2/projects/${jobProject}/queries`,
    {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: DAILY_GOOGLE_COST_SQL_PARTS.join(`\`${table}\``),
        timeoutMs: 20_000,
        maxResults: 100,
        maximumBytesBilled: "1000000000",
        useLegacySql: false,
        parameterMode: "NAMED",
        queryParameters: [
          {
            name: "start",
            parameterType: { type: "TIMESTAMP" },
            parameterValue: { value: start.toISOString() },
          },
          {
            name: "project",
            parameterType: { type: "STRING" },
            parameterValue: { value: project },
          },
        ],
      }),
      signal: requestSignal,
    },
  );
  if (!response.ok)
    throw new Error(
      `BigQuery billing query failed (HTTP ${String(response.status)})`,
    );
  const result = QueryResponseSchema.safeParse(await response.json());
  if (!result.success)
    throw new Error(
      "BigQuery did not return a complete USD billing export page",
    );
  return result.data.rows.map(({ f: [day, , amount] }) => ({
    day: day.v,
    account_id: project,
    account_name: project,
    account_status: "active" as const,
    billed_usd: amount.v,
    is_complete: false as const,
  }));
}
