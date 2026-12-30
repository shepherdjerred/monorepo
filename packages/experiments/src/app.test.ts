import { listenForServerErrors } from "@shepherdjerred/bugsink-config/testing";
import { expect, it, onTestFinished } from "vitest";
import {
  createInternalExperimentServer,
  createPublicExperimentServer,
  EXPERIMENTS_TRPC_PATH,
} from "./app.ts";
import {
  EXPERIMENTS_API_PATH,
  EXPERIMENTS_MAX_BODY_BYTES,
  EXPERIMENTS_OPERATOR_HEADER,
  EXPERIMENTS_REVIEW_SUMMARY_PATH,
  ExperimentListSchema,
  ExperimentSchema,
} from "./contract.ts";
import { createMemoryExperimentStore } from "./store.ts";
import { ExperimentTestFixture } from "./test-fixture.ts";

const operator = "local-operator";
const machineHeaders = {
  authorization: "Bearer toolkit-test",
  "content-type": "application/json",
};
const completePlan = {
  change: "Optimize CLI status reads",
  hypothesis: "Commands respond faster",
  scope: "Toolkit maintenance jobs",
  successCriteria: "Less waiting for first status",
  measurementMethod: "Compare command timing",
};

async function status(request: Response | Promise<Response>): Promise<number> {
  const response = await request;
  return response.status;
}

async function body(request: Response | Promise<Response>): Promise<unknown> {
  const response = await request;
  return response.json();
}

async function result(request: Response | Promise<Response>) {
  return ExperimentSchema.parse(await body(request));
}

function fixture() {
  const store = createMemoryExperimentStore();
  let now = new Date("2026-11-27T07:59:00.000Z");
  const opts = { store, now: () => now };
  const publicServer = createPublicExperimentServer({
    ...opts,
    verifyOperator: () =>
      Promise.resolve({ status: 401, error: "Untrusted peer" }),
    machineToken: "toolkit-test",
  });
  const internalServer = createInternalExperimentServer({
    ...opts,
    operatorLogins: [operator],
    hubToken: "hub-test",
  });
  const publicApp = publicServer.app;
  const internalApp = internalServer.app;
  const mutate = (path: string, input: object, method = "POST") =>
    publicApp.request(`${EXPERIMENTS_API_PATH}${path}`, {
      method,
      body: JSON.stringify(input),
      headers: machineHeaders,
    });
  return {
    publicApp,
    internalApp,
    publicServer,
    internalServer,
    mutate,
    setNow: (at: string) => {
      now = new Date(at);
    },
  };
}

it("reports a failed store with its route, but not a caller's mistake", async () => {
  const errors = listenForServerErrors();
  onTestFinished(errors.stop);
  const store = createMemoryExperimentStore();
  const { app } = createPublicExperimentServer({
    store: {
      ...store,
      list: () => Promise.reject(new Error("connection refused")),
    },
    verifyOperator: () =>
      Promise.resolve({ status: 503, error: "ingress unavailable" }),
    machineToken: "toolkit-test",
  });
  expect(
    await status(
      app.request(EXPERIMENTS_API_PATH, { headers: machineHeaders }),
    ),
  ).toBe(500);
  expect(
    await status(
      app.request(`${EXPERIMENTS_API_PATH}/nope`, { headers: machineHeaders }),
    ),
  ).toBe(400);
  // The operator check reports its own outage.
  expect(await status(app.request(EXPERIMENTS_API_PATH))).toBe(503);
  expect(await errors.sent()).toMatchObject([
    {
      message: "connection refused",
      tags: { service: "experiments", route: EXPERIMENTS_API_PATH },
    },
  ]);
});

