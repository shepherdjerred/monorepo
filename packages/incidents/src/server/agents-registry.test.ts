import {
  createRecordedRegistryFetch,
  flushMicrotasks,
} from "@shepherdjerred/agent-identity/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ActorMetadataSchema,
  DeclareIncidentInputSchema,
  IncidentSignalInputSchema,
  TakeCommandInputSchema,
  type ActorInput,
} from "#shared/contract.ts";
import { staticIncidentsFlags } from "#infrastructure/flags.ts";
import { createInMemoryIncidentsRepository } from "#infrastructure/in-memory-repository.ts";
import {
  createIncidentsAgentsReporter,
  createIncidentsAgentsReporterFromEnv,
} from "#server/agents-registry.ts";
import { createIncidentEventBus } from "#server/event-bus.ts";
import { createIncidentsService } from "#server/service.ts";

const UpsertLinksBodySchema = z.object({
  agentKey: z.string(),
  links: z.array(
    z.object({
      kind: z.string(),
      ref: z.string(),
      role: z.string().optional(),
      url: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

function makeActor(key: string, name: string, extra = {}): ActorInput {
  return {
    key,
    kind: "agent",
    name,
    metadata: {
      harness: "claude-code",
      effort: "high",
      machineId: "karpathy",
      ...extra,
    },
  };
}

describe("Incidents ActorMetadataSchema & disabled reporter", () => {
  it("accepts extended AgentMetadata fields while staying backward compatible", () => {
    const parsed = ActorMetadataSchema.parse({
      hostname: "karpathy",
      harness: "codex",
      effort: "high",
      sessionFile: "/tmp/rollout.jsonl",
      herdrCoreId: "core-1",
      machineId: "karpathy",
      launchId: "launch-1",
      brimSessionId: "brim-1",
      costProvenance: "subscription_quota",
      herdrSpaceName: "monorepo",
      herdrTabName: "incidents",
      herdrPane: "pane-1",
    });
    expect(parsed.effort).toBe("high");
    expect(parsed.brimSessionId).toBe("brim-1");
  });

  it("is a no-op when AGENTS_API_URL is unset", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const agents = createIncidentsAgentsReporterFromEnv(
      {},
      { fetch: fetchMock },
    );
    expect(agents.enabled).toBe(false);

    let now = new Date("2026-12-01T00:00:00Z");
    const service = createIncidentsService({
      repository: createInMemoryIncidentsRepository(),
      bus: createIncidentEventBus(),
      flags: staticIncidentsFlags(),
      publicOrigin: "https://hub.example.test",
      clock: () => now,
      newId: () => crypto.randomUUID(),
      newToken: () => "tok-".repeat(8),
      agents,
    });

    await service.declare(
      DeclareIncidentInputSchema.parse({
        actor: makeActor("claude-code:a1", "Agent 1"),
        title: "Delivery stalled",
        systems: ["delivery"],
        exitCondition: "Deployments flowing",
      }),
    );
    now = new Date("2026-12-01T00:10:00Z");
    await flushMicrotasks();
    expect(requests).toHaveLength(0);
  });
});

describe("Incidents AgentsRegistryClient link emission", () => {
  it("emits incident links and via_incident alert links across create, dispatch, commander, affected, handoff, and suspect match", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const agents = createIncidentsAgentsReporter({
      baseUrl: "https://agents.example.test",
      token: "inc-token",
      publicOrigin: "https://hub.example.test",
      fetch: fetchMock,
    });

    let now = new Date("2026-12-01T00:00:00Z");
    const service = createIncidentsService({
      repository: createInMemoryIncidentsRepository(),
      bus: createIncidentEventBus(),
      flags: staticIncidentsFlags({
        takeoverGraceSeconds: 60,
        takeoverSpawnEnabled: true,
      }),
      publicOrigin: "https://hub.example.test",
      clock: () => now,
      newId: () => crypto.randomUUID(),
      newToken: () => "dispatch-token-1234567890",
      agents,
    });

    const creator = makeActor("claude-code:creator", "Creator");
    const dispatcher = makeActor("codex:dispatcher", "Dispatcher");
    const commander = makeActor("claude-code:commander", "Commander");
    const affected = makeActor("codex:affected", "Affected");
    const suspect = makeActor("claude-code:suspect", "Suspect", {
      branch: "fix/broken-main",
    });

    const created = await service.declare(
      DeclareIncidentInputSchema.parse({
        actor: creator,
        title: "Main CI red",
        systems: ["main-ci"],
        exitCondition: "Main green",
        suspect: { branch: "fix/broken-main" },
        links: [
          {
            kind: "alert",
            ref: "fp-alert-1",
            title: "MainCiFailing",
            url: "https://alerts.example.test/fp-alert-1",
          },
        ],
      }),
    );

    await service.applySignals([
      IncidentSignalInputSchema.parse({
        source: "alertmanager",
        key: "fp-alert-2",
        firing: true,
        system: "main-ci",
        severity: "sev1",
        title: "WoodpeckerStuck",
        exitCondition: "Woodpecker healthy",
        observedAt: now.toISOString(),
      }),
    ]);

    await service.join({ actor: affected, ref: created.identifier });
    const checked = await service.check({ actor: suspect, system: "main-ci" });
    expect(checked.incidents[0]?.relation.suspect).toBe(true);

    now = new Date("2026-12-01T00:05:00Z");
    const taken = await service.take(
      TakeCommandInputSchema.parse({
        actor: dispatcher,
        ref: created.identifier,
        dispatch: true,
      }),
    );
    expect(taken.outcome).toBe("dispatching");
    if (taken.outcome !== "dispatching") throw new Error("expected dispatch");

    const claimed = await service.claimDispatch({
      actor: commander,
      ref: created.identifier,
      dispatchToken: taken.dispatchToken,
    });

    await service.handoff({
      actor: commander,
      ref: created.identifier,
      expectedRevision: claimed.revision,
      to: creator.key,
    });

    await flushMicrotasks();

    const linkPayloads = requests
      .filter((req) => req.url.endsWith("/trpc/agents.upsertLinks"))
      .map((req) => UpsertLinksBodySchema.parse(req.body));

    expect(requests[0]?.authorization).toBe("Bearer inc-token");

    const findLinks = (agentKey: string) =>
      linkPayloads
        .filter((entry) => entry.agentKey === agentKey)
        .flatMap((entry) => entry.links);

    expect(findLinks(creator.key)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "incident",
          ref: "INC-1",
          role: "creator",
          url: "https://hub.example.test/incidents/INC-1",
        }),
        expect.objectContaining({
          kind: "alert",
          ref: "fp-alert-1",
          role: "via_incident",
          metadata: { incident: "INC-1" },
        }),
        expect.objectContaining({
          kind: "alert",
          ref: "fp-alert-2",
          role: "via_incident",
          metadata: { incident: "INC-1" },
        }),
        expect.objectContaining({
          kind: "incident",
          ref: "INC-1",
          role: "commander",
        }),
      ]),
    );

    for (const [actor, role] of [
      [affected, "affected"],
      [suspect, "suspect"],
      [dispatcher, "dispatcher"],
      [commander, "commander"],
    ] as const) {
      expect(findLinks(actor.key)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "incident", ref: "INC-1", role }),
          expect.objectContaining({
            kind: "alert",
            ref: "fp-alert-1",
            role: "via_incident",
          }),
          expect.objectContaining({
            kind: "alert",
            ref: "fp-alert-2",
            role: "via_incident",
          }),
        ]),
      );
    }
  });
});
