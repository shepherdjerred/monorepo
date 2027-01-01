import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { buildRequestDescriptor } from "#src/node/broker-executors.ts";
import {
  createTestBroker,
  waitForTask,
} from "#src/node/gates/gate.test-support.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { createIrisApp } from "#src/server/app.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempHome = useTempDirFactory("iris-daemon-test-");

describe("FileSqliteSessionStore & crash recovery", () => {
  it("recovers from torn trailing JSONL line, offloads blobs, and rebuilds SQLite index", async () => {
    const { store } = await createFixtureStore(await makeTempHome());

    const topic = await store.createTopic({
      title: "Recovery Test",
      modelId: "gpt-6-luna",
      modelTier: "fast",
      ephemeral: false,
    });

    const seq1 = store.nextSeq(topic.id);
    await store.appendEvent({
      seq: seq1,
      eventId: "e1",
      sessionId: topic.id,
      timestamp: new Date().toISOString(),
      type: "message_created",
      message: {
        id: "m1",
        localKey: "m1",
        sessionId: topic.id,
        parentMessageId: null,
        role: "user",
        source: "web",
        status: "complete",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        seq: seq1,
        parts: [
          { type: "text", partId: "p1", text: "Hello Iris", state: "done" },
        ],
      },
    });

    const blobRef = await store.writeOutputBlob(
      topic.id,
      "call-1",
      "big output",
    );
    expect(await store.readOutputBlob(topic.id, blobRef)).toBe("big output");

    // Simulate a power crash leaving a torn trailing JSON line
    const eventsPath = path.join(
      store.sessionDir(topic.kind, topic.slug),
      "events.jsonl",
    );
    const currentText = await Bun.file(eventsPath).text();
    await writeFile(eventsPath, `${currentText}{"seq":99,"broken":`, "utf8");

    await store.rebuildIndex();
    const state = await store.loadSessionState(topic.id);
    expect(state.highestSeq).toBe(1);
    expect(state.messages).toHaveLength(1);
    store.close();
  });
});

describe("LocalJobsSeatbeltTarget", () => {
  it("blocks sandboxed bash from reading ~/.iris/secrets while permitting normal workspace commands", async () => {
    const irisHome = await makeTempHome();
    const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
    await ensureIrisDirectories(config);

    const secretPath = path.join(config.secretsDir, "fixture-secret.txt");
    await writeFile(secretPath, "SUPER_SECRET_TOKEN_12345", "utf8");

    const target = new LocalJobsSeatbeltTarget(config);
    const okRes = await target.exec("echo workspace-ok", {
      sessionId: "home",
      toolCallId: "c1",
    });
    expect(okRes.exitCode).toBe(0);
    expect(okRes.stdout.trim()).toBe("workspace-ok");

    if (process.platform === "darwin") {
      const blocked = await target.exec(`cat "${secretPath}"`, {
        sessionId: "home",
        toolCallId: "c2",
      });
      expect(blocked.exitCode).not.toBe(0);
      expect(blocked.stdout).not.toContain("SUPER_SECRET_TOKEN_12345");
    }
  });
});

