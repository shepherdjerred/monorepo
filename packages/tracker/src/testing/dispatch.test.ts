import { expect, it, vi } from "vitest";
import {
  NOOP_TRACKER_DISPATCH_CLIENT,
  type TrackerDispatchClient,
} from "#infrastructure/agents-dispatch.ts";
import { Attachments } from "#infrastructure/attachments.ts";
import { Collaboration } from "#infrastructure/collaboration.ts";
import { Forum } from "#infrastructure/forum.ts";
import { appRouter } from "#server/router.ts";
import { ActorSchema } from "#shared/actor.ts";
import type { AgentAssignment } from "@shepherdjerred/agent-identity/dispatch-contract";
import { memoryObjectStore } from "./memory-object-store.ts";
import { useTrackerSuite } from "./suite.ts";

const suite = useTrackerSuite("dispatch");

const humanActor = ActorSchema.parse({
  key: "human:jerred",
  kind: "human",
  name: "Jerred",
});

const agentActor = ActorSchema.parse({
  key: "codex:dispatch-test",
  kind: "agent",
  name: "Codex",
});

const sampleAssignment: AgentAssignment = {
  id: "asgn-1",
  issueIdentifier: "AI-1",
  issueTitle: "Dispatch test",
  status: "queued",
  requestedProvider: "claude-code",
  provider: "claude-code",
  requestedWorker: "karpathy",
  workerMachine: "karpathy",
  runtimeKind: "herdr",
  sessionRef: null,
  workspaceRef: null,
  branch: null,
  prNumber: null,
  prUrl: null,
  resourceLocks: [],
  questionSummary: null,
  lastError: null,
  requestedBy: "Jerred",
  createdAt: "2026-12-22T20:00:00.000Z",
  updatedAt: "2026-12-22T20:00:00.000Z",
  dispatchedAt: null,
  completedAt: null,
};

function createCaller(dispatch: TrackerDispatchClient) {
  return appRouter.createCaller({
    issues: suite.issues,
    catalog: suite.catalog,
    collaboration: new Collaboration(
      suite.database,
      suite.unit,
      undefined,
      dispatch,
    ),
    attachments: new Attachments(
      suite.database,
      suite.unit,
      memoryObjectStore(),
    ),
    dispatch,
    requestId: "dispatch-test",
    forum: new Forum(suite.database, suite.unit),
    forumEnabled: () => Promise.resolve(true),
    liveUpdatesEnabled: () => Promise.resolve(false),
  });
}

it("triggers dispatch.deliverGuidance for human comments and skips agent comments", async () => {
  const issue = await suite.create("Human guidance hook test");
  const deliverGuidance = vi.fn().mockResolvedValue({
    delivered: true,
    assignmentId: "asgn-1",
    status: "running",
    error: null,
  });
  const dispatch: TrackerDispatchClient = {
    ...NOOP_TRACKER_DISPATCH_CLIENT,
    enabled: true,
    deliverGuidance,
  };
  const collaboration = new Collaboration(
    suite.database,
    suite.unit,
    undefined,
    dispatch,
  );

  const humanComment = await collaboration.comment(
    {
      actor: humanActor,
      identifier: issue.identifier,
      body: "Keep the label low-cardinality.",
      attachmentIds: [],
    },
    crypto.randomUUID(),
  );

  expect(deliverGuidance).toHaveBeenCalledTimes(1);
  expect(deliverGuidance).toHaveBeenCalledWith({
    issueIdentifier: issue.identifier,
    author: "Jerred",
    body: "Keep the label low-cardinality.",
    commentId: humanComment.id,
  });

  await collaboration.comment(
    {
      actor: agentActor,
      identifier: issue.identifier,
      body: "Agent progress note",
      attachmentIds: [],
    },
    crypto.randomUUID(),
  );

  expect(deliverGuidance).toHaveBeenCalledTimes(1);
});

it("never fails comment creation when dispatch.deliverGuidance rejects", async () => {
  const issue = await suite.create("Non-blocking guidance error test");
  const deliverGuidance = vi
    .fn()
    .mockRejectedValue(new Error("agents service unreachable"));
  const dispatch: TrackerDispatchClient = {
    ...NOOP_TRACKER_DISPATCH_CLIENT,
    enabled: true,
    deliverGuidance,
  };
  const collaboration = new Collaboration(
    suite.database,
    suite.unit,
    undefined,
    dispatch,
  );

  const comment = await collaboration.comment(
    {
      actor: humanActor,
      identifier: issue.identifier,
      body: "Continue with the migration.",
      attachmentIds: [],
    },
    crypto.randomUUID(),
  );

  expect(comment.body).toBe("Continue with the migration.");
  expect(deliverGuidance).toHaveBeenCalledTimes(1);
});

it("forwards authoritative issue metadata from Tracker DB on dispatch.enqueue", async () => {
  await suite.catalog.label(
    { actor: suite.actor, teamKey: "AI", name: "dispatch-ui" },
    "create",
    crypto.randomUUID(),
  );
  const issue = await suite.create("Authoritative dispatch enqueue", {
    description: "Server-stored description",
    effort: "m",
    kind: "feature",
    labels: ["dispatch-ui"],
  });
  const enqueue = vi.fn().mockResolvedValue({
    assignment: { ...sampleAssignment, issueIdentifier: issue.identifier },
    created: true,
  });
  const dispatch: TrackerDispatchClient = {
    ...NOOP_TRACKER_DISPATCH_CLIENT,
    enabled: true,
    enqueue,
  };
  const api = createCaller(dispatch);

  const result = await api.dispatch.enqueue({
    actor: humanActor,
    identifier: issue.identifier,
    provider: "claude-code",
    worker: "karpathy",
    restartPrReady: true,
  });

  expect(result.created).toBe(true);
  expect(enqueue).toHaveBeenCalledWith({
    issueIdentifier: issue.identifier,
    issueTitle: "Authoritative dispatch enqueue",
    issueDescription: "Server-stored description",
    issueEffort: "m",
    issueKind: "feature",
    issueLabels: ["dispatch-ui"],
    provider: "claude-code",
    worker: "karpathy",
    requestedBy: "Jerred",
    restartPrReady: true,
  });
});
