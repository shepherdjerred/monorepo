import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  cleanTurboCache,
  executeMaintenance,
  spawnMaintenanceCommand,
  type MaintenanceCommandHooks,
  type MaintenanceFetch,
} from "./maintenance.ts";
import {
  buildMaintenanceCommand,
  type MaintenanceCommand,
} from "./commands/maintenance-commands.ts";
import { register } from "#observability/metrics.ts";

function setEnvironment(name: string, value: string | undefined): boolean {
  return value === undefined
    ? Reflect.deleteProperty(Bun.env, name)
    : Reflect.set(Bun.env, name, value);
}

const testHooks: MaintenanceCommandHooks = {
  heartbeat: () => {
    // Temporal heartbeats are not available in unit tests.
  },
  onCancellation: () => {
    // Cancellation is exercised by the subprocess runner test below.
  },
};

const invalidTurboCacheFetcher: MaintenanceFetch = () =>
  Promise.resolve(Response.json({ deleted: "bad", scanned: 1 }));

let scratchDir = "";

beforeAll(async () => {
  scratchDir = await mkdtemp(path.join(tmpdir(), "maintenance-test-"));
});

afterAll(async () => {
  if (scratchDir !== "") {
    await rm(scratchDir, { recursive: true, force: true });
  }
});

describe("maintenance command construction", () => {
  it("builds all four direct commands and their mounted paths", async () => {
    const plexTokenPath = path.join(scratchDir, "kometa-plex-token-test");
    const tmdbKeyPath = path.join(scratchDir, "kometa-tmdb-key-test");
    await Bun.write(plexTokenPath, "plex-secret-for-test");
    await Bun.write(tmdbKeyPath, "tmdb-secret-for-test");
    setEnvironment("KOMETA_PLEXTOKEN_FILE", plexTokenPath);
    setEnvironment("KOMETA_TMDBAPIKEY_FILE", tmdbKeyPath);

    expect(await buildMaintenanceCommand("kometa")).toMatchObject({
      command: ["kometa", "--config", "/etc/kometa/config.yml", "--run"],
      env: {
        KOMETA_PLEXTOKEN: "plex-secret-for-test",
        KOMETA_TMDBAPIKEY: "tmdb-secret-for-test",
      },
    });
    expect(await buildMaintenanceCommand("ci-bun-cache-gc")).toMatchObject({
      command: ["bash", "/woodpecker/maintenance/bun-cache-gc.sh"],
      env: {
        BUN_INSTALL_CACHE_DIR: "/woodpecker/bun-cache/data",
        BUN_CACHE_LOCK_FILE: "/woodpecker/bun-cache-control/.gc.lock",
      },
    });
    expect(await buildMaintenanceCommand("ci-source-cache-gc")).toMatchObject({
      command: [
        "flock",
        "-w",
        "600",
        "/woodpecker/source-control/gc.lock",
        "bun",
        "/woodpecker/maintenance/source-cache-gc.ts",
      ],
      secretValues: [],
    });
    const cacheCommand = await buildMaintenanceCommand("ci-bun-cache-gc");
    expect(cacheCommand.env).not.toHaveProperty("KOMETA_PLEXTOKEN");
    expect(await buildMaintenanceCommand("ci-uv-cache-prune")).toMatchObject({
      command: ["uv", "cache", "prune", "--ci"],
      env: { UV_CACHE_DIR: "/woodpecker/uv-cache" },
    });
    expect(await buildMaintenanceCommand("ci-tool-cache-prune")).toMatchObject({
      command: ["bun", "/woodpecker/maintenance/tool-cache-gc.ts"],
      secretValues: [],
    });
    expect(await buildMaintenanceCommand("ci-trivy-db-refresh")).toMatchObject({
      command: [
        "trivy",
        "image",
        "--download-db-only",
        "--cache-dir",
        "/woodpecker/trivy-db",
      ],
    });
  });

  it("fails fast when Kometa credential files are absent", async () => {
    const plexPath = Bun.env["KOMETA_PLEXTOKEN_FILE"];
    const tmdbPath = Bun.env["KOMETA_TMDBAPIKEY_FILE"];
    setEnvironment("KOMETA_PLEXTOKEN_FILE", undefined);
    setEnvironment("KOMETA_TMDBAPIKEY_FILE", undefined);
    await expect(buildMaintenanceCommand("kometa")).rejects.toThrow(
      "KOMETA_PLEXTOKEN_FILE is required",
    );
    setEnvironment("KOMETA_PLEXTOKEN_FILE", plexPath);
    setEnvironment("KOMETA_TMDBAPIKEY_FILE", tmdbPath);
  });
});

