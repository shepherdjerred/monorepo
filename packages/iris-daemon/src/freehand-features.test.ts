import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
} from "@shepherdjerred/iris-protocol/reducer";
import type { ModelMessage } from "ai";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { executeAttachFile } from "#src/brain/attach-tool.ts";
import { runScriptArgv } from "#src/brain/bash-tool.ts";
import {
  EditableContextFileSchema,
  parseJsonUnknown,
} from "#src/brain/context-format.ts";
import {
  computeTurnCostUsd,
  formatMeterLine,
  formatMidTurnXlWarning,
  getModelContextLimits,
  isXlSurchargeTriggered,
  summarizeStepsUsage,
} from "#src/brain/context-pricing.ts";
import {
  checkMidTurnContextEdit,
  prepareContextForTurn,
  readContextMeta,
  recordTurnMeterAndContext,
} from "#src/brain/context-manager.ts";
import { createTurnStepPreparer } from "#src/brain/turn-step.ts";
import { loadDaemonConfig, ensureIrisDirectories } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { defaultHostCliExecutor } from "#src/node/broker-executors.ts";
import { resolveSafeDiskFilePathForHome } from "#src/server/attachments.ts";
import { buildLaunchAgentPlist } from "#scripts/launch-agents.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { createIrisApp } from "#src/server/app.ts";
import { proxyKvmHttpRequest } from "#src/server/kvm-proxy.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const ONE_BY_ONE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU3cAAAAASUVORK5CYII=",
  "base64",
);

const makeTempHome = useTempDirFactory("iris-fh-test-");

async function makeTempSessionStore() {
  return createFixtureStore(await makeTempHome());
}

