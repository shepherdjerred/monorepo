import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBrowserClient } from "@shepherdjerred/browser/client";
import type {
  ApprovalRequest,
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { ApprovalSqliteStore } from "#src/store/approval-store.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const VAULT_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const VAULT_LIST_TIMEOUT_MS = 500;

const VaultCreateRespSchema = z.object({
  ok: z.boolean(),
  status: z.enum(["pending", "approved", "denied", "expired"]).optional(),
  requestId: z.string().optional(),
  leaseId: z.string().nullable().optional(),
  fields: z.array(z.string()).optional(),
  domain: z.string().optional(),
  approvalUrl: z.url().optional(),
  error: z.string().optional(),
});

const VaultSummarySchema = z.object({
  ok: z.literal(true),
  passkeysCount: z.number().int().nonnegative(),
  itemsCount: z.number().int().nonnegative(),
  grantsCount: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  grants: z.array(
    z.object({
      id: z.string(),
      domain: z.string(),
      title: z.string(),
      hint: z.string(),
      scope: z.enum(["chat", "global"]).optional(),
      chatSessionId: z.string().nullable().optional(),
      expiresAt: z.string(),
    }),
  ),
});

export type VaultSummary = Omit<z.infer<typeof VaultSummarySchema>, "ok">;

const VaultPendingListSchema = z.object({
  ok: z.literal(true),
  requests: z.array(
    z.object({
      id: z.string(),
      sessionId: z.string(),
      chatSessionId: z.string().nullable().optional(),
      tabId: z.string(),
      kind: z.enum(["login", "card", "identity"]),
      includeIdentity: z.boolean(),
      topUrl: z.string(),
      domain: z.string(),
      reason: z.string(),
      createdAt: z.string(),
      expiresAt: z.string(),
      approvalUrl: z.url(),
    }),
  ),
});

async function readBrokerToken(tokenPath: string): Promise<string | null> {
  try {
    const raw = await readFile(tokenPath, "utf8");
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function vaultKindToApprovalKind(
  kind: "login" | "card" | "identity",
): ApprovalRequest["kind"] {
  if (kind === "card") return "vault_card";
  if (kind === "identity") return "vault_identity";
  return "vault_login";
}

export async function getVaultSummary(
  config: IrisDaemonConfig,
): Promise<VaultSummary | null> {
  const token = await readBrokerToken(config.vaultBrokerTokenPath);
  if (token === null) return null;
  try {
    const res = await fetch("http://vault.local/v1/summary", {
      unix: config.vaultRequestSocketPath,
      headers: { "x-iris-broker-token": token },
      signal: AbortSignal.timeout(VAULT_LIST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const parsed = VaultSummarySchema.safeParse(await res.json());
    if (!parsed.success) return null;
    const { ok: _ok, ...summary } = parsed.data;
    return summary;
  } catch {
    return null;
  }
}

export async function listPendingVaultApprovals(
  config: IrisDaemonConfig,
  approvalStore?: ApprovalSqliteStore,
): Promise<ApprovalRequest[]> {
  const token = await readBrokerToken(config.vaultBrokerTokenPath);
  if (token === null) return [];
  try {
    const res = await fetch("http://vault.local/v1/requests/pending", {
      unix: config.vaultRequestSocketPath,
      headers: { "x-iris-broker-token": token },
      signal: AbortSignal.timeout(VAULT_LIST_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const parsed = VaultPendingListSchema.safeParse(await res.json());
    if (!parsed.success) return [];
    return parsed.data.requests.map((r) => {
      const chatSessionId =
        r.chatSessionId ?? approvalStore?.getVaultRequestSession(r.id) ?? null;
      return {
        id: r.id,
        sessionId: chatSessionId ?? r.sessionId,
        idempotencyKey: r.id,
        kind: vaultKindToApprovalKind(r.kind),
        status: "pending",
        summary: `${r.kind === "card" ? "Credit card" : r.kind === "login" ? "Login" : "Identity"} fill on ${r.domain} — ${r.reason}`,
        scopeKey: `${r.kind}:${r.domain}`,
        details: {
          domain: r.domain,
          topUrl: r.topUrl,
          tabId: r.tabId,
          includeIdentity: r.includeIdentity,
          expiresAt: r.expiresAt,
        },
        externalApprovalUrl: r.approvalUrl,
        createdAt: r.createdAt,
      };
    });
  } catch {
    return [];
  }
}

export async function denyVaultApproval(
  config: IrisDaemonConfig,
  requestId: string,
): Promise<boolean> {
  const token = await readBrokerToken(config.vaultBrokerTokenPath);
  if (token === null) return false;
  try {
    const res = await fetch(
      `http://vault.local/v1/requests/${encodeURIComponent(requestId)}/deny`,
      {
        unix: config.vaultRequestSocketPath,
        method: "POST",
        headers: { "x-iris-broker-token": token },
        signal: AbortSignal.timeout(3000),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function inspectBrowserTabClean(tabId: string): Promise<
  | {
      readonly ok: true;
      readonly sessionId: string;
      readonly topUrl: string;
    }
  | { readonly ok: false; readonly error: string }
> {
  const socketPath = path.join(
    os.homedir(),
    ".toolkit",
    "browser",
    "daemon.sock",
  );
  try {
    const client = createBrowserClient({
      kind: "unix",
      socketPath,
      timeoutMs: 10_000,
    });
    const status = await client.tabs.cleanStatus.query({ tabId });
    if (!status.clean) {
      return {
        ok: false,
        error: `Tab ${tabId} is not clean for secret fill: ${status.reason ?? "tainted session"}`,
      };
    }
    return { ok: true, sessionId: status.sessionId, topUrl: status.url };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? `Failed to inspect browser tab ${tabId}: ${error.message}`
          : `Failed to inspect browser tab ${tabId}`,
    };
  }
}

async function emitVaultRequested(params: {
  readonly store: FileSqliteSessionStore;
  readonly req: Extract<BrokerRequest, { action: "vault_request" }>;
  readonly messageId?: string | undefined;
  readonly requestId: string;
  readonly domain: string;
  readonly topUrl: string;
  readonly approvalUrl?: string | undefined;
}): Promise<void> {
  const { store, req, messageId, requestId, domain, topUrl, approvalUrl } =
    params;
  if (store.getSession(req.sessionId) === null) return;
  await store.appendEvent({
    seq: store.nextSeq(req.sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: req.sessionId,
    timestamp: new Date().toISOString(),
    type: "approval_requested",
    approvalId: requestId,
    ...(messageId === undefined ? {} : { messageId }),
    ...(req.toolCallId === undefined ? {} : { toolCallId: req.toolCallId }),
    kind: vaultKindToApprovalKind(req.kind),
    summary: `Passkey approval for ${req.kind} on ${domain}: ${req.reason}`,
    scopeKey: `${req.kind}:${domain}`,
    details: {
      domain,
      topUrl,
      tabId: req.tabId,
      includeIdentity: req.includeIdentity,
    },
    ...(approvalUrl === undefined ? {} : { externalApprovalUrl: approvalUrl }),
  });
}

async function waitForVaultDecision(params: {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly req: Extract<BrokerRequest, { action: "vault_request" }>;
  readonly messageId?: string | undefined;
  readonly token: string;
  readonly requestId: string;
  readonly domain: string;
}): Promise<BrokerResponse> {
  const { config, store, req, messageId, token, requestId, domain } = params;
  const waitRes = await fetch(
    `http://vault.local/v1/requests/${encodeURIComponent(requestId)}/wait?timeoutMs=${String(VAULT_WAIT_TIMEOUT_MS)}`,
    {
      unix: config.vaultRequestSocketPath,
      headers: { "x-iris-broker-token": token },
      signal: AbortSignal.timeout(VAULT_WAIT_TIMEOUT_MS + 15_000),
    },
  );
  const waited = VaultCreateRespSchema.parse(await waitRes.json());
  const approved =
    waited.ok &&
    waited.status === "approved" &&
    waited.leaseId !== null &&
    waited.leaseId !== undefined;
  const decision = approved
    ? "approve_once"
    : waited.status === "denied"
      ? "deny"
      : "expired";

  if (store.getSession(req.sessionId) !== null) {
    await store.appendEvent({
      seq: store.nextSeq(req.sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId: req.sessionId,
      timestamp: new Date().toISOString(),
      type: "approval_resolved",
      approvalId: requestId,
      ...(messageId === undefined ? {} : { messageId }),
      ...(req.toolCallId === undefined ? {} : { toolCallId: req.toolCallId }),
      decision,
      scopeKey: `${req.kind}:${domain}`,
    });
  }

  if (!approved) {
    return {
      ok: false,
      approvalId: requestId,
      decision,
      exitCode: 1,
      error: `Vault approval ${decision} by operator`,
    };
  }
  return {
    ok: true,
    approvalId: requestId,
    decision,
    exitCode: 0,
    stdout: `${JSON.stringify({
      leaseId: waited.leaseId,
      fields: waited.fields ?? [],
      domain: waited.domain ?? domain,
    })}\n`,
  };
}

export async function executeVaultBrokerRequest(params: {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly req: Extract<BrokerRequest, { action: "vault_request" }>;
  readonly messageId?: string | undefined;
}): Promise<BrokerResponse> {
  const { config, store, req, messageId } = params;
  const token = await readBrokerToken(config.vaultBrokerTokenPath);
  if (token === null) {
    return {
      ok: false,
      exitCode: 1,
      error:
        "iris-vault is not configured on this host (missing broker vault token).",
    };
  }

  const tabCheck = await inspectBrowserTabClean(req.tabId);
  if (!tabCheck.ok) {
    return { ok: false, exitCode: 1, error: tabCheck.error };
  }

  const createRes = await fetch("http://vault.local/v1/requests", {
    unix: config.vaultRequestSocketPath,
    method: "POST",
    headers: {
      "x-iris-broker-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sessionId: tabCheck.sessionId,
      chatSessionId: req.sessionId,
      tabId: req.tabId,
      kind: req.kind,
      includeIdentity: req.includeIdentity,
      topUrl: tabCheck.topUrl,
      reason: req.reason,
    }),
  });
  const created = VaultCreateRespSchema.parse(await createRes.json());
  if (!createRes.ok || !created.ok || created.requestId === undefined) {
    return {
      ok: false,
      exitCode: 1,
      error: created.error ?? "Vault refused credential request",
    };
  }
  store.approvals.saveVaultRequestSession(created.requestId, req.sessionId);

  if (
    created.status === "approved" &&
    created.leaseId !== null &&
    created.leaseId !== undefined
  ) {
    return {
      ok: true,
      approvalId: created.requestId,
      decision: "always_allow",
      exitCode: 0,
      stdout: `${JSON.stringify({
        leaseId: created.leaseId,
        fields: created.fields ?? [],
        domain: created.domain ?? "",
        autoGranted: true,
      })}\n`,
    };
  }

  const domain = created.domain ?? new URL(tabCheck.topUrl).hostname;
  await emitVaultRequested({
    store,
    req,
    messageId,
    requestId: created.requestId,
    domain,
    topUrl: tabCheck.topUrl,
    approvalUrl: created.approvalUrl,
  });
  return waitForVaultDecision({
    config,
    store,
    req,
    messageId,
    token,
    requestId: created.requestId,
    domain,
  });
}
