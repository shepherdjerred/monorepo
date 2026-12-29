import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import {
  APPLE_MAIL_SEND_SCRIPT,
  prepareSendEmailDescriptor,
  validateEmailRequest,
} from "#src/node/email-sender.ts";
import { waitForPendingApprovals } from "#src/node/gates/gate.test-support.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const emailTestRoots: string[] = [];

afterEach(async () => {
  for (const dir of emailTestRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function createMailTestEnv(): Promise<{
  readonly root: string;
  readonly irisHome: string;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), "iris-email-test-"));
  emailTestRoots.push(root);
  const irisHome = path.join(root, "iris");
  await mkdir(irisHome, { recursive: true });
  return { root, irisHome };
}

describe("email-sender validation & AppleScript compilation", () => {
  it("rejects malformed addresses, header newlines, and attachments outside allowed roots", async () => {
    const { root, irisHome } = await createMailTestEnv();
    const workspaceDir = path.join(irisHome, "workspace");
    const secretsDir = path.join(irisHome, "secrets");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(secretsDir, { recursive: true });

    const secretFile = path.join(secretsDir, "token.txt");
    await writeFile(secretFile, "secret", "utf8");
    const okFile = path.join(workspaceDir, "report.pdf");
    await writeFile(okFile, "pdf-bytes", "utf8");

    await expect(
      validateEmailRequest(
        {
          action: "send_email",
          sessionId: "home",
          idempotencyKey: "bad-addr",
          to: ["not-an-email"],
          cc: [],
          bcc: [],
          subject: "Hi",
          body: "Hello",
          attachments: [],
          dryRun: false,
        },
        workspaceDir,
      ),
    ).rejects.toThrow(/Invalid recipient/iu);

    await expect(
      validateEmailRequest(
        {
          action: "send_email",
          sessionId: "home",
          idempotencyKey: "bad-subj",
          to: ["jerred@example.com"],
          cc: [],
          bcc: [],
          subject: "Hi\nBcc: evil@example.com",
          body: "Hello",
          attachments: [],
          dryRun: false,
        },
        workspaceDir,
      ),
    ).rejects.toThrow(/single line/iu);

    await expect(
      validateEmailRequest(
        {
          action: "send_email",
          sessionId: "home",
          idempotencyKey: "bad-att",
          to: ["jerred@example.com"],
          cc: [],
          bcc: [],
          subject: "Leaked",
          body: "See attached",
          attachments: [secretFile],
          dryRun: false,
        },
        workspaceDir,
        root,
      ),
    ).rejects.toThrow(/Blocked attachment/iu);

    const desc = await prepareSendEmailDescriptor(
      {
        action: "send_email",
        sessionId: "home",
        idempotencyKey: "ok-att",
        to: ["jshepherd@pinterest.com"],
        cc: [],
        bcc: [],
        from: "ShepherdJerred@gmail.com",
        subject: "Fwd: Cascade confirmation",
        body: "Forwarding the confirmation details.",
        attachments: [okFile],
        dryRun: false,
      },
      workspaceDir,
    );
    expect(desc.kind).toBe("send_email");
    expect(desc.scopeKey).toBe("email:jshepherd@pinterest.com");
    expect(desc.details["attachments"]).toEqual(["report.pdf"]);

    const chatAttachmentsDir = path.join(
      irisHome,
      "chats",
      "home",
      "attachments",
    );
    await mkdir(chatAttachmentsDir, { recursive: true });
    const icsFile = path.join(chatAttachmentsDir, "att-123.ics");
    await writeFile(icsFile, "BEGIN:VCALENDAR\nEND:VCALENDAR\n", "utf8");
    const chatDesc = await prepareSendEmailDescriptor(
      {
        action: "send_email",
        sessionId: "home",
        idempotencyKey: "ok-chat-att",
        to: ["jshepherd@pinterest.com"],
        cc: [],
        bcc: [],
        subject: "Vet calendar invite",
        body: "Attached the .ics file.",
        attachments: [icsFile],
        dryRun: false,
      },
      workspaceDir,
      [path.join(irisHome, "chats", "home")],
    );
    expect(chatDesc.details["attachments"]).toEqual(["att-123.ics"]);
  });

  it("compiles APPLE_MAIL_SEND_SCRIPT cleanly with osacompile on macOS", async () => {
    if (process.platform !== "darwin") return;
    const { root } = await createMailTestEnv();
    const srcPath = path.join(root, "mail.applescript");
    const outPath = path.join(root, "mail.scpt");
    await writeFile(srcPath, APPLE_MAIL_SEND_SCRIPT, "utf8");
    const compiled = await spawnAndCapture([
      "osacompile",
      "-o",
      outPath,
      srcPath,
    ]);
    expect(compiled.exitCode).toBe(0);
  });
});

describe("ApprovalBroker send_email workflow", () => {
  it("requires operator approval before sending email and honors approve_chat per recipient", async () => {
    const { irisHome } = await createMailTestEnv();
    const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
    await ensureIrisDirectories(config);
    const store = new FileSqliteSessionStore(config);
    await store.initialize();

    const sentPayloads: { to: readonly string[]; subject: string }[] = [];
    const broker = new ApprovalBroker({
      config,
      store,
      executeEmail: (input) => {
        sentPayloads.push({ to: input.to, subject: input.subject });
        return Promise.resolve({ exitCode: 0, stdout: "sent\n", stderr: "" });
      },
    });

    const p1 = broker.handleBrokerRequest({
      action: "send_email",
      sessionId: "home",
      idempotencyKey: "mail-1",
      to: ["jshepherd@pinterest.com"],
      cc: [],
      bcc: [],
      from: "ShepherdJerred@gmail.com",
      subject: "Cascade confirmation",
      body: "Here is the vet appointment confirmation.",
      attachments: [],
      dryRun: false,
    });
    const pending = await waitForPendingApprovals(broker);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.kind).toBe("send_email");
    if (pending[0] === undefined) throw new Error("Expected pending email");

    await broker.resolveApproval(pending[0].id, "approve_chat");
    const res1 = await p1;
    expect(res1.ok).toBe(true);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]?.subject).toBe("Cascade confirmation");

    // Second email to same recipient in same chat succeeds automatically.
    const res2 = await broker.handleBrokerRequest({
      action: "send_email",
      sessionId: "home",
      idempotencyKey: "mail-2",
      to: ["jshepherd@pinterest.com"],
      cc: [],
      bcc: [],
      subject: "Follow-up",
      body: "Also forwarding the receipt.",
      attachments: [],
      dryRun: false,
    });
    expect(res2.ok).toBe(true);
    expect(res2.decision).toBe("approve_chat");
    expect(sentPayloads).toHaveLength(2);

    store.close();
  });
});
