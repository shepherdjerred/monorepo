import { HubFederatedSearchResponseSchema } from "@shepherdjerred/console-client";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";

import {
  registerSearchRoutes,
  type SearchAlertPort,
  type SearchOpsPort,
} from "#server/search-routes";
import {
  parseCanonicalEntityRef,
  rankSearchResults,
} from "#server/search/ranking";
import { AlertListResponseSchema } from "#shared/schema";

function emptyAlertService(): SearchAlertPort {
  return {
    listAlerts: () =>
      Promise.resolve(
        AlertListResponseSchema.parse({ items: [], nextCursor: null }),
      ),
    openCounts: () => Promise.resolve({ open: 0, critical: 0, warning: 0 }),
  };
}

function opsWithFacets(): SearchOpsPort {
  return {
    freshSnapshot: () => Promise.resolve({ fresh: { sections: [] } }),
    facets: () =>
      Promise.resolve({
        facets: {
          flags: {
            totalFlags: 2,
            prodEnabledCount: 1,
            betaEnabledCount: 2,
            defaultOffExceptionsCount: 1,
            overdueExceptionsCount: 0,
            namespaces: [],
            flags: [
              {
                namespace: "scout",
                key: "scout-voice-recap",
                prodEnabled: false,
                betaEnabled: true,
                issue: "AI-412",
                defaultOffReason: "Validating budget",
              },
              {
                namespace: "default",
                key: "hub-graphs-enabled",
                prodEnabled: true,
                betaEnabled: true,
              },
            ],
          },
          golink: {
            totalLinks: 2,
            countsByTier: { manual: 2 },
            links: [
              {
                slug: "scout-dash",
                targetUrl: "https://hub.tailnet-1a49.ts.net/services/scout",
                tier: "manual",
                clicks: 42,
              },
              {
                slug: "inc-runbook",
                targetUrl: "https://docs.sjer.red/incidents",
                tier: "manual",
                clicks: 7,
              },
            ],
          },
        },
      }),
  };
}

describe("Exact canonical entity ref ranking", () => {
  test("parses all supported canonical entity refs case-insensitively", () => {
    for (const ref of [
      "AI-42",
      "sj-7",
      "FM-905",
      "inc-12",
      "SEC-9",
      "err-100",
      "EXP-5",
      "mb-12",
      "MT-3",
    ]) {
      expect(parseCanonicalEntityRef(ref)).toBe(ref.toUpperCase());
    }
    expect(parseCanonicalEntityRef("scout")).toBeNull();
    expect(parseCanonicalEntityRef("INC-")).toBeNull();
    expect(parseCanonicalEntityRef("FOO-12")).toBeNull();
  });

  test("ranks exact canonical ID matches ahead of partial matches and deduplicates by id", () => {
    const ranked = rankSearchResults(
      [
        {
          id: "service:incidents",
          category: "Services",
          label: "Incidents service",
          href: `${APP_HOSTS.hub}/services/incidents`,
        },
        {
          id: "tracker:AI-999",
          category: "Tracker",
          label: "AI-999 · Follow-up for INC-12",
          href: `${APP_HOSTS.tracker}/issues/AI-999`,
        },
        {
          id: "incident:INC-12",
          category: "Incidents",
          label: "INC-12 · Main CI red",
          href: `${APP_HOSTS.hub}/incidents/INC-12`,
        },
        {
          id: "incident:INC-12",
          category: "Incidents",
          label: "INC-12 · Main CI red",
          href: `${APP_HOSTS.hub}/incidents/INC-12`,
        },
      ],
      "inc-12",
    );
    expect(ranked.map((r) => r.id)).toEqual([
      "incident:INC-12",
      "service:incidents",
      "tracker:AI-999",
    ]);
  });
});

