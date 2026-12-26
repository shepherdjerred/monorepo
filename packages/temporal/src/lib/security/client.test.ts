import { describe, expect, test } from "vitest";
import {
  createHubSecurityClient,
  resolveHubSecurityConfig,
  type HubSecurityTrpcError,
} from "./client.ts";

describe("resolveHubSecurityConfig", () => {
  test("reads OPS_DASHBOARD_URL with fallback to ALERT_DASHBOARD_URL and optional token", () => {
    expect(resolveHubSecurityConfig({})).toBeUndefined();
    expect(
      resolveHubSecurityConfig({
        OPS_DASHBOARD_URL: "https://hub.internal///",
        OPS_INGEST_TOKEN: "secret-token",
      }),
    ).toEqual({
      baseUrl: "https://hub.internal",
      token: "secret-token",
    });
    expect(
      resolveHubSecurityConfig({
        ALERT_DASHBOARD_URL: "https://hub-fallback.internal",
      }),
    ).toEqual({
      baseUrl: "https://hub-fallback.internal",
    });
  });
});

describe("createHubSecurityClient", () => {
  test("sends tRPC GET query and POST mutation envelopes with auth header", async () => {
    const calls: {
      url: string;
      method: string;
      auth: string | null;
      body: string | null;
    }[] = [];
    const client = createHubSecurityClient({
      baseUrl: "https://hub.internal/",
      token: "tok-123",
      fetchImpl: async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const headers = new Headers(init?.headers);
        calls.push({
          url,
          method: init?.method ?? "GET",
          auth: headers.get("authorization"),
          body: typeof init?.body === "string" ? init.body : null,
        });
        if (url.includes("/listFindings")) {
          return Response.json({
            result: {
              data: [
                {
                  id: "f-1",
                  number: 1,
                  identifier: "SEC-1",
                  projectSlug: "monorepo",
                  fingerprint: "trivy:fs:CVE-2026-1:pkg:bun.lock",
                  title: "test",
                  severity: "critical",
                  category: "dependency-vulnerability",
                  status: "accepted_risk",
                  commit: "abc1234",
                },
              ],
            },
          });
        }
        return Response.json({
          result: {
            data: {
              id: "scan-1",
              projectSlug: "monorepo",
              kind: "trivy-daily",
              title: "Daily Trivy vulnerability scan",
              commit: "abc1234",
              scope: "main fs",
              summary: "0 HIGH/CRITICAL",
            },
          },
        });
      },
    });

    const scan = await client.logScan({
      actor: { key: "system:test", kind: "system", name: "Test" },
      projectSlug: "monorepo",
      kind: "trivy-daily",
      title: "Daily Trivy vulnerability scan",
    });
    expect(scan.id).toBe("scan-1");

    const findings = await client.listFindings({
      projectSlug: "monorepo",
      statuses: ["open"],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.status).toBe("accepted_risk");

    expect(calls[0]).toMatchObject({
      url: "https://hub.internal/api/security/trpc/logScan",
      method: "POST",
      auth: "Bearer tok-123",
    });
    expect(calls[1]?.method).toBe("GET");
    expect(calls[1]?.url).toContain(
      "https://hub.internal/api/security/trpc/listFindings?input=",
    );
  });

  test("surfaces typed HubSecurityTrpcError on tRPC error payloads", async () => {
    const client = createHubSecurityClient({
      baseUrl: "https://hub.internal",
      fetchImpl: async () =>
        Response.json(
          {
            error: {
              message: 'Project "monorepo" not found',
              data: { code: "NOT_FOUND", httpStatus: 404 },
            },
          },
          { status: 404 },
        ),
    });

    await expect(
      client.logScan({
        actor: { key: "system:test", kind: "system", name: "Test" },
        projectSlug: "monorepo",
        kind: "trivy-daily",
        title: "Daily Trivy",
      }),
    ).rejects.toMatchObject({
      name: "HubSecurityTrpcError",
      code: "NOT_FOUND",
      httpStatus: 404,
    } satisfies Partial<HubSecurityTrpcError>);
  });
});
