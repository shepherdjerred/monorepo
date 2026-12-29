import { afterAll, beforeAll, expect, it } from "vitest";
import { FeedbackClaimResponseSchema } from "#shared/contract.ts";
import { ArtifactDetailSchema } from "#shared/procedures.ts";
import {
  WorkbookInputRequestSchema,
  WorkbookViewSchema,
} from "#shared/workbook-procedures.ts";
import { newWorkbook } from "#shared/workbook.ts";
import {
  agentHeaders,
  createClient,
  humanHeaders,
  publish,
} from "#testing/client.ts";
import { createMigratedDatabase } from "#testing/database.ts";
import { createTestRuntime } from "#testing/runtime.ts";

let database: Awaited<ReturnType<typeof createMigratedDatabase>>;
let runtime: Awaited<ReturnType<typeof createTestRuntime>>;
let agent: ReturnType<typeof createClient>;
let human: ReturnType<typeof createClient>;

beforeAll(async () => {
  database = await createMigratedDatabase();
  runtime = await createTestRuntime({
    db: database.db,
    databaseUrl: database.url,
    flagValues: { "artifacts-feedback-settle-seconds": 0 },
  });
  agent = createClient(runtime, agentHeaders("workbook-agent"));
  human = createClient(runtime, humanHeaders());
});

afterAll(async () => {
  await runtime.hub.stop();
  await database.close();
});

function createPayload(board: string) {
  const workbook = newWorkbook("Rollout");
  const sheet = workbook.sheets[0];
  if (sheet === undefined)
    throw new Error("A new workbook must contain a sheet");
  sheet.cells = [{ row: 1, column: 2, input: "=A1*2" }];
  return {
    workbook,
    title: "Rollout choices",
    board,
    idempotencyKey: crypto.randomUUID(),
  };
}

it("publishes immutable snapshots, constrains reviewer edits and submits exact input once", async () => {
  const payload = createPayload("workbook-input");
  const created = WorkbookViewSchema.parse(
    await agent.mutate("workbooks.create", payload),
  );
  const { artifactId, versionId } = created;
  expect(new URL(created.reviewUrl).search).toBe("");
  expect(await agent.mutate("workbooks.create", payload)).toMatchObject({
    artifactId,
    versionId,
  });
  const sheetId = created.workbook.sheets[0]?.id;
  const ops = [
    { op: "set-cells", sheetId, cells: [{ row: 1, column: 1, input: 4 }] },
  ];
  const change = {
    artifactId,
    expectedRevision: 1,
    ops,
    idempotencyKey: crypto.randomUUID(),
  };
  await expect(
    human.mutate("workbooks.applyOps", change),
  ).rejects.toMatchObject({ status: 403 });

  const grantPayload = {
    artifactId,
    expectedRevision: 1,
    range: { sheetId, startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 },
    prompt: "Set the requested replica count",
    idempotencyKey: crypto.randomUUID(),
  };
  const request = WorkbookInputRequestSchema.parse(
    await agent.mutate("workbooks.requestInput", grantPayload),
  );
  expect(await agent.mutate("workbooks.requestInput", grantPayload)).toEqual(
    request,
  );
  const save = { ...change, inputRequestId: request.id };
  await expect(
    human.mutate("workbooks.applyOps", {
      ...save,
      ops: [
        { op: "set-cells", sheetId, cells: [{ row: 1, column: 2, input: 8 }] },
      ],
    }),
  ).rejects.toMatchObject({ status: 403 });

  const saved = WorkbookViewSchema.parse(
    await human.mutate("workbooks.applyOps", save),
  );
  expect(saved.revision).toBe(2);
  expect(saved.workbook.sheets[0]?.cells).toEqual(
    expect.arrayContaining([
      { row: 1, column: 1, input: 4, value: 4 },
      { row: 1, column: 2, input: "=A1*2", value: 8 },
    ]),
  );
  expect(saved.inputRequests[0]?.savedRevision).toBe(2);
  expect(await human.mutate("workbooks.applyOps", save)).toMatchObject({
    versionId: saved.versionId,
  });
  await expect(
    human.mutate("workbooks.applyOps", {
      ...save,
      idempotencyKey: crypto.randomUUID(),
    }),
  ).rejects.toMatchObject({ status: 409 });
  const pinned = WorkbookViewSchema.parse(
    await human.query("workbooks.read", { artifactId, revision: 1 }),
  );
  expect(pinned).toMatchObject({ revision: 1, workbook: created.workbook });
  expect(new URL(pinned.reviewUrl).searchParams.get("v")).toBe("1");
  expect(await human.query("workbooks.read", { artifactId })).toMatchObject({
    revision: 2,
    reviewUrl: created.reviewUrl,
  });

  const submit = { artifactId, inputRequestId: request.id, revision: 2 };
  await expect(
    human.mutate("workbooks.submit", { ...submit, revision: 1 }),
  ).rejects.toMatchObject({ status: 409 });
  const submissions = await Promise.all([
    human.mutate("workbooks.submit", submit),
    human.mutate("workbooks.submit", submit),
  ]);
  expect(submissions).toEqual([
    expect.objectContaining({ submittedRevision: 2 }),
    expect.objectContaining({ submittedRevision: 2 }),
  ]);
  await expect(
    human.mutate("workbooks.applyOps", {
      ...save,
      expectedRevision: 2,
      idempotencyKey: crypto.randomUUID(),
    }),
  ).rejects.toMatchObject({ status: 403 });
  expect(await human.mutate("workbooks.applyOps", save)).toMatchObject({
    versionId: saved.versionId,
  });

  const claimed = FeedbackClaimResponseSchema.parse(
    await agent.mutate("feedback.claim", {
      scope: { type: "artifact", artifactId },
    }),
  );
  expect(claimed.items).toHaveLength(1);
  expect(claimed.items[0]?.comment.body).toContain("[revision 2]");
  expect(claimed.items[0]?.comment.body).toContain("Rollout!A1");
  expect(claimed.items[0]?.artifact?.commentedOnVersion).toBe(2);
  expect(claimed.items[0]?.thread.anchor).toMatchObject({
    type: "text",
    quote: "Rollout!A1",
  });
});

