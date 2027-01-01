import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { browser } from "#account/next/frame/browser.ts";
import {
  HeaderAccount,
  InGameBlock,
  PagesBlock,
  PlayerBlock,
  Sidebar,
  SignedInBlock,
} from "#account/next/frame/chrome-parts.tsx";
import { SignIn } from "#account/next/frame/sign-in.tsx";
import {
  ErrorState,
  LoadingState,
  PageTitle,
} from "#account/next/frame/states.tsx";
import { signedInText } from "#account/next/accounts/words.ts";
import { useTRPC, type Session, type Settings } from "#account/web/trpc.ts";
import { CategoryList } from "./category-list.tsx";
import { matchingCategories } from "./filter.ts";
import { SaveBar } from "./save-bar.tsx";
import { SettingRow } from "./setting-row.tsx";
import { useDrafts, usePlayerSettings } from "./use-save.ts";

const TITLE = "Player settings";

/** The header's Search link leads here, from this page or another. */
function focusFromLink(field: HTMLInputElement) {
  const focus = () => {
    if (location.hash === "#settings-search") field.focus();
  };
  focus();
  addEventListener("hashchange", focus);
  return () => {
    removeEventListener("hashchange", focus);
  };
}

function SearchField({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <search className="accountSearch">
      <label htmlFor="settings-search">Search settings</label>
      <input
        ref={focusFromLink}
        id="settings-search"
        type="search"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
      />
    </search>
  );
}

function SettingsList({
  settings,
  session,
  save,
}: {
  readonly settings: Settings;
  readonly session: Session;
  readonly save: ReturnType<typeof usePlayerSettings>["save"];
}) {
  const drafts = useDrafts(settings, save, session.playerId);
  const [search, setSearch] = useState("");
  const categories = matchingCategories(settings.categories, search);
  const found = categories.flatMap((category) => category.settings).length;
  return (
    <>
      <PageTitle
        title={TITLE}
        action={<SearchField value={search} onChange={setSearch} />}
      >
        <p>
          Change what you like, then save. We&apos;ll tell you once Minecraft
          has them.
        </p>
      </PageTitle>
      <p className="stormVisuallyHidden" role="status">
        {search.trim() === ""
          ? ""
          : `${String(found)} ${found === 1 ? "setting" : "settings"} found`}
      </p>
      {found === 0 ? (
        <Panel>
          <p>No settings match “{search}”.</p>
        </Panel>
      ) : null}
      <form
        className="accountSettings"
        onSubmit={(event) => {
          event.preventDefault();
          if (drafts.unsaved > 0 && !save.isPending) drafts.save();
        }}
      >
        {categories.map((category) => (
          <Panel
            key={category.id}
            id={category.id}
            title={category.label}
            flush
          >
            {category.settings.map((setting) => {
              const current = settings.settings[setting.key];
              return (
                <SettingRow
                  key={setting.key}
                  setting={setting}
                  unavailable={
                    current?.status === "available"
                      ? null
                      : (current?.reason ?? "You can't change this right now.")
                  }
                  value={drafts.valueOf(setting.key) ?? setting.default}
                  state={drafts.stateOf(setting.key)}
                  onChange={(value) => {
                    drafts.change(setting.key, value);
                  }}
                />
              );
            })}
          </Panel>
        ))}
        <SaveBar
          drafts={drafts}
          saving={save.isPending}
          failed={save.isError}
        />
      </form>
      <Sidebar>
        <PlayerBlock session={session} />
        <PagesBlock />
        {categories.length === 0 ? null : (
          <CategoryList categories={categories} />
        )}
        <InGameBlock />
      </Sidebar>
    </>
  );
}

function NotSynced({ session }: { readonly session: Session }) {
  return (
    <>
      <PageTitle title={TITLE}>
        <p>Join The Storm once to see your settings here.</p>
      </PageTitle>
      <Sidebar>
        <PlayerBlock session={session} />
        <PagesBlock />
      </Sidebar>
    </>
  );
}

function PlayerSettings({ session }: { readonly session: Session }) {
  const { query, save } = usePlayerSettings(session.playerId);
  if (
    query.error?.data?.code === "UNAUTHORIZED" ||
    save.error?.data?.code === "UNAUTHORIZED"
  )
    return <SignIn title={TITLE} />;
  return (
    <>
      <HeaderAccount name={session.playerName ?? "Signed in"} />
      <LoadingBlock
        values={{ settings: Loaded.fromQuery(query) }}
        fallback={<LoadingState>Loading your settings…</LoadingState>}
        renderError={() => (
          <ErrorState onRetry={() => void query.refetch()}>
            Your settings didn&apos;t load.
          </ErrorState>
        )}
      >
        {({ settings }, meta) => (
          <>
            {meta.errors.length === 0 ? null : (
              <Panel>
                <p role="status">
                  Couldn&apos;t refresh. These are your last settings.
                </p>
              </Panel>
            )}
            {settings.synced ? (
              <SettingsList settings={settings} session={session} save={save} />
            ) : (
              <NotSynced session={session} />
            )}
          </>
        )}
      </LoadingBlock>
    </>
  );
}

/** Signed out, or signed in with a Discord user that has no player. */
function NoPlayer() {
  const trpc = useTRPC();
  const query = useQuery(trpc.connections.list.queryOptions());
  return (
    <LoadingBlock
      values={{ account: Loaded.fromQuery(query) }}
      fallback={<LoadingState>Checking who you are…</LoadingState>}
      renderError={() => (
        <ErrorState onRetry={() => void query.refetch()}>
          The page didn&apos;t load.
        </ErrorState>
      )}
    >
      {({ account }) =>
        account.signedIn ? (
          <>
            <HeaderAccount name="Signed in" />
            <PageTitle title={TITLE}>
              <p>
                <a href="/accounts">Connect your Minecraft player</a> to change
                your settings here.
              </p>
            </PageTitle>
            <Sidebar>
              <SignedInBlock
                name="No player yet"
                detail={signedInText(account.signedInWith)}
              />
              <PagesBlock />
            </Sidebar>
          </>
        ) : (
          <SignIn title={TITLE} ended={account.ended} />
        )
      }
    </LoadingBlock>
  );
}

export function SettingsPage() {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.session.queryOptions(undefined, { refetchInterval: 15_000 }),
  );
  return (
    <LoadingBlock
      values={{ session: Loaded.fromQuery(query) }}
      fallback={<LoadingState>Checking who you are…</LoadingState>}
      renderError={() => (
        <ErrorState onRetry={() => void query.refetch()}>
          The page didn&apos;t load.
        </ErrorState>
      )}
    >
      {({ session }) =>
        session === null ? (
          browser.ways() === null ? (
            <SignIn title={TITLE} />
          ) : (
            <NoPlayer />
          )
        ) : (
          <PlayerSettings key={session.playerId} session={session} />
        )
      }
    </LoadingBlock>
  );
}