it("preserves the original plan and maintains a Pacific review queue through extensions", async () => {
  const { publicApp, internalApp, mutate, setNow } = fixture();
  const summary = () =>
    body(internalApp.request(EXPERIMENTS_REVIEW_SUMMARY_PATH));
  const draftResponse = await mutate("", {
    requestId: crypto.randomUUID(),
    title: "Faster Toolkit status",
    owner: operator,
  });
  expect(draftResponse.status).toBe(201);
  const draft = await result(draftResponse);
  const path = `/${draft.id}`;
  const start = {
    requestId: crypto.randomUUID(),
    expectedRevision: draft.revision,
  };
  expect(await status(mutate(`${path}/start`, start))).toBe(422);

  const edit = await result(
    mutate(
      path,
      {
        requestId: crypto.randomUUID(),
        expectedRevision: draft.revision,
        plan: completePlan,
        reviewDate: "2026-11-27",
      },
      "PATCH",
    ),
  );
  expect(edit.revision).toBe(2);
  const running = await result(
    mutate(`${path}/start`, { ...start, expectedRevision: edit.revision }),
  );
  expect(running).toMatchObject({
    status: "running",
    originalPlan: completePlan,
    originalReviewDate: "2026-11-27",
    isDue: false,
  });
  expect(await summary()).toEqual({
    dueCount: 0,
    runningCount: 1,
    missingEvidenceCount: 1,
    dueMissingEvidenceCount: 0,
    dueExperiments: [],
    dueTruncated: false,
  });
  setNow("2026-11-27T08:00:00.000Z");
  expect(await summary()).toEqual({
    dueCount: 1,
    runningCount: 1,
    missingEvidenceCount: 1,
    dueMissingEvidenceCount: 1,
    dueExperiments: [
      {
        id: running.id,
        identifier: "EXP-1",
        title: "Faster Toolkit status",
        owner: operator,
        reviewDate: "2026-11-27",
        evidenceCount: 0,
        lastEvidenceAt: null,
        overdueDays: 0,
      },
    ],
    dueTruncated: false,
  });
  const due = await body(
    publicApp.request(`${EXPERIMENTS_API_PATH}?view=due`, {
      headers: machineHeaders,
    }),
  );
  expect(ExperimentListSchema.parse(due).items).toHaveLength(1);
  const overdue = async () => {
    const scrape = await publicApp.request("/metrics");
    return /^experiments_overdue\{[^}]*\} (\d+)$/mu.exec(
      await scrape.text(),
    )?.[1];
  };
  expect(await overdue()).toBe("0");
  setNow("2026-11-28T08:00:00.000Z");
  expect(await overdue()).toBe("1");
  setNow("2026-11-27T08:00:00.000Z");

  const amendment = await result(
    mutate(`${path}/amend`, {
      requestId: crypto.randomUUID(),
      expectedRevision: running.revision,
      rationale: "Sample cached and uncached runs",
      plan: { measurementMethod: "Use two runs per environment" },
    }),
  );
  expect(amendment.originalPlan?.measurementMethod).toBe(
    completePlan.measurementMethod,
  );
  expect(amendment.plan.measurementMethod).toBe("Use two runs per environment");

  const link = {
    kind: "flag",
    deployment: "tracker/prod",
    key: "tracker-writes-enabled",
  };
  const evidence = await result(
    mutate(`${path}/evidence`, {
      requestId: crypto.randomUUID(),
      expectedRevision: amendment.revision,
      note: "First measurements collected",
      link,
    }),
  );
  const review = {
    requestId: crypto.randomUUID(),
    expectedRevision: evidence.revision,
    outcome: "extend",
    rationale: "Collect enough samples",
  };
  expect(
    await status(
      mutate(`${path}/review`, { ...review, reviewDate: "2026-11-27" }),
    ),
  ).toBe(422);
  const extended = await result(
    mutate(`${path}/review`, { ...review, reviewDate: "2026-12-02" }),
  );
  expect(extended).toMatchObject({
    status: "running",
    reviewDate: "2026-12-02",
    originalReviewDate: "2026-11-27",
    isDue: false,
  });
  expect(extended.timeline.at(-1)).toMatchObject({
    kind: "review",
    outcome: "extend",
    reviewDate: "2026-12-02",
  });

  const decided = await result(
    mutate(`${path}/review`, {
      requestId: crypto.randomUUID(),
      expectedRevision: extended.revision,
      outcome: "keep",
      rationale: "The new path passed the measurement plan",
    }),
  );
  expect(decided).toMatchObject({ status: "decided", decision: "keep" });
  expect(decided.timeline.map((item) => item.kind)).toEqual([
    "created",
    "edited",
    "started",
    "amendment",
    "evidence",
    "review",
    "review",
  ]);
  expect(await summary()).toEqual({
    dueCount: 0,
    runningCount: 0,
    missingEvidenceCount: 0,
    dueMissingEvidenceCount: 0,
    dueExperiments: [],
    dueTruncated: false,
  });
});