it("keeps native writes behind the workbook permission boundary", async () => {
  const payload = createPayload("workbook-protected");
  await expect(human.mutate("workbooks.create", payload)).rejects.toMatchObject(
    { status: 403 },
  );
  const created = WorkbookViewSchema.parse(
    await agent.mutate("workbooks.create", payload),
  );
  const { artifactId, versionId } = created;
  const detail = ArtifactDetailSchema.parse(
    await agent.query("artifacts.get", { id: artifactId }),
  );
  const prefix = detail.current?.contentUrl;
  if (prefix == null)
    throw new Error("The published workbook needs a content URL");
  const downloadable = await runtime.call(
    "content",
    new URL("workbook.json", prefix).pathname,
  );
  expect(downloadable.status).toBe(200);
  expect(await downloadable.json()).toEqual(created.workbook);
  const files = {
    "workbook.json": { body: "{}", mediaType: "application/json" },
  };
  await expect(
    publish(agent, files, { board: payload.board, kind: "workbook" }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    publish(human, files, {
      board: payload.board,
      artifactId,
      expected: versionId,
    }),
  ).rejects.toMatchObject({ status: 403 });
  const version = await database.db.version.findUniqueOrThrow({
    where: { id: versionId },
  });
  await expect(
    human.json(`/api/uploads/${version.uploadId}/commit`),
  ).rejects.toMatchObject({ status: 403 });
  const other = createClient(
    runtime,
    agentHeaders("other-workbook-agent", "elsewhere:/work/tree"),
  );
  await expect(
    other.mutate("workbooks.applyOps", {
      artifactId,
      expectedRevision: 1,
      ops: [{ op: "add-sheet", name: "Unexpected" }],
      idempotencyKey: crypto.randomUUID(),
    }),
  ).rejects.toMatchObject({ status: 403 });
});

it("purges typed workbook data alongside its downloadable snapshot", async () => {
  const payload = createPayload("workbook-purge");
  const { artifactId, versionId } = WorkbookViewSchema.parse(
    await agent.mutate("workbooks.create", payload),
  );
  await database.db.board.update({
    where: { slug: payload.board },
    data: { lastActivityAt: new Date(0) },
  });
  const cleanup = await runtime.call("internal", "/trpc/maintenance.cleanup", {
    method: "POST",
    login: null,
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(cleanup.status).toBe(200);
  expect(
    await database.db.workbookSnapshot.findUnique({ where: { versionId } }),
  ).toBeNull();
  expect(await database.db.versionFile.count({ where: { versionId } })).toBe(0);
  await expect(
    human.query("workbooks.read", { artifactId }),
  ).rejects.toMatchObject({ status: 404 });
});
