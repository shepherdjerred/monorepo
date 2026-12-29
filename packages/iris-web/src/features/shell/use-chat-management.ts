import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { pushToast } from "#src/sync/toast-store.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import { useSyncRef } from "#src/sync/use-latest-ref.ts";

type ListedSessionList = Awaited<
  ReturnType<ReturnType<typeof useTRPCClient>["sessions"]["list"]["query"]>
>;
type ListedSession = ListedSessionList[number];

function patchSessionInList(
  sessions: readonly ListedSession[] | undefined,
  sessionId: string,
  updater: (session: ListedSession) => ListedSession,
): ListedSession[] | undefined {
  return sessions?.map((session) =>
    session.id === sessionId ? updater(session) : session,
  );
}

function removeSessionFromList(
  sessions: readonly ListedSession[] | undefined,
  sessionId: string,
): ListedSession[] | undefined {
  return sessions?.filter((session) => session.id !== sessionId);
}

function applyPinnedPatch(
  sessions: readonly ListedSession[] | undefined,
  input: { readonly sessionId: string; readonly pinned: boolean },
): ListedSession[] | undefined {
  const updatedAt = new Date().toISOString();
  return patchSessionInList(sessions, input.sessionId, (session) => ({
    ...session,
    pinned: input.pinned,
    archivedAt: input.pinned ? null : session.archivedAt,
    updatedAt,
  }));
}

function applyArchivedPatch(
  sessions: readonly ListedSession[] | undefined,
  input: { readonly sessionId: string; readonly archived: boolean },
): ListedSession[] | undefined {
  const now = new Date().toISOString();
  return patchSessionInList(sessions, input.sessionId, (session) => ({
    ...session,
    archivedAt: input.archived ? now : null,
    pinned: input.archived ? false : session.pinned,
    updatedAt: now,
  }));
}

function applyRenamePatch(
  sessions: readonly ListedSession[] | undefined,
  input: { readonly sessionId: string; readonly title: string },
  updatedAt: string,
): ListedSession[] | undefined {
  return patchSessionInList(sessions, input.sessionId, (session) => ({
    ...session,
    title: input.title,
    updatedAt,
  }));
}