it("returns the original response on retry and refuses stale revisions or a reused request ID", async () => {
  const { mutate } = fixture();
  const create = {
    requestId: crypto.randomUUID(),
    title: "Draft",
    owner: operator,
  };
  const original = await result(mutate("", create));
  const path = `/${original.id}`;
  const edit = {
    requestId: crypto.randomUUID(),
    expectedRevision: 1,
    title: "New title",
  };
  expect(await status(mutate(path, edit, "PATCH"))).toBe(200);
  expect(await body(mutate("", create))).toEqual(original);
  expect(
    await body(mutate("", { ...create, title: "Different draft" })),
  ).toMatchObject({ code: "request_id_conflict" });
  expect(
    await body(
      mutate(path, { ...edit, requestId: crypto.randomUUID() }, "PATCH"),
    ),
  ).toMatchObject({ code: "revision_conflict" });
});

it("keeps Hub authorization and the summary isolated from the public listener", async () => {
  const { publicApp, internalApp } = fixture();
  expect(await status(publicApp.request("/healthz"))).toBe(200);
  expect(await status(publicApp.request("/readyz"))).toBe(200);
  expect(await status(publicApp.request("/metrics"))).toBe(200);
  expect(await status(publicApp.request(EXPERIMENTS_REVIEW_SUMMARY_PATH))).toBe(
    404,
  );
  expect(
    await status(
      publicApp.request(EXPERIMENTS_API_PATH, {
        headers: { "Tailscale-User-Login": operator },
      }),
    ),
  ).toBe(401);
  const hubHeaders = {
    authorization: "Bearer hub-test",
    "content-type": "application/json",
    [EXPERIMENTS_OPERATOR_HEADER]: operator,
  };
  expect(
    await status(
      publicApp.request(EXPERIMENTS_API_PATH, { headers: hubHeaders }),
    ),
  ).toBe(401);
  expect(
    await status(
      internalApp.request(EXPERIMENTS_API_PATH, {
        headers: { ...machineHeaders, [EXPERIMENTS_OPERATOR_HEADER]: operator },
      }),
    ),
  ).toBe(401);
  expect(
    await status(
      internalApp.request(EXPERIMENTS_API_PATH, {
        headers: { authorization: "Bearer hub-test" },
      }),
    ),
  ).toBe(403);
  const valid = await result(
    internalApp.request(EXPERIMENTS_API_PATH, {
      method: "POST",
      headers: hubHeaders,
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        owner: operator,
        title: "Via Hub",
      }),
    }),
  );
  expect(valid.timeline[0]?.actor).toBe(operator);
});

it("supports a fully populated plan even when its fields require JSON escaping", async () => {
  const { mutate } = fixture();
  const text = "\u{1}".repeat(8000);
  const plan = {
    change: text,
    hypothesis: text,
    scope: text,
    successCriteria: text,
    measurementMethod: text,
    baseline: text,
    guardrails: text,
  };
  const draft = {
    requestId: crypto.randomUUID(),
    title: "Draft",
    owner: operator,
  };
  expect(await status(mutate("", { ...draft, plan }))).toBe(201);
  const tooLarge = "x".repeat(EXPERIMENTS_MAX_BODY_BYTES);
  expect(await status(mutate("", { ...draft, plan, tooLarge }))).toBe(413);
});

const trpcResult = ExperimentTestFixture.parseTrpcBatchEnvelope;

