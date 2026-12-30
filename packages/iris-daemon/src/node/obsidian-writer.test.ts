import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { waitForPendingApprovals } from "#src/node/gates/gate.test-support.ts";
import {
  discoverObsidianVaultRoots,
  executeObsidianWrite,
  prepareObsidianWriteDescriptor,
  type ObsidianVaultRoots,
} from "#src/node/obsidian-writer.ts";
import { obsidianConfigPath } from "#src/node/sync-apps.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const createdRoots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...createdRoots].map((root) => rm(root, { recursive: true, force: true })),
  );
  createdRoots.clear();
});

async function createVaultFixture(): Promise<{
  readonly root: string;
  readonly irisHome: string;
  readonly primaryDir: string;
  readonly workDir: string;
  readonly vaultRoots: ObsidianVaultRoots;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), "iris-obsidian-fixture-"));
  createdRoots.add(root);
  const irisHome = path.join(root, "home");
  const primaryDir = path.join(root, "Primary Vault");
  const workDir = path.join(root, "Work Vault");
  await Promise.all([
    mkdir(irisHome, { recursive: true }),
    mkdir(primaryDir, { recursive: true }),
    mkdir(workDir, { recursive: true }),
  ]);
  return {
    root,
    irisHome,
    primaryDir,
    workDir,
    vaultRoots: { main: primaryDir, work: workDir },
  };
}

describe("obsidian-writer path safety & modes", () => {
  it("blocks path traversal, hidden .obsidian paths, symlinks escaping vault, and non-note extensions", async () => {
    const { root, primaryDir, vaultRoots } = await createVaultFixture();
    const outsideDir = path.join(root, "outside");
    await mkdir(outsideDir, { recursive: true });
    await symlink(outsideDir, path.join(primaryDir, "escape-link"));

    const invalidCases = [
      "../outside/pwn.md",
      "/etc/passwd.md",
      ".obsidian/app.json",
      "Inbox/.hidden.md",
      "scripts/run.sh",
      "escape-link/leak.md",
    ];
    for (const relativePath of invalidCases) {
      await expect(
        prepareObsidianWriteDescriptor(
          {
            action: "obsidian_write",
            sessionId: "home",
            idempotencyKey: `k-${relativePath}`,
            vault: "main",
            relativePath,
            mode: "overwrite",
            content: "# test\n",
            reason: "test",
          },
          vaultRoots,
        ),
      ).rejects.toThrow();
    }
  });

  it("supports create, overwrite, and append atomically while refusing create on existing note", async () => {
    const { primaryDir, vaultRoots } = await createVaultFixture();

    const created = await executeObsidianWrite(
      {
        action: "obsidian_write",
        sessionId: "home",
        idempotencyKey: "k1",
        vault: "main",
        relativePath: "Projects/Roadmap.md",
        mode: "create",
        content: "# Roadmap\nTarget: Q4 Milestone",
        reason: "Save initial roadmap",
      },
      vaultRoots,
    );
    expect(created.vaultLabel).toBe("Primary Vault");

    await expect(
      prepareObsidianWriteDescriptor(
        {
          action: "obsidian_write",
          sessionId: "home",
          idempotencyKey: "k2",
          vault: "main",
          relativePath: "Projects/Roadmap.md",
          mode: "create",
          content: "duplicate",
          reason: "Should fail",
        },
        vaultRoots,
      ),
    ).rejects.toThrow(/already exists/iu);

    await executeObsidianWrite(
      {
        action: "obsidian_write",
        sessionId: "home",
        idempotencyKey: "k3",
        vault: "main",
        relativePath: "Projects/Roadmap.md",
        mode: "append",
        content: "- Release gate: green CI\n",
        reason: "Add release gate",
      },
      vaultRoots,
    );

    const written = await readFile(
      path.join(primaryDir, "Projects", "Roadmap.md"),
      "utf8",
    );
    expect(written).toBe(
      "# Roadmap\nTarget: Q4 Milestone\n- Release gate: green CI\n",
    );
  });
});

