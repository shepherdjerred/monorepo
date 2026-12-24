import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  reapLegacyPinchtabLeaseTarget,
  resolveLegacyPinchtabConnection,
} from "#lib/tend/leases/legacy-pinchtab.ts";
import { useTempDirectories } from "#test/support/temp-directories.ts";

const makeTempDir = useTempDirectories("tend-legacy-pinchtab-");

async function writeConfig(
  file: string,
  port: string,
  token: string,
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ server: { port, token } }));
}

/** Runs one teardown against a stub daemon and records what reached it. */
async function reapAgainst(
  target: string,
  reply: (request: Request) => Response,
) {
  const homeDir = await makeTempDir();
  const calls: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      calls.push(
        `${request.method} ${new URL(request.url).pathname} (${request.headers.get("authorization") ?? ""})`,
      );
      return reply(request);
    },
  });
  try {
    const result = await reapLegacyPinchtabLeaseTarget(target, {
      env: {
        PINCHTAB_SERVER: `http://127.0.0.1:${String(server.port)}`,
        PINCHTAB_TOKEN: "reaper-token",
      },
      homeDir,
    });
    return { result, calls };
  } finally {
    await server.stop(true);
  }
}

describe("leftover PinchTab connection", () => {
  it("resolves port and token across every config location and the environment", async () => {
    const homeDir = await makeTempDir();

    await writeConfig(
      path.join(homeDir, ".pinchtab", "config.json"),
      "9901",
      "dot-token",
    );
    expect(await resolveLegacyPinchtabConnection({ env: {}, homeDir })).toEqual(
      { baseUrl: "http://127.0.0.1:9901", token: "dot-token" },
    );

    await writeConfig(
      path.join(
        homeDir,
        "Library",
        "Application Support",
        "pinchtab",
        "config.json",
      ),
      "9902",
      "lib-token",
    );
    expect(await resolveLegacyPinchtabConnection({ env: {}, homeDir })).toEqual(
      { baseUrl: "http://127.0.0.1:9902", token: "lib-token" },
    );

    const explicit = path.join(homeDir, "explicit.json");
    await writeConfig(explicit, "9903", "explicit-token");
    expect(
      await resolveLegacyPinchtabConnection({
        env: { PINCHTAB_CONFIG: explicit },
        homeDir,
      }),
    ).toEqual({ baseUrl: "http://127.0.0.1:9903", token: "explicit-token" });
    expect(
      await resolveLegacyPinchtabConnection({
        env: {
          PINCHTAB_CONFIG: explicit,
          PINCHTAB_SERVER: "http://127.0.0.1:9999/",
          PINCHTAB_TOKEN: "env-override-token",
          PINCHTAB_SESSION: "foreign-session-must-be-ignored",
        },
        homeDir,
      }),
    ).toEqual({
      baseUrl: "http://127.0.0.1:9999",
      token: "env-override-token",
    });

    const appData = path.join(homeDir, "AppData", "Roaming");
    await writeConfig(
      path.join(appData, "pinchtab", "config.json"),
      "9904",
      "win-appdata-token",
    );
    expect(
      await resolveLegacyPinchtabConnection({
        env: { APPDATA: appData },
        homeDir,
        platform: "win32",
      }),
    ).toEqual({
      baseUrl: "http://127.0.0.1:9904",
      token: "win-appdata-token",
    });
  });
});

describe("leftover PinchTab lease release", () => {
  it("falls back to the revoke route when DELETE is not allowed", async () => {
    const { result, calls } = await reapAgainst("ses_1", (request) =>
      request.method === "DELETE"
        ? new Response("Method Not Allowed", { status: 405 })
        : Response.json({ status: "ok" }),
    );
    expect(result).toEqual({ ok: true });
    expect(calls).toEqual([
      "DELETE /sessions/ses_1 (Bearer reaper-token)",
      "POST /sessions/ses_1/revoke (Bearer reaper-token)",
    ]);
  });

  it("treats an absent tab as released and keeps the lease on a refusal", async () => {
    const absent = await reapAgainst(
      "tab:abc",
      () => new Response("missing", { status: 404 }),
    );
    expect(absent.result).toEqual({ ok: true, detail: "already absent" });
    expect(absent.calls).toEqual([
      "POST /tabs/abc/close (Bearer reaper-token)",
    ]);

    const refused = await reapAgainst(
      "tab:abc",
      () => new Response("no", { status: 401 }),
    );
    expect(refused.result).toEqual({
      ok: false,
      detail: "PinchTab tab close returned HTTP 401",
    });
  });

  it("skips when PinchTab is uninstalled or not running", async () => {
    const homeDir = await makeTempDir();
    expect(
      await reapLegacyPinchtabLeaseTarget("ses_1", { env: {}, homeDir }),
    ).toMatchObject({ ok: true, skipped: true });

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("ok"),
    });
    const { port } = server;
    await server.stop(true);
    expect(
      await reapLegacyPinchtabLeaseTarget("ses_1", {
        env: {
          PINCHTAB_SERVER: `http://127.0.0.1:${String(port)}`,
          PINCHTAB_TOKEN: "reaper-token",
        },
        homeDir,
      }),
    ).toMatchObject({ ok: true, skipped: true });
  });
});
