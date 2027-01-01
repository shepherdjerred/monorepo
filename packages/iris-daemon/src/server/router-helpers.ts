import type { SandboxState } from "#src/node/seatbelt-target.ts";
import type {
  ApprovalRequest,
  ResolveApprovalInput,
} from "@shepherdjerred/iris-protocol/approvals";
import type {
  AttachmentInput,
  SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";
import { initTRPC, TRPCError } from "@trpc/server";
import type { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import type { PhotonStatusSnapshot } from "#src/channels/photon/photon-config.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type IrisRouterContext = {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly runner: FreeHandGatewayRunner;
  readonly broker: {
    readonly listPendingApprovals: () => Promise<ApprovalRequest[]>;
    readonly resolveApproval: (
      approvalId: string,
      decision: ResolveApprovalInput["decision"],
    ) => Promise<ApprovalRequest>;
  };
  readonly getPhotonStatus?: () => PhotonStatusSnapshot;
  readonly getSandboxState?: () => SandboxState;
};

export const irisTrpc = initTRPC.context<IrisRouterContext>().create();

export function requireSession(
  store: FileSqliteSessionStore,
  sessionId: string,
): SessionMeta {
  const meta = store.getSession(sessionId);
  if (meta === null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Session not found" });
  }
  return meta;
}

export function deriveTopicTitle(
  text: string,
  attachments: readonly AttachmentInput[],
): string {
  const firstLine = text
    .trim()
    .split(/\r?\n/u)[0]
    ?.replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 56);
  if (firstLine !== undefined && firstLine !== "") return firstLine;
  return attachments[0]?.name ?? "New Chat";
}

export async function updateTopicMetaOnSend(options: {
  readonly store: FileSqliteSessionStore;
  readonly meta: SessionMeta;
  readonly text: string;
  readonly attachments: readonly AttachmentInput[];
  readonly now: string;
  readonly sentSeq?: number;
  readonly source?: string;
}): Promise<SessionMeta> {
  const { store, meta, text, attachments, now, sentSeq, source } = options;
  const needsTitle = meta.kind === "topic" && meta.title === "New Chat";
  const needsUnarchive = meta.archivedAt !== null;
  const needsClearUnread = source === "web" && meta.unreadCount > 0;
  if (!needsTitle && !needsUnarchive && !needsClearUnread) {
    return store.getSession(meta.id) ?? meta;
  }
  const updated: SessionMeta = {
    ...meta,
    ...(needsTitle ? { title: deriveTopicTitle(text, attachments) } : {}),
    ...(needsUnarchive ? { archivedAt: null } : {}),
    ...(needsClearUnread
      ? {
          unreadCount: 0,
          lastReadSeq: Math.max(meta.lastReadSeq, sentSeq ?? meta.lastSeq),
        }
      : {}),
    updatedAt: now,
  };
  await store.saveSessionMeta(updated);
  return updated;
}
