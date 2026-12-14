import type { SecretGrant } from "#src/pipeline/model.ts";

/**
 * First-party Test Engine base origin over the tailnet.
 * `scripts/lib/ci/test-engine-upload.ts` appends `/api/ingest/run` to this
 * origin and posts per-testcase JUnit summaries (and nightly coverage on
 * `verify-coverage-nightly`) on a best-effort basis.
 */
export const TEST_ENGINE_INGEST_ENVIRONMENT = {
  TEST_ENGINE_INGEST_URL: "https://tests.tailnet-1a49.ts.net",
} as const;

export const TEST_ENGINE_INGEST_TOKEN: SecretGrant = {
  secret: "ci-test-engine-credentials",
  key: "TEST_ENGINE_INGEST_TOKEN",
  env: "TEST_ENGINE_INGEST_TOKEN",
};
