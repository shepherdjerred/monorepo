import { describe, expect, it } from "vitest";

const entrypoint = new URL("index.ts", import.meta.url).pathname;

async function startWithEnv(env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, "--no-env-file", entrypoint], {
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stderr, exitCode] = await Promise.all([
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stderr, exitCode };
}

describe("errors production startup", () => {
  it.each([
    ["missing", {}],
    ["blank", { DATABASE_URL: "  " }],
  ])(
    "fails loudly when DATABASE_URL is %s",
    async (_label, extra) => {
      const result = await startWithEnv({
        PATH: Bun.env["PATH"] ?? "",
        HOST: "127.0.0.1",
        PORT: "0",
        ENVIRONMENT: "test",
        FEATURE_FLAGS_MODE: "disabled",
        ...extra,
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("DATABASE_URL is required");
      expect(result.stderr).not.toContain("errors_started");
    },
    30_000,
  );
});