describe("FreeHand runtime features", () => {
  test("detects model edits to context.json, hydrates safe images, blocks secret paths, and writes meter", async () => {
    const { config, store, sessionDir } = await makeTempSessionStore();
    const safeImg = path.join(config.workspaceDir, "sample.png");
    const secretImg = path.join(config.secretsDir, "secret.png");
    await writeFile(safeImg, ONE_BY_ONE_PNG);
    await writeFile(secretImg, ONE_BY_ONE_PNG);

    const now = new Date().toISOString();
    const seedMsg: IrisMessage = {
      id: "msg-1",
      localKey: "msg-1",
      sessionId: "home",
      parentMessageId: null,
      role: "user",
      source: "web",
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq: 1,
      parts: [{ type: "text", partId: "t1", text: "Hello", state: "done" }],
    };

    const first = await prepareContextForTurn({
      config,
      sessionDir,
      branchMessages: [seedMsg],
      modelId: "claude-sonnet-5-6",
      llm: null,
    });
    expect(first.editedByModel).toBe(false);

    // Simulate model pruning context and attaching both a safe image and a secret path
    await writeFile(
      first.contextPath,
      JSON.stringify({
        version: 1,
        messages: [
          {
            role: "user",
            text: "Pruned context with image",
            images: [{ path: safeImg }, { path: secretImg }],
          },
        ],
      }),
      "utf8",
    );

    const midTurn = await checkMidTurnContextEdit({
      config,
      sessionDir,
      lastWrittenHash: first.writtenHash,
    });
    expect(midTurn.edited).toBe(true);
    expect(midTurn.modelMessages).toHaveLength(1);
    const firstContent = midTurn.modelMessages?.[0]?.content;
    expect(Array.isArray(firstContent)).toBe(true);
    // Should contain text + 1 safe image ONLY (secretImg must be rejected)
    expect(Array.isArray(firstContent) ? firstContent.length : 0).toBe(2);

    const meter = await recordTurnMeterAndContext({
      sessionDir,
      assistantMessage: undefined,
      modelId: "claude-sonnet-5-6",
      inputTokens: 1500,
      cachedInputTokens: 500,
      outputTokens: 200,
      durationMs: 1200,
    });
    expect(meter.meterLine).toContain("[meter] turn=1");
    expect(meter.meterLine).toContain("billing=API");
    expect(meter.meterLine).toContain("cached=500");
    expect(meter.costUsd).toBeGreaterThan(0);

    store.close();
  });

  test("supports detached Seatbelt bash, delegate depth cap, and image uploads/serving", async () => {
    const { config, store } = await makeTempSessionStore();

    const target = new LocalJobsSeatbeltTarget(config);
    const detachedLog = path.join(config.workspaceDir, "detached.log");
    const detachedRes = await target.exec("echo detached-ok", {
      sessionId: "home",
      toolCallId: "call-bg",
      detached: true,
      detachedLogPath: detachedLog,
    });
    expect(detachedRes.exitCode).toBe(0);
    expect(detachedRes.stdout).toContain("Started detached sandboxed process");
    await vi.waitFor(
      async () => {
        expect(await readFile(detachedLog, "utf8")).toContain("detached-ok");
      },
      { timeout: 3000 },
    );

    const runner = new FreeHandGatewayRunner({ config, store, target });
    const okDelegate = await runner.runDelegated({
      sessionId: "home",
      prompt: "summarize",
      maxSteps: 3,
      depth: 0,
    });
    expect(okDelegate.ok).toBe(true);
    const blockedDelegate = await runner.runDelegated({
      sessionId: "home",
      prompt: "too deep",
      maxSteps: 3,
      depth: 2,
    });
    expect(blockedDelegate.ok).toBe(false);
    expect(blockedDelegate.error).toContain("depth limit");

    const broker = new ApprovalBroker({ config, store });
    const app = createIrisApp({ config, store, runner, broker });

    const uploadRes = await app.request("/api/uploads?sessionId=home", {
      method: "POST",
      headers: {
        "Content-Type": "image/png",
        "X-Iris-Filename": "dot.png",
      },
      body: ONE_BY_ONE_PNG,
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = z
      .object({ blobRef: z.string(), sizeBytes: z.number() })
      .parse(await uploadRes.json());
    expect(uploaded.blobRef).toMatch(/^attachments\/att-.*\.png$/u);

    const filename = uploaded.blobRef.replace("attachments/", "");
    const getRes = await app.request(`/api/attachments/home/${filename}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const badUpload = await app.request("/api/uploads?sessionId=home", {
      method: "POST",
      headers: { "Content-Type": "text/html" },
      body: "<script>alert(1)</script>",
    });
    expect(badUpload.status).toBe(415);

    const hostCliBroker = new ApprovalBroker({
      config,
      store,
      executeHostCli: (req) =>
        Promise.resolve({
          ok: true,
          exitCode: 0,
          stdout: `${req.tool}:${req.args.join(",")}`,
          stderr: "",
        }),
    });
    const hostRes = await hostCliBroker.handleBrokerRequest({
      action: "host_cli",
      sessionId: "home",
      idempotencyKey: "cli-test-1",
      tool: "browser",
      args: ["doctor", "--json"],
      cwd: config.workspaceDir,
    });
    expect(hostRes.ok).toBe(true);
    expect(hostRes.stdout).toBe("browser:doctor,--json");

    store.close();
  });
});

describe("Seatbelt script runtimes", () => {
  test("executes uv Python and bun TypeScript inside Seatbelt while blocking secrets", async () => {
    const home = await makeTempHome();
    const config = await loadDaemonConfig({
      irisHome: home,
      fixtureMode: true,
    });
    await ensureIrisDirectories(config);
    const secretFile = path.join(config.secretsDir, "token.txt");
    await writeFile(secretFile, "super-secret-value", "utf8");

    const target = new LocalJobsSeatbeltTarget(config);

    const tsRes = await runScriptArgv({
      target,
      kind: "typescript",
      code: "const n: number = 17 * 23;\nconsole.log(JSON.stringify({ ok: true, n }));\n",
      sessionId: "home",
      toolCallId: "call-ts",
    });
    expect(tsRes.exitCode).toBe(0);
    expect(tsRes.stdout).toContain('"n":391');

    const pyRes = await runScriptArgv({
      target,
      kind: "python",
      code: 'import json\nprint(json.dumps({"ok": True, "n": 19 * 21}))\n',
      sessionId: "home",
      toolCallId: "call-py",
    });
    expect(pyRes.exitCode).toBe(0);
    expect(pyRes.stdout).toContain('"n": 399');

    if (process.platform === "darwin") {
      const blockedPy = await runScriptArgv({
        target,
        kind: "python",
        code: `print(open(${JSON.stringify(secretFile)}).read())\n`,
        sessionId: "home",
        toolCallId: "call-py-secret",
      });
      expect(blockedPy.exitCode).not.toBe(0);
      expect(blockedPy.stdout).not.toContain("super-secret-value");

      const blockedTs = await runScriptArgv({
        target,
        kind: "typescript",
        code: `console.log(await Bun.file(${JSON.stringify(secretFile)}).text());\n`,
        sessionId: "home",
        toolCallId: "call-ts-secret",
      });
      expect(blockedTs.exitCode).not.toBe(0);
      expect(blockedTs.stdout).not.toContain("super-secret-value");
    }
  });

  test("attaches media/files inline with secret blocking and HTTP 206 Range serving", async () => {
    const { config, store } = await makeTempSessionStore();

    const target = new LocalJobsSeatbeltTarget(config);
    const runner = new FreeHandGatewayRunner({ config, store, target });
    const broker = new ApprovalBroker({ config, store });
    const app = createIrisApp({ config, store, runner, broker });

    const session = store.getSession("home");
    expect(session).not.toBeNull();
    if (session === null) throw new Error("Missing home session");

    const now = new Date().toISOString();
    await store.appendEvent({
      seq: store.nextSeq("home"),
      eventId: "evt-msg-1",
      sessionId: "home",
      timestamp: now,
      type: "message_created",
      message: {
        id: "msg-asst-1",
        localKey: "msg-asst-1",
        sessionId: "home",
        parentMessageId: null,
        role: "assistant",
        source: "web",
        status: "streaming",
        createdAt: now,
        updatedAt: now,
        seq: 1,
        parts: [],
      },
    });

    const samplePdf = path.join(config.workspaceDir, "report.pdf");
    const secretFile = path.join(config.secretsDir, "secret.txt");
    await writeFile(
      samplePdf,
      "%PDF-1.4\nhello-iris-attachment-bytes\n",
      "utf8",
    );
    await writeFile(secretFile, "never-attach", "utf8");

    const ctx = {
      config,
      session,
      streamId: "run-1",
      getMessageId: () => "msg-asst-1",
      signal: new AbortController().signal,
      store,
      target,
    };

    const attached = await executeAttachFile(
      ctx,
      { path: samplePdf, caption: "Quarterly report" },
      "call-att-1",
    );
    expect(attached.ok).toBe(true);
    expect(attached.mediaType).toBe("application/pdf");

    const denied = await executeAttachFile(
      ctx,
      { path: secretFile },
      "call-att-secret",
    );
    expect(denied.ok).toBe(false);

    const state = await store.loadSessionState("home");
    const asst = state.messages.find((m) => m.id === "msg-asst-1");
    const filePart = asst?.parts.find((p) => p.type === "file");
    expect(filePart?.type).toBe("file");
    if (filePart?.type === "file") {
      expect(filePart.caption).toBe("Quarterly report");
      const filename = filePart.blobRef.replace("attachments/", "");
      const rangeRes = await app.request(
        `/api/attachments/home/${filename}?name=report.pdf`,
        { headers: { Range: "bytes=0-7" } },
      );
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get("Accept-Ranges")).toBe("bytes");
      expect(await rangeRes.text()).toBe("%PDF-1.4");
    }

    const pdfUpload = await app.request("/api/uploads?sessionId=home", {
      method: "POST",
      headers: {
        "Content-Type": "application/pdf",
        "X-Iris-Filename": "notes.pdf",
      },
      body: "%PDF-1.4\nuser-upload\n",
    });
    expect(pdfUpload.status).toBe(200);

    const blockedSend = await defaultHostCliExecutor(
      {
        action: "host_cli",
        sessionId: "home",
        idempotencyKey: "cli-block-send",
        tool: "msgs",
        args: ["send", "+15551234567", "hi"],
      },
      config.workspaceDir,
    );
    expect(blockedSend.ok).toBe(false);
    expect(blockedSend.stderr).toContain("iris-send");

    const mockUpstream = Bun.serve({
      port: 0,
      fetch: () =>
        new Response("<h1>KVM OK</h1>", {
          headers: {
            "Content-Type": "text/html",
            "X-Frame-Options": "DENY",
          },
        }),
    });
    try {
      const kvmConfig = {
        ...config,
        operatorLogins: ["operator@example.com"],
        kvmTargetUrl: `http://127.0.0.1:${String(mockUpstream.port)}`,
        kvmEmbedUrl: "https://jobs.tailnet-1a49.ts.net:8444",
      };
      const unauth = await proxyKvmHttpRequest(
        new Request("http://127.0.0.1:8444/"),
        kvmConfig,
      );
      expect(unauth.status).toBe(403);

      const okRes = await proxyKvmHttpRequest(
        new Request("http://127.0.0.1:8444/", {
          headers: { "Tailscale-User-Login": "operator@example.com" },
        }),
        kvmConfig,
      );
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("X-Frame-Options")).toBeNull();
      expect(okRes.headers.get("Content-Security-Policy")).toContain(
        "frame-ancestors 'self' https://jobs.tailnet-1a49.ts.net:8443",
      );
      const htmlBody = await okRes.text();
      expect(htmlBody).toContain("iris-kvm-focus");
      expect(htmlBody).toContain("https://jobs.tailnet-1a49.ts.net:8443");
    } finally {
      await mockUpstream.stop(true);
    }

    store.close();
  });
});

