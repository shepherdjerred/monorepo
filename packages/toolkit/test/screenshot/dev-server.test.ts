import { describe, expect, test, vi } from "vitest";
import { resolvePackage } from "#lib/screenshot/catalog.ts";
import {
  allocateFreePort,
  buildIsolatedDevLaunch,
} from "#lib/screenshot/dev-server.ts";

describe("screenshot dev-server port allocation", () => {
  test("returns preferredPort when it is free and falls back when busy", async () => {
    const freeCandidate = await allocateFreePort();
    const reused = await allocateFreePort(freeCandidate);
    expect(reused).toBe(freeCandidate);

    const occupied = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("busy"),
    });
    const busyPort = occupied.port;
    if (busyPort === undefined) {
      await occupied.stop(true);
      throw new Error("expected bound TCP port");
    }
    try {
      const fallback = await allocateFreePort(busyPort);
      expect(fallback).not.toBe(busyPort);
      expect(fallback).toBeGreaterThanOrEqual(1);
      expect(fallback).toBeLessThanOrEqual(65_535);
    } finally {
      await occupied.stop(true);
    }
  });

  test("honors excludedPorts when selecting a fallback port", async () => {
    const candidate = await allocateFreePort();
    const other = await allocateFreePort(candidate, new Set([candidate]));
    expect(other).not.toBe(candidate);
  });

  test("injects --ignore-lock --port for Astro entries and --strictPort for Vite entries", async () => {
    const astroLaunch = await buildIsolatedDevLaunch(
      resolvePackage("sjer-red"),
    );
    expect(astroLaunch.command).toEqual([
      "bun",
      "run",
      "dev",
      "--",
      "--ignore-lock",
      "--port",
      String(astroLaunch.port),
    ]);

    const docsWikiLaunch = await buildIsolatedDevLaunch(
      resolvePackage("docs-wiki"),
    );
    expect(docsWikiLaunch.command).toEqual([
      "bun",
      "run",
      "dev",
      "--",
      "--ignore-lock",
      "--port",
      String(docsWikiLaunch.port),
    ]);

    const viteLaunch = await buildIsolatedDevLaunch(resolvePackage("media"));
    expect(viteLaunch.command).toEqual([
      "bun",
      "run",
      "dev:fixture",
      "--",
      "--port",
      String(viteLaunch.port),
      "--strictPort",
    ]);
  });

  test("injects PORT environment variable for port-env entries (streambot)", async () => {
    const launch = await buildIsolatedDevLaunch(resolvePackage("streambot"));
    expect(launch.command).toEqual(["bun", "run", "preview:web"]);
    expect(launch.env["PORT"]).toBe(String(launch.port));
    expect(launch.port).toBeGreaterThanOrEqual(1);
    expect(launch.port).toBeLessThanOrEqual(65_535);

    const explicitPort = await allocateFreePort();
    const overridden = await buildIsolatedDevLaunch(
      resolvePackage("streambot"),
      { PORT: String(explicitPort) },
    );
    expect(overridden.port).toBe(explicitPort);
    expect(overridden.env["PORT"]).toBe(String(explicitPort));
  });

  test("rejects occupied, colliding, or invalid explicit port overrides before spawning", async () => {
    const occupied = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("occupied"),
    });
    const busyPort = occupied.port;
    if (busyPort === undefined) {
      await occupied.stop(true);
      throw new Error("expected bound TCP port");
    }
    try {
      await expect(
        buildIsolatedDevLaunch(resolvePackage("streambot"), {
          PORT: String(busyPort),
        }),
      ).rejects.toThrow("already in use");
      await expect(
        buildIsolatedDevLaunch(resolvePackage("alert-dashboard"), {
          PORT: String(busyPort),
        }),
      ).rejects.toThrow("already in use");
      await expect(
        buildIsolatedDevLaunch(resolvePackage("alert-dashboard"), {
          API_PORT: String(busyPort),
        }),
      ).rejects.toThrow("already in use");
      const freePort = await allocateFreePort();
      await expect(
        buildIsolatedDevLaunch(resolvePackage("alert-dashboard"), {
          PORT: String(freePort),
          API_PORT: String(freePort),
        }),
      ).rejects.toThrow("collides");
      await expect(
        buildIsolatedDevLaunch(resolvePackage("streambot"), {
          PORT: "not-a-port",
        }),
      ).rejects.toThrow("Invalid explicit PORT override");
    } finally {
      await occupied.stop(true);
    }
  });

  test("allocates 2 distinct Hub fixture ports while preserving OPS_FIXTURE", async () => {
    const launch = await buildIsolatedDevLaunch(
      resolvePackage("alert-dashboard"),
      { OPS_FIXTURE: "volume-aggregate" },
    );
    const webPort = Number(launch.env["PORT"]);
    const apiPort = Number(launch.env["API_PORT"]);
    expect(launch.command).toEqual(["bun", "run", "dev:fixture"]);
    expect(webPort).toBe(launch.port);
    expect(webPort).not.toBe(apiPort);
    expect(webPort).toBeGreaterThanOrEqual(1);
    expect(webPort).toBeLessThanOrEqual(65_535);
    expect(apiPort).toBeGreaterThanOrEqual(1);
    expect(apiPort).toBeLessThanOrEqual(65_535);
    expect(launch.env["OPS_FIXTURE"]).toBe("volume-aggregate");
  });

  test("allocates 4 distinct Scout dev ports in environment overrides", async () => {
    const launch = await buildIsolatedDevLaunch(resolvePackage("scout-app"));
    const ports = [
      Number(launch.env["SCOUT_DEV_WEB_PORT"]),
      Number(launch.env["SCOUT_DEV_BACKEND_PORT"]),
      Number(launch.env["SCOUT_DEV_TEMPORAL_PORT"]),
      Number(launch.env["SCOUT_DEV_TEMPORAL_UI_PORT"]),
    ];
    expect(ports[0]).toBe(launch.port);
    expect(new Set(ports).size).toBe(4);
    for (const port of ports) {
      expect(port).toBeGreaterThanOrEqual(1);
      expect(port).toBeLessThanOrEqual(65_535);
    }
  });

  test("builds preview launch with --port and --host 127.0.0.1 for Astro entries", async () => {
    const launch = await buildIsolatedDevLaunch(
      resolvePackage("ts-mc-docs"),
      {},
      "preview",
    );
    expect(launch.host).toBe("127.0.0.1");
    expect(launch.command).toEqual([
      "bun",
      "run",
      "preview",
      "--",
      "--port",
      String(launch.port),
      "--host",
      "127.0.0.1",
    ]);
  });

  test("falls back to devCommand with stderr warning when previewCommand is unset", async () => {
    const errors: string[] = [];
    const stderrSpy = vi
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        errors.push(args.map(String).join(" "));
      });
    try {
      const launch = await buildIsolatedDevLaunch(
        resolvePackage("media"),
        {},
        "preview",
      );
      expect(launch.host).toBe("localhost");
      expect(launch.command).toEqual([
        "bun",
        "run",
        "dev:fixture",
        "--",
        "--port",
        String(launch.port),
        "--strictPort",
      ]);
      expect(errors.join("\n")).toContain("previewCommand is not configured");
    } finally {
      stderrSpy.mockRestore();
    }
  });
});