describe("obsidian-writer dynamic vault discovery", () => {
  it("rejects unknown vault slugs with a helpful error listing configured vaults", async () => {
    const { vaultRoots } = await createVaultFixture();
    await expect(
      prepareObsidianWriteDescriptor(
        {
          action: "obsidian_write",
          sessionId: "home",
          idempotencyKey: "k-unknown",
          vault: "unknown-vault",
          relativePath: "Notes/Test.md",
          mode: "create",
          content: "hello",
          reason: "test",
        },
        vaultRoots,
      ),
    ).rejects.toThrow(/Unknown Obsidian vault "unknown-vault".*main, work/u);
  });

  it("discovers dynamic vault roots from IRIS_OBSIDIAN_VAULTS or obsidian.json with main alias", async () => {
    const { root, primaryDir, workDir } = await createVaultFixture();

    const envRoots = await discoverObsidianVaultRoots(root, {
      IRIS_OBSIDIAN_VAULTS: JSON.stringify({
        notes: primaryDir,
        work_docs: { path: workDir, label: "Work Docs" },
      }),
    });
    expect(envRoots["notes"]).toEqual({
      slug: "notes",
      label: "Primary Vault",
      path: primaryDir,
    });
    expect(envRoots["work_docs"]).toEqual({
      slug: "work_docs",
      label: "Work Docs",
      path: workDir,
    });
    expect(envRoots["main"]).toBeUndefined();

    const obsPath = obsidianConfigPath(root);
    await mkdir(path.dirname(obsPath), { recursive: true });
    await writeFile(
      obsPath,
      JSON.stringify({
        vaults: {
          v1: { path: primaryDir, open: true },
          v2: { path: workDir, open: false },
        },
      }),
      "utf8",
    );

    const discovered = await discoverObsidianVaultRoots(root, {});
    expect(discovered["primary-vault"]).toEqual({
      slug: "primary-vault",
      label: "Primary Vault",
      path: primaryDir,
    });
    expect(discovered["work-vault"]).toEqual({
      slug: "work-vault",
      label: "Work Vault",
      path: workDir,
    });
    expect(discovered["main"]).toEqual({
      slug: "main",
      label: "Primary Vault",
      path: primaryDir,
    });

    const desc = await prepareObsidianWriteDescriptor(
      {
        action: "obsidian_write",
        sessionId: "home",
        idempotencyKey: "k-dyn",
        vault: "work-vault",
        relativePath: "Projects/Roadmap.md",
        mode: "create",
        content: "# Work Roadmap\n",
        reason: "Dynamic vault test",
      },
      discovered,
    );
    expect(desc.summary).toBe("Create Work Vault/Projects/Roadmap.md");
    expect(desc.details["vaultLabel"]).toBe("Work Vault");
  });
});

describe("obsidian-writer diffs and risk levels", () => {
  it("produces compact line diffs and risk levels for create, overwrite, and append", async () => {
    const { primaryDir, vaultRoots } = await createVaultFixture();
    const notePath = path.join(primaryDir, "Inbox", "DiffNote.md");
    await mkdir(path.dirname(notePath), { recursive: true });

    // Create new note -> low risk, no diffLines.
    const createDesc = await prepareObsidianWriteDescriptor(
      {
        action: "obsidian_write",
        sessionId: "home",
        idempotencyKey: "diff-create",
        vault: "main",
        relativePath: "Inbox/DiffNote.md",
        mode: "create",
        content: "# Title\nLine 1\nLine 2\n",
        reason: "Create note",
      },
      vaultRoots,
    );
    expect(createDesc.risk).toBe("low");
    expect(createDesc.details["risk"]).toBe("low");
    expect(createDesc.details["diffLines"]).toBeUndefined();

    // Overwrite existing note -> medium risk with ctx/del/add diffLines.
    await writeFile(notePath, "# Title\nLine 1\nLine 2\nLine 3\n", "utf8");
    const overwriteDesc = await prepareObsidianWriteDescriptor(
      {
        action: "obsidian_write",
        sessionId: "home",
        idempotencyKey: "diff-overwrite",
        vault: "main",
        relativePath: "Inbox/DiffNote.md",
        mode: "overwrite",
        content: "# Title\nLine 1\nLine 2 updated\nLine 3\n",
        reason: "Update line 2",
      },
      vaultRoots,
    );
    expect(overwriteDesc.risk).toBe("medium");
    expect(overwriteDesc.details["risk"]).toBe("medium");
    expect(overwriteDesc.details["diffTruncated"]).toBe(false);
    expect(overwriteDesc.details["diffLines"]).toEqual([
      { type: "ctx", text: "# Title" },
      { type: "ctx", text: "Line 1" },
      { type: "del", text: "Line 2" },
      { type: "add", text: "Line 2 updated" },
      { type: "ctx", text: "Line 3" },
    ]);

    // Append to existing note -> low risk with context tail + added lines.
    const appendDesc = await prepareObsidianWriteDescriptor(
      {
        action: "obsidian_write",
        sessionId: "home",
        idempotencyKey: "diff-append",
        vault: "main",
        relativePath: "Inbox/DiffNote.md",
        mode: "append",
        content: "Line 4\nLine 5\n",
        reason: "Append lines",
      },
      vaultRoots,
    );
    expect(appendDesc.risk).toBe("low");
    expect(appendDesc.details["risk"]).toBe("low");
    expect(appendDesc.details["diffTruncated"]).toBe(false);
    expect(appendDesc.details["diffLines"]).toEqual([
      { type: "ctx", text: "# Title" },
      { type: "ctx", text: "Line 1" },
      { type: "ctx", text: "Line 2" },
      { type: "ctx", text: "Line 3" },
      { type: "add", text: "Line 4" },
      { type: "add", text: "Line 5" },
    ]);

    // Large diff truncates cleanly at 80 lines.
    const manyLines = Array.from(
      { length: 120 },
      (_, idx) => `Added line ${String(idx)}`,
    ).join("\n");
    const truncatedDesc = await prepareObsidianWriteDescriptor(
      {
        action: "obsidian_write",
        sessionId: "home",
        idempotencyKey: "diff-trunc",
        vault: "main",
        relativePath: "Inbox/DiffNote.md",
        mode: "append",
        content: manyLines,
        reason: "Big append",
      },
      vaultRoots,
    );
    expect(truncatedDesc.details["diffTruncated"]).toBe(true);
    const truncLines = truncatedDesc.details["diffLines"];
    expect(Array.isArray(truncLines)).toBe(true);
    if (Array.isArray(truncLines)) expect(truncLines).toHaveLength(80);
  });
});