it("serves the same operations through tRPC beside REST and counts each route", async () => {
  const { publicServer, internalServer } = fixture();
  type Call = {
    readonly headers: Record<string, string>;
    readonly procedure: string;
    readonly input: unknown;
    readonly method?: "GET" | "POST";
  };
  const call = (
    server: typeof publicServer,
    { headers, procedure, input, method = "POST" }: Call,
  ) =>
    method === "POST"
      ? server.app.request(
          `${EXPERIMENTS_TRPC_PATH}/experiments.${procedure}?batch=1`,
          {
            method,
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ 0: input }),
          },
        )
      : server.app.request(
          `${EXPERIMENTS_TRPC_PATH}/experiments.${procedure}?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: input }))}`,
          { headers },
        );
  const machine = { authorization: "Bearer toolkit-test" };
  const create = {
    requestId: crypto.randomUUID(),
    title: "Over tRPC",
    owner: operator,
  };

  const created = await trpcResult(
    await call(publicServer, {
      headers: machine,
      procedure: "create",
      input: create,
    }),
  );
  const draft = ExperimentSchema.parse(created?.result?.data);
  expect(draft.timeline[0]?.actor).toBe("toolkit");

  // The same request ID replays the recorded response, as over REST.
  const replay = await trpcResult(
    await call(publicServer, {
      headers: machine,
      procedure: "create",
      input: create,
    }),
  );
  expect(replay?.result?.data).toEqual(draft);

  const found = await trpcResult(
    await call(publicServer, {
      headers: machine,
      procedure: "find",
      input: { id: draft.id },
      method: "GET",
    }),
  );
  expect(ExperimentSchema.parse(found?.result?.data).id).toBe(draft.id);
  const listed = await trpcResult(
    await call(publicServer, {
      headers: machine,
      procedure: "list",
      input: { view: "drafts" },
      method: "GET",
    }),
  );
  expect(ExperimentListSchema.parse(listed?.result?.data).items).toHaveLength(
    1,
  );

  // Domain refusals keep the statuses REST answers with.
  const incomplete = await trpcResult(
    await call(publicServer, {
      headers: machine,
      procedure: "start",
      input: {
        id: draft.id,
        input: { requestId: crypto.randomUUID(), expectedRevision: 1 },
      },
    }),
  );
  expect(incomplete?.error?.data).toMatchObject({
    code: "UNPROCESSABLE_CONTENT",
    httpStatus: 422,
  });
  const stale = await trpcResult(
    await call(publicServer, {
      headers: machine,
      procedure: "edit",
      input: {
        id: draft.id,
        input: {
          requestId: crypto.randomUUID(),
          expectedRevision: 9,
          title: "Stale",
        },
      },
    }),
  );
  expect(stale?.error?.data).toMatchObject({ httpStatus: 409 });
  const missing = await trpcResult(
    await call(publicServer, {
      headers: machine,
      procedure: "find",
      input: { id: crypto.randomUUID() },
      method: "GET",
    }),
  );
  expect(missing?.error?.data).toMatchObject({
    code: "NOT_FOUND",
    httpStatus: 404,
  });

  // A caller the identity schemes cannot name never reaches a procedure.
  const refused = await publicServer.app.request(
    `${EXPERIMENTS_TRPC_PATH}/experiments.list?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: {} }))}`,
  );
  expect(refused.status).toBe(401);

  // Hub's listener names the operator it verified.
  const hub = {
    authorization: "Bearer hub-test",
    [EXPERIMENTS_OPERATOR_HEADER]: operator,
  };
  const viaHub = await trpcResult(
    await call(internalServer, {
      headers: hub,
      procedure: "create",
      input: {
        requestId: crypto.randomUUID(),
        title: "Via Hub tRPC",
        owner: operator,
      },
    }),
  );
  expect(ExperimentSchema.parse(viaHub?.result?.data).timeline[0]?.actor).toBe(
    operator,
  );
  const unnamed = await call(internalServer, {
    headers: { authorization: "Bearer hub-test" },
    procedure: "list",
    input: {},
    method: "GET",
  });
  expect(unnamed.status).toBe(403);

  // REST still answers, and the request metrics tell the two apart.
  expect(
    await status(
      publicServer.app.request(EXPERIMENTS_API_PATH, {
        headers: machineHeaders,
      }),
    ),
  ).toBe(200);
  const scrape = await publicServer.app.request("/metrics");
  const metrics = await scrape.text();
  expect(metrics).toMatch(
    /experiments_http_request_duration_seconds_count\{[^}]*route="\/api\/v1\/experiments\/trpc\/\*"[^}]*\} \d+/u,
  );
  expect(metrics).toMatch(
    /experiments_http_request_duration_seconds_count\{[^}]*route="\/api\/v1\/experiments"[^}]*\} 1/u,
  );
  expect(metrics).toContain("experiments_up");
});

