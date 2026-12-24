import { describe, expect, test } from "vitest";
import { selectStore } from "./config.ts";

const packageRoot = import.meta.dir.replace(/\/src$/u, "");
const MESSAGE = "DATABASE_URL is required unless started with --fixture";

function serverEnv(overrides: Record<string, string>): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(Bun.env).flatMap(([key, value]) =>
      typeof value === "string" && key !== "DATABASE_URL"
        ? [[key, value] as const]
        : [],
    ),
  );
  return {
    ...inherited,
    ERRORS_DSN: "",
    BUGSINK_DSN: "",
    FEATURE_FLAGS_MODE: "disabled",
    HOST: "127.0.0.1",
    ...overrides,
  };
}

async function reservePort(): Promise<number> {
  const listener = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(""),
  });
  const port = listener.port;
  await listener.stop(true);
  if (port === undefined) {
    throw new Error("The test could not reserve a port.");
  }
  return port;
}

describe("selectStore", () => {
  test("requires DATABASE_URL without --fixture", () => {
    expect(() => selectStore({}, [])).toThrow(MESSAGE);
    expect(() => selectStore({ DATABASE_URL: "" }, [])).toThrow(MESSAGE);
    expect(() => selectStore({ DATABASE_URL: "  " }, [])).toThrow(MESSAGE);
  });

  test("uses the configured database", () => {
    expect(
      selectStore({ DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db" }, []),
    ).toEqual({
      kind: "database",
      databaseUrl: "postgresql://u:p@127.0.0.1:1/db",
    });
  });

  test("selects the in-memory twin only for --fixture", () => {
    expect(selectStore({}, ["--fixture"])).toEqual({ kind: "fixture" });
  });
});

describe("tasknotes-server startup", () => {
  test("exits non-zero without DATABASE_URL", async () => {
    const proc = Bun.spawn(["bun", "src/index.ts"], {
      cwd: packageRoot,
      env: serverEnv({ PORT: String(await reservePort()) }),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    expect(exitCode).not.toBe(0);
    expect(`${stdout}${stderr}`).toContain(MESSAGE);
    expect(stdout).not.toContain("listening");
  }, 30_000);

  test("serves the in-memory twin only when started with --fixture", async () => {
    const port = await reservePort();
    const proc = Bun.spawn(["bun", "src/index.ts", "--fixture"], {
      cwd: packageRoot,
      env: serverEnv({ PORT: String(port), AUTH_TOKEN: "fixture-token" }),
      stdout: "ignore",
      stderr: "inherit",
      windowsHide: true,
    });
    try {
      const deadline = Date.now() + 20_000;
      let healthy = false;
      while (!healthy && Date.now() < deadline) {
        if (proc.exitCode !== null) {
          throw new Error(
            `fixture server exited with status ${String(proc.exitCode)}`,
          );
        }
        try {
          const response = await fetch(
            `http://127.0.0.1:${String(port)}/api/health`,
            {
              headers: { authorization: "Bearer fixture-token" },
            },
          );
          healthy = response.ok;
        } catch {
          // The server is still binding its port.
        }
        if (!healthy) await Bun.sleep(200);
      }
      expect(healthy).toBe(true);
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 30_000);
});
