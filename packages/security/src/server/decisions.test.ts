import { it, expect } from "vitest";
import { createSecurityFixtureHubServer } from "#server/hub-server.ts";

async function setup() {
  const hub = await createSecurityFixtureHubServer();
  const ctx = hub.trpc.createContext(new Request("http://localhost/"));
  const caller = hub.trpc.router.createCaller(ctx);
  const create = (fingerprint: string, evidenceKey = "original") =>
    caller.upsertFinding({
      evidenceKey,
      projectSlug: "monorepo",
      actor: { kind: "agent", name: "Test", key: "agent:test" },
      fingerprint,
      title: "Inventory isolation test",
      category: "dependency-vulnerability",
      severity: "critical",
    });
  return { hub, caller, create };
}

it("keeps archived scanner evidence reachable only by explicit lookups", async () => {
  const { hub, caller, create } = await setup();
  const before = await caller.attackSurfaceMap({ projectSlug: "monorepo" });
  const row = await create("trivy:img:example:package:target");
  const after = await caller.attackSurfaceMap({ projectSlug: "monorepo" });
  expect(after.kpis).toEqual(before.kpis);
  expect(await caller.listFindings({ search: row.title })).toEqual([]);
  expect(
    await caller.listFindings({ search: row.title, includeArchived: true }),
  ).toHaveLength(1);
  const archived = await caller.getFinding({ ref: row.identifier });
  expect(archived.archived).toBe(true);
  await hub.close();
});

it("reopens a dismissed assessment when the evidence changes", async () => {
  const { hub, caller, create } = await setup();
  const row = await create("triage:changed");
  await caller.decideFinding({
    ref: row.identifier,
    action: "dismiss",
    rationale: "Scope excluded",
    expectedUpdatedAt: row.updatedAt,
  });
  const same = await create("triage:changed");
  expect(same.status).toBe("false_positive");
  const changed = await create("triage:changed", "revised");
  expect(changed.status).toBe("open");
  expect(changed.decisionStale).toBe(true);
  expect(changed.decisions?.[0]?.rationale).toBe("Scope excluded");
  await hub.close();
});

it("requires operator identity and a fresh revision, retaining decision history", async () => {
  const { hub, caller, create } = await setup();
  const row = await create("triage:example");
  const input = {
    ref: row.identifier,
    expectedUpdatedAt: row.updatedAt,
    rationale: "Check coverage",
    action: "reassess" as const,
  };
  const unverified = hub.trpc.router.createCaller({
    service: hub.service,
    viewer: { kind: "human", name: "Test", key: "test" },
  });
  await expect(unverified.decideFinding(input)).rejects.toThrow(
    "verification unavailable",
  );
  await expect(
    caller.decideFinding({ ...input, action: "accept" }),
  ).rejects.toThrow();
  const requested = await caller.decideFinding(input);
  expect(
    await caller.listFindings({ reassessmentRequested: true }),
  ).toHaveLength(1);
  await expect(caller.decideFinding(input)).rejects.toThrow("Finding changed");
  const result = await caller.decideFinding({
    ...input,
    expectedUpdatedAt: requested.updatedAt,
    action: "defer",
    until: "2099-01-01T00:00:00.000Z",
  });
  expect(result.decisions?.map((d) => d.action)).toEqual(["defer", "reassess"]);
  expect(result.reassessmentRequested).toBe(false);
  await hub.close();
});
