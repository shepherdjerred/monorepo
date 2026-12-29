import { resolveActiveBranch } from "@shepherdjerred/iris-protocol/branch";
import type {
  ResearchMode,
  SessionReasoningEffort,
} from "@shepherdjerred/iris-protocol/sessions";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type SetStateAction } from "react";
import { announceStatus } from "#src/sync/announcer.ts";
import { loadDraft, saveDraft } from "#src/sync/drafts-db.ts";
import {
  composerBusyListeners,
  createOptimisticUserMessage,
  dispatchRestoreDraft,
  listenRestoreDraft,
  pendingRestoredFiles,
  pendingRestoredText,
  type SessionStreamStore,
} from "#src/sync/stream-store.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import {
  stageDraftFiles,
  uploadSessionFile,
  type ComposerAttachment,
  type UploadedAttachment,
} from "#src/sync/uploads.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

const EMPTY_ATTACHMENTS: readonly ComposerAttachment[] = [];

type Att = ComposerAttachment;
type Effort = SessionReasoningEffort;
type SendCtx = {
  readonly sid: string;
  readonly modelId: string;
  readonly store: SessionStreamStore;
  readonly client: ReturnType<typeof useTRPCClient>;
};
type SendInput = {
  readonly text: string;
  readonly steer: boolean;
  readonly parentMessageId?: string | null;
  readonly attachments?: readonly UploadedAttachment[];
};
type MetaPatch = Partial<{
  readonly modelId: string;
  readonly reasoningEffort: Effort;
  readonly webSearchEnabled: boolean;
  readonly researchMode: ResearchMode;
}>;
type MutOpts = {
  readonly sessionId: string;
  readonly modelId: string;
  readonly store: SessionStreamStore;
  readonly onNavigateSession: (sessionId: string) => void;
};
function revokePreview(a: Att): void {
  if (a.localPreviewUrl !== undefined) URL.revokeObjectURL(a.localPreviewUrl);
}
function addOptimisticEntry(
  c: SendCtx,
  i: SendInput,
  tmpId: string,
  parent: string | null,
): void {
  const { stream } = c.store.getSnapshot();
  if (i.steer && stream.activeStreamId !== null) {
    c.store.addOptimisticSteer(tmpId, i.text || "(attached files)");
    return;
  }
  const msg = createOptimisticUserMessage({
    sessionId: c.sid,
    id: tmpId,
    parentMessageId: parent,
    seq: stream.highestSeq + 1,
    text: i.text,
    ...(i.attachments === undefined ? {} : { attachments: i.attachments }),
  });
  c.store.addOptimisticUserMessage(msg);
  if (i.parentMessageId !== undefined)
    c.store.selectBranch(parent ?? "__root__", tmpId);
}
function handleSendError(
  c: SendCtx,
  i: SendInput,
  tmpId: string,
  err: unknown,
): void {
  c.store.removeOptimisticSteer(tmpId);
  c.store.removeOptimisticUserMessage(tmpId);
  const msg = err instanceof Error ? err.message : "Failed to send message.";
  c.store.setLastRunError(msg);
  if (i.text !== "") void saveDraft(c.sid, i.text);
  const attachments = i.attachments ?? [];
  dispatchRestoreDraft({ sessionId: c.sid, text: i.text, attachments });
  announceStatus("Failed to send message — draft restored.", "assertive");
}
async function dispatchOptimisticSend(c: SendCtx, i: SendInput) {
  const tmpId = `tmp-${crypto.randomUUID().slice(0, 8)}`;
  const snap = c.store.getSnapshot();
  const explicit = i.parentMessageId !== undefined;
  const branch = resolveActiveBranch(
    snap.stream.messages,
    snap.selectedBranches,
  );
  const parent = explicit
    ? i.parentMessageId
    : (branch.at(-1)?.message.id ?? null);
  const sendParent =
    explicit || (parent !== null && !parent.startsWith("tmp-"));
  addOptimisticEntry(c, i, tmpId, parent);
  try {
    const atts = i.attachments ?? [];
    const res = await c.client.sessions.sendMessage.mutate({
      sessionId: c.sid,
      text: i.text,
      clientTempId: tmpId,
      modelId: c.modelId,
      steer: i.steer,
      ...(sendParent ? { parentMessageId: parent } : {}),
      ...(atts.length > 0 ? { attachments: [...atts] } : {}),
    });
    if (res.steered) return res;
    c.store.removeOptimisticSteer(tmpId);
    if (res.userMessage !== null) {
      c.store.addOptimisticUserMessage(res.userMessage);
      if (explicit)
        c.store.selectBranch(parent ?? "__root__", res.userMessage.id);
    }
    return res;
  } catch (error) {
    handleSendError(c, i, tmpId, error);
    throw error;
  }
}