it("refuses an oversized tRPC body even when it is chunked without a content-length", async () => {
  const { publicServer } = fixture();
  const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent * chunk.length > EXPERIMENTS_MAX_BODY_BYTES * 2) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(chunk);
    },
  });
  // Streaming request bodies need `duplex`, which the DOM typings omit.
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { ...machineHeaders },
    body: stream,
    duplex: "half",
  };
  const response = await publicServer.app.request(
    `${EXPERIMENTS_TRPC_PATH}/experiments.create`,
    init,
  );
  expect(response.status).toBe(413);
});

it("discards abandoned drafts cleanly without polluting decided experiments", async () => {
  const { publicApp, publicServer, mutate } = fixture();

  const draft = await result(
    mutate("", {
      requestId: crypto.randomUUID(),
      title: "Abandoned draft",
      owner: operator,
      reviewDate: "2026-11-27",
    }),
  );
  const path = `/${draft.id}`;
  const discardRequestId = crypto.randomUUID();
  const discarded = await result(
    mutate(`${path}/discard`, {
      requestId: discardRequestId,
      expectedRevision: draft.revision,
      reason: "Referenced deleted flag mvp_votes_enabled",
    }),
  );
  expect(discarded).toMatchObject({
    id: draft.id,
    revision: 2,
    status: "discarded",
    decision: null,
    decidedAt: null,
    startedAt: null,
    isDue: false,
  });
  expect(discarded.timeline).toMatchObject([
    { kind: "created", revision: 1 },
    {
      kind: "discarded",
      revision: 2,
      actor: "toolkit",
      reason: "Referenced deleted flag mvp_votes_enabled",
    },
  ]);

  // Idempotent retry returns the recorded discard result.
  expect(
    await result(
      mutate(`${path}/discard`, {
        requestId: discardRequestId,
        expectedRevision: draft.revision,
        reason: "Referenced deleted flag mvp_votes_enabled",
      }),
    ),
  ).toEqual(discarded);

  // Discarded drafts appear in discarded and all views, not drafts, due, or decided.
  const listView = async (view: string) =>
    ExperimentListSchema.parse(
      await body(
        publicApp.request(`${EXPERIMENTS_API_PATH}?view=${view}`, {
          headers: machineHeaders,
        }),
      ),
    ).items.map((item) => item.id);
  expect(await listView("drafts")).toEqual([]);
  expect(await listView("decided")).toEqual([]);
  expect(await listView("due")).toEqual([]);
  expect(await listView("discarded")).toEqual([draft.id]);
  expect(await listView("all")).toEqual([draft.id]);

  // Discarded experiments reject further edits, starts, links, and discards.
  expect(
    await body(
      mutate(
        path,
        {
          requestId: crypto.randomUUID(),
          expectedRevision: discarded.revision,
          title: "Too late",
        },
        "PATCH",
      ),
    ),
  ).toMatchObject({ code: "invalid_state" });
  expect(
    await status(
      mutate(`${path}/start`, {
        requestId: crypto.randomUUID(),
        expectedRevision: discarded.revision,
      }),
    ),
  ).toBe(409);
  expect(
    await status(
      mutate(`${path}/link`, {
        requestId: crypto.randomUUID(),
        expectedRevision: discarded.revision,
        link: { kind: "tracker", issue: "AI-2046" },
      }),
    ),
  ).toBe(409);
  expect(
    await status(
      mutate(`${path}/discard`, {
        requestId: crypto.randomUUID(),
        expectedRevision: discarded.revision,
      }),
    ),
  ).toBe(409);

  // Running and decided experiments cannot be discarded; tRPC discard works without reason.
  const second = await result(
    mutate("", {
      requestId: crypto.randomUUID(),
      title: "Running experiment",
      owner: operator,
      plan: completePlan,
      reviewDate: "2026-12-01",
    }),
  );
  const running = await result(
    mutate(`/${second.id}/start`, {
      requestId: crypto.randomUUID(),
      expectedRevision: second.revision,
    }),
  );
  expect(
    await status(
      mutate(`/${second.id}/discard`, {
        requestId: crypto.randomUUID(),
        expectedRevision: running.revision,
      }),
    ),
  ).toBe(409);

  const third = await result(
    mutate("", {
      requestId: crypto.randomUUID(),
      title: "Discard via tRPC",
      owner: operator,
    }),
  );
  const trpcDiscard = await trpcResult(
    await publicServer.app.request(
      `${EXPERIMENTS_TRPC_PATH}/experiments.discard?batch=1`,
      {
        method: "POST",
        headers: machineHeaders,
        body: JSON.stringify({
          0: {
            id: third.id,
            input: {
              requestId: crypto.randomUUID(),
              expectedRevision: third.revision,
            },
          },
        }),
      },
    ),
  );
  const discardedViaTrpc = ExperimentSchema.parse(trpcDiscard?.result?.data);
  expect(discardedViaTrpc.status).toBe("discarded");
  expect(discardedViaTrpc.timeline.at(-1)).toMatchObject({
    kind: "discarded",
    revision: 2,
  });
  expect(discardedViaTrpc.timeline.at(-1)).not.toHaveProperty("reason");
});