describe("XL context tracking and surcharge pricing", () => {
  test("computes XL surcharge cost, emits proactive meter warnings, and auto-compacts before cliff", async () => {
    const { config, store, sessionDir } = await makeTempSessionStore();

    const astraLimits = getModelContextLimits("gpt-6.2-astra");
    expect(astraLimits.xlThresholdTokens).toBe(272_000);
    expect(astraLimits.autoCompactAtTokens).toBeLessThan(272_000);
    expect(isXlSurchargeTriggered("gpt-6.2-astra", 272_000)).toBe(false);
    expect(isXlSurchargeTriggered("gpt-6.2-astra", 280_000)).toBe(true);

    const stdCost = computeTurnCostUsd({
      modelId: "gpt-6.2-astra",
      inputTokens: 100_000,
      cachedInputTokens: 0,
      outputTokens: 10_000,
    });
    const xlCost = computeTurnCostUsd({
      modelId: "gpt-6.2-astra",
      inputTokens: 300_000,
      cachedInputTokens: 0,
      outputTokens: 10_000,
    });
    expect(stdCost).toBeCloseTo(1.2, 4);
    expect(xlCost).toBeCloseTo(5.4, 4);

    expect(getModelContextLimits("claude-haiku-5-5").xlThresholdTokens).toBe(
      100_000,
    );
    expect(
      getModelContextLimits("claude-sonnet-5-6").xlThresholdTokens,
    ).toBeNull();

    const contextPath = path.join(sessionDir, "context.json");
    expect(
      formatMidTurnXlWarning({
        modelId: "gpt-6.2-astra",
        stepNumber: 3,
        stepInputTokens: 100_000,
        contextPath,
      }),
    ).toBeNull();
    const midWarn = formatMidTurnXlWarning({
      modelId: "gpt-6.2-astra",
      stepNumber: 4,
      stepInputTokens: 220_000,
      contextPath,
    });
    expect(midWarn).toContain("NEAR XL SURCHARGE");
    expect(midWarn).toContain("xl_cliff=272k");

    const haikuXlMeter = await recordTurnMeterAndContext({
      sessionDir,
      assistantMessage: undefined,
      modelId: "claude-haiku-5-5",
      inputTokens: 110_000,
      cachedInputTokens: 0,
      outputTokens: 500,
      durationMs: 900,
    });
    expect(haikuXlMeter.xlSurcharge).toBe(true);
    expect(haikuXlMeter.meterLine).toContain("EXCEEDED XL SURCHARGE");

    // Verify auto-compaction fires well before Haiku's 100k XL cliff
    const now = new Date().toISOString();
    const bigMessages: IrisMessage[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `big-${String(idx)}`,
      localKey: `big-${String(idx)}`,
      sessionId: "home",
      parentMessageId: idx === 0 ? null : `big-${String(idx - 1)}`,
      role: idx % 2 === 0 ? "user" : "assistant",
      source: "web",
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq: idx + 1,
      parts: [
        {
          type: "text",
          partId: `t-${String(idx)}`,
          text: "x".repeat(36_000),
          state: "done",
        },
      ],
    }));
    const prepared = await prepareContextForTurn({
      config,
      sessionDir,
      branchMessages: bigMessages,
      modelId: "claude-haiku-5-5",
      llm: null,
    });
    expect(prepared.compacted).toBe(true);
    expect(prepared.entries.length).toBeLessThan(bigMessages.length);

    // Multi-step cost sums per-step without falsely tripping XL surcharge + adds $0.01/web_search
    const multiStep = summarizeStepsUsage("gpt-6.2-sol", [
      {
        inputTokens: 100_000,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 1000,
        reasoningTokens: 0,
        webSearchRequests: 2,
      },
      {
        inputTokens: 100_000,
        cachedInputTokens: 90_000,
        cacheWriteTokens: 0,
        outputTokens: 1000,
        reasoningTokens: 0,
        webSearchRequests: 1,
      },
      {
        inputTokens: 100_000,
        cachedInputTokens: 90_000,
        cacheWriteTokens: 0,
        outputTokens: 1000,
        reasoningTokens: 0,
        webSearchRequests: 0,
      },
    ]);
    // Total input = 300k (>272k) across 3 steps, but maxStepInput = 100k -> NO XL surcharge!
    expect(multiStep.totalInputTokens).toBe(300_000);
    expect(multiStep.maxStepInputTokens).toBe(100_000);
    expect(multiStep.xlSurcharge).toBe(false);
    expect(multiStep.totalWebSearchRequests).toBe(3);
    // Step1: 0.20+0.01+0.02=0.23; Step2: 0.02+0.009+0.01+0.01=0.049; Step3: 0.02+0.009+0.01=0.039 -> $0.318
    expect(multiStep.costUsd).toBeCloseTo(0.318, 4);

    store.close();
  });
});