export function useChatManagementMutations(options: {
  readonly activeSessionId: string;
  readonly onNavigateSession: (sessionId: string) => void;
  readonly onCloseDialogs: () => void;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const undoArchiveRef = useRef<(sessionId: string) => void>(() => {
    // Initialized once archiveMutation is created.
  });

  const invalidateSession = (sessionId: string) => {
    void queryClient.invalidateQueries({
      queryKey: trpc.sessions.list.queryKey(),
    });
    void queryClient.invalidateQueries({
      queryKey: trpc.sessions.get.queryKey({ sessionId }),
    });
  };

  const optimisticListUpdate = async (
    updater: (
      sessions: readonly ListedSession[] | undefined,
    ) => ListedSession[] | undefined,
  ) => {
    const listKey = trpc.sessions.list.queryKey();
    await queryClient.cancelQueries({ queryKey: listKey });
    const previousList = queryClient.getQueryData(listKey);
    queryClient.setQueryData(listKey, updater);
    return { previousList };
  };

  const restoreList = (previousList: ListedSession[] | undefined) => {
    if (previousList !== undefined) {
      queryClient.setQueryData(trpc.sessions.list.queryKey(), previousList);
    }
  };

  const renameMutation = useMutation({
    mutationFn: (input: {
      readonly sessionId: string;
      readonly title: string;
    }) => client.sessions.rename.mutate(input),
    onMutate: async (input) => {
      const listKey = trpc.sessions.list.queryKey();
      const detailKey = trpc.sessions.get.queryKey({
        sessionId: input.sessionId,
      });
      await Promise.all([
        queryClient.cancelQueries({ queryKey: listKey }),
        queryClient.cancelQueries({ queryKey: detailKey }),
      ]);
      const previousList = queryClient.getQueryData(listKey);
      const previousDetail = queryClient.getQueryData(detailKey);
      const updatedAt = new Date().toISOString();
      queryClient.setQueryData(listKey, (current) =>
        applyRenamePatch(current, input, updatedAt),
      );
      queryClient.setQueryData(detailKey, (current) =>
        current === undefined
          ? undefined
          : {
              ...current,
              session: { ...current.session, title: input.title, updatedAt },
            },
      );
      return { previousList, previousDetail };
    },
    onError: (_error, input, context) => {
      restoreList(context?.previousList);
      if (context?.previousDetail !== undefined) {
        queryClient.setQueryData(
          trpc.sessions.get.queryKey({ sessionId: input.sessionId }),
          context.previousDetail,
        );
      }
      pushToast({ message: "Could not rename chat", tone: "danger" });
    },
    onSuccess: () => {
      options.onCloseDialogs();
      pushToast({ message: "Renamed chat" });
    },
    onSettled: (_data, _error, input) => {
      invalidateSession(input.sessionId);
    },
  });

  const pinMutation = useMutation({
    mutationFn: (input: {
      readonly sessionId: string;
      readonly pinned: boolean;
    }) => client.sessions.setPinned.mutate(input),
    onMutate: (input) =>
      optimisticListUpdate((current) => applyPinnedPatch(current, input)),
    onError: (_error, input, context) => {
      restoreList(context?.previousList);
      pushToast({
        message: input.pinned ? "Could not pin chat" : "Could not unpin chat",
        tone: "danger",
      });
    },
    onSuccess: (updated) => {
      pushToast({
        message: updated.pinned ? "Pinned chat" : "Unpinned chat",
      });
    },
    onSettled: (_data, _error, input) => {
      invalidateSession(input.sessionId);
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (input: {
      readonly sessionId: string;
      readonly archived: boolean;
    }) => client.sessions.setArchived.mutate(input),
    onMutate: (input) =>
      optimisticListUpdate((current) => applyArchivedPatch(current, input)),
    onError: (_error, input, context) => {
      restoreList(context?.previousList);
      pushToast({
        message: input.archived
          ? "Could not archive chat"
          : "Could not restore chat from archive",
        tone: "danger",
      });
    },
    onSuccess: (updated, input) => {
      if (
        updated.archivedAt !== null &&
        updated.id === options.activeSessionId
      ) {
        options.onNavigateSession("home");
      }
      const { title } = updated;
      if (input.archived) {
        const { sessionId } = input;
        pushToast({
          message: `Archived "${title}"`,
          actionLabel: "Undo",
          onAction: () => {
            undoArchiveRef.current(sessionId);
          },
        });
      } else {
        pushToast({ message: `Restored "${title}"` });
      }
    },
    onSettled: (_data, _error, input) => {
      invalidateSession(input.sessionId);
    },
  });
  useSyncRef(undoArchiveRef, (sessionId: string) => {
    archiveMutation.mutate({ sessionId, archived: false });
  });

  const deleteMutation = useMutation({
    mutationFn: (sessionId: string) =>
      client.sessions.delete.mutate({ sessionId }),
    onMutate: (sessionId) =>
      optimisticListUpdate((current) =>
        removeSessionFromList(current, sessionId),
      ),
    onError: (_error, _sessionId, context) => {
      restoreList(context?.previousList);
      pushToast({ message: "Could not delete chat", tone: "danger" });
    },
    onSuccess: (_res, deletedId) => {
      queryClient.removeQueries({
        queryKey: trpc.sessions.get.queryKey({ sessionId: deletedId }),
      });
      options.onCloseDialogs();
      if (deletedId === options.activeSessionId) {
        options.onNavigateSession("home");
      }
      pushToast({ message: "Deleted chat" });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: trpc.sessions.list.queryKey(),
      });
    },
  });

  return { renameMutation, pinMutation, archiveMutation, deleteMutation };
}
