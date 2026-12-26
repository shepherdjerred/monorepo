import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BrowserManager } from "#core/manager.ts";
import { createBearerScopeResolver, createBrowserApp } from "#server/app.ts";

async function withManager(
  run: (manager: BrowserManager) => Promise<void>,
): Promise<void> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-errors-test-"));
  try {
    const manager = new BrowserManager({
      host: "cluster-browser",
      hostKind: "cluster",
      profilesDir: path.join(tmp, "profiles"),
      extensionsDir: path.join(tmp, "extensions"),
      browsersDir: path.join(tmp, "browsers"),
      recordingsDir: path.join(tmp, "recordings"),
      reportsDir: path.join(tmp, "reports"),
    });
    await manager.init();
    await run(manager);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

describe("browser server error reporting", () => {
  it("reports the original error behind unexpected failures only", async () => {
    await withManager(async (manager) => {
      const reported: Error[] = [];
      const app = createBrowserApp({
        manager,
        resolveScope: createBearerScopeResolver(new Map([["tok", "local"]])),
        reportError: (error) => reported.push(error),
      });
      const headers = {
        authorization: "Bearer tok",
        "content-type": "application/json",
      };
      const createOverRest = async (name: string) => {
        const response = await app.request("/v1/profiles", {
          method: "POST",
          headers,
          body: JSON.stringify({ name }),
        });
        return response.status;
      };

      const restFailure = new Error("disk is gone");
      const create = vi
        .spyOn(manager.profiles, "create")
        .mockRejectedValueOnce(restFailure);
      expect(await createOverRest("one")).toBe(500);
      expect(reported).toEqual([restFailure]);

      // A page that never settles is an expected outcome, not a fault.
      const timeout = new Error("Timeout 30000ms exceeded.");
      timeout.name = "TimeoutError";
      create.mockRejectedValueOnce(timeout);
      expect(await createOverRest("two")).toBe(500);

      // Invalid input is the caller's mistake.
      expect(await createOverRest("../escape")).toBe(400);
      expect(reported).toEqual([restFailure]);

      const trpcFailure = new Error("chromium did not launch");
      vi.spyOn(manager, "doctor").mockRejectedValueOnce(trpcFailure);
      const doctor = await app.request("/trpc/doctor", {
        method: "POST",
        headers,
        body: "{}",
      });
      expect(doctor.status).toBe(500);
      expect(reported).toEqual([restFailure, trpcFailure]);
    });
  });
});

describe("browser server auth, REST shim, and fleet heartbeats", () => {
  it("enforces bearer scopes and exposes fleet overview for Hub", async () => {
    await withManager(async (manager) => {
      const app = createBrowserApp({
        manager,
        resolveScope: createBearerScopeResolver(
          new Map([
            ["tok-hub", "hub"],
            ["tok-device", "device"],
            ["tok-bazarr", "bazarr"],
          ]),
        ),
      });

      const health = await app.request("/healthz");
      expect(health.status).toBe(200);

      // Unauthenticated tRPC & REST must reject with 401.
      const unauth = await app.request("/v1/profiles");
      expect(unauth.status).toBe(401);

      // Bazarr can create its own `subhd` profile, but cannot create `streambot`.
      const okProfile = await app.request("/v1/profiles", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-bazarr",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "subhd" }),
      });
      expect(okProfile.status).toBe(200);

      const forbiddenProfile = await app.request("/v1/profiles", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-bazarr",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "streambot" }),
      });
      expect(forbiddenProfile.status).toBe(403);

      // Workstation heartbeat ingestion + Hub fleet overview.
      manager.recordHeartbeat("device", {
        host: "macbook",
        platform: "darwin/arm64",
        protocolVersion: 1,
        chromiumVersion: "158.0.8127.107",
        sharedPoolRunning: true,
        extensions: [],
        sessions: [],
        profiles: [],
        tabs: [],
        recentEvents: [],
        reportedAt: new Date().toISOString(),
      });

      const overview = await manager.fleetOverview("hub");
      expect(overview.hosts.map((h) => h.host)).toEqual([
        "cluster-browser",
        "macbook",
      ]);
      expect(overview.hosts[1]?.online).toBe(true);
    });
  });
});