describe("Steering and avatar endpoints", () => {
  test("splits steered turns chronologically, resolves pending tools, and serves uploaded avatars", async () => {
    const { config, store } = await makeTempSessionStore();
    const now = new Date().toISOString();

    // Steering splits chronologically & resolves pending tool spinners
    const initialAsst: IrisMessage = {
      id: "asst-1",
      localKey: "asst-1",
      sessionId: "home",
      parentMessageId: null,
      role: "assistant",
      source: "web",
      status: "streaming",
      createdAt: now,
      updatedAt: now,
      seq: 1,
      parts: [
        {
          type: "tool",
          partId: "tool-ws1",
          toolCallId: "ws1",
          toolName: "web_search",
          state: "input_available",
          truncatedBytes: 0,
        },
      ],
    };
    let s = createInitialSessionStreamState([initialAsst], 1);
    s = applyStreamEvent(s, {
      seq: 1,
      eventId: "e-q",
      sessionId: "home",
      timestamp: now,
      type: "steer_queued",
      steerId: "st-1",
      text: "Also check policy",
      transient: true,
    });
    expect(s.queuedSteers).toHaveLength(1);
    s = applyStreamEvent(s, {
      seq: 2,
      eventId: "e-sp",
      sessionId: "home",
      timestamp: now,
      type: "turn_steered",
      previousAssistantMessageId: "asst-1",
      userMessage: {
        ...initialAsst,
        id: "usr-steer",
        localKey: "usr-steer",
        parentMessageId: "asst-1",
        role: "user",
        status: "complete",
        seq: 2,
        parts: [
          {
            type: "text",
            partId: "t-s",
            text: "Also check policy",
            state: "done",
          },
        ],
      },
      nextAssistantMessage: {
        ...initialAsst,
        id: "asst-2",
        localKey: "asst-2",
        parentMessageId: "usr-steer",
        role: "assistant",
        status: "streaming",
        seq: 2,
        parts: [],
      },
    });
    expect(s.queuedSteers).toHaveLength(0);
    expect(s.messages.map((m) => m.id)).toEqual([
      "asst-1",
      "usr-steer",
      "asst-2",
    ]);
    expect(s.messages[0]?.status).toBe("complete");
    expect(
      s.messages[0]?.parts[0]?.type === "tool"
        ? s.messages[0].parts[0].state
        : null,
    ).toBe("output_available");
    expect(s.activeMessageId).toBe("asst-2");

    // Avatar upload & serve
    const target = new LocalJobsSeatbeltTarget(config);
    const runner = new FreeHandGatewayRunner({ config, store, target });
    const broker = new ApprovalBroker({ config, store });
    const app = createIrisApp({ config, store, runner, broker });
    const missingAvatar = await app.request("/api/avatar");
    expect(missingAvatar.status).toBe(404);
    const postAvatar = await app.request("/api/avatar", {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: ONE_BY_ONE_PNG,
    });
    expect(postAvatar.status).toBe(200);
    const getAvatar = await app.request("/api/avatar");
    expect(getAvatar.status).toBe(200);
    expect(getAvatar.headers.get("Content-Type")).toBe("image/png");

    store.close();
  });
});