describe("ApprovalBroker obsidian_write workflow", () => {
  it("requires operator approval, writes on approve_once, blocks on deny, and honors folder-scoped always_allow", async () => {
    const { irisHome, primaryDir, workDir, vaultRoots } =
      await createVaultFixture();
    const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
    await ensureIrisDirectories(config);
    const store = new FileSqliteSessionStore(config);
    await store.initialize();
    const broker = new ApprovalBroker({
      config,
      store,
      obsidianVaultRoots: vaultRoots,
    });

    // Invalid path fails immediately without creating a pending approval.
    const badRes = await broker.handleBrokerRequest({
      action: "obsidian_write",
      sessionId: "home",
      idempotencyKey: "k-bad",
      vault: "main",
      relativePath: ".obsidian/plugins.md",
      mode: "overwrite",
      content: "nope",
      reason: "bad path",
    });
    expect(badRes.ok).toBe(false);
    expect(store.approvals.listPendingApprovals()).toHaveLength(0);

    // Valid write waits for approval and executes after always_allow.
    const firstPromise = broker.handleBrokerRequest({
      action: "obsidian_write",
      sessionId: "home",
      idempotencyKey: "k-ok-1",
      vault: "main",
      relativePath: "Inbox/Note 1.md",
      mode: "create",
      content: "Hello Obsidian\n",
      reason: "Save note",
    });
    const pending = await waitForPendingApprovals(broker);
    expect(pending).toHaveLength(1);
    const first = pending[0];
    expect(first?.kind).toBe("obsidian_write");
    expect(first?.scopeKey).toBe("obsidian:main:Inbox");
    if (first === undefined) throw new Error("Expected pending approval");

    await broker.resolveApproval(first.id, "always_allow");
    const res1 = await firstPromise;
    expect(res1.ok).toBe(true);
    expect(
      await readFile(path.join(primaryDir, "Inbox", "Note 1.md"), "utf8"),
    ).toBe("Hello Obsidian\n");

    // Second write in same folder succeeds automatically via folder always_allow rule.
    const res2 = await broker.handleBrokerRequest({
      action: "obsidian_write",
      sessionId: "home",
      idempotencyKey: "k-ok-2",
      vault: "main",
      relativePath: "Inbox/Note 2.md",
      mode: "create",
      content: "Second note\n",
      reason: "Save second note",
    });
    expect(res2.ok).toBe(true);
    expect(res2.decision).toBe("always_allow");

    // Write to a different vault still requires approval; denying leaves file unwritten.
    const deniedPromise = broker.handleBrokerRequest({
      action: "obsidian_write",
      sessionId: "home",
      idempotencyKey: "k-deny",
      vault: "work",
      relativePath: "Work/Draft.md",
      mode: "create",
      content: "Should not land\n",
      reason: "Try work vault",
    });
    const pending2 = await waitForPendingApprovals(broker);
    expect(pending2).toHaveLength(1);
    if (pending2[0] !== undefined) {
      await broker.resolveApproval(pending2[0].id, "deny");
    }
    const deniedRes = await deniedPromise;
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.decision).toBe("deny");
    expect(
      await Bun.file(path.join(workDir, "Work", "Draft.md")).exists(),
    ).toBe(false);

    // Ensure overwrite also works after approval.
    await writeFile(path.join(primaryDir, "Inbox", "Note 1.md"), "old", "utf8");
    const res3 = await broker.handleBrokerRequest({
      action: "obsidian_write",
      sessionId: "home",
      idempotencyKey: "k-overwrite",
      vault: "main",
      relativePath: "Inbox/Note 1.md",
      mode: "overwrite",
      content: "updated\n",
      reason: "Update note",
    });
    expect(res3.ok).toBe(true);
    expect(
      await readFile(path.join(primaryDir, "Inbox", "Note 1.md"), "utf8"),
    ).toBe("updated\n");

    store.close();
  });
});