describe("maintenance subprocess runner", () => {
  it("propagates non-zero exits without exposing secret values", async () => {
    const command: MaintenanceCommand = {
      kind: "kometa",
      command: [
        process.execPath,
        "-e",
        'console.log("stdout-value"); console.error("secret-value"); process.exit(7)',
      ],
      cwd: tmpdir(),
      env: {},
      secretValues: ["secret-value"],
    };
    const hooks: MaintenanceCommandHooks = {
      heartbeat: () => {
        // The heartbeat is not relevant to this exit-propagation assertion.
      },
      onCancellation: () => {
        // The subprocess is not cancelled in this assertion.
      },
    };

    await expect(spawnMaintenanceCommand(command, hooks)).rejects.toThrow(
      "kometa command exited 7: stdout-value\n<redacted>",
    );
  });

  it("heartbeats and terminates the subprocess on cancellation", async () => {
    const controller = new AbortController();
    let heartbeats = 0;
    let cancellations = 0;
    const command: MaintenanceCommand = {
      kind: "ci-uv-cache-prune",
      command: [process.execPath, "-e", "await Bun.sleep(60_000)"],
      cwd: tmpdir(),
      env: {},
      secretValues: [],
    };
    const hooks: MaintenanceCommandHooks = {
      heartbeat: () => {
        heartbeats += 1;
      },
      cancellationSignal: controller.signal,
      onCancellation: () => {
        cancellations += 1;
      },
      heartbeatIntervalMs: 10,
    };

    const run = spawnMaintenanceCommand(command, hooks);
    await Bun.sleep(30);
    controller.abort();
    await expect(run).rejects.toThrow("The operation was aborted");
    expect(heartbeats).toBeGreaterThan(0);
    expect(cancellations).toBe(1);
  });

  it("records success and failure through the activity boundary", async () => {
    const commands: MaintenanceCommand[] = [];
    const runner = async (
      command: MaintenanceCommand,
      _hooks: MaintenanceCommandHooks,
    ): Promise<number> => {
      commands.push(command);
      return 0;
    };
    const plexTokenPath = path.join(scratchDir, "kometa-plex-token-test");
    const tmdbKeyPath = path.join(scratchDir, "kometa-tmdb-key-test");
    setEnvironment("KOMETA_PLEXTOKEN_FILE", plexTokenPath);
    setEnvironment("KOMETA_TMDBAPIKEY_FILE", tmdbKeyPath);
    await Bun.write(plexTokenPath, "plex-secret-for-test");
    await Bun.write(tmdbKeyPath, "tmdb-secret-for-test");
    await executeMaintenance("kometa", runner, testHooks);
    expect(commands).toHaveLength(1);
    const exposition = await register.metrics();
    expect(exposition).toMatch(
      /kubernetes_maintenance_runs_total\{[^}]*maintenance_job="kometa"[^}]*outcome="success"/,
    );
    expect(exposition).toMatch(
      /kubernetes_maintenance_last_success_timestamp_seconds\{[^}]*maintenance_job="kometa"/,
    );

    // The activity context is supplied explicitly at this unit-test seam.
    await expect(
      executeMaintenance(
        "ci-bun-cache-gc",
        failingMaintenanceRunner,
        testHooks,
      ),
    ).rejects.toThrow("ci-bun-cache-gc command exited 9");
  });
});

async function failingMaintenanceRunner(
  _command: MaintenanceCommand,
  _hooks: MaintenanceCommandHooks,
): Promise<number> {
  return 9;
}

describe("Turbo cache cleanup", () => {
  it("authenticates, cleans both trusted and pull-request slugs, and records summed counts", async () => {
    const turboTokenPath = path.join(scratchDir, "turbo-cache-token-test");
    await Bun.write(turboTokenPath, "turbo-secret-for-test");
    setEnvironment("TURBO_CACHE_TOKEN_FILE", turboTokenPath);
    const requestUrls: string[] = [];
    let authorization = "";
    const fetcher: MaintenanceFetch = (input, init) => {
      const href =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      requestUrls.push(href);
      authorization = new Headers(init?.headers).get("Authorization") ?? "";
      const isPr = href.includes("slug=monorepo-pull-request");
      return Promise.resolve(
        Response.json(
          isPr ? { deleted: 5, scanned: 11 } : { deleted: 7, scanned: 19 },
        ),
      );
    };

    await expect(
      cleanTurboCache(fetcher, new AbortController().signal),
    ).resolves.toEqual({
      deleted: 12,
      scanned: 30,
    });
    expect(requestUrls).toHaveLength(2);
    expect(requestUrls[0]).toContain(
      "http://ci-cache.ci-cache.svc.cluster.local:7380/v8/clean",
    );
    expect(requestUrls[0]).toContain("slug=monorepo");
    expect(requestUrls[0]).toContain("olderThan=14");
    expect(requestUrls[1]).toContain("/v8/clean");
    expect(requestUrls[1]).toContain("slug=monorepo-pull-request");
    expect(requestUrls[1]).toContain("olderThan=14");
    expect(authorization).toBe("Bearer turbo-secret-for-test");
    const exposition = await register.metrics();
    expect(exposition).toContain(
      'maintenance_job="turbo-cache-clean",outcome="success"',
    );
    expect(exposition).toMatch(
      /turbo_cache_cleanup_entries_total\{[^}]*result="deleted"[^}]*\} 12/,
    );
    expect(exposition).toMatch(
      /turbo_cache_cleanup_entries_total\{[^}]*result="scanned"[^}]*\} 30/,
    );
  });

  it("rejects invalid responses and never includes the token in errors", async () => {
    const turboTokenPath = path.join(scratchDir, "turbo-cache-token-test");
    await Bun.write(turboTokenPath, "never-log-this-token");
    setEnvironment("TURBO_CACHE_TOKEN_FILE", turboTokenPath);

    let message = "";
    try {
      await cleanTurboCache(
        invalidTurboCacheFetcher,
        new AbortController().signal,
      );
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toContain("never-log-this-token");
    expect(message).toContain("deleted");
  });

  it("fails fast when the token file is not configured", async () => {
    const tokenPath = Bun.env["TURBO_CACHE_TOKEN_FILE"];
    setEnvironment("TURBO_CACHE_TOKEN_FILE", undefined);
    await expect(cleanTurboCache()).rejects.toThrow(
      "TURBO_CACHE_TOKEN_FILE is required",
    );
    setEnvironment("TURBO_CACHE_TOKEN_FILE", tokenPath);
  });
});
