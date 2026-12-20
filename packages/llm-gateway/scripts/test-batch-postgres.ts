import { createEmptyTestDatabase } from "@shepherdjerred/test-postgres";

const database = await createEmptyTestDatabase({
  prefix: "llm_gateway",
  kind: "test",
  user: "postgres",
});
try {
  const test = Bun.spawn(
    [
      "mise",
      "exec",
      "--",
      "cargo",
      "test",
      "--locked",
      "--features",
      "postgres-tests",
      "--lib",
      "postgres_batch",
      "--",
      "--test-threads=1",
    ],
    {
      env: { ...Bun.env, LLM_GATEWAY_BATCH_TEST_DATABASE_URL: database.url },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    },
  );
  process.exitCode = await test.exited;
} finally {
  await database.drop();
}