export function useSessionMutations(opts: MutOpts) {
  const { sessionId: sid, modelId, store, onNavigateSession } = opts;
  const trpc = useTRPC();
  const client = useTRPCClient();
  const s = client.sessions;
  const qc = useQueryClient();
  const getKey = trpc.sessions.get.queryKey({ sessionId: sid });
  const inv = (queryKey: readonly unknown[]) => () => {
    void qc.invalidateQueries({ queryKey });
  };
  const invList = inv(trpc.sessions.list.queryKey());
  const invGet = inv(getKey);
  const invBoth = () => {
    invList();
    invGet();
  };
  const patchSession = async (p: MetaPatch) => {
    await qc.cancelQueries({ queryKey: getKey });
    const previous = qc.getQueryData(getKey);
    qc.setQueryData(getKey, (prev) =>
      prev === undefined
        ? prev
        : { ...prev, session: { ...prev.session, ...p } },
    );
    return { previous };
  };
  type PatchCtx = Awaited<ReturnType<typeof patchSession>> | undefined;
  const failSession = (c: PatchCtx, msg: string) => {
    if (c?.previous !== undefined) qc.setQueryData(getKey, c.previous);
    announceStatus(msg, "assertive");
  };
  return {
    sendMutation: useMutation({
      mutationFn: (i: SendInput) =>
        dispatchOptimisticSend({ sid, modelId, store, client }, i),
      onSuccess: invList,
    }),
    cancelSteerMutation: useMutation({
      mutationFn: (steerId: string) => {
        store.removeOptimisticSteer(steerId);
        return s.cancelSteer.mutate({ sessionId: sid, steerId });
      },
    }),
    stopMutation: useMutation({
      mutationFn: (activeStreamId: string) =>
        s.stop.mutate({ sessionId: sid, activeStreamId }),
      onSuccess: () => {
        announceStatus("Stopped response.");
      },
    }),
    setModelMutation: useMutation({
      mutationFn: (m: string) =>
        s.setModel.mutate({ sessionId: sid, modelId: m }),
      onMutate: (m) => patchSession({ modelId: m }),
      onError: (_e, _v, c) => {
        failSession(c, "Failed to switch model.");
      },
      onSettled: invGet,
    }),
    setPreferencesMutation: useMutation({
      mutationFn: (i: {
        readonly reasoningEffort?: Effort;
        readonly webSearchEnabled?: boolean;
        readonly researchMode?: ResearchMode;
      }) => s.setPreferences.mutate({ sessionId: sid, ...i }),
      onMutate: patchSession,
      onError: (_e, v, c) => {
        const k =
          v.researchMode === undefined
            ? v.reasoningEffort === undefined
              ? "preferences"
              : "reasoning effort"
            : "research mode";
        failSession(c, `Failed to update ${k}.`);
      },
      onSettled: invGet,
    }),
    unarchiveMutation: useMutation({
      mutationFn: () =>
        s.setArchived.mutate({ sessionId: sid, archived: false }),
      onSuccess: () => {
        invBoth();
        announceStatus("Restored chat from archive.");
      },
    }),
    regenerateMutation: useMutation({
      mutationFn: (i: {
        readonly userMessageId: string;
        readonly modelId?: string;
      }) => s.regenerate.mutate({ sessionId: sid, ...i }),
    }),
    forkTopicMutation: useMutation({
      mutationFn: (i: {
        readonly upToMessageId: string;
        readonly title?: string;
      }) => s.forkTopic.mutate({ sourceSessionId: sid, ...i }),
      onSuccess: (c) => {
        invBoth();
        announceStatus(`Branched into "${c.title}".`);
        onNavigateSession(c.id);
      },
    }),
    markReadMutation: useMutation({
      mutationFn: ({
        seq: lastReadSeq,
        ...rest
      }: {
        readonly seq: number;
        readonly unreadCount?: number;
      }) => s.markRead.mutate({ sessionId: sid, lastReadSeq, ...rest }),
      onSuccess: invBoth,
    }),
  };
}