describe("Post-steer tool attribution", () => {
  test("routes tool attachments to the updated active messageId after a steer", async () => {
    const { config, store } = await makeTempSessionStore();
    const session = store.getSession("home");
    if (session === null) throw new Error("Missing home session");

    const now = new Date().toISOString();
    for (const [idx, id] of ["msg-1", "msg-2"].entries()) {
      await store.appendEvent({
        seq: store.nextSeq("home"),
        eventId: `evt-${id}`,
        sessionId: "home",
        timestamp: now,
        type: "message_created",
        message: {
          id,
          localKey: id,
          sessionId: "home",
          parentMessageId: null,
          role: "assistant",
          source: "web",
          status: "streaming",
          createdAt: now,
          updatedAt: now,
          seq: idx + 1,
          parts: [],
        },
      });
    }

    const filePath = path.join(config.workspaceDir, "invite.ics");
    await writeFile(filePath, "BEGIN:VCALENDAR\nEND:VCALENDAR\n", "utf8");
    const target = new LocalJobsSeatbeltTarget(config);
    let activeMessageId = "msg-1";
    const ctx = {
      config,
      session,
      streamId: "run-steer",
      getMessageId: () => activeMessageId,
      signal: new AbortController().signal,
      store,
      target,
    };

    const firstAttach = await executeAttachFile(
      ctx,
      { path: filePath },
      "call-1",
    );
    expect(firstAttach.ok).toBe(true);
    activeMessageId = "msg-2";
    const secondAttach = await executeAttachFile(
      ctx,
      { path: filePath },
      "call-2",
    );
    expect(secondAttach.ok).toBe(true);

    const state = await store.loadSessionState("home");
    expect(
      state.messages
        .find((m) => m.id === "msg-1")
        ?.parts.filter((p) => p.type === "file"),
    ).toHaveLength(1);
    expect(
      state.messages
        .find((m) => m.id === "msg-2")
        ?.parts.filter((p) => p.type === "file"),
    ).toHaveLength(1);

    // Verify incremental stateCache + steer_cancelled + followUpPending semantics.
    let reduced = createInitialSessionStreamState();
    reduced = applyStreamEvent(reduced, {
      seq: 1,
      eventId: "e-start",
      sessionId: "home",
      streamId: "run-a",
      timestamp: now,
      type: "run_started",
      messageId: "msg-1",
      modelId: "gpt-6.2-sol",
    });
    reduced = applyStreamEvent(reduced, {
      seq: 1,
      eventId: "e-sq",
      sessionId: "home",
      streamId: "run-a",
      timestamp: now,
      type: "steer_queued",
      steerId: "s-1",
      text: "check calendar",
      transient: true,
    });
    expect(reduced.queuedSteers).toHaveLength(1);
    reduced = applyStreamEvent(reduced, {
      seq: 1,
      eventId: "e-sc",
      sessionId: "home",
      streamId: "run-a",
      timestamp: now,
      type: "steer_cancelled",
      steerId: "s-1",
      transient: true,
    });
    expect(reduced.queuedSteers).toHaveLength(0);
    reduced = applyStreamEvent(reduced, {
      seq: 2,
      eventId: "e-done",
      sessionId: "home",
      streamId: "run-a",
      timestamp: now,
      type: "run_completed",
      messageId: "msg-1",
      followUpPending: true,
    });
    expect(reduced.activeStreamId).toBe("run-a");

    await store.appendEvent({
      seq: store.nextSeq("home"),
      eventId: "evt-delta-1",
      sessionId: "home",
      streamId: "run-steer",
      timestamp: now,
      type: "text_delta",
      messageId: "msg-2",
      partId: "txt-1",
      delta: "Cached delta text",
      done: false,
    });
    const afterDelta = await store.loadSessionState("home");
    const cachedText = afterDelta.messages
      .find((m) => m.id === "msg-2")
      ?.parts.find((p) => p.type === "text");
    expect(cachedText?.type === "text" ? cachedText.text : "").toBe(
      "Cached delta text",
    );
    store.close();
  });
});

