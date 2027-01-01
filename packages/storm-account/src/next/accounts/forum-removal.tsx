import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { browser } from "#account/next/frame/browser.ts";
import {
  InGameBlock,
  PagesBlock,
  Sidebar,
} from "#account/next/frame/chrome-parts.tsx";
import { Notice, type Message } from "#account/next/frame/notice.tsx";
import {
  ErrorState,
  LoadingState,
  PageTitle,
} from "#account/next/frame/states.tsx";
import { useTRPC, type ForumRemoval } from "#account/web/trpc.ts";
import { ForumUser } from "./forum-user.tsx";
import { explainRemoval, removalOutcome } from "./words.ts";

/** Sends the browser to the forum for a new pass, which only removes. */
export function StartForumRemoval() {
  const trpc = useTRPC();
  const { mutate, isPending, error } = useMutation(
    trpc.forum.startRemoval.mutationOptions({
      onSuccess: ({ url }) => {
        browser.goTo(url);
      },
    }),
  );
  return (
    <>
      <button
        type="button"
        className="accountButton"
        aria-disabled={isPending}
        onClick={() => {
          if (!isPending) mutate();
        }}
      >
        Remove my forum account
      </button>
      {error === null ? null : (
        <p role="alert">Couldn&apos;t reach the forum. {error.message}</p>
      )}
    </>
  );
}

function Confirmation({
  removal,
  onDone,
}: {
  readonly removal: ForumRemoval;
  readonly onDone: (message: Message | null, next?: string | null) => void;
}) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const settle = { onSettled: () => client.invalidateQueries() };
  const close = () => {
    client.setQueryData(trpc.forum.removal.queryKey(), null);
  };
  const confirm = useMutation(
    trpc.forum.confirmRemoval.mutationOptions({
      ...settle,
      onSuccess: ({ status, next }) => {
        onDone(removalOutcome(status), next);
        if (status !== "changed") close();
        if (next !== null) browser.goTo(next);
      },
    }),
  );
  const cancel = useMutation(
    trpc.forum.cancelRemoval.mutationOptions({
      ...settle,
      onSuccess: () => {
        onDone({
          title: "Cancelled",
          text: "Nothing has changed.",
          good: true,
        });
        close();
      },
    }),
  );
  const busy = confirm.isPending || cancel.isPending;
  const { title, lines } = explainRemoval(removal);
  const canRemove = removal.outcome === "remove";
  return (
    <Panel title={title}>
      <div className="accountStack">
        <ForumUser name={removal.username} number={removal.userNumber} />
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {confirm.isError || cancel.isError ? (
          <p role="alert">That didn&apos;t work. Try again.</p>
        ) : null}
        <div className="accountActions">
          {canRemove ? (
            <button
              type="button"
              className="accountButton accountPrimary"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) confirm.mutate({ id: removal.id });
              }}
            >
              Remove forum account
            </button>
          ) : null}
          <button
            type="button"
            className="accountButton"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) cancel.mutate();
            }}
          >
            {canRemove ? "Cancel" : "Close"}
          </button>
        </div>
      </div>
    </Panel>
  );
}

/**
 * Where the forum sends someone who takes their forum user off a Storm account.
 * It works without being signed in here.
 */
export function ForumRemovalPage() {
  const trpc = useTRPC();
  const query = useQuery(trpc.forum.removal.queryOptions());
  const [message, setMessage] = useState<Message | null>(null);
  const [next, setNext] = useState<string | null>(null);
  return (
    <>
      <PageTitle title="Remove a forum account">
        <p>
          <a href="/accounts">Go to connected accounts</a>
        </p>
      </PageTitle>
      {message === null ? null : (
        <Notice
          message={message}
          action={
            next === null ? undefined : (
              <a className="accountButton accountPrimary" href={next}>
                Continue on the forum
              </a>
            )
          }
        />
      )}
      <LoadingBlock
        values={{ removal: Loaded.fromQuery(query) }}
        fallback={<LoadingState>Loading…</LoadingState>}
        renderError={() => (
          <ErrorState onRetry={() => void query.refetch()}>
            This didn&apos;t load.
          </ErrorState>
        )}
      >
        {({ removal }) =>
          removal === null ? (
            message === null ? (
              <Notice
                message={{
                  title: "Show which forum account is yours",
                  text: "The forum asks for your forum password, then sends you back here to confirm. If you never set one, reset it by email on the forum first. If you started this before, it ran out of time, and nothing has changed.",
                  good: true,
                }}
                action={<StartForumRemoval />}
              />
            ) : null
          ) : (
            <Confirmation
              removal={removal}
              onDone={(outcome, url = null) => {
                setMessage(outcome);
                setNext(url);
              }}
            />
          )
        }
      </LoadingBlock>
      <Sidebar>
        <PagesBlock />
        <InGameBlock />
      </Sidebar>
    </>
  );
}
