import { useCallback, useState, useSyncExternalStore } from "react";
import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  exploreShareLink,
  mintedAfterPersisted,
  resolveShareToken,
} from "#src/lib/explore/explore-share-link.ts";
import { track } from "#src/lib/analytics.ts";
import { pageFailure, type PageFailure } from "#src/lib/query/page-failure.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { EXPLORE_TRANSCRIPT_VERSION } from "#src/hooks/use-explore-conversation.ts";

type ConversationShareState = {
  readonly conversationId: string | null;
  readonly showShareLink: boolean;
  readonly copied: boolean;
  readonly error: PageFailure | null;
};

const EMPTY_SHARE_STATE: ConversationShareState = {
  conversationId: null,
  showShareLink: false,
  copied: false,
  error: null,
};

type MintedBridgeSnapshot = {
  readonly conversationId: string | null;
  readonly token: string | null;
};

const EMPTY_MINTED_BRIDGE: MintedBridgeSnapshot = {
  conversationId: null,
  token: null,
};

type MintedBridgeStore = {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly snapshot: () => MintedBridgeSnapshot;
  readonly set: (conversationId: string, token: string) => void;
  readonly clear: () => void;
  readonly reconcile: (
    conversationId: string,
    persisted: string | null,
  ) => void;
};

function createMintedBridgeStore(
  queryClient: QueryClient,
  readPersistedToken: (conversationId: string) => string | null,
): MintedBridgeStore {
  let current: MintedBridgeSnapshot = EMPTY_MINTED_BRIDGE;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const reconcile = (
    conversationId: string,
    persisted: string | null,
  ): void => {
    if (current.conversationId !== conversationId || current.token === null) {
      return;
    }
    const nextToken = mintedAfterPersisted({
      minted: current.token,
      persisted,
    });
    if (nextToken === current.token) {
      return;
    }
    current =
      nextToken === null
        ? EMPTY_MINTED_BRIDGE
        : { conversationId, token: nextToken };
    notify();
  };

  return {
    subscribe: (onChange) => {
      listeners.add(onChange);
      const unsubscribeQueryCache = queryClient
        .getQueryCache()
        .subscribe(() => {
          if (current.conversationId === null || current.token === null) {
            return;
          }
          reconcile(
            current.conversationId,
            readPersistedToken(current.conversationId),
          );
        });
      return () => {
        listeners.delete(onChange);
        unsubscribeQueryCache();
      };
    },
    snapshot: () => current,
    set: (conversationId, token) => {
      current = { conversationId, token };
      notify();
    },
    clear: () => {
      if (current === EMPTY_MINTED_BRIDGE) {
        return;
      }
      current = EMPTY_MINTED_BRIDGE;
      notify();
    },
    reconcile,
  };
}

const serverMintedSnapshot = (): MintedBridgeSnapshot => EMPTY_MINTED_BRIDGE;

/**
 * TS types `navigator.clipboard` as always present, but insecure origins and
 * some embedded webviews ship without it; the function boundary keeps the
 * declared `| undefined` from being narrowed away at the use site.
 */
function clipboardOrUndefined(): Clipboard | undefined {
  return navigator.clipboard;
}

/**
 * Sharing and revoking the active conversation.
 *
 * The link is derived from the transcript's `shareToken` rather than stored:
 * deleting, revoking, or switching conversations kills it through the query
 * cache, so there is no stale copy to forget to clear. `showShareLink` is the
 * one piece of real state — the link row appears only after an explicit share
 * click on *this* conversation.
 *
 * The token the share mutation just minted is held only until the invalidated
 * query reports it back, because the read-back is a network round trip the user
 * would otherwise wait through with nothing on screen — and one that can fail,
 * stranding a share that succeeded. `explore-share-link.ts` holds both rules;
 * this hook only applies them.
 */