describe("F1: live mid-turn context.json sync", () => {
  test("syncs in-flight step.messages to context.json when unedited and reloads subsequent model edits cleanly", async () => {
    const { config, store, sessionDir } = await makeTempSessionStore();

    const now = new Date().toISOString();
    const imgPath = path.join(sessionDir, "attachments", "note.png");
    await Bun.write(imgPath, ONE_BY_ONE_PNG);
    const userMsg: IrisMessage = {
      id: "msg-u1",
      localKey: "msg-u1",
      sessionId: "home",
      parentMessageId: null,
      role: "user",
      source: "web",
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq: 1,
      parts: [
        {
          type: "text",
          partId: "t1",
          text: "Inspect repo logs",
          state: "done",
        },
        {
          type: "file",
          partId: "f1",
          name: "note.png",
          mediaType: "image/png",
          blobRef: "attachments/note.png",
          sizeBytes: ONE_BY_ONE_PNG.length,
        },
      ],
    };

    const prepared = await prepareContextForTurn({
      config,
      sessionDir,
      branchMessages: [userMsg],
      modelId: "claude-sonnet-5-6",
      llm: null,
    });

    let steerSplits = 0;
    const preparer = createTurnStepPreparer({
      config,
      store,
      sessionId: "home",
      sessionDir,
      contextPath: prepared.contextPath,
      modelId: "claude-sonnet-5-6",
      run: {
        streamId: "run-f1",
        messageId: "msg-a1",
        producedMessageIds: ["msg-a1"],
        controller: new AbortController(),
        steeringQueue: [],
      },
      initialHash: prepared.writtenHash,
      initialEditedByModel: prepared.editedByModel,
      onBeforeSteerSplit: () => Promise.resolve(),
      onAfterSteerSplit: () => {
        steerSplits += 1;
      },
    });

    const step0 = await preparer.prepareStep({
      messages: prepared.modelMessages,
      stepNumber: 0,
      steps: [],
    });
    expect(step0).toBeUndefined();

    const step1Messages: ModelMessage[] = [
      ...prepared.modelMessages,
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking build logs." },
          {
            type: "tool-call",
            toolCallId: "tc-1",
            toolName: "bash",
            input: { command: "cat build.log" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc-1",
            toolName: "bash",
            output: {
              type: "json",
              value: {
                stdout: "step-0 tool output: error on line 42",
                screenshotDataUri: `data:image/png;base64,${"A".repeat(300)}`,
              },
            },
          },
        ],
      },
    ];

    const step1 = await preparer.prepareStep({
      messages: step1Messages,
      stepNumber: 1,
      steps: [{ usage: { inputTokens: 2000 } }],
    });
    expect(step1).toBeUndefined();
    expect(preparer.wasEditedByModel()).toBe(false);

    const syncedFile = EditableContextFileSchema.parse(
      parseJsonUnknown(await readFile(prepared.contextPath, "utf8")),
    );
    expect(syncedFile.messages).toHaveLength(2);
    expect(syncedFile.messages[0]?.id).toBe("msg-u1");
    expect(syncedFile.messages[0]?.images).toHaveLength(1);
    expect(syncedFile.messages[1]?.role).toBe("assistant");
    expect(syncedFile.messages[1]?.text).toContain("[Tool call bash]");
    expect(syncedFile.messages[1]?.text).toContain("step-0 tool output");
    expect(syncedFile.messages[1]?.text).toContain("[base64 omitted]");
    expect(syncedFile.messages[1]?.text).not.toContain("A".repeat(200));

    const metaAfterSync = await readContextMeta(sessionDir);
    expect(metaAfterSync.lastSyncedMessageId).toBe("msg-u1");

    // Model inspects synced context.json and curates it before step 2
    await writeFile(
      prepared.contextPath,
      JSON.stringify({
        version: 1,
        messages: [
          syncedFile.messages[0],
          { role: "assistant", text: "Curated mid-turn summary: line 42 bug" },
        ],
      }),
      "utf8",
    );

    const step2 = await preparer.prepareStep({
      messages: step1Messages,
      stepNumber: 2,
      steps: [
        { usage: { inputTokens: 2000 } },
        { usage: { inputTokens: 2400 } },
      ],
    });
    expect(step2).toBeDefined();
    expect(preparer.wasEditedByModel()).toBe(true);
    expect(step2?.messages).toHaveLength(2);
    expect(step2?.messages[1]).toEqual({
      role: "assistant",
      content: "Curated mid-turn summary: line 42 bug",
    });
    expect(steerSplits).toBe(0);

    store.close();
  });
});

