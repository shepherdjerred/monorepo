import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { ResolveFindingRefResultSchema } from "#shared/finding-ref.ts";
import { createInMemorySecurityRepository } from "#infrastructure/in-memory-repository.ts";
import { createSecurityHubServer } from "#server/hub-server.ts";

const HUMAN = { key: "human:jerred", kind: "human" as const, name: "Jerred" };

function createTestApp() {
  const server = createSecurityHubServer({
    repository: createInMemorySecurityRepository(),
    clock: () => new Date("2026-12-27T00:00:00.000Z"),
  });
  const app = new Hono();
  server.register(app);
  return { app, server };
}

describe("security REST finding ref resolution", () => {
  it("resolves SEC-N, lowercase sec-n, numeric, and UUID refs to JSON or 302 redirect", async () => {
    const { app, server } = createTestApp();
    await server.service.upsertProject({
      actor: HUMAN,
      slug: "monorepo",
      name: "Monorepo",
    });
    const created = await server.service.upsertFinding({
      actor: HUMAN,
      projectSlug: "monorepo",
      title: "Unauthenticated endpoint",
      severity: "high",
      category: "access-control",
    });

    const jsonRes = await app.request("/findings/SEC-1");
    expect(jsonRes.status).toBe(200);
    const body = ResolveFindingRefResultSchema.parse(await jsonRes.json());
    expect(body).toEqual({
      findingId: created.id,
      identifier: "SEC-1",
      projectSlug: "monorepo",
      path: "/security/monorepo/findings/SEC-1",
    });

    const lowerRes = await app.request("/findings/sec-1");
    expect(lowerRes.status).toBe(200);
    expect(ResolveFindingRefResultSchema.parse(await lowerRes.json())).toEqual(
      body,
    );

    const uuidRes = await app.request(`/findings/${created.id}`);
    expect(uuidRes.status).toBe(200);
    expect(ResolveFindingRefResultSchema.parse(await uuidRes.json())).toEqual(
      body,
    );

    const redirectRes = await app.request("/findings/sec-1?redirect=1");
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get("location")).toBe(
      "/security/monorepo/findings/SEC-1",
    );

    const redirectTrueRes = await app.request("/findings/1?redirect=true");
    expect(redirectTrueRes.status).toBe(302);
    expect(redirectTrueRes.headers.get("location")).toBe(
      "/security/monorepo/findings/SEC-1",
    );
  });

  it("returns 404 for unknown refs and 400 for invalid refs", async () => {
    const { app } = createTestApp();

    const missing = await app.request("/findings/SEC-999");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: 'Finding "SEC-999" not found',
    });

    const tooLong = await app.request(`/findings/${"x".repeat(65)}`);
    expect(tooLong.status).toBe(400);
  });

  it("exposes resolveFindingRef via tRPC caller", async () => {
    const { server } = createTestApp();
    await server.service.upsertProject({
      actor: HUMAN,
      slug: "dotfiles",
      name: "Dotfiles",
    });
    const created = await server.service.upsertFinding({
      actor: HUMAN,
      projectSlug: "dotfiles",
      title: "Shell injection in helper",
      severity: "medium",
      category: "injection",
    });

    const caller = server.trpc.router.createCaller({
      service: server.service,
      viewer: HUMAN,
    });
    const resolved = await caller.resolveFindingRef({ ref: "SEC-1" });
    expect(resolved).toEqual({
      findingId: created.id,
      identifier: "SEC-1",
      projectSlug: "dotfiles",
      path: "/security/dotfiles/findings/SEC-1",
    });
  });
});
