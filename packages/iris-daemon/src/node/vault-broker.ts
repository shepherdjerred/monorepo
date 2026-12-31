import os from "node:os";
import path from "node:path";
import { createBrowserClient } from "@shepherdjerred/browser/client";
import type {
  ApprovalDecision,
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { PermissionGate } from "#src/node/permissions/permission-gate.ts";
import {
  readBrokerToken,
  type VaultSend,
} from "#src/node/permissions/vault-client.ts";

const VAULT_REQUEST_TIMEOUT_MS = 5000;
const VAULT_LIST_TIMEOUT_MS = 500;

const VaultCreateRespSchema = z.object({
  ok: z.boolean(),
  status: z.enum(["pending", "approved", "denied", "expired"]).optional(),
  requestId: z.string().optional(),
  leaseId: z.string().nullable().optional(),
  fields: z.array(z.string()).optional(),
  domain: z.string().optional(),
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

type FillRequest = Extract<BrokerRequest, { action: "vault_request" }>;
type CreatedRequest = z.infer<typeof VaultCreateRespSchema>;

const FILL_NAMES: Readonly<Record<FillRequest["kind"], string>> = {
  login: "a saved login",
  card: "a saved card",
  identity: "your saved address",
};

function refuse(error: string): BrokerResponse {
  return { ok: false, exitCode: 1, error };
}

function toLeaseResponse(
  created: CreatedRequest,
  approval: {
    readonly decision: ApprovalDecision;
    readonly approvalId: string;
  } | null,
): BrokerResponse | null {
  if (
    created.status !== "approved" ||
    created.leaseId === null ||
    created.leaseId === undefined
  ) {
    return null;
  }
  return {
    ok: true,
    ...(approval === null
      ? {}
      : { approvalId: approval.approvalId, decision: approval.decision }),
    exitCode: 0,
    stdout: `${JSON.stringify({
      leaseId: created.leaseId,
      fields: created.fields ?? [],
      domain: created.domain ?? "",
      autoGranted: approval === null,
    })}\n`,
  };
}

/** Gets a lease to fill a saved login, card or address into the open page. */
export async function executeVaultBrokerRequest(params: {
  readonly config: Pick<
    IrisDaemonConfig,
    "vaultBrokerTokenPath" | "vaultRequestSocketPath"
  >;
  readonly gate: PermissionGate;
  readonly req: FillRequest;
  readonly isAutonomous: boolean;
  readonly inspectTab?: typeof inspectBrowserTabClean;
  readonly send?: VaultSend;
}): Promise<BrokerResponse> {
  const { config, gate, req } = params;
  const inspectTab = params.inspectTab ?? inspectBrowserTabClean;
  if (params.isAutonomous) {
    return refuse(
      "Denied: autonomous heartbeat runs cannot use saved logins, cards or addresses. Ask Jerred in an interactive chat.",
    );
  }
  const token = await readBrokerToken(config.vaultBrokerTokenPath);
  if (token === null) {
    return refuse(
      "iris-vault is not configured on this host (missing broker vault token).",
    );
  }

  const send = params.send ?? fetch;
  const post = (route: string, body: unknown) =>
    send(`http://vault.local/v1${route}`, {
      unix: config.vaultRequestSocketPath,
      method: "POST",
      headers: {
        "x-iris-broker-token": token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(VAULT_REQUEST_TIMEOUT_MS),
    });

  const requestForOpenPage = async () => {
    const tab = await inspectTab(req.tabId);
    if (!tab.ok) return tab;
    const res = await post("/requests", {
      sessionId: tab.sessionId,
      chatSessionId: req.sessionId,
      tabId: req.tabId,
      kind: req.kind,
      includeIdentity: req.includeIdentity,
      topUrl: tab.topUrl,
      reason: req.reason,
    });
    const created = VaultCreateRespSchema.parse(await res.json());
    if (!created.ok || created.requestId === undefined) {
      return {
        ok: false,
        error: created.error ?? "The vault refused",
      } as const;
    }
    // A request nothing covers yet is dropped, and asked for as a task.
    if (created.status !== "approved") {
      await post(`/requests/${encodeURIComponent(created.requestId)}/deny`, {});
    }
    return { ok: true, topUrl: tab.topUrl, created } as const;
  };

  const first = await requestForOpenPage();
  if (!first.ok) return refuse(first.error);
  const covered = toLeaseResponse(first.created, null);
  if (covered !== null) return covered;

  const site = first.created.domain ?? new URL(first.topUrl).hostname;
  const asked = await gate.askForTask(
    req,
    `Use ${FILL_NAMES[req.kind]} on ${site}`,
    [
      {
        type: "fill",
        kind: req.kind,
        site: first.topUrl,
        includeIdentity: req.includeIdentity,
        reason: req.reason,
      },
    ],
  );
  if (!asked.allowed) return { ...refuse(asked.error), ...asked, ok: false };
  // Looks at the page again, in case it moved on while Jerred was deciding.
  const second = await requestForOpenPage();
  if (!second.ok) return refuse(second.error);
  return (
    toLeaseResponse(second.created, asked) ??
    refuse(
      `The page moved away from ${site}, so nothing was filled in. Go back to it and ask again.`,
    )
  );
}