describe("F3 & F5: meter delta growth and step limits", () => {
  test("formatMeterLine and recordTurnMeterAndContext report positive and negative delta tokens", async () => {
    const turn1Line = formatMeterLine({
      turn: 1,
      modelId: "claude-sonnet-5-6",
      estimatedTokens: 1200,
      contextWindow: 200_000,
      inputTokens: 1500,
      cachedInputTokens: 0,
      outputTokens: 200,
      sessionCostUsd: 0.01,
      durationMs: 1000,
    });
    expect(turn1Line).not.toContain("delta=");

    const growthLine = formatMeterLine({
      turn: 2,
      modelId: "claude-sonnet-5-6",
      estimatedTokens: 5400,
      deltaTokens: 4200,
      contextWindow: 200_000,
      inputTokens: 5800,
      cachedInputTokens: 1000,
      outputTokens: 300,
      sessionCostUsd: 0.02,
      durationMs: 1200,
    });
    expect(growthLine).toContain("tok (3%) delta=+4.2k |");

    const shrinkLine = formatMeterLine({
      turn: 3,
      modelId: "claude-sonnet-5-6",
      estimatedTokens: 1800,
      deltaTokens: -12_000,
      contextWindow: 200_000,
      inputTokens: 2000,
      cachedInputTokens: 0,
      outputTokens: 150,
      sessionCostUsd: 0.03,
      durationMs: 900,
    });
    expect(shrinkLine).toContain("tok (1%) delta=-12.0k |");

    const { store, sessionDir } = await makeTempSessionStore();
    const now = new Date().toISOString();

    const makeAsst = (id: string, text: string): IrisMessage => ({
      id,
      localKey: id,
      sessionId: "home",
      parentMessageId: null,
      role: "assistant",
      source: "web",
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq: 1,
      parts: [{ type: "text", partId: `p-${id}`, text, state: "done" }],
    });

    const t1 = await recordTurnMeterAndContext({
      sessionDir,
      assistantMessage: makeAsst("a1", "Short reply"),
      modelId: "claude-sonnet-5-6",
      inputTokens: 1000,
      cachedInputTokens: 0,
      outputTokens: 50,
      durationMs: 500,
    });
    expect(t1.meterLine).not.toContain("delta=");

    const t2 = await recordTurnMeterAndContext({
      sessionDir,
      assistantMessage: makeAsst("a2", "w".repeat(18_000)),
      modelId: "claude-sonnet-5-6",
      inputTokens: 6000,
      cachedInputTokens: 0,
      outputTokens: 500,
      durationMs: 800,
    });
    expect(t2.meterLine).toMatch(/delta=\+\d+\.\dk/u);

    // Prune context.json before turn 3 and verify negative delta
    await writeFile(
      path.join(sessionDir, "context.json"),
      JSON.stringify({
        version: 1,
        messages: [{ role: "user", text: "Trimmed" }],
      }),
      "utf8",
    );
    const t3 = await recordTurnMeterAndContext({
      sessionDir,
      assistantMessage: makeAsst("a3", "Concise"),
      modelId: "claude-sonnet-5-6",
      inputTokens: 1200,
      cachedInputTokens: 0,
      outputTokens: 40,
      durationMs: 400,
    });
    expect(t3.meterLine).toMatch(/delta=-\d+\.\dk/u);

    store.close();
  });

  test("resolves behavioral settings through layered config (env -> config.toml -> default) and rejects invalid values", async () => {
    const home = await makeTempHome();
    const prevSteps = Bun.env["IRIS_MAX_STEPS"];
    const prevDeep = Bun.env["IRIS_DEEP_MODEL"];
    const prevFast = Bun.env["IRIS_FAST_MODEL"];
    try {
      delete Bun.env["IRIS_MAX_STEPS"];
      delete Bun.env["IRIS_DEEP_MODEL"];
      delete Bun.env["IRIS_FAST_MODEL"];

      const defaultCfg = await loadDaemonConfig({ irisHome: home });
      expect(defaultCfg.maxSteps).toBe(200);
      expect(defaultCfg.defaultDeepModel).toBe("claude-sonnet-5-6");
      expect(defaultCfg.defaultFastModel).toBe("gpt-6-luna");

      await writeFile(
        path.join(home, "config.toml"),
        'maxSteps = 275\ndefaultDeepModel = "claude-opus-5"\ndefaultFastModel = "gpt-6-fast"\n',
        "utf8",
      );
      const fileCfg = await loadDaemonConfig({ irisHome: home });
      expect(fileCfg.maxSteps).toBe(275);
      expect(fileCfg.defaultDeepModel).toBe("claude-opus-5");
      expect(fileCfg.defaultFastModel).toBe("gpt-6-fast");

      // Empty env string is absent and falls through to config.toml.
      Bun.env["IRIS_MAX_STEPS"] = "";
      const emptyEnvCfg = await loadDaemonConfig({ irisHome: home });
      expect(emptyEnvCfg.maxSteps).toBe(275);

      Bun.env["IRIS_MAX_STEPS"] = "350";
      const customCfg = await loadDaemonConfig({ irisHome: home });
      expect(customCfg.maxSteps).toBe(350);

      Bun.env["IRIS_MAX_STEPS"] = "500";
      const maxCfg = await loadDaemonConfig({ irisHome: home });
      expect(maxCfg.maxSteps).toBe(500);

      Bun.env["IRIS_MAX_STEPS"] = "999";
      await expect(loadDaemonConfig({ irisHome: home })).rejects.toThrow();

      Bun.env["IRIS_MAX_STEPS"] = "0";
      await expect(loadDaemonConfig({ irisHome: home })).rejects.toThrow();
    } finally {
      if (prevSteps === undefined) delete Bun.env["IRIS_MAX_STEPS"];
      else Bun.env["IRIS_MAX_STEPS"] = prevSteps;
      if (prevDeep === undefined) delete Bun.env["IRIS_DEEP_MODEL"];
      else Bun.env["IRIS_DEEP_MODEL"] = prevDeep;
      if (prevFast === undefined) delete Bun.env["IRIS_FAST_MODEL"];
      else Bun.env["IRIS_FAST_MODEL"] = prevFast;
    }
  });
});