export function useExploreShare(params: {
  conversationId: string | null;
  /** `transcript.data.conversation.shareToken` — the only source of truth. */
  shareToken: string | null;
}): {
  shareLink: string | null;
  showShareLink: boolean;
  copied: boolean;
  sharing: boolean;
  revoking: boolean;
  error: PageFailure | null;
  clearError: () => void;
  share: () => void;
  revoke: () => void;
} {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [state, setState] = useState<ConversationShareState>(EMPTY_SHARE_STATE);
  const readPersistedToken = useCallback(
    (conversationId: string): string | null => {
      const data = queryClient.getQueryData(
        trpc.explore.get.queryKey({
          conversationId,
          version: EXPLORE_TRANSCRIPT_VERSION,
        }),
      );
      return data?.conversation.shareToken ?? null;
    },
    [queryClient, trpc.explore.get],
  );
  const [mintedBridge] = useState(() =>
    createMintedBridgeStore(queryClient, readPersistedToken),
  );
  const minted = useSyncExternalStore(
    mintedBridge.subscribe,
    mintedBridge.snapshot,
    serverMintedSnapshot,
  );
  const shareMutation = useMutation(trpc.explore.share.mutationOptions());
  const revokeMutation = useMutation(
    trpc.explore.revokeShare.mutationOptions(),
  );

  const active =
    state.conversationId === params.conversationId ? state : EMPTY_SHARE_STATE;
  const activeMintedToken =
    minted.conversationId === params.conversationId
      ? mintedAfterPersisted({
          minted: minted.token,
          persisted: params.shareToken,
        })
      : null;

  const refresh = useCallback(
    async (conversationId: string): Promise<void> => {
      await queryClient.invalidateQueries({
        queryKey: trpc.explore.get.queryKey({
          conversationId,
          version: EXPLORE_TRANSCRIPT_VERSION,
        }),
      });
      await queryClient.invalidateQueries({
        queryKey: trpc.explore.list.queryKey(),
      });
    },
    [queryClient, trpc.explore.get, trpc.explore.list],
  );

  const setErrorFor = useCallback(
    (conversationId: string | null, error: PageFailure | null): void => {
      setState((prev) => ({
        ...(prev.conversationId === conversationId ? prev : EMPTY_SHARE_STATE),
        conversationId,
        error,
      }));
    },
    [],
  );

  const share = useCallback((): void => {
    const conversationId = params.conversationId;
    if (conversationId === null) {
      return;
    }
    void (async () => {
      setErrorFor(conversationId, null);
      try {
        const result = await shareMutation.mutateAsync({ conversationId });
        // The event deliberately carries nothing: the share token is the
        // credential and must never reach analytics.
        track("explore_shared");
        const link = `${globalThis.location.origin}/app/explore/s/${result.shareToken}`;
        // Copy before any invalidation round trip: browsers tie clipboard
        // writes to recent user activation, and awaiting refetches first is
        // how a successful share gets reported as a failure. A refused
        // clipboard is not a failed share — the link row says "copy
        // manually" instead. TS types `navigator.clipboard` as always
        // present, but insecure origins and some embedded webviews ship
        // without it, hence the widened read.
        let didCopy = false;
        const clipboard = clipboardOrUndefined();
        if (clipboard !== undefined) {
          try {
            await clipboard.writeText(link);
            didCopy = true;
          } catch {
            didCopy = false;
          }
        }
        mintedBridge.set(conversationId, result.shareToken);
        setState({
          conversationId,
          copied: didCopy,
          showShareLink: true,
          error: null,
        });
        await refresh(conversationId);
        mintedBridge.reconcile(
          conversationId,
          readPersistedToken(conversationId),
        );
      } catch (shareError) {
        setErrorFor(conversationId, pageFailure(shareError));
      }
    })();
  }, [
    mintedBridge,
    params.conversationId,
    readPersistedToken,
    refresh,
    setErrorFor,
    shareMutation,
  ]);

  const revoke = useCallback((): void => {
    const conversationId = params.conversationId;
    if (conversationId === null) {
      return;
    }
    void (async () => {
      setErrorFor(conversationId, null);
      try {
        await revokeMutation.mutateAsync({ conversationId });
        track("explore_share_revoked");
        mintedBridge.clear();
        setState({ ...EMPTY_SHARE_STATE, conversationId });
        await refresh(conversationId);
      } catch (revokeError) {
        setErrorFor(conversationId, pageFailure(revokeError));
      }
    })();
  }, [
    mintedBridge,
    params.conversationId,
    refresh,
    revokeMutation,
    setErrorFor,
  ]);

  return {
    shareLink: exploreShareLink(
      globalThis.location.origin,
      resolveShareToken({
        persisted: params.shareToken,
        minted: activeMintedToken,
      }),
    ),
    showShareLink: active.showShareLink,
    copied: active.copied,
    sharing: shareMutation.isPending,
    revoking: revokeMutation.isPending,
    error: active.error,
    clearError: () => {
      setErrorFor(params.conversationId, null);
    },
    share,
    revoke,
  };
}
