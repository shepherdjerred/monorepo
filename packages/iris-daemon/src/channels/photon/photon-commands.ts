import type { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import type { ApprovalBroker } from "#src/node/approval-broker.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type PhotonCommandResult =
  | { readonly handled: false }
  | {
      readonly handled: true;
      readonly replyText?: string;
      readonly nextSessionId?: string;
      readonly forwardPrompt?: string;
    };

function formatTopicList(store: FileSqliteSessionStore): string {
  const topics = store
    .listSessions()
    .filter((s) => s.kind === "topic" && s.archivedAt === null)
    .slice(0, 5);
  if (topics.length === 0) {
    return "No active topic chats yet. Send /new <prompt> to start one.";
  }
  const lines = topics.map((topic) => `• ${topic.title} — /use ${topic.id}`);
  return `Recent topics:\n${lines.join("\n")}\n\nSend /home to return to Iris Home.`;
}

function resolveUseTarget(
  store: FileSqliteSessionStore,
  rawQuery: string,
): { readonly id: string; readonly title: string } | null {
  const query = rawQuery.trim().toLowerCase();
  if (query === "" || query === "home") {
    return { id: "home", title: "Iris (Home)" };
  }
  const sessions = store.listSessions();
  const exact = sessions.find((s) => s.id.toLowerCase() === query);
  if (exact !== undefined) return { id: exact.id, title: exact.title };
  const prefix = sessions.find(
    (s) =>
      s.id.toLowerCase().startsWith(query) ||
      s.title.toLowerCase().includes(query),
  );
  return prefix === undefined ? null : { id: prefix.id, title: prefix.title };
}

async function handleNewCommand(
  store: FileSqliteSessionStore,
  defaultModelId: string,
  rest: string,
): Promise<PhotonCommandResult> {
  const title = rest === "" ? "New Chat" : rest.slice(0, 56);
  const created = await store.createTopic({
    title,
    modelId: defaultModelId,
    modelTier: "deep",
    ephemeral: false,
  });
  if (rest === "") {
    return {
      handled: true,
      nextSessionId: created.id,
      replyText: `Started new topic (${created.id}). Send your message.`,
    };
  }
  return { handled: true, nextSessionId: created.id, forwardPrompt: rest };
}

async function handleStatusCommand(options: {
  readonly currentSessionId: string;
  readonly irisPublicUrl: string;
  readonly store: FileSqliteSessionStore;
  readonly broker: ApprovalBroker;
}): Promise<PhotonCommandResult> {
  const meta = options.store.getSession(options.currentSessionId);
  const pending = await options.broker.permissions.listPendingTasks();
  const base = options.irisPublicUrl.replace(/\/+$/u, "");
  const chatUrl =
    options.currentSessionId === "home"
      ? `${base}/`
      : `${base}/c/${options.currentSessionId}`;
  const label =
    meta === null
      ? options.currentSessionId
      : meta.kind === "home"
        ? "Iris (Home)"
        : meta.title;
  return {
    handled: true,
    replyText: [
      `Chat: ${label} (${options.currentSessionId})`,
      `Model: ${meta?.modelId ?? "default"}`,
      `Pending approvals: ${String(pending.length)}`,
      `Web: ${chatUrl}`,
    ].join("\n"),
  };
}

export async function handlePhotonSlashCommand(options: {
  readonly text: string;
  readonly currentSessionId: string;
  readonly irisPublicUrl: string;
  readonly defaultModelId: string;
  readonly store: FileSqliteSessionStore;
  readonly runner: FreeHandGatewayRunner;
  readonly broker: ApprovalBroker;
}): Promise<PhotonCommandResult> {
  const trimmed = options.text.trim();
  if (!trimmed.startsWith("/")) return { handled: false };
  const spaceIdx = trimmed.indexOf(" ");
  const cmd = (
    spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)
  ).toLowerCase();
  const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

  switch (cmd) {
    case "/home":
      return {
        handled: true,
        nextSessionId: "home",
        replyText: "Switched to Iris (Home).",
      };
    case "/new":
      return handleNewCommand(options.store, options.defaultModelId, rest);
    case "/topics":
      return { handled: true, replyText: formatTopicList(options.store) };
    case "/use": {
      const target = resolveUseTarget(options.store, rest);
      if (target === null) {
        return {
          handled: true,
          replyText: `No chat matching "${rest}". Send /topics to list recent chats.`,
        };
      }
      return {
        handled: true,
        nextSessionId: target.id,
        replyText: `Switched to ${target.title} (${target.id}).`,
      };
    }
    case "/stop": {
      const streamId = options.runner.getActiveStreamId(
        options.currentSessionId,
      );
      if (streamId === null) {
        return { handled: true, replyText: "Nothing is currently running." };
      }
      options.runner.stopRun(options.currentSessionId, streamId);
      return { handled: true, replyText: "Stopping current turn…" };
    }
    case "/status":
      return handleStatusCommand(options);
    default:
      return { handled: false };
  }
}
