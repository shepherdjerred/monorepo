import { Database } from "bun:sqlite";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StreamEventSchema } from "@shepherdjerred/iris-protocol/events";
import {
  IrisMessageSchema,
  type IrisMessage,
  type MessagePart,
} from "@shepherdjerred/iris-protocol/messages";
import { SessionMetaSchema } from "@shepherdjerred/iris-protocol/sessions";
import { describe, expect, test } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import {
  ARTIFACTS_BASE_URL,
  fetchRemoteArtifacts,
  publishFileToArtifacts,
  type ArtifactsFetchFn,
  type ArtifactsPublishRunner,
} from "#src/node/artifacts-client.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import {
  getOrCreateAttachmentThumbnail,
  type ThumbnailCommandRunner,
} from "#src/node/thumbnails.ts";
import { createIrisApp } from "#src/server/app.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createLibraryRouter } from "#src/server/router-library.ts";
import {
  LibrarySqliteIndex,
  classifyAttachmentCategory,
  supportsThumbnail,
} from "#src/store/library-index.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const makeCaller = irisTrpc.createCallerFactory(createLibraryRouter());
const TS = "2026-12-28T00:00:00.000Z";
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQAY3Y2wAAAAAElFTkSuQmCC";
const PNG = new Uint8Array(Buffer.from(PNG_B64, "base64"));

type FileSpec = Extract<MessagePart, { readonly type: "file" }>;

const FLAT_RUNNER: ArtifactsPublishRunner = async () => ({
  exitCode: 0,
  stdout: `{"url":"${ARTIFACTS_BASE_URL}/a/flat-7","id":"flat-7","board":"custom"}`,
  stderr: "",
});
const FAIL_RUNNER: ArtifactsPublishRunner = async () => ({
  exitCode: 2,
  stdout: "",
  stderr: "auth denied",
});
const OFFLINE_FETCH: ArtifactsFetchFn = async () => {
  throw new Error("ECONNREFUSED");
};

const mkSession = (
  id: string,
  title: string,
  kind: "home" | "topic" = "topic",
) =>
  SessionMetaSchema.parse({
    id,
    kind,
    title,
    slug: id,
    modelId: "gpt-6-luna",
    createdAt: TS,
    updatedAt: TS,
  });

const mkFile = (
  partId: string,
  name: string,
  mediaType: string,
  caption?: string,
): FileSpec => ({
  type: "file",
  partId,
  name,
  mediaType,
  blobRef: `attachments/${partId}${path.extname(name)}`,
  sizeBytes: 2048,
  ...(caption === undefined ? {} : { caption }),
});

const mkMsg = (
  id: string,
  sessionId: string,
  role: "user" | "assistant",
  parts: readonly FileSpec[],
): IrisMessage =>
  IrisMessageSchema.parse({
    id,
    localKey: id,
    sessionId,
    role,
    createdAt: id === "m2" ? "2026-12-28T02:00:00.000Z" : TS,
    updatedAt: TS,
    seq: 1,
    parts,
  });

async function withStore<T>(
  fn: (ctx: {
    irisHome: string;
    store: FileSqliteSessionStore;
    app: ReturnType<typeof createIrisApp>;
    caller: ReturnType<typeof makeCaller>;
  }) => Promise<T>,
): Promise<T> {
  const irisHome = await mkdtemp(path.join(os.tmpdir(), "iris-lib-test-"));
  const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const target = new LocalJobsSeatbeltTarget(config);
  const runner = new FreeHandGatewayRunner({ config, store, target });
  const broker = new ApprovalBroker({ config, store });
  const ctx = { config, store, runner, broker };
  try {
    const app = createIrisApp(ctx);
    return await fn({ irisHome, store, app, caller: makeCaller(ctx) });
  } finally {
    store.close();
    await rm(irisHome, { recursive: true, force: true });
  }
}

