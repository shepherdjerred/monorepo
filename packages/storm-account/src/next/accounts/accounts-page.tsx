import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { browser, type Way } from "#account/next/frame/browser.ts";
import {
  HeaderAccount,
  InGameBlock,
  PagesBlock,
  PlayerBlock,
  Sidebar,
  SignedInBlock,
} from "#account/next/frame/chrome-parts.tsx";
import { Notice, type Message } from "#account/next/frame/notice.tsx";
import { SignIn } from "#account/next/frame/sign-in.tsx";
import { ForumButton } from "#account/next/frame/trip-button.tsx";
import {
  ErrorState,
  LoadingState,
  PageTitle,
} from "#account/next/frame/states.tsx";
import { useTRPC } from "#account/web/trpc.ts";
import { ChangePanel, type Account } from "./change-panel.tsx";
import { SignOutEverywhere } from "./sign-out-everywhere.tsx";
import { useChanges, type Action } from "./use-changes.ts";
import { ContinueOnForum, ForumRemovalPage } from "./forum-removal.tsx";
import { KIND_NAMES, accountText, signedInText } from "./words.ts";

const TITLE = "Connected accounts";
const WHEN = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const WHAT = {
  link: "connected",
  unlink: "removed",
  merge: "moved here from another account",
} as const;

/** This very sign-in made the account, which may surprise its owner. */
function newAccountMessage({ methods }: Account): Message {
  const name = methods.find(({ kind }) => kind === "discord")?.name;
  return {
    title: "This is a new account",
    text: `Discord${name == null ? "" : ` ${name}`} wasn't connected to a player. If you expected your old account, sign out and use the Discord account you connected before. Otherwise, connect Minecraft below.`,
    good: true,
  };
}

function Methods({
  account,
  changing,
  busy,
  onStart,
}: {
  readonly account: Account;
  /** One change at a time, so no other can start meanwhile. */
  readonly changing: boolean;
  readonly busy: boolean;
  readonly onStart: (action: Action) => void;
}) {
  const ways: Way[] = ["minecraft", "discord", "forum"];
  const missing = ways.filter(
    (kind) =>
      browser.ways()?.has(kind) === true &&
      account.methods.every((method) => method.kind !== kind),
  );
  const start = (action: Action) => () => {
    if (!busy) onStart(action);
  };
  return (
    <Panel title="Ways to sign in" flush>
      <ul className="accountRows">
        {account.methods.map(({ kind, name, canUnlink }) => (
          <li key={kind}>
            <div>
              <h3>{KIND_NAMES[kind]}</h3>
              <p>
                {name === null ? "Connected" : `Connected as ${name}`}
                {canUnlink ? "" : ". This is your only way to sign in."}
              </p>
            </div>
            {!changing &&
            canUnlink &&
            (kind !== "forum" || browser.ways()?.has("forum") === true) ? (
              <button
                type="button"
                className="accountButton"
                aria-label={`Remove ${accountText(kind)}`}
                aria-disabled={busy}
                onClick={start({ action: "unlink", kind })}
              >
                Remove
              </button>
            ) : null}
          </li>
        ))}
        {missing.map((kind) => (
          <li key={kind}>
            <div>
              <h3>{KIND_NAMES[kind]}</h3>
              <p>Not connected</p>
            </div>
            {changing ? null : (
              <button
                type="button"
                className="accountButton accountPrimary"
                aria-label={`Connect ${accountText(kind)}`}
                aria-disabled={busy}
                onClick={start({ action: "link", kind })}
              >
                Connect
              </button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function RecentChanges() {
  const trpc = useTRPC();
  const query = useQuery(trpc.connections.recent.queryOptions());
  return (
    <LoadingBlock
      values={{ recent: Loaded.fromQuery(query) }}
      fallback={<LoadingState>Loading recent changes…</LoadingState>}
      renderError={() => (
        <ErrorState onRetry={() => void query.refetch()}>
          Recent changes didn&apos;t load.
        </ErrorState>
      )}
    >
      {({ recent }) => (
        <Panel title="Last 10 changes" flush>
          <ul className="accountRows">
            {recent.map(({ id, at, action, kind }) => (
              <li key={id}>
                <p>
                  {KIND_NAMES[kind]} {WHAT[action]}
                </p>
                <time dateTime={new Date(at * 1000).toISOString()}>
                  {WHEN.format(at * 1000)}
                </time>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </LoadingBlock>
  );
}

function Who({ account }: { readonly account: Account }) {
  const trpc = useTRPC();
  const { data: session } = useQuery(trpc.session.queryOptions());
  const discord = account.methods.find(({ kind }) => kind === "discord");
  return (
    <>
      <HeaderAccount name={session?.playerName ?? "Signed in"} />
      <Sidebar>
        {session == null ? (
          <SignedInBlock
            name={discord?.name ?? "No player yet"}
            detail={signedInText(account.signedInWith)}
          />
        ) : (
          <PlayerBlock session={session} />
        )}
        <PagesBlock />
        <InGameBlock />
      </Sidebar>
    </>
  );
}

export function AccountsPage({ result }: { readonly result: URLSearchParams }) {
  // While the forum can't be used, the other page says so.
  return result.get("connect") === "forum-removal" &&
    browser.ways()?.has("forum") === true ? (
    <ForumRemovalPage />
  ) : (
    <ConnectedAccounts result={result} />
  );
}

function ConnectedAccounts({ result }: { readonly result: URLSearchParams }) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.connections.list.queryOptions(undefined, { refetchInterval: 15_000 }),
  );
  const changes = useChanges(result);
  const { change, message, startOver } = changes;
  return (
    <LoadingBlock
      values={{
        account: Loaded.fromQuery(query),
        pending: Loaded.fromQuery(changes.pending),
      }}
      fallback={<LoadingState>Loading your accounts…</LoadingState>}
      renderError={() => (
        <ErrorState
          onRetry={() => {
            void query.refetch();
            void changes.pending.refetch();
          }}
        >
          Your accounts didn&apos;t load.
        </ErrorState>
      )}
    >
      {({ account }) => {
        if (!account.signedIn)
          return (
            <SignIn
              title={TITLE}
              ended={account.ended}
              message={message}
              // Removing the forum user they signed in with signs them out here.
              action={<ContinueOnForum address={changes.forumNext} />}
            />
          );
        const news =
          message ??
          (change === null && account.startedWithDiscord
            ? newAccountMessage(account)
            : null);
        return (
          <>
            <PageTitle title={TITLE}>
              <p>
                Choose how you sign in to The Storm. Other players and sites
                never see your Discord account.
              </p>
            </PageTitle>
            {news === null ? null : (
              <Notice
                message={news}
                action={
                  changes.forumNotEnough ? (
                    <ForumButton purpose="remove">
                      Remove my forum account
                    </ForumButton>
                  ) : changes.forumRemoved ? (
                    <ContinueOnForum address={changes.forumNext} />
                  ) : startOver === null ? null : (
                    <button
                      type="button"
                      className="accountButton accountPrimary"
                      onClick={startOver}
                    >
                      Start again
                    </button>
                  )
                }
              />
            )}
            {change === null ? null : (
              <ChangePanel
                change={change}
                account={account}
                busy={changes.busy}
                onConfirm={changes.confirm}
                onCancel={changes.cancel}
              />
            )}
            <Methods
              account={account}
              changing={change !== null}
              busy={changes.busy}
              onStart={changes.start}
            />
            <RecentChanges />
            <SignOutEverywhere account={account} onDone={changes.say} />
            <Who account={account} />
          </>
        );
      }}
    </LoadingBlock>
  );
}
