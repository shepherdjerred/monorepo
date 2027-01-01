import { useState } from "react";
import {
  hashKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { LOGIN_PROBLEMS } from "#account/next/frame/sign-in.tsx";
import { browser, type Way } from "#account/next/frame/browser.ts";
import type { Message } from "#account/next/frame/notice.tsx";
import { trpcClient, useTRPC } from "#account/web/trpc.ts";
import {
  CONNECT_RESULTS,
  FORUM_OFF,
  LAPSED,
  START_PROBLEMS,
  outcomeOf,
} from "./words.ts";

const FAILED: Message = {
  title: "That didn't work",
  text: "The site couldn't finish. Look below to see what your account has now.",
};

export type Action = { action: "link" | "unlink"; kind: Way };

/**
 * Starting, confirming and cancelling a change, and what to say about it.
 * `result` is what the address said about the step that led back here.
 */
export function useChanges(result: URLSearchParams) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const [message, setMessage] = useState<Message | null>(() => {
    const connect = result.get("connect") ?? "";
    // Anyone can open such an address by hand, also while the forum is off.
    if (
      ["forum", "forum-removal"].includes(connect) &&
      browser.ways()?.has("forum") !== true
    )
      return FORUM_OFF;
    return (
      CONNECT_RESULTS.get(connect) ??
      LOGIN_PROBLEMS.get(result.get("login") ?? "") ??
      null
    );
  });
  const [different, setDifferent] = useState(
    result.get("connect") === "different",
  );
  const [forumNotEnough, setForumNotEnough] = useState(
    message !== FORUM_OFF && result.get("connect") === "forum",
  );
  const [forumRemoved, setForumRemoved] = useState(false);
  const say = (next: Message | null) => {
    setMessage(next);
    setDifferent(false);
    setForumNotEnough(false);
    setForumRemoved(false);
  };
  const options = trpc.connections.pending.queryOptions();
  const pending = useQuery({
    queryKey: options.queryKey,
    queryFn: async () => {
      const now = await trpcClient.connections.pending.query();
      // Closing it here clears the shown change first, so this one was closed in
      // another tab. It may have been finished there: read the account again.
      const shown = client.getQueryData(options.queryKey);
      if (shown != null && now === null) {
        say(LAPSED);
        await client.invalidateQueries({
          predicate: ({ queryHash }) => queryHash !== hashKey(options.queryKey),
        });
      }
      return now;
    },
    // A link from the game opens in another tab of this browser.
    refetchInterval: 5000,
  });
  const change = pending.data ?? null;
  const close = () => {
    client.setQueryData(options.queryKey, null);
  };
  const settle = {
    onError: () => {
      say(FAILED);
    },
    onSettled: () => client.invalidateQueries(),
  };
  const onStarted = ({ status }: { status: string }) => {
    say(START_PROBLEMS.get(status) ?? null);
  };
  const link = useMutation(
    trpc.connections.startLink.mutationOptions({
      ...settle,
      onSuccess: onStarted,
    }),
  );
  const unlink = useMutation(
    trpc.connections.startUnlink.mutationOptions({
      ...settle,
      onSuccess: onStarted,
    }),
  );
  // The forum has procedures of its own, because it has a switch of its own.
  const linkForum = useMutation(
    trpc.forum.startLink.mutationOptions({ ...settle, onSuccess: onStarted }),
  );
  const unlinkForum = useMutation(
    trpc.forum.startUnlink.mutationOptions({ ...settle, onSuccess: onStarted }),
  );
  const confirm = useMutation(
    trpc.connections.confirm.mutationOptions({
      ...settle,
      onSuccess: ({ status }) => {
        if (change !== null) say(outcomeOf(status, change.kind));
        setForumRemoved(status === "unlinked" && change?.kind === "forum");
        if (status !== "changed") close();
      },
    }),
  );
  const cancel = useMutation(
    trpc.connections.cancel.mutationOptions({
      ...settle,
      onSuccess: () => {
        say(null);
        close();
      },
    }),
  );

  const start = ({ action, kind }: Action) => {
    if (kind === "forum")
      (action === "link" ? linkForum : unlinkForum).mutate();
    else (action === "link" ? link : unlink).mutate({ kind });
  };
  return {
    pending,
    change,
    message,
    forumNotEnough,
    forumRemoved,
    /** Where to go after removing a forum user, to sign out browsers there. */
    forumNext: forumRemoved ? browser.forumSignOut() : null,
    say,
    busy: [link, unlink, linkForum, unlinkForum, confirm, cancel].some(
      ({ isPending }) => isPending,
    ),
    start,
    confirm: (previewId: string) => {
      confirm.mutate({ previewId });
    },
    cancel: () => {
      cancel.mutate();
    },
    /** Begins the same change afresh, after proof of a different account. */
    startOver:
      different && change !== null
        ? () => {
            start(change);
          }
        : null,
  };
}
