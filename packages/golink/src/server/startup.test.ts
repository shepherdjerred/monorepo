import { describe, expect, it } from "vitest";

const devEntrypoint = new URL("dev.ts", import.meta.url).pathname;
const prodEntrypoint = new URL("index.ts", import.meta.url).pathname;

function spawnEntrypoint(
  entrypoint: string,
  args: string[],
  env: Record<string, string>,
) {
  return Bun.spawn([process.execPath, "--no-env-file", entrypoint, ...args], {
    env: { PATH: Bun.env["PATH"] ?? "", ...env },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
}

async function runToExit(
  entrypoint: string,
  args: string[],
  env: Record<string, string>,
) {
  const child = spawnEntrypoint(entrypoint, args, env);
  const [stderr, exitCode] = await Promise.all([
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stderr, exitCode };
}

const devEnv = { HOST: "127.0.0.1", PORT: "0", GOLINK_NO_VITE: "1" };

describe("golink dev startup", () => {
  it.each([
    ["missing", {}],
    ["blank", { DATABASE_URL: "  " }],
  ])(
    "exits non-zero naming DATABASE_URL when it is %s and --fixture is absent",
    async (_label, extra) => {
      const result = await runToExit(devEntrypoint, [], {
        ...devEnv,
        ...extra,
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("DATABASE_URL is required");
      expect(result.stderr).toContain("--fixture");
      expect(result.stderr).not.toContain("golink_dev_api_started");
    },
    30_000,
  );

  it("serves the in-memory twin only when --fixture is passed", async () => {
    const child = spawnEntrypoint(devEntrypoint, ["--fixture"], devEnv);
    const reader = child.stderr.getReader();
    const decoder = new TextDecoder();
    let output = "";
    try {
      while (!output.includes("golink_dev_api_started")) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        output += decoder.decode(chunk.value);
      }
    } finally {
      child.kill();
      await child.exited;
    }
    expect(output).toContain("golink_dev_api_started");
    expect(output).toContain('"storage":"memory"');
  }, 30_000);
});

describe("golink production startup", () => {
  it("exits non-zero naming DATABASE_URL when it is missing", async () => {
    const result = await runToExit(prodEntrypoint, [], {
      HOST: "127.0.0.1",
      PORT: "0",
      ENVIRONMENT: "test",
      FEATURE_FLAGS_MODE: "disabled",
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("DATABASE_URL");
    expect(result.stderr).not.toContain("golink_started");
  }, 30_000);
});
