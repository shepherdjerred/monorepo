import { useCallback, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { toast } from "@shepherdjerred/console-ui";
import type { LinkItem } from "#shared/contract.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { errorMessage, useTRPC } from "./trpc.ts";

type DirectoryData = inferRouterOutputs<AppRouter>["links"]["list"];
type DirectoryLink = DirectoryData["links"][number];

function sortLinksByShort(links: readonly DirectoryLink[]): DirectoryLink[] {
  return links.toSorted((left, right) => left.short.localeCompare(right.short));
}

function applyOptimisticUpsert(
  directory: DirectoryData,
  input: {
    readonly short: string;
    readonly targetUrl: string;
    readonly nowIso?: string;
  },
): DirectoryData {
  const { short, targetUrl, nowIso = new Date().toISOString() } = input;
  const existing = directory.links.find((item) => item.short === short);
  const shadows =
    existing === undefined
      ? undefined
      : existing.kind === "manual"
        ? existing.shadows
        : {
            kind: existing.kind,
            targetUrl: existing.targetUrl,
            ...(existing.detail === undefined
              ? {}
              : { detail: existing.detail }),
          };

  const nextItem: DirectoryLink = {
    short,
    targetUrl,
    kind: "manual",
    clicks: existing?.kind === "manual" ? (existing.clicks ?? 0) : 0,
    lastClickedAt:
      existing?.kind === "manual" ? (existing.lastClickedAt ?? null) : null,
    updatedAt: nowIso,
    ...(existing?.createdBy === undefined
      ? {}
      : { createdBy: existing.createdBy }),
    ...(shadows === undefined ? {} : { shadows }),
  };

  const remaining = directory.links.filter((item) => item.short !== short);
  return {
    ...directory,
    links: sortLinksByShort([...remaining, nextItem]),
  };
}

function applyServerUpsert(
  directory: DirectoryData,
  saved: DirectoryLink,
): DirectoryData {
  const existing = directory.links.find((item) => item.short === saved.short);
  const shadows = saved.shadows ?? existing?.shadows;
  const merged: DirectoryLink = {
    ...saved,
    ...(shadows === undefined ? {} : { shadows }),
  };
  const remaining = directory.links.filter(
    (item) => item.short !== saved.short,
  );
  return {
    ...directory,
    links: sortLinksByShort([...remaining, merged]),
  };
}

function applyOptimisticDelete(
  directory: DirectoryData,
  short: string,
): DirectoryData {
  const existing = directory.links.find((item) => item.short === short);
  if (existing === undefined) {
    return directory;
  }
  const remaining = directory.links.filter((item) => item.short !== short);
  if (existing.shadows !== undefined) {
    const restored: DirectoryLink = {
      short: existing.short,
      kind: existing.shadows.kind,
      targetUrl: existing.shadows.targetUrl,
      ...(existing.shadows.detail === undefined
        ? {}
        : { detail: existing.shadows.detail }),
    };
    return {
      ...directory,
      links: sortLinksByShort([...remaining, restored]),
    };
  }
  return {
    ...directory,
    links: remaining,
  };
}

export const optimisticLinks = {
  upsert: applyOptimisticUpsert,
  serverUpsert: applyServerUpsert,
  remove: applyOptimisticDelete,
} as const;

/**
 * Optimistic create/edit/override/delete mutations on the links directory cache
 * with rollback on error and `toast.undo` recovery.
 */
export function useLinkMutations(options: {
  readonly writesEnabled: boolean;
  readonly onSaved: () => void;
  readonly onStatusMessage: (message: string | null) => void;
  readonly onActionError: (message: string | null) => void;
}) {
  const { writesEnabled, onSaved, onStatusMessage, onActionError } = options;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const listQueryKey = trpc.links.list.queryKey();
  const saveLink = useMutation(trpc.links.upsert.mutationOptions());
  const deleteLink = useMutation(trpc.links.delete.mutationOptions());
  const [deletingShort, setDeletingShort] = useState<string | null>(null);

  const reloadDirectory = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: listQueryKey }),
    [listQueryKey, queryClient],
  );

  const restoreManualLink = useCallback(
    async (item: LinkItem): Promise<void> => {
      const previous = queryClient.getQueryData(listQueryKey);
      if (previous !== undefined) {
        queryClient.setQueryData(
          listQueryKey,
          applyOptimisticUpsert(previous, {
            short: item.short,
            targetUrl: item.targetUrl,
          }),
        );
      }
      try {
        const restored = await saveLink.mutateAsync({
          short: item.short,
          targetUrl: item.targetUrl,
        });
        queryClient.setQueryData(listQueryKey, (curr) =>
          curr === undefined ? curr : applyServerUpsert(curr, restored),
        );
        onStatusMessage(
          `Restored go/${restored.short} → ${restored.targetUrl}`,
        );
        toast.notify(`Restored go/${restored.short}`);
        void reloadDirectory();
      } catch (error) {
        if (previous !== undefined) {
          queryClient.setQueryData(listQueryKey, previous);
        }
        const message = errorMessage(
          error,
          `Unable to restore go/${item.short}.`,
        );
        onActionError(message);
        toast.error(`Unable to restore go/${item.short}`, {
          description: message,
        });
      }
    },
    [
      listQueryKey,
      onActionError,
      onStatusMessage,
      queryClient,
      reloadDirectory,
      saveLink,
    ],
  );

  const undoCreatedLink = useCallback(
    async (short: string): Promise<void> => {
      const previous = queryClient.getQueryData(listQueryKey);
      if (previous !== undefined) {
        queryClient.setQueryData(
          listQueryKey,
          applyOptimisticDelete(previous, short),
        );
      }
      try {
        await deleteLink.mutateAsync({ short });
        onStatusMessage(`Undid saving go/${short}.`);
        toast.notify(`Removed go/${short}`);
        void reloadDirectory();
      } catch (error) {
        if (previous !== undefined) {
          queryClient.setQueryData(listQueryKey, previous);
        }
        const message = errorMessage(error, `Unable to undo go/${short}.`);
        onActionError(message);
        toast.error(`Unable to undo go/${short}`, { description: message });
      }
    },
    [
      deleteLink,
      listQueryKey,
      onActionError,
      onStatusMessage,
      queryClient,
      reloadDirectory,
    ],
  );

  const save = async (short: string, targetUrl: string): Promise<void> => {
    const previousDirectory = queryClient.getQueryData(listQueryKey);
    const previousItem = previousDirectory?.links.find(
      (item) => item.short === short,
    );

    if (previousDirectory !== undefined) {
      queryClient.setQueryData(
        listQueryKey,
        applyOptimisticUpsert(previousDirectory, { short, targetUrl }),
      );
    }

    try {
      const saved = await saveLink.mutateAsync({ short, targetUrl });
      queryClient.setQueryData(listQueryKey, (curr) =>
        curr === undefined ? curr : applyServerUpsert(curr, saved),
      );
      onSaved();
      onStatusMessage(`Saved go/${saved.short} → ${saved.targetUrl}`);
      if (previousItem?.kind === "manual") {
        toast.undo(`Updated go/${saved.short}`, {
          undo: () => {
            void restoreManualLink(previousItem);
          },
        });
      } else {
        toast.undo(`Saved go/${saved.short}`, {
          undo: () => {
            void undoCreatedLink(saved.short);
          },
        });
      }
      void reloadDirectory();
    } catch (error) {
      if (previousDirectory !== undefined) {
        queryClient.setQueryData(listQueryKey, previousDirectory);
      }
      throw error;
    }
  };

  const remove = async (item: LinkItem): Promise<void> => {
    if (deletingShort !== null || !writesEnabled) {
      return;
    }
    const previousDirectory = queryClient.getQueryData(listQueryKey);
    setDeletingShort(item.short);
    onActionError(null);
    onStatusMessage(null);

    if (previousDirectory !== undefined) {
      queryClient.setQueryData(
        listQueryKey,
        applyOptimisticDelete(previousDirectory, item.short),
      );
    }

    try {
      await deleteLink.mutateAsync({ short: item.short });
      onStatusMessage(`Deleted manual link go/${item.short}.`);
      toast.undo(`Deleted go/${item.short}`, {
        undo: () => {
          void restoreManualLink(item);
        },
      });
      void reloadDirectory();
    } catch (error) {
      if (previousDirectory !== undefined) {
        queryClient.setQueryData(listQueryKey, previousDirectory);
      }
      const message = errorMessage(error, `Unable to delete go/${item.short}.`);
      onActionError(message);
      toast.error(`Unable to delete go/${item.short}`, {
        description: message,
      });
    } finally {
      setDeletingShort(null);
    }
  };

  return { deletingShort, save, remove };
}
