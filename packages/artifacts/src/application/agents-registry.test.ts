import {
  createRecordedRegistryFetch,
  flushMicrotasks,
} from "@shepherdjerred/agent-identity/testing";
import { describe, expect, it } from "vitest";
import { ActorMetadataSchema, ActorSchema } from "#shared/contract.ts";
import {
  createArtifactsAgentsReporter,
  createArtifactsAgentsReporterFromEnv,
  isPlanArtifact,
} from "#infrastructure/agents-registry.ts";
import type { Caller } from "./types.ts";

function makeCaller(metadata: Caller["metadata"] = {}): Caller {
  return {
    id: "actor-1",
    key: "claude-code:sess-art-1",
    kind: "agent",
    name: "Claude",
    workspaceKey: "macbook:/repo",
    metadata,
  };
}

describe("Artifacts ActorMetadataSchema & AgentsRegistryClient", () => {
  it("accepts legacy and extended AgentMetadata fields", () => {
    const actor = ActorSchema.parse({
      key: "codex:sess-1",
      kind: "agent",
      name: "Codex",
      metadata: {
        harness: "codex",
        herdrWorkspace: "ws-1",
        effort: "high",
        sessionFile: "/tmp/rollout.jsonl",
        herdrCoreId: "core-1",
        machineId: "macbook",
        launchId: "launch-1",
        brimSessionId: "brim-1",
        costProvenance: "api_billed",
        herdrSpaceName: "monorepo",
        herdrTabName: "artifacts",
        herdrPane: "pane-1",
      },
    });
    expect(ActorMetadataSchema.parse(actor.metadata).effort).toBe("high");
    expect(actor.metadata.herdrSpaceName).toBe("monorepo");
  });

  it("is a no-op when AGENTS_API_URL is unset", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createArtifactsAgentsReporterFromEnv(
      {},
      { fetch: fetchMock },
    );
    expect(reporter.enabled).toBe(false);

    reporter.recordArtifactPublished(makeCaller(), {
      artifactId: "11111111-1111-4111-8111-111111111111",
      kind: "html",
      boardSlug: "demo",
      versionNumber: 1,
      title: "Preview",
      entryPath: "index.html",
      reviewUrl:
        "https://artifacts.example.test/a/11111111-1111-4111-8111-111111111111",
    });

    await flushMicrotasks();
    expect(requests).toHaveLength(0);
  });

  it("emits only an artifact link for non-plan artifacts", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createArtifactsAgentsReporter({
      baseUrl: "https://agents.example.test",
      token: "art-token",
      fetch: fetchMock,
    });

    reporter.recordArtifactPublished(makeCaller({ harness: "claude-code" }), {
      artifactId: "11111111-1111-4111-8111-111111111111",
      kind: "html",
      boardSlug: "ui-options",
      versionNumber: 2,
      title: "Implementation Plan Mockup",
      entryPath: "plan.html",
      reviewUrl:
        "https://artifacts.example.test/a/11111111-1111-4111-8111-111111111111",
    });

    await flushMicrotasks();

    const registerCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.register"),
    );
    const linkCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.upsertLinks"),
    );
    expect(registerCalls).toHaveLength(1);
    expect(registerCalls[0]?.authorization).toBe("Bearer art-token");
    expect(linkCalls).toHaveLength(1);
    expect(linkCalls[0]?.body).toEqual({
      agentKey: "claude-code:sess-art-1",
      source: "artifacts",
      links: [
        {
          kind: "artifact",
          ref: "11111111-1111-4111-8111-111111111111",
          title: "Implementation Plan Mockup",
          url: "https://artifacts.example.test/a/11111111-1111-4111-8111-111111111111",
          source: "artifacts",
          role: "publisher",
          metadata: {
            kind: "html",
            boardSlug: "ui-options",
            versionNumber: 2,
          },
        },
      ],
    });
  });

  it("emits both artifact and plan links for markdown plans via metadata.plan, title, or entryPath", async () => {
    expect(
      isPlanArtifact(
        { metadata: { plan: "rollout" } },
        { kind: "markdown", title: "Spec", entryPath: "notes.md" },
      ),
    ).toBe(true);
    expect(
      isPlanArtifact(
        { metadata: {} },
        { kind: "markdown", title: "Migration Plan", entryPath: "doc.md" },
      ),
    ).toBe(true);
    expect(
      isPlanArtifact(
        { metadata: {} },
        { kind: "markdown", title: "Overview", entryPath: "docs/plan.md" },
      ),
    ).toBe(true);
    expect(
      isPlanArtifact(
        { metadata: {} },
        { kind: "markdown", title: "Release Notes", entryPath: "notes.md" },
      ),
    ).toBe(false);

    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createArtifactsAgentsReporterFromEnv(
      {
        AGENTS_API_URL: "https://agents.example.test",
        AGENTS_SERVICE_TOKEN: "art-token",
      },
      { fetch: fetchMock },
    );

    reporter.recordArtifactPublished(
      makeCaller({ plan: "central-agent-registry" }),
      {
        artifactId: "22222222-2222-4222-8222-222222222222",
        kind: "markdown",
        boardSlug: "plans",
        versionNumber: 1,
        title: "Architecture Spec",
        entryPath: "spec.md",
        reviewUrl:
          "https://artifacts.example.test/a/22222222-2222-4222-8222-222222222222",
      },
    );

    await flushMicrotasks();

    const linkCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.upsertLinks"),
    );
    expect(linkCalls).toHaveLength(1);
    expect(linkCalls[0]?.body).toEqual({
      agentKey: "claude-code:sess-art-1",
      source: "artifacts",
      links: [
        {
          kind: "artifact",
          ref: "22222222-2222-4222-8222-222222222222",
          title: "Architecture Spec",
          url: "https://artifacts.example.test/a/22222222-2222-4222-8222-222222222222",
          source: "artifacts",
          role: "publisher",
          metadata: {
            kind: "markdown",
            boardSlug: "plans",
            versionNumber: 1,
          },
        },
        {
          kind: "plan",
          ref: "22222222-2222-4222-8222-222222222222",
          title: "Architecture Spec",
          url: "https://artifacts.example.test/a/22222222-2222-4222-8222-222222222222",
          source: "artifacts",
          role: "author",
          metadata: {
            kind: "markdown",
            boardSlug: "plans",
            versionNumber: 1,
          },
        },
      ],
    });
  });

  it("swallows network errors in best-effort mode", async () => {
    const errors: string[] = [];
    const reporter = createArtifactsAgentsReporter({
      baseUrl: "https://agents.example.test",
      fetch: () => Promise.reject(new Error("boom")),
      onError: (error) => {
        errors.push(error.code);
      },
    });

    reporter.recordArtifactPublished(makeCaller(), {
      artifactId: "33333333-3333-4333-8333-333333333333",
      kind: "markdown",
      boardSlug: "plans",
      versionNumber: 1,
      title: "Plan",
      entryPath: "plan.md",
      reviewUrl:
        "https://artifacts.example.test/a/33333333-3333-4333-8333-333333333333",
    });

    await flushMicrotasks();
    expect(errors).toEqual(["network", "network"]);
  });
});
