import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  IrisMessage,
  MessagePart,
} from "@shepherdjerred/iris-protocol/messages";
import type { TRPCError } from "@trpc/server";
import { afterEach, describe, expect, test } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { listIrisSkills } from "#src/node/skills-catalog.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createIrisRouter } from "#src/server/router.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const createdHomes: string[] = [];

afterEach(async () => {
  await Promise.all(
    createdHomes
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createTestHarness() {
  const irisHome = await mkdtemp(path.join(os.tmpdir(), "iris-fork-test-"));
  createdHomes.push(irisHome);
  const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const runner = new FreeHandGatewayRunner({
    config,
    store,
    target: new LocalJobsSeatbeltTarget(config),
  });
  const broker = new ApprovalBroker({ config, store });
  const router = createIrisRouter();
  const createCaller = irisTrpc.createCallerFactory(router);
  const caller = createCaller({ config, store, runner, broker });
  return { irisHome, config, store, caller };
}

async function appendMessage(options: {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly id: string;
  readonly parentMessageId: string | null;
  readonly role: IrisMessage["role"];
  readonly parts: MessagePart[];
  readonly status?: IrisMessage["status"];
}): Promise<IrisMessage> {
  const now = new Date().toISOString();
  const seq = options.store.nextSeq(options.sessionId);
  const message: IrisMessage = {
    id: options.id,
    localKey: options.id,
    sessionId: options.sessionId,
    parentMessageId: options.parentMessageId,
    role: options.role,
    source: "web",
    status: options.status ?? "complete",
    createdAt: now,
    updatedAt: now,
    seq,
    parts: options.parts,
  };
  await options.store.appendEvent({
    seq,
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: options.sessionId,
    timestamp: now,
    type: "message_created",
    message,
  });
  return message;
}

function appendText(
  store: FileSqliteSessionStore,
  sessionId: string,
  options: {
    readonly id: string;
    readonly parentMessageId: string | null;
    readonly role: IrisMessage["role"];
    readonly text: string;
    readonly status?: IrisMessage["status"];
  },
): Promise<IrisMessage> {
  return appendMessage({
    store,
    sessionId,
    id: options.id,
    parentMessageId: options.parentMessageId,
    role: options.role,
    ...(options.status === undefined ? {} : { status: options.status }),
    parts: [
      {
        type: "text",
        partId: `p-${options.id}`,
        text: options.text,
        state: "done",
      },
    ],
  });
}

describe("sessions.forkTopic branching", () => {
  test("copies only the exact non-system ancestor chain up to upToMessageId on a non-latest branch", async () => {
    const { store, caller } = await createTestHarness();
    try {
      const source = await store.createTopic({
        title: "Source Topic",
        modelId: "claude-sonnet-5-6",
        modelTier: "deep",
        ephemeral: false,
      });
      await store.saveSessionMeta({
        ...source,
        reasoningEffort: "high",
        webSearchEnabled: false,
      });

      // Root turn
      await appendText(store, source.id, {
        id: "u1",
        parentMessageId: null,
        role: "user",
        text: "Root question",
      });
      // Non-latest Branch A (with system divider + later turn after fork point)
      await appendText(store, source.id, {
        id: "a1-branch-a",
        parentMessageId: "u1",
        role: "assistant",
        text: "Branch A first reply",
      });
      await appendText(store, source.id, {
        id: "sys-divider",
        parentMessageId: "a1-branch-a",
        role: "system",
        text: "Context cleared",
      });
      await appendText(store, source.id, {
        id: "u2-branch-a",
        parentMessageId: "sys-divider",
        role: "user",
        text: "Follow up on A",
      });
      await appendText(store, source.id, {
        id: "a2-branch-a",
        parentMessageId: "u2-branch-a",
        role: "assistant",
        status: "aborted",
        text: "\n  Fork point answer on Branch A  \nSecond line ignored",
      });
      await appendText(store, source.id, {
        id: "u3-after-fork",
        parentMessageId: "a2-branch-a",
        role: "user",
        text: "Later turn excluded",
      });
      // Latest sibling Branch B (must NOT be copied)
      await appendText(store, source.id, {
        id: "a1-branch-b",
        parentMessageId: "u1",
        role: "assistant",
        text: "Latest sibling reply B",
      });
      await appendText(store, source.id, {
        id: "u2-branch-b",
        parentMessageId: "a1-branch-b",
        role: "user",
        text: "Sibling follow up B",
      });

      const forked = await caller.sessions.forkTopic({
        sourceSessionId: source.id,
        upToMessageId: "a2-branch-a",
      });

      expect(forked.kind).toBe("topic");
      expect(forked.ephemeral).toBe(false);
      expect(forked.title).toBe("Fork point answer on Branch A");
      expect(forked.modelId).toBe("claude-sonnet-5-6");
      expect(forked.modelTier).toBe("deep");
      expect(forked.reasoningEffort).toBe("high");
      expect(forked.webSearchEnabled).toBe(false);
      expect(forked.lastSeq).toBe(4);

      const forkedState = await caller.sessions.get({ sessionId: forked.id });
      expect(forkedState.messages).toHaveLength(4);
      const texts = forkedState.messages.map(
        (msg) => msg.parts.find((part) => part.type === "text")?.text,
      );
      expect(texts).toEqual([
        "Root question",
        "Branch A first reply",
        "Follow up on A",
        "\n  Fork point answer on Branch A  \nSecond line ignored",
      ]);

      const originalIds = new Set([
        "u1",
        "a1-branch-a",
        "u2-branch-a",
        "a2-branch-a",
      ]);
      for (let idx = 0; idx < forkedState.messages.length; idx += 1) {
        const msg = forkedState.messages[idx];
        expect(msg).toBeDefined();
        if (msg === undefined) continue;
        expect(msg.id).toMatch(/^msg-[\da-f-]+$/u);
        expect(originalIds.has(msg.id)).toBe(false);
        expect(msg.localKey).toBe(msg.id);
        expect(msg.sessionId).toBe(forked.id);
        expect(msg.status).toBe("complete");
        expect(msg.seq).toBe(idx + 1);
        const expectedParent =
          idx === 0 ? null : (forkedState.messages[idx - 1]?.id ?? null);
        expect(msg.parentMessageId).toBe(expectedParent);
      }

      const sourceState = await store.loadSessionState(source.id);
      const sourceTarget = sourceState.messages.find(
        (msg) => msg.id === "a2-branch-a",
      );
      expect(sourceTarget?.metadata?.promotedToSessionId).toBe(forked.id);
      expect(sourceTarget?.metadata?.promotedToTitle).toBe(forked.title);
    } finally {
      store.close();
    }
  });
});

describe("sessions.forkTopic attachments & edge cases", () => {
  test("copies file attachment blobs into the forked topic directory and skips missing blobs", async () => {
    const { store, caller } = await createTestHarness();
    try {
      const payload = new TextEncoder().encode("diagram-binary-payload-v1");
      const saved = await store.writeAttachment("home", "diagram.png", payload);

      await appendMessage({
        store,
        sessionId: "home",
        id: "u-file-1",
        parentMessageId: null,
        role: "user",
        parts: [
          {
            type: "text",
            partId: "p-u-file-1",
            text: "A very long user prompt that exceeds sixty characters so default title truncation is exercised cleanly",
            state: "done",
          },
          {
            type: "file",
            partId: "f-valid",
            name: "diagram.png",
            mediaType: "image/png",
            blobRef: saved.blobRef,
            sizeBytes: saved.sizeBytes,
          },
          {
            type: "file",
            partId: "f-missing",
            name: "gone.pdf",
            mediaType: "application/pdf",
            blobRef: "attachments/att-doesnotexist.pdf",
            sizeBytes: 42,
          },
        ],
      });
      await appendMessage({
        store,
        sessionId: "home",
        id: "a-file-only",
        parentMessageId: "u-file-1",
        role: "assistant",
        parts: [
          {
            type: "file",
            partId: "f-reply",
            name: "diagram.png",
            mediaType: "image/png",
            blobRef: saved.blobRef,
            sizeBytes: saved.sizeBytes,
          },
        ],
      });

      const forked = await caller.sessions.forkTopic({
        sourceSessionId: "home",
        upToMessageId: "a-file-only",
      });

      expect(forked.title.length).toBeLessThanOrEqual(60);
      expect(forked.title).toBe(
        "A very long user prompt that exceeds sixty characters so def",
      );

      const { messages } = await store.loadSessionState(forked.id);
      expect(messages).toHaveLength(2);
      const userFiles =
        messages[0]?.parts.filter((part) => part.type === "file") ?? [];
      expect(userFiles).toHaveLength(1);
      const copiedUserFile = userFiles[0];
      expect(copiedUserFile?.name).toBe("diagram.png");
      expect(copiedUserFile?.blobRef).not.toBe(saved.blobRef);

      if (copiedUserFile !== undefined) {
        const destPath = store.resolveAttachmentPath(
          forked.id,
          copiedUserFile.blobRef,
        );
        const destBytes = new Uint8Array(await readFile(destPath));
        expect(destBytes).toEqual(payload);
        expect(destPath).not.toBe(
          store.resolveAttachmentPath("home", saved.blobRef),
        );
      }

      const assistantFiles =
        messages[1]?.parts.filter((part) => part.type === "file") ?? [];
      expect(assistantFiles).toHaveLength(1);
      if (assistantFiles[0] !== undefined) {
        const replyPath = store.resolveAttachmentPath(
          forked.id,
          assistantFiles[0].blobRef,
        );
        expect(new Uint8Array(await readFile(replyPath))).toEqual(payload);
      }
    } finally {
      store.close();
    }
  });

  test("honors explicit title, falls back to Branched Chat, handles cycles, and throws NOT_FOUND", async () => {
    const { store, caller } = await createTestHarness();
    try {
      await appendText(store, "home", {
        id: "u-empty",
        parentMessageId: null,
        role: "user",
        text: "   \n  ",
      });

      const fallbackFork = await caller.sessions.forkTopic({
        sourceSessionId: "home",
        upToMessageId: "u-empty",
      });
      expect(fallbackFork.title).toBe("Branched Chat");

      const customFork = await caller.sessions.forkTopic({
        sourceSessionId: "home",
        upToMessageId: "u-empty",
        title: "  Focused Investigation  ",
      });
      expect(customFork.title).toBe("Focused Investigation");

      // Cyclic parent links must terminate safely
      await appendText(store, "home", {
        id: "cyc-a",
        parentMessageId: "cyc-b",
        role: "user",
        text: "Cycle A",
      });
      await appendText(store, "home", {
        id: "cyc-b",
        parentMessageId: "cyc-a",
        role: "assistant",
        text: "Cycle B",
      });
      const cycleFork = await caller.sessions.forkTopic({
        sourceSessionId: "home",
        upToMessageId: "cyc-b",
      });
      const cycleState = await store.loadSessionState(cycleFork.id);
      expect(cycleState.messages).toHaveLength(2);

      await expect(
        caller.sessions.forkTopic({
          sourceSessionId: "missing-session",
          upToMessageId: "u-empty",
        }),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
      } satisfies Partial<TRPCError>);

      await expect(
        caller.sessions.forkTopic({
          sourceSessionId: "home",
          upToMessageId: "missing-msg",
        }),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
      } satisfies Partial<TRPCError>);
    } finally {
      store.close();
    }
  });
});

describe("listIrisSkills & host.listSkills", () => {
  test("returns empty array when skills directory does not exist", async () => {
    const { irisHome, store, caller } = await createTestHarness();
    try {
      expect(await listIrisSkills(irisHome)).toEqual([]);
      expect(await caller.host.listSkills()).toEqual({ skills: [] });
    } finally {
      store.close();
    }
  });

  test("parses frontmatter, heading fallbacks, ignores non-.md files and subdirectories, and sorts by slug", async () => {
    const { irisHome, store, caller } = await createTestHarness();
    try {
      const skillsDir = path.join(irisHome, "skills");
      const nestedDir = path.join(skillsDir, "templates");
      await mkdir(nestedDir, { recursive: true });

      await writeFile(
        path.join(skillsDir, "zeta-vault.md"),
        [
          "---",
          'name: "Vault & Browser"',
          "description: Stealth workflow: handles logins and approvals cleanly.",
          "version: 1.0.0",
          "---",
          "",
          "# Ignored Heading",
          "",
          "Body text that should not override frontmatter.",
        ].join("\n"),
        "utf8",
      );

      await writeFile(
        path.join(skillsDir, "alpha-heartbeat.md"),
        [
          "# Heartbeat triage (proactive check-ins)",
          "",
          "This is the procedure for one Iris heartbeat tick. Additional details follow in sentence two.",
        ].join("\n"),
        "utf8",
      );

      await writeFile(
        path.join(skillsDir, "beta-partial.md"),
        [
          "---",
          "name: Partial Frontmatter",
          "---",
          "",
          "```bash",
          "# Not a heading inside fence",
          "echo ignored",
          "```",
          "",
          "Falls back to this first sentence! Second sentence is excluded.",
        ].join("\n"),
        "utf8",
      );

      await writeFile(
        path.join(skillsDir, "gamma-bare.md"),
        "Plain helper note without heading or frontmatter.",
        "utf8",
      );

      await writeFile(path.join(skillsDir, "README.txt"), "ignore me", "utf8");
      await writeFile(path.join(skillsDir, "meta.json"), "{}", "utf8");
      await writeFile(
        path.join(nestedDir, "nested-skill.md"),
        "# Should Not Appear\n\nNested files are ignored.",
        "utf8",
      );

      const expected = [
        {
          filename: "alpha-heartbeat.md",
          slug: "alpha-heartbeat",
          name: "Heartbeat triage (proactive check-ins)",
          description: "This is the procedure for one Iris heartbeat tick.",
          source: "local",
          displayPath: "~/.iris/skills/alpha-heartbeat.md",
        },
        {
          filename: "beta-partial.md",
          slug: "beta-partial",
          name: "Partial Frontmatter",
          description: "Falls back to this first sentence!",
          source: "local",
          displayPath: "~/.iris/skills/beta-partial.md",
        },
        {
          filename: "gamma-bare.md",
          slug: "gamma-bare",
          name: "gamma-bare",
          description: "Plain helper note without heading or frontmatter.",
          source: "local",
          displayPath: "~/.iris/skills/gamma-bare.md",
        },
        {
          filename: "zeta-vault.md",
          slug: "zeta-vault",
          name: "Vault & Browser",
          description:
            "Stealth workflow: handles logins and approvals cleanly.",
          source: "local",
          displayPath: "~/.iris/skills/zeta-vault.md",
        },
      ];

      expect(await listIrisSkills(irisHome)).toEqual(expected);
      expect(await caller.host.listSkills()).toEqual({ skills: expected });
    } finally {
      store.close();
    }
  });

  test("merges builtin app/skills with local skills and lets local override builtin on collision", async () => {
    const { irisHome, store, caller } = await createTestHarness();
    try {
      const builtinDir = path.join(irisHome, "app", "skills");
      const localDir = path.join(irisHome, "skills");
      await mkdir(builtinDir, { recursive: true });
      await mkdir(localDir, { recursive: true });

      await writeFile(
        path.join(builtinDir, "builtin-only.md"),
        "# Built-In Guide\n\nShips with the daemon.\n",
        "utf8",
      );
      await writeFile(
        path.join(builtinDir, "shared-guide.md"),
        "# Shared Built-In\n\nDefault built-in description.\n",
        "utf8",
      );
      await writeFile(
        path.join(localDir, "shared-guide.md"),
        "# Shared Local Override\n\nLocal custom override description.\n",
        "utf8",
      );
      await writeFile(
        path.join(localDir, "local-only.md"),
        "# Private Guide\n\nHost-local skill.\n",
        "utf8",
      );

      const expected = [
        {
          filename: "builtin-only.md",
          slug: "builtin-only",
          name: "Built-In Guide",
          description: "Ships with the daemon.",
          source: "builtin",
          displayPath: "~/.iris/app/skills/builtin-only.md",
        },
        {
          filename: "local-only.md",
          slug: "local-only",
          name: "Private Guide",
          description: "Host-local skill.",
          source: "local",
          displayPath: "~/.iris/skills/local-only.md",
        },
        {
          filename: "shared-guide.md",
          slug: "shared-guide",
          name: "Shared Local Override",
          description: "Local custom override description.",
          source: "local",
          displayPath: "~/.iris/skills/shared-guide.md",
        },
      ];

      expect(await listIrisSkills(irisHome)).toEqual(expected);
      expect(await caller.host.listSkills()).toEqual({ skills: expected });
    } finally {
      store.close();
    }
  });
});
