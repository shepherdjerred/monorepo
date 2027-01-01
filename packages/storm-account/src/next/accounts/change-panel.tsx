import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { browser } from "#account/next/frame/browser.ts";
import {
  DiscordButton,
  ForumButton,
} from "#account/next/frame/trip-button.tsx";
import type { Overview, PendingChange } from "#account/web/trpc.ts";
import { ForumUser } from "./forum-user.tsx";
import { KIND_NAMES, accountText, explain, type Kind } from "./words.ts";

export type Account = Extract<Overview, { signedIn: true }>;

const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** How someone shows that a player, a Discord user or a forum user is theirs. */
function Proof({
  kind,
  name,
  joining = false,
}: {
  readonly kind: Kind;
  readonly name?: string;
  /** A sign-in on the forum may be waiting for this change. */
  readonly joining?: boolean;
}) {
  switch (kind) {
    case "minecraft":
      return (
        <>
          <p>
            In Minecraft{name === undefined ? "" : `, as ${name}`}, type{" "}
            <code>/connect</code> and open the link in this browser. On Bedrock
            Edition it gives you a code instead.{" "}
            <a href="/connect/code">Enter the code</a>
          </p>
          <p>Never use or share a link or code you didn&apos;t ask for.</p>
        </>
      );
    case "discord":
      return browser.ways()?.has("discord") === true ? (
        <DiscordButton purpose="prove">Check with Discord</DiscordButton>
      ) : (
        <p>Discord can&apos;t be used right now.</p>
      );
    case "forum":
      return browser.ways()?.has("forum") === true ? (
        <>
          <ForumButton purpose="prove">Check with the forum</ForumButton>
          {joining ? (
            <p>
              Did you come here while signing in to the forum? Go back to that
              page and continue there instead.
            </p>
          ) : null}
        </>
      ) : (
        <p>The forum can&apos;t be used right now.</p>
      );
  }
}

function Step({
  title,
  done,
  children,
}: {
  readonly title: string;
  readonly done: boolean;
  readonly children: ReactNode;
}) {
  return (
    <li>
      <h3>
        {title}
        {done ? <span className="accountDone"> Done</span> : null}
      </h3>
      {done ? null : <div className="accountStack">{children}</div>}
    </li>
  );
}

function Steps({
  change,
  account,
}: {
  readonly change: PendingChange;
  readonly account: Account;
}) {
  // The forum is only enough for an account with nothing else, or for itself.
  const forumCounts =
    account.methods.length === 1 ||
    (change.action === "unlink" && change.kind === "forum");
  const own = account.methods.filter(
    ({ kind }) =>
      browser.ways()?.has(kind) === true && (kind !== "forum" || forumCounts),
  );
  return (
    <ol className="accountSteps">
      <Step
        title="Show that this account is yours"
        done={!change.needs.includes("own")}
      >
        {own.length > 1 ? <p>Do one of these.</p> : null}
        {own.map(({ kind, name }) => (
          <Proof key={kind} kind={kind} {...(name === null ? {} : { name })} />
        ))}
      </Step>
      {change.action === "link" ? (
        <Step
          title={`Show that the ${change.kind === "forum" ? "forum" : KIND_NAMES[change.kind]} account is yours`}
          done={!change.needs.includes("added")}
        >
          <Proof kind={change.kind} joining />
        </Step>
      ) : null}
    </ol>
  );
}

/** The forum user a change is about, once they were proven. */
function ProvenForumUser({
  preview,
}: {
  readonly preview: PendingChange["preview"];
}) {
  const methods = preview === null ? [] : [...preview.yours, ...preview.theirs];
  const forum = methods.find(({ kind }) => kind === "forum");
  return forum?.name == null || forum.userNumber === undefined ? null : (
    <ForumUser name={forum.name} number={forum.userNumber} />
  );
}

/** Starting a change, and coming back from a link, both lead to its panel. */
function focusOnArrival(panel: HTMLDivElement | null) {
  panel?.focus();
}

/** The change under way: what is still needed, then what it would do. */
export function ChangePanel({
  change,
  account,
  busy,
  onConfirm,
  onCancel,
}: {
  readonly change: PendingChange;
  readonly account: Account;
  readonly busy: boolean;
  readonly onConfirm: (previewId: string) => void;
  readonly onCancel: () => void;
}) {
  const { preview, kind } = change;
  const plan =
    preview === null ? null : explain(preview, kind, account.signedInWith);
  const verb = change.action === "link" ? "Connect" : "Remove";
  return (
    <div
      ref={focusOnArrival}
      tabIndex={-1}
      role="group"
      aria-label={`${verb} ${accountText(kind)}`}
      className="accountChange"
    >
      <Panel title={plan?.title ?? `${verb} ${accountText(kind)}`}>
        <div className="accountStack">
          <ProvenForumUser preview={preview} />
          {plan === null ? (
            <>
              <Steps change={change} account={account} />
              <p className="accountMuted">
                Nothing changes until you confirm. Finish before{" "}
                {TIME.format(change.expiresAt * 1000)}.
              </p>
            </>
          ) : (
            plan.lines.map((line) => <p key={line}>{line}</p>)
          )}
          <div className="accountActions">
            {preview === null || plan?.confirm == null ? null : (
              <button
                type="button"
                className="accountButton accountPrimary"
                aria-disabled={busy}
                onClick={() => {
                  if (!busy) onConfirm(preview.id);
                }}
              >
                {plan.confirm}
              </button>
            )}
            <button
              type="button"
              className="accountButton"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) onCancel();
              }}
            >
              {plan?.confirm === null ? "Close" : "Cancel"}
            </button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
