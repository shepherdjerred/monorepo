import { describe, expect, it } from "vitest";
import {
  createIngestRateLimiter,
  createUnprovenRequestGate,
} from "#domain/rate-limit.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import { createErrorsMetrics } from "#infrastructure/telemetry.ts";
import { createIngestApp } from "#server/ingest-app.ts";

const PROJECT = {
  id: 101,
  slug: "tracker",
  name: "Tracker",
  publicKey: "test-key",
};

async function setup() {
  const repo = createInMemoryErrorsRepository();
  await repo.seedCanonicalProjects([PROJECT]);
  const metrics = createErrorsMetrics();
  const app = createIngestApp({
    repo,
    metrics,
    rateLimiter: createIngestRateLimiter({ projectBurst: 3, ipBurst: 2 }),
    unprovenGate: createUnprovenRequestGate({ ipBurst: 2, totalBurst: 3 }),
  });
  return { repo, app, metrics };
}

type Harness = Awaited<ReturnType<typeof setup>>;

let sequence = 0;

/** Sends one event and says whether the service read its body. */
async function send(
  { app }: Harness,
  options: { headerKey?: string; dsnKey?: string; ip?: string; id?: string },
) {
  sequence += 1;
  let bodyRead = false;
  const dsn =
    options.dsnKey === undefined
      ? {}
      : { dsn: `https://${options.dsnKey}@logging.sjer.red/101` };
  const text = [
    JSON.stringify(dsn),
    JSON.stringify({ type: "event" }),
    JSON.stringify({
      event_id: `event-${String(sequence)}`,
      message: "failed",
    }),
  ].join("\n");
  const body = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        bodyRead = true;
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const response = await app.request(
    `http://ingest.local/api/${options.id ?? "101"}/envelope/`,
    {
      method: "POST",
      headers: {
        "CF-Connecting-IP": options.ip ?? "192.0.2.1",
        ...(options.headerKey === undefined
          ? {}
          : { "X-Sentry-Auth": `Sentry sentry_key=${options.headerKey}` }),
      },
      body,
    },
  );
  return { status: response.status, bodyRead, headers: response.headers };
}

describe("ingest limits", () => {
  it("does not let bad requests spend a project's allowance", async () => {
    const harness = await setup();
    for (let index = 0; index < 20; index += 1)
      await send(harness, { headerKey: "wrong" });
    const good = await send(harness, { headerKey: PROJECT.publicKey });
    expect(good.status).toBe(200);
    const { values } = await harness.metrics.ingestEventsTotal.get();
    expect(values).toEqual(
      expect.arrayContaining([
        { labels: { status: "unauthorized" }, value: 20 },
        { labels: { status: "accepted" }, value: 1 },
        { labels: { status: "rate_limited" }, value: 0 },
      ]),
    );
  });

  it("stops reading the bodies of requests that keep failing to prove a key", async () => {
    const harness = await setup();
    const first = await send(harness, { headerKey: "wrong" });
    expect(first).toMatchObject({ status: 401, bodyRead: true });
    await send(harness, {});
    const third = await send(harness, { dsnKey: "wrong" });
    expect(third).toMatchObject({ status: 429, bodyRead: false });
    expect(third.headers.get("Retry-After")).toBe("1");
    // The total bounds senders that change their address.
    await send(harness, { ip: "192.0.2.2" });
    const fifth = await send(harness, { ip: "192.0.2.3" });
    expect(fifth).toMatchObject({ status: 429, bodyRead: false });
  });

  it("limits a proven sender by address, then by project", async () => {
    const harness = await setup();
    const statuses: number[] = [];
    for (const ip of ["192.0.2.1", "192.0.2.1", "192.0.2.1", "192.0.2.2"]) {
      const sent = await send(harness, { headerKey: PROJECT.publicKey, ip });
      statuses.push(sent.status);
    }
    const last = await send(harness, {
      headerKey: PROJECT.publicKey,
      ip: "192.0.2.2",
    });
    expect(statuses).toEqual([200, 200, 429, 200]);
    expect(last).toMatchObject({ status: 429, bodyRead: false });
    expect(last.headers.get("X-Sentry-Rate-Limits")).toBe("1:error:project");
  });

  it("returns the attempt of a sender whose key is only in the envelope", async () => {
    const harness = await setup();
    const statuses: number[] = [];
    for (const ip of ["192.0.2.1", "192.0.2.1", "192.0.2.2", "192.0.2.3"]) {
      const sent = await send(harness, { dsnKey: PROJECT.publicKey, ip });
      statuses.push(sent.status);
    }
    // The project's own limit of three refuses the last one, not the gate.
    expect(statuses).toEqual([200, 200, 200, 429]);
    const bare = await send(harness, { ip: "192.0.2.1" });
    expect(bare.status).toBe(401);
  });

  it("refuses a project ID that PostgreSQL cannot hold", async () => {
    const harness = await setup();
    const result = await send(harness, {
      headerKey: PROJECT.publicKey,
      id: "2147483648",
    });
    expect(result.status).toBe(400);
  });
});

it("counts the issues that events open and reopen", async () => {
  const { repo, app, metrics } = await setup();
  metrics.refreshFromSnapshot(await repo.getMetricsSnapshot());
  const changes = async () => {
    const { values } = await metrics.issueChangesTotal.get();
    return Object.fromEntries(
      values.map(({ labels, value }) => [labels.change, value]),
    );
  };
  expect(await changes()).toEqual({ new: 0, regressed: 0 });

  const harness = { repo, app, metrics };
  await send(harness, { headerKey: PROJECT.publicKey });
  const issues = await repo.listIssues({
    sort: "last_seen",
    order: "desc",
    limit: 50,
  });
  await repo.updateIssueState(issues.items[0]?.id ?? "", { state: "RESOLVED" });
  await send(harness, { headerKey: PROJECT.publicKey });
  expect(await changes()).toEqual({ new: 1, regressed: 1 });
});