describe("LibrarySqliteIndex", () => {
  test("classifies categories and thumbnail support", () => {
    const cases: readonly [string, string, string, boolean][] = [
      ["text/html; charset=utf-8", "v.htm", "visualizer", false],
      ["application/octet-stream", "a.html", "visualizer", false],
      ["image/png", "rack.png", "image", true],
      ["image/avif", "photo.avif", "image", true],
      ["image/svg+xml", "icon.svg", "document", false],
      ["video/mp4", "demo.mp4", "media", true],
      ["audio/mpeg", "memo.mp3", "media", false],
      ["application/pdf", "bill.pdf", "document", true],
      ["application/octet-stream", "deck.key", "document", true],
      ["application/octet-stream", "spec.docx", "document", true],
      ["application/json", "data.json", "document", false],
    ];
    for (const [media, name, cat, thumb] of cases) {
      expect(classifyAttachmentCategory(media, name)).toBe(cat);
      expect(supportsThumbnail(media, name)).toBe(thumb);
    }
  });

  test("indexes, filters categories, searches fields, and deletes", () => {
    const db = new Database(":memory:");
    const idx = new LibrarySqliteIndex(db);
    idx.initTables();
    const home = mkSession("home", "Iris Home", "home");
    const solar = mkSession("topic-solar", "Helios Solar Analysis");
    const sessionsById = new Map([
      [home.id, home],
      [solar.id, solar],
    ]);

    idx.upsertMessage(
      mkMsg("m1", home.id, "assistant", [
        mkFile("f1", "pendulum.html", "text/html", "Physics sim"),
        mkFile("f2", "rack.png", "image/png", "Main homelab topology"),
      ]),
    );
    idx.upsertMessage(
      mkMsg("m2", solar.id, "user", [
        mkFile("f3", "invoice-q4.pdf", "application/pdf", "Utility bill"),
        mkFile("f4", "clip.mp4", "video/mp4"),
        mkFile("f5", "memo.mp3", "audio/mpeg"),
      ]),
    );

    const ids = (
      category: "all" | "visualizer" | "image" | "document" | "media" = "all",
      query?: string,
      limit = 20,
    ) => idx.list({ category, query, limit, sessionsById }).map((x) => x.id);

    expect(ids()).toHaveLength(5);
    expect(ids("visualizer")).toEqual(["m1:f1"]);
    expect(ids("image")).toEqual(["m1:f2"]);
    expect(ids("document")).toEqual(["m2:f3"]);
    expect(ids("media")).toHaveLength(2);
    expect(ids("all", "INVOICE-Q4")).toEqual(["m2:f3"]);
    expect(ids("all", "homelab topology")).toEqual(["m1:f2"]);
    expect(ids("all", "helios solar")).toHaveLength(3);
    expect(ids("all", undefined, 2)).toHaveLength(2);

    idx.deleteSession(solar.id);
    expect(ids()).toEqual(["m1:f2", "m1:f1"]);
    db.close();
  });
});

