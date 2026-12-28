import { afterEach, expect, test, vi } from "vitest";
import { generateEphemeralRsaKeyPair } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";
import { readGoogleBilling } from "./google.ts";

afterEach(() => vi.unstubAllGlobals());

const now = new Date("2026-12-28T18:00:00Z");
const bootstrap = {
  GOOGLE_LLM_BILLING_EXPORT_TABLE: "test-project.billing.cloud_export",
  GOOGLE_LLM_BILLING_PROJECT: "gemini-project",
};

async function configuredBootstrap() {
  const { privateKeyPem } = await generateEphemeralRsaKeyPair();
  return {
    ...bootstrap,
    GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: "reader@test-project.iam.gserviceaccount.com",
      private_key: privateKeyPem,
    }),
  };
}

function mockGoogleFetch(reply: Response) {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "test-token" }))
    .mockResolvedValueOnce(reply);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

test("scopes provider cost to the Gemini project and records it as provisional", async () => {
  const fetchMock = mockGoogleFetch(
    Response.json({
      jobComplete: true,
      rows: [{ f: [{ v: "2026-12-27" }, { v: "USD" }, { v: "4.2321" }] }],
    }),
  );
  await expect(
    readGoogleBilling(
      await configuredBootstrap(),
      now,
      62,
      new AbortController().signal,
    ),
  ).resolves.toEqual([
    {
      day: "2026-12-27",
      account_id: "gemini-project",
      account_name: "gemini-project",
      account_status: "active",
      billed_usd: 4.2321,
      is_complete: false,
    },
  ]);
  expect(fetchMock).toHaveBeenCalledWith(
    "https://bigquery.googleapis.com/bigquery/v2/projects/test-project/queries",
    expect.objectContaining({
      redirect: "error",
      body: expect.stringContaining("2026-10-27T00:00:00.000Z"),
    }),
  );
});

test("keeps unconfigured sources absent and rejects partial bootstrap or incomplete pages", async () => {
  const signal = new AbortController().signal;
  await expect(readGoogleBilling({}, now, 62, signal)).resolves.toEqual([]);
  await expect(
    readGoogleBilling(
      {
        GOOGLE_LLM_BILLING_EXPORT_TABLE:
          bootstrap.GOOGLE_LLM_BILLING_EXPORT_TABLE,
      },
      now,
      62,
      signal,
    ),
  ).rejects.toThrow("Incomplete Google Cloud Billing export bootstrap");
  mockGoogleFetch(Response.json({ jobComplete: false }));
  await expect(
    readGoogleBilling(await configuredBootstrap(), now, 62, signal),
  ).rejects.toThrow(
    "BigQuery did not return a complete USD billing export page",
  );
});