describe("ApprovalBroker & Hono/SSE API", () => {
  it("denies unapproved requests, injects secrets on approval, and redacts echoed secret", async () => {
    const { config, store, broker, vault } = await createTestBroker(
      await makeTempHome(),
      { resolveSecret: () => Promise.resolve("TOP_SECRET_999") },
    );

    const pendingPromise = broker.handleBrokerRequest({
      action: "credential_exec",
      sessionId: "home",
      idempotencyKey: "k1",
      itemRef: "op://vault/test/token",
      envVar: "MY_TOKEN",
      command: ["/bin/sh", "-c", 'echo "got=$MY_TOKEN"'],
    });

    const task = await waitForTask(broker);
    expect(task.durations).toEqual(["once"]);
    expect(task.items[0]).toMatchObject({
      details: {
        risk: "high",
        commandLine: '/bin/sh -c echo "got=$MY_TOKEN"',
      },
    });

    const longBody = "m".repeat(2100);
    const imsgLive = buildRequestDescriptor({
      action: "send_imessage",
      sessionId: "home",
      idempotencyKey: "k-imsg-1",
      to: "+15551234567",
      body: longBody,
      dryRun: false,
    });
    expect(imsgLive.risk).toBe("high");
    expect(imsgLive.details["truncated"]).toBe(true);
    expect(String(imsgLive.details["bodyPreview"]).length).toBe(2000);

    const imsgDry = buildRequestDescriptor({
      action: "send_imessage",
      sessionId: "home",
      idempotencyKey: "k-imsg-2",
      to: "+15551234567",
      body: "test",
      dryRun: true,
    });
    expect(imsgDry.risk).toBe("low");
    expect(imsgDry.details["truncated"]).toBe(false);
    expect(imsgDry.details["bodyPreview"]).toBe("test");

    vault.approve(task);
    const response = await pendingPromise;
    expect(response.ok).toBe(true);
    expect(response.stdout).toContain("got=[REDACTED]");
    expect(response.stdout).not.toContain("TOP_SECRET_999");

    const target = new LocalJobsSeatbeltTarget(config);
    const runner = new FreeHandGatewayRunner({ config, store, target });
    const app = createIrisApp({ config, store, runner, broker });

    const health = await app.request("/healthz");
    expect(health.status).toBe(200);

    const idleStream = await app.request(
      "/api/stream?sessionId=home&onlyActive=1",
    );
    expect(idleStream.status).toBe(204);
    store.close();
  });

  it("serializes concurrent appendEvent calls in strict monotonic seq order", async () => {
    const { store } = await createFixtureStore(await makeTempHome());

    const receivedSeqs: number[] = [];
    const unsubscribe = store.subscribe("home", (evt) => {
      receivedSeqs.push(evt.seq);
    });

    const now = new Date().toISOString();
    const seqs = [
      store.nextSeq("home"),
      store.nextSeq("home"),
      store.nextSeq("home"),
      store.nextSeq("home"),
    ];
    await Promise.all(
      seqs.map((seq) =>
        store.appendEvent({
          seq,
          eventId: `evt-${String(seq)}`,
          sessionId: "home",
          timestamp: now,
          type: "text_delta",
          messageId: "m-seq",
          partId: "text-0",
          delta: `c${String(seq)}`,
          done: false,
        }),
      ),
    );
    unsubscribe();

    expect(receivedSeqs).toEqual(seqs);
    const replayed = await store.readEventsAfter("home", 0);
    expect(replayed.map((e) => e.seq)).toEqual(seqs);
    store.close();
  });
});

describe("SSE /api/stream transient events", () => {
  it("forwards transient steer_cancelled events over SSE without incrementing seq", async () => {
    const { config, store } = await createFixtureStore(await makeTempHome());
    const target = new LocalJobsSeatbeltTarget(config);
    const runner = new FreeHandGatewayRunner({ config, store, target });
    const broker = new ApprovalBroker({ config, store });
    const app = createIrisApp({ config, store, runner, broker });

    const seq1 = store.nextSeq("home");
    const now = new Date().toISOString();
    await store.appendEvent({
      seq: seq1,
      eventId: "evt-base",
      sessionId: "home",
      timestamp: now,
      type: "message_created",
      message: {
        id: "m-sse-base",
        localKey: "m-sse-base",
        sessionId: "home",
        parentMessageId: null,
        role: "user",
        source: "web",
        status: "complete",
        createdAt: now,
        updatedAt: now,
        seq: seq1,
        parts: [{ type: "text", partId: "p-sse", text: "hi", state: "done" }],
      },
    });

    const controller = new AbortController();
    const res = await app.request("/api/stream?sessionId=home&afterSeq=0", {
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (reader === undefined) return;

    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle: string): Promise<void> => {
      while (!buffer.includes(needle)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    };

    try {
      await readUntil("event: message_created");

      await store.appendEvent({
        seq: seq1,
        eventId: "evt-steer-q",
        sessionId: "home",
        streamId: "run-sse",
        timestamp: new Date().toISOString(),
        type: "steer_queued",
        steerId: "steer-1",
        text: "hold on",
        transient: true,
      });
      await readUntil("event: steer_queued");

      await store.appendEvent({
        seq: seq1,
        eventId: "evt-steer-c",
        sessionId: "home",
        streamId: "run-sse",
        timestamp: new Date().toISOString(),
        type: "steer_cancelled",
        steerId: "steer-1",
        transient: true,
      });
      await readUntil("event: steer_cancelled");

      expect(buffer).toContain("event: steer_cancelled");
      expect(buffer).toContain('"steerId":"steer-1"');
    } finally {
      controller.abort();
      await reader.cancel();
      store.close();
    }
  });
});
