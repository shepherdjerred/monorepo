import { useState, type ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import type { Overview } from "#account/web/trpc.ts";
import { browser } from "./browser.ts";
import { InGameBlock, PagesBlock, Sidebar } from "./chrome-parts.tsx";
import { DiscordButton, ForumButton } from "./trip-button.tsx";
import { Notice, type Message } from "./notice.tsx";
import { PageTitle } from "./states.tsx";

/** What `?login=` says about a sign-in that didn't work. */
export const LOGIN_PROBLEMS: ReadonlyMap<string, Message> = new Map(
  Object.entries({
    expired: {
      title: "That didn't work in time",
      text: "The sign-in link has expired or was already used. Start again.",
    },
    cancelled: {
      title: "You cancelled at Discord",
      text: "Nothing has changed.",
    },
    failed: {
      title: "Discord sign-in didn't work",
      text: "Nothing has changed. Try again.",
    },
    busy: {
      title: "Too many people are signing in",
      text: "Nothing has changed. Wait a minute, then try again.",
    },
  }),
);

type Ended = Extract<Overview, { signedIn: false }>["ended"];

const ENDED: Readonly<Record<NonNullable<Ended>, Message>> = {
  linked: {
    title: "You were signed out",
    text: "A new way to sign in was connected to your account. Sign in again to see it.",
  },
  unlinked: {
    title: "You were signed out",
    text: "A way to sign in was removed from your account. Sign in with one that is left.",
  },
  merged: {
    title: "You were signed out",
    text: "Your account was merged with another. Sign in again to see it.",
  },
};

export function SignIn({
  title,
  ended = null,
  message = null,
  action = null,
}: {
  readonly title: string;
  readonly ended?: Ended;
  readonly message?: Message | null;
  /** What to do about the message. */
  readonly action?: ReactNode;
}) {
  const [problem] = useState(() =>
    LOGIN_PROBLEMS.get(new URLSearchParams(location.search).get("login") ?? ""),
  );
  const shown = message ?? problem ?? (ended === null ? null : ENDED[ended]);
  return (
    <>
      <PageTitle title={title}>
        <p>Sign in to continue.</p>
      </PageTitle>
      {shown === null ? null : <Notice message={shown} action={action} />}
      <Panel title="Sign in from Minecraft">
        <div className="accountStack">
          <p>
            Join The Storm, type <code>/settings web</code>, and open the link
            it gives you.
          </p>
          <p>
            On Bedrock Edition it gives you a code instead.{" "}
            <a href="/code">Enter the code</a>
          </p>
        </div>
      </Panel>
      {browser.ways()?.has("discord") === true ? (
        <Panel title="Sign in with Discord">
          <div className="accountStack">
            <p>
              Use the Discord account you connected to your player. A Discord
              account that isn&apos;t connected yet gets a new, empty account.
            </p>
            <DiscordButton purpose="sign-in">
              Sign in with Discord
            </DiscordButton>
          </div>
        </Panel>
      ) : null}
      {browser.ways()?.has("forum") === true ? (
        <Panel title="Sign in with the forum">
          <div className="accountStack">
            <p>
              Use the forum account you connected to your player. A forum
              account that isn&apos;t connected yet gets a new, empty account.
            </p>
            <ForumButton purpose="sign-in">Sign in with the forum</ForumButton>
            <p>
              Did someone else connect your forum account?{" "}
              <a href="/accounts?connect=forum-removal">Remove it</a>
            </p>
          </div>
        </Panel>
      ) : null}
      <Sidebar>
        <PagesBlock />
        <InGameBlock />
      </Sidebar>
    </>
  );
}