describe("Library store, thumbnails, and router", () => {
  test("rebuilds, serves thumbnails, publishes, and cleans deleteTopic", async () => {
    await withStore(async ({ irisHome, store, app, caller }) => {
      const topic = await store.createTopic({
        title: "Battery Telemetry",
        modelId: "gpt-6-luna",
        modelTier: "fast",
        ephemeral: false,
      });
      const png = await store.writeAttachment(topic.id, "chart.png", PNG);
      const htmlBytes = new Uint8Array(Buffer.from("<html>hi</html>"));
      const html = await store.writeAttachment("home", "viz.html", htmlBytes);
      const emit = (sid: string, eid: string, body: Record<string, unknown>) =>
        store.appendEvent(
          StreamEventSchema.parse({
            ...body,
            seq: store.nextSeq(sid),
            eventId: eid,
            sessionId: sid,
            timestamp: TS,
          }),
        );

      await emit(topic.id, "e1", {
        type: "message_created",
        message: mkMsg("m-a", topic.id, "assistant", []),
      });
      await emit(topic.id, "e2", {
        type: "file_attached",
        messageId: "m-a",
        partId: "f-png",
        blobRef: png.blobRef,
        name: "chart.png",
        mediaType: "image/png",
        sizeBytes: png.sizeBytes,
        caption: "Discharge curve",
      });
      const htmlPart = {
        ...mkFile("f-html", "viz.html", "text/html"),
        blobRef: html.blobRef,
        sizeBytes: html.sizeBytes,
      };
      await emit("home", "e3", {
        type: "message_created",
        message: mkMsg("m-h", "home", "assistant", [htmlPart]),
      });

      const first = await caller.list({ category: "all", limit: 20 });
      await store.rebuildIndex();
      await store.rebuildIndex();
      const rebuilt = await caller.list({ category: "all", limit: 20 });
      expect([first.items.length, rebuilt.items.length]).toEqual([2, 2]);

      const pngName = png.blobRef.replace(/^attachments\//u, "");
      const ok = await app.request(
        `http://localhost/api/thumbnails/${topic.id}/${pngName}`,
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toBe("image/png");
      expect(ok.headers.get("cache-control")).toBe("private, max-age=86400");
      expect(ok.headers.get("x-content-type-options")).toBe("nosniff");

      const htmlName = html.blobRef.replace(/^attachments\//u, "");
      const bad = await app.request(
        `http://localhost/api/thumbnails/home/${htmlName}`,
      );
      expect(bad.status).toBe(415);

      const pdfPath = path.join(irisHome, "sample.pdf");
      await writeFile(pdfPath, "%PDF-1.4\n", "utf8");
      const tools: string[] = [];
      const pdfRunner: ThumbnailCommandRunner = async (cmd) => {
        tools.push(cmd[0] ?? "");
        if (cmd[0] !== "pdftoppm")
          return { exitCode: 1, stdout: "", stderr: "fail" };
        await writeFile(`${cmd.at(-1) ?? ""}-1.png`, PNG);
        return { exitCode: 0, stdout: "", stderr: "" };
      };
      const pdfOpts = {
        irisHome,
        filePath: pdfPath,
        filename: "sample.pdf",
        mediaType: "application/pdf",
        platform: "darwin" as const,
        runner: pdfRunner,
      };
      const t1 = await getOrCreateAttachmentThumbnail(pdfOpts);
      const t2 = await getOrCreateAttachmentThumbnail(pdfOpts);
      expect([t1.ok, t2.ok, tools]).toEqual([
        true,
        true,
        ["qlmanage", "pdftoppm"],
      ]);

      const pub = await caller.publishToArtifacts({
        sessionId: topic.id,
        blobRef: png.blobRef,
        title: "Battery Chart",
        boardSlug: "telemetry",
      });
      expect(pub).toMatchObject({ ok: true, boardSlug: "telemetry" });
      expect(pub.reviewUrl).toContain(`${ARTIFACTS_BASE_URL}/a/fixture-`);

      await store.deleteTopic(topic.id);
      const after = await caller.list({ category: "all", limit: 20 });
      expect(after.items).toMatchObject([{ sessionId: "home" }]);
    });
  });
});

describe("artifacts-client", () => {
  test("fetches boards and artifacts and degrades offline", async () => {
    const actors: string[] = [];
    const tokens: (string | null)[] = [];
    const okFetch: ArtifactsFetchFn = async (url, init) => {
      const headers = new Headers(init?.headers);
      actors.push(headers.get("X-Artifacts-Actor") ?? "");
      tokens.push(headers.get("Authorization"));
      const body = url.includes("boards.list")
        ? `{"result":{"data":[{"id":"b1","slug":"iris-lib","title":"Iris Library","artifactCount":3,"lastActivityAt":"${TS}","owner":{"key":"iris:jobs","name":"Iris"}}]}}`
        : `{"result":{"data":[{"id":"art-42","boardSlug":"iris-lib","boardTitle":"Iris Library","title":"Diagram","kind":"image","ownerKey":"iris:jobs","versionCount":2,"openThreadCount":1,"createdAt":"${TS}"}]}}`;
      return new Response(body, {
        headers: { "Content-Type": "application/json" },
      });
    };

    const live = await fetchRemoteArtifacts({
      limit: 12,
      token: "synthetic-token",
      fixtureMode: false,
      fetchFn: okFetch,
    });
    expect(live.available).toBe(true);
    expect(live.boards[0]).toMatchObject({
      slug: "iris-lib",
      ownerName: "Iris",
      url: `${ARTIFACTS_BASE_URL}/b/iris-lib`,
    });
    expect(live.items[0]?.url).toBe(`${ARTIFACTS_BASE_URL}/a/art-42`);
    const actor = JSON.parse(
      Buffer.from(actors[0] ?? "", "base64").toString("utf8"),
    );
    expect(actor).toEqual({ key: "iris:jobs", kind: "agent", name: "Iris" });
    expect(tokens).toEqual([
      "Bearer synthetic-token",
      "Bearer synthetic-token",
    ]);

    const off = await fetchRemoteArtifacts({
      fixtureMode: false,
      fetchFn: OFFLINE_FETCH,
    });
    const fix = await fetchRemoteArtifacts({ fixtureMode: true });
    expect([off.available, fix.available]).toEqual([false, false]);
  });

  test("publishes via mocked toolkit runner and surfaces failures", async () => {
    const seen: Record<string, string | undefined>[] = [];
    const runner: ArtifactsPublishRunner = async (cmd, opts) => {
      seen.push({
        cmd: cmd.slice(1).join(" "),
        key: opts.env?.["AGENT_KEY"],
        token: opts.env?.["ARTIFACTS_ASSISTANT_TOKEN"],
      });
      return {
        exitCode: 0,
        stdout: `{"artifacts":[{"id":"art-99","reviewUrl":"${ARTIFACTS_BASE_URL}/a/art-99"}],"board":{"slug":"design"}}`,
        stderr: "",
      };
    };

    const res = await publishFileToArtifacts({
      filePath: "/tmp/diagram.png",
      title: "Diagram",
      boardSlug: "design",
      token: "synthetic-token",
      fixtureMode: false,
      runner,
    });
    expect(res).toEqual({
      ok: true,
      reviewUrl: `${ARTIFACTS_BASE_URL}/a/art-99`,
      artifactId: "art-99",
      boardSlug: "design",
    });
    expect(seen[0]).toEqual({
      cmd: "artifacts publish /tmp/diagram.png --title Diagram --board design --json",
      key: "iris:jobs",
      token: "synthetic-token",
    });

    const flat = await publishFileToArtifacts({
      filePath: "/tmp/doc.pdf",
      fixtureMode: false,
      runner: FLAT_RUNNER,
    });
    expect(flat).toMatchObject({ artifactId: "flat-7", boardSlug: "custom" });
    await expect(
      publishFileToArtifacts({
        filePath: "/tmp/bad.pdf",
        fixtureMode: false,
        runner: FAIL_RUNNER,
      }),
    ).rejects.toThrow("auth denied");
  });
});