describe("Hub federated search — incidents & security points", () => {
  test("looks up exact INC-N via byRef even when absent from list, and requests limit=200", async () => {
    const requestedPaths: string[] = [];
    const app = new Hono();
    registerSearchRoutes(app, {
      service: emptyAlertService(),
      ops: opsWithFacets(),
      internalRequest: (path) => {
        requestedPaths.push(path);
        if (path.startsWith("/api/incidents/trpc/byRef")) {
          return Promise.resolve(
            Response.json({
              result: {
                data: {
                  id: "inc-uuid-1",
                  number: 1,
                  identifier: "INC-1",
                  title: "Historical outage beyond latest 200",
                  severity: "sev1",
                  status: "resolved",
                },
              },
            }),
          );
        }
        if (path.startsWith("/api/incidents/trpc/list")) {
          expect(decodeURIComponent(path)).toContain('"limit":200');
          return Promise.resolve(
            Response.json({
              result: {
                data: [
                  {
                    id: "inc-uuid-250",
                    number: 250,
                    identifier: "INC-250",
                    title: "Recurrence of INC-1 symptoms",
                    severity: "sev2",
                    status: "open",
                  },
                ],
              },
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    const response = await app.request(
      "/api/v1/search?q=inc-1&scope=incidents",
    );
    expect(response.status).toBe(200);
    const body = HubFederatedSearchResponseSchema.parse(await response.json());
    expect(body.degradedSources).toEqual([]);
    expect(body.results.map((r) => r.id)).toEqual([
      "incident:INC-1",
      "incident:INC-250",
    ]);
    expect(
      requestedPaths.some((p) => p.startsWith("/api/incidents/trpc/byRef")),
    ).toBe(true);
  });

  test("searches security findings (including exact SEC-N) and attack-surface points", async () => {
    const app = new Hono();
    registerSearchRoutes(app, {
      service: emptyAlertService(),
      ops: opsWithFacets(),
      internalRequest: (path) => {
        if (path.startsWith("/api/security/trpc/getFinding")) {
          return Promise.resolve(
            Response.json({
              result: {
                data: {
                  id: "f-9",
                  identifier: "SEC-9",
                  title: "Missing bearer check",
                  severity: "high",
                  status: "open",
                  projectSlug: "monorepo",
                },
              },
            }),
          );
        }
        if (path.startsWith("/api/security/trpc/listFindings")) {
          return Promise.resolve(Response.json({ result: { data: [] } }));
        }
        if (path === "/api/security/trpc/listProjects") {
          return Promise.resolve(
            Response.json({
              result: {
                data: [{ id: "p-1", slug: "monorepo", name: "Monorepo" }],
              },
            }),
          );
        }
        if (path.startsWith("/api/security/trpc/listPoints")) {
          return Promise.resolve(
            Response.json({
              result: {
                data: [
                  {
                    id: "pt-1",
                    title: "SEC-9 related auth middleware",
                    lane: "authn",
                    status: "verified",
                    filePath: "src/server/auth.ts",
                  },
                ],
              },
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    const response = await app.request("/api/v1/search?q=SEC-9&scope=security");
    expect(response.status).toBe(200);
    const body = HubFederatedSearchResponseSchema.parse(await response.json());
    expect(body.degradedSources).toEqual([]);
    expect(body.results.map((r) => r.id)).toEqual([
      "security:SEC-9",
      "security-point:pt-1",
    ]);
    expect(body.results[1]?.href).toBe(`${APP_HOSTS.hub}/security/monorepo`);
  });
});

describe("Hub federated search — merge, flags & golink", () => {
  test("searches Merge batches (MB-N) and trains (MT-N) with bearer auth and ranks exact refs first", async () => {
    const app = new Hono();
    registerSearchRoutes(app, {
      service: emptyAlertService(),
      ops: opsWithFacets(),
      upstreams: { mergeInternalToken: "merge-secret-token" },
      internalRequest: (path, _signal, headers) => {
        if (path.startsWith("/api/merge/")) {
          expect(headers?.["authorization"]).toBe("Bearer merge-secret-token");
        }
        if (path === "/api/merge/internal/v1/batches/MB-12") {
          return Promise.resolve(
            Response.json({
              id: "MB-12",
              state: "checking",
              mode: "single",
              trainId: "MT-3",
              members: [{ pr: 7400, branch: "feat/hub-search" }],
            }),
          );
        }
        if (path === "/api/merge/internal/v1/batches") {
          return Promise.resolve(Response.json({ items: [] }));
        }
        if (path === "/api/merge/internal/v1/trains") {
          return Promise.resolve(
            Response.json({
              items: [
                {
                  id: "MT-3",
                  state: "verifying",
                  branchName: "merge-train/mt-3",
                  members: [{ batchId: "MB-12", prs: [7400] }],
                },
              ],
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    const batchRes = await app.request("/api/v1/search?q=MB-12&scope=merge");
    expect(batchRes.status).toBe(200);
    const batchBody = HubFederatedSearchResponseSchema.parse(
      await batchRes.json(),
    );
    expect(batchBody.degradedSources).toEqual([]);
    expect(batchBody.results[0]).toMatchObject({
      id: "merge:MB-12",
      category: "Merge",
      href: `${APP_HOSTS.hub}/merge?batch=MB-12`,
    });
    expect(batchBody.results.some((r) => r.id === "merge-train:MT-3")).toBe(
      true,
    );

    const trainRes = await app.request("/api/v1/search?q=MT-3&scope=merge");
    expect(trainRes.status).toBe(200);
    const trainBody = HubFederatedSearchResponseSchema.parse(
      await trainRes.json(),
    );
    expect(trainBody.results[0]).toMatchObject({
      id: "merge-train:MT-3",
      category: "Merge",
      href: `${APP_HOSTS.hub}/merge?q=MT-3`,
    });
  });

  test("searches Flags and Golink from ops facets and bounds slow Merge requests", async () => {
    const app = new Hono();
    registerSearchRoutes(app, {
      service: emptyAlertService(),
      ops: opsWithFacets(),
      upstreams: {
        mergeInternalToken: "merge-secret-token",
        sourceTimeoutMs: 40,
      },
      internalRequest: (path, signal) => {
        if (path.startsWith("/api/merge/")) {
          return new Promise<Response>((resolve) => {
            const slow = setTimeout(() => {
              resolve(Response.json({ items: [] }));
            }, 5000);
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(slow);
              },
              { once: true },
            );
          });
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    const res = await app.request("/api/v1/search?q=scout");
    expect(res.status).toBe(200);
    const body = HubFederatedSearchResponseSchema.parse(await res.json());
    expect(body.degradedSources).toContain("merge");
    expect(
      body.results.some(
        (r) =>
          r.id === "flag:scout:scout-voice-recap" &&
          r.href === `${APP_HOSTS.flags}/scout/prod/scout-voice-recap`,
      ),
    ).toBe(true);
    expect(
      body.results.some(
        (r) =>
          r.id === "golink:scout-dash" &&
          r.href === `${APP_HOSTS.golink}/scout-dash`,
      ),
    ).toBe(true);
  });
});
