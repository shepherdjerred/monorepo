import type { SecretGrant } from "#src/pipeline/model.ts";

/**
 * First-party Test Engine ingest endpoint over the tailnet.
 * `scripts/lib/ci/test-engine-upload.ts` posts per-testcase JUnit summaries
 * (and nightly coverage on `verify-coverage-nightly`) here on a best-effort basis.
 */
export const TEST_ENGINE_INGEST_ENVIRONMENT = {
  TEST_ENGINE_INGEST_URL: "https://tests.tailnet-1a49.ts.net/api/ingest/run",
} as const;

export const TEST_ENGINE_INGEST_TOKEN: SecretGrant = {
  secret: "ci-test-engine-credentials",
  key: "TEST_ENGINE_INGEST_TOKEN",
  env: "TEST_ENGINE_INGEST_TOKEN",
};