export function useComposerDraft(sid: string) {
  const [draft, setDraft] = useState(() => ({
    sid,
    text: pendingRestoredText.get(sid) ?? "",
  }));
  const text =
    draft.sid === sid ? draft.text : (pendingRestoredText.get(sid) ?? "");
  const latestRef = useLatestRef(text);
  useEffect(() => {
    const unsubRestore = listenRestoreDraft(sid, (d) => {
      if (d.text === "") return;
      pendingRestoredText.delete(sid);
      setDraft((p) => {
        const cur = p.sid === sid ? p.text : "";
        return { sid, text: cur.trim() === "" ? d.text : `${d.text}\n${cur}` };
      });
    });
    const onHide = () => {
      if (sid !== "new") void saveDraft(sid, latestRef.current);
    };
    let active = sid !== "new";
    if (active) {
      const hydrate = async () => {
        const saved = await loadDraft(sid);
        if (!active || saved === "") return;
        setDraft((p) =>
          (p.sid === sid ? p.text : (pendingRestoredText.get(sid) ?? "")) === ""
            ? { sid, text: saved }
            : p,
        );
      };
      void hydrate();
      globalThis.addEventListener("pagehide", onHide);
    }
    return () => {
      active = false;
      pendingRestoredText.delete(sid);
      unsubRestore();
      globalThis.removeEventListener("pagehide", onHide);
      onHide();
    };
  }, [latestRef, sid]);
  const updateDraft = useCallback(
    (next: string) => {
      pendingRestoredText.delete(sid);
      setDraft({ sid, text: next });
      if (sid !== "new") void saveDraft(sid, next);
    },
    [sid],
  );
  return { text, updateDraft };
}

export function useFileUploads(sid: string) {
  const [uploads, setUploads] = useState(() => ({
    sid,
    items: pendingRestoredFiles.get(sid) ?? EMPTY_ATTACHMENTS,
  }));
  const attachments =
    uploads.sid === sid
      ? uploads.items
      : (pendingRestoredFiles.get(sid) ?? EMPTY_ATTACHMENTS);
  const [uploading, setUploading] = useState(false);
  const [externalBusy, setExternalBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const attRef = useLatestRef(attachments);
  const setAttachments = useCallback(
    (action: SetStateAction<readonly Att[]>) => {
      pendingRestoredFiles.delete(sid);
      setUploads((prev) => {
        const base = prev.sid === sid ? prev.items : EMPTY_ATTACHMENTS;
        return {
          sid,
          items: typeof action === "function" ? action(base) : action,
        };
      });
    },
    [sid],
  );
  useEffect(() => {
    const unsubRestore = listenRestoreDraft(sid, (d) => {
      if (d.attachments.length === 0) return;
      setAttachments((base) => [
        ...d.attachments.filter(
          (a) => !base.some((x) => x.blobRef === a.blobRef),
        ),
        ...base,
      ]);
    });
    const onBusy = (id: string, busy: boolean) => {
      if (id === sid) setExternalBusy(busy);
    };
    composerBusyListeners.add(onBusy);
    return () => {
      pendingRestoredFiles.delete(sid);
      unsubRestore();
      composerBusyListeners.delete(onBusy);
    };
  }, [setAttachments, sid]);
  useEffect(
    () => () => {
      for (const a of attRef.current) revokePreview(a);
    },
    [attRef],
  );
  const uploadFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) return;
      if (sid === "new") {
        setAttachments((p) => [...p, ...stageDraftFiles(files)]);
        return;
      }
      setUploading(true);
      setUploadError(null);
      try {
        const res = await Promise.all(
          files.map((f) => uploadSessionFile(sid, f)),
        );
        setAttachments((p) => [...p, ...res]);
      } catch (error) {
        setUploadError(
          error instanceof Error ? error.message : "Upload failed",
        );
      } finally {
        setUploading(false);
      }
    },
    [setAttachments, sid],
  );
  const removeAttachment = useCallback(
    (ref: string) => {
      setAttachments((p) =>
        p.filter((a) => {
          if (a.blobRef !== ref) return true;
          revokePreview(a);
          return false;
        }),
      );
    },
    [setAttachments],
  );
  return {
    attachments,
    setAttachments,
    removeAttachment,
    uploading: uploading || externalBusy,
    uploadError,
    uploadFiles,
  };
}