it("resolves EXP-N, exp-N, and UUID across REST and tRPC reads, mutations, and search", async () => {
  const { publicApp, publicServer, mutate } = fixture();
  const created = await result(
    mutate("", {
      requestId: crypto.randomUUID(),
      title: "Short ID support",
      owner: operator,
      plan: completePlan,
      reviewDate: "2026-12-01",
    }),
  );
  expect(created.identifier).toBe("EXP-1");

  // REST GET accepts EXP-1, exp-1, and UUID.
  for (const ref of ["EXP-1", "exp-1", created.id]) {
    const fetched = await result(
      publicApp.request(`${EXPERIMENTS_API_PATH}/${ref}`, {
        headers: machineHeaders,
      }),
    );
    expect(fetched).toEqual(created);
  }

  // REST PATCH and POST commands accept exp-1 and EXP-1.
  const edited = await result(
    mutate(
      "/exp-1",
      {
        requestId: crypto.randomUUID(),
        expectedRevision: created.revision,
        title: "Short ID support v2",
      },
      "PATCH",
    ),
  );
  expect(edited.id).toBe(created.id);
  expect(edited.identifier).toBe("EXP-1");
  expect(edited.revision).toBe(2);

  const started = await result(
    mutate("/EXP-1/start", {
      requestId: crypto.randomUUID(),
      expectedRevision: edited.revision,
    }),
  );
  expect(started.status).toBe("running");
  expect(started.identifier).toBe("EXP-1");

  // REST list search matches exp-1.
  const listed = ExperimentListSchema.parse(
    await body(
      publicApp.request(`${EXPERIMENTS_API_PATH}?q=exp-1`, {
        headers: machineHeaders,
      }),
    ),
  );
  expect(listed.items).toHaveLength(1);
  expect(listed.items[0]?.identifier).toBe("EXP-1");

  // tRPC find and mutations accept EXP-1 and exp-1.
  const foundTrpc = await trpcResult(
    await publicServer.app.request(
      `${EXPERIMENTS_TRPC_PATH}/experiments.find?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: { id: "exp-1" } }))}`,
      { headers: { authorization: "Bearer toolkit-test" } },
    ),
  );
  expect(ExperimentSchema.parse(foundTrpc?.result?.data)).toEqual(started);

  const linkedTrpc = await trpcResult(
    await publicServer.app.request(
      `${EXPERIMENTS_TRPC_PATH}/experiments.link?batch=1`,
      {
        method: "POST",
        headers: machineHeaders,
        body: JSON.stringify({
          0: {
            id: "EXP-1",
            input: {
              requestId: crypto.randomUUID(),
              expectedRevision: started.revision,
              link: { kind: "tracker", issue: "AI-1234" },
            },
          },
        }),
      },
    ),
  );
  const linked = ExperimentSchema.parse(linkedTrpc?.result?.data);
  expect(linked.id).toBe(created.id);
  expect(linked.identifier).toBe("EXP-1");
  expect(linked.revision).toBe(4);
});
