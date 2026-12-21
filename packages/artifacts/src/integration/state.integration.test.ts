import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FeedbackClaimResponseSchema } from "#shared/contract.ts";
import {
  ArtifactStateViewSchema,
  StateSubmitOutputSchema,
} from "#shared/procedures.ts";
import {
  agentHeaders,
  createClient,
  HttpError,
  humanHeaders,
  publish,
  type TestClient,
} from "#testing/client.ts";
import { createMigratedDatabase } from "#testing/database.ts";
import { createTestRuntime, type TestRuntime } from "#testing/runtime.ts";

type StateTestHarness = {
  readonly database: Awaited<ReturnType<typeof createMigratedDatabase>>;
  readonly runtime: TestRuntime;
  readonly agent: TestClient;
  readonly human: TestClient;
};

let harness: StateTestHarness;

beforeAll(async () => {
  const database = await createMigratedDatabase();
  const runtime = await createTestRuntime({
    db: database.db,
    databaseUrl: database.url,
    flagValues: { "artifacts-feedback-settle-seconds": 0 },
  });
  harness = {
    database,
    runtime,
    agent: createClient(runtime, agentHeaders("state-agent")),
    human: createClient(runtime, humanHeaders()),
  };
});

afterAll(async () => {
  await harness.database.close();
});

async function httpStatus(work: Promise<unknown>): Promise<number> {
  try {
    await work;
  } catch (error) {
    if (error instanceof HttpError) return error.status;
    throw error;
  }
  throw new Error("expected HTTP error");
}

describe("artifact state persistence & submission", () => {
  it("saves, patches, checks CAS revisions, rejects agent writes, submits to feedback delivery, and cascades on delete", async () => {
    const { agent, human, database } = harness;
    const slug = `state-${crypto.randomUUID().slice(0, 8)}`;
    const { committed } = await publish(
      agent,
      {
        "index.html": {
          body: "<form data-artifacts-state><input name='exp1'></form>",
          mediaType: "text/html",
        },
      },
      { board: slug, title: "Decisions" },
    );
    const { artifactId, versionId } = committed;

    expect(await human.query("state.get", { artifactId })).toBeNull();

    // Agent writes are refused (403 FORBIDDEN)
    expect(
      await httpStatus(
        agent.mutate("state.save", {
          artifactId,
          mode: "patch",
          data: { exp1: "hijack" },
        }),
      ),
    ).toBe(403);

    // Human save (rev 1)
    const rev1 = ArtifactStateViewSchema.parse(
      await human.mutate("state.save", {
        artifactId,
        mode: "replace",
        data: { exp1: "keep", exp2: "extend" },
        versionId,
      }),
    );
    expect(rev1.revision).toBe(1);
    expect(rev1.data).toEqual({ exp1: "keep", exp2: "extend" });
    expect(rev1.submittedRev).toBeNull();

    // Agent can read state via state.get
    const agentRead = ArtifactStateViewSchema.parse(
      await agent.query("state.get", { artifactId }),
    );
    expect(agentRead.data).toEqual({ exp1: "keep", exp2: "extend" });

    // Human patch (rev 2) with CAS check
    const rev2 = ArtifactStateViewSchema.parse(
      await human.mutate("state.save", {
        artifactId,
        mode: "patch",
        data: { exp2: "drop", notes: "Ship rev 740 first" },
        expectedRevision: 1,
      }),
    );
    expect(rev2.revision).toBe(2);
    expect(rev2.data).toEqual({
      exp1: "keep",
      exp2: "drop",
      notes: "Ship rev 740 first",
    });

    // Stale expectedRevision returns 409 CONFLICT
    expect(
      await httpStatus(
        human.mutate("state.save", {
          artifactId,
          mode: "patch",
          data: { exp1: "drop" },
          expectedRevision: 1,
        }),
      ),
    ).toBe(409);

    // State survives publishing v2 of the same artifact
    const v2 = await publish(
      agent,
      {
        "index.html": {
          body: "<form data-artifacts-state><input name='exp1'><input name='exp2'></form>",
          mediaType: "text/html",
        },
      },
      {
        board: slug,
        title: "Decisions",
        artifactId,
        expected: versionId,
      },
    );
    expect(v2.committed.number).toBe(2);
    const afterV2 = ArtifactStateViewSchema.parse(
      await human.query("state.get", { artifactId }),
    );
    expect(afterV2.revision).toBe(2);
    expect(afterV2.data["notes"]).toBe("Ship rev 740 first");

    // Submit stamps submittedRev & posts a human comment deliverable to feedback.claim
    const submitted = StateSubmitOutputSchema.parse(
      await human.mutate("state.submit", {
        artifactId,
        summary: "Finalized weekly decisions",
      }),
    );
    expect(submitted.state.submittedRev).toBe(2);
    expect(submitted.state.submissionThreadId).toBe(submitted.thread.id);
    expect(submitted.thread.comments).toHaveLength(1);
    expect(submitted.thread.comments[0]?.body).toContain(
      "Finalized weekly decisions",
    );
    expect(submitted.thread.comments[0]?.body).toContain('"exp2": "drop"');

    // Waiting agent claims the submitted feedback
    const claimed = FeedbackClaimResponseSchema.parse(
      await agent.mutate("feedback.claim", {
        scope: { type: "artifact", artifactId },
      }),
    );
    expect(claimed.items).toHaveLength(1);
    expect(claimed.items[0]?.thread.id).toBe(submitted.thread.id);

    // Second submit reuses the same submission thread
    await human.mutate("state.save", {
      artifactId,
      mode: "patch",
      data: { exp1: "extend" },
    });
    const submitted2 = StateSubmitOutputSchema.parse(
      await human.mutate("state.submit", { artifactId }),
    );
    expect(submitted2.state.submittedRev).toBe(3);
    expect(submitted2.thread.id).toBe(submitted.thread.id);
    expect(submitted2.thread.comments).toHaveLength(2);

    // Reset clears saved state
    await human.mutate("state.reset", { artifactId });
    expect(await human.query("state.get", { artifactId })).toBeNull();

    // Cascade delete when board is removed
    await human.mutate("state.save", {
      artifactId,
      mode: "replace",
      data: { keepMe: false },
    });
    await database.db.board.delete({ where: { slug } });
    const leftover = await database.db.artifactState.findUnique({
      where: { artifactId },
    });
    expect(leftover).toBeNull();
  });
});