describe("Security hardening and launch-agent parameterization", () => {
  test("enforces sandbox read-deny policy on host-side attachment reads", async () => {
    const fakeHome = await makeTempHome();
    const irisHome = path.join(fakeHome, ".iris");
    const config = await loadDaemonConfig({ irisHome });
    await ensureIrisDirectories(config);

    const protectedFiles = [
      path.join(fakeHome, ".ssh", "id_ed25519"),
      path.join(fakeHome, ".aws", "credentials"),
      path.join(fakeHome, ".config", "op", "config"),
      path.join(fakeHome, "Library", "Keychains", "login.keychain-db"),
      path.join(fakeHome, ".toolkit", "browser", "token"),
      path.join(config.runDir, "broker.sock.txt"),
      path.join(config.secretsDir, "env"),
    ];
    for (const filePath of protectedFiles) {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, "sensitive-test-fixture", "utf8");
      const resolved = await resolveSafeDiskFilePathForHome({
        config,
        baseDir: config.workspaceDir,
        rawPath: filePath,
        maxBytes: 1024 * 1024,
        homeDir: fakeHome,
      });
      expect(resolved).toBeNull();
    }

    const allowedFile = path.join(config.workspaceDir, "report.txt");
    await writeFile(allowedFile, "allowed-output", "utf8");
    const ok = await resolveSafeDiskFilePathForHome({
      config,
      baseDir: config.workspaceDir,
      rawPath: allowedFile,
      maxBytes: 1024 * 1024,
      homeDir: fakeHome,
    });
    expect(ok).not.toBeNull();
  });

  test("parameterizes LaunchAgent plist without hardcoded personal home or operator login", () => {
    const plistWithoutLogin = buildLaunchAgentPlist({
      remoteHome: "/Users/operator",
      remotePort: "8443",
      remotePublicUrl: "https://iris.example.ts.net",
      remoteKvmTarget: "https://kvm.example.ts.net",
      remoteKvmPort: "8444",
      remoteKvmEmbed: "https://iris.example.ts.net:8444",
      remoteVaultUrl: "https://iris.example.ts.net:8445",
    });
    expect(plistWithoutLogin).toContain("/Users/operator/.iris/app/");
    expect(plistWithoutLogin).not.toContain("IRIS_OPERATOR_LOGINS");
    expect(plistWithoutLogin).not.toMatch(/\/Users\/(?!operator\b)/u);

    const plistWithLogin = buildLaunchAgentPlist({
      remoteHome: "/Users/operator",
      remotePort: "8443",
      remotePublicUrl: "https://iris.example.ts.net",
      remoteKvmTarget: "https://kvm.example.ts.net",
      remoteKvmPort: "8444",
      remoteKvmEmbed: "https://iris.example.ts.net:8444",
      remoteVaultUrl: "https://iris.example.ts.net:8445",
      operatorLogins: "operator@example.com",
    });
    expect(plistWithLogin).toContain("<key>IRIS_OPERATOR_LOGINS</key>");
    expect(plistWithLogin).toContain("<string>operator@example.com</string>");
  });
});
