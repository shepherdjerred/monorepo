import { useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import type {
  AccountPreferences,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { TextTabs } from "@shepherdjerred/orange/client/components/text-tabs.tsx";
import {
  applyAppearance,
  getAppearance,
  getDefaultAppearance,
  subscribeAppearance,
  type Appearance,
} from "@shepherdjerred/orange/client/lib/appearance.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import type { SettingsTab } from "@shepherdjerred/orange/client/lib/search-params.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import {
  AccountSection,
  AppearanceSection,
  ReadingPrefsSection,
  SessionsList,
} from "./settings-sections.tsx";

const EmbeddedFilters = queryComponent(
  "settings-filters",
  () => import("./filters-page.tsx"),
);
const EmbeddedNotes = queryComponent(
  "settings-notes",
  () => import("./notes-page.tsx"),
);

const SETTINGS_TABS: readonly {
  readonly value: SettingsTab;
  readonly label: string;
}[] = [
  { value: "general", label: "general" },
  { value: "filters", label: "filters" },
  { value: "notes", label: "notes" },
];

export default function SettingsPage(props: {
  readonly tab: SettingsTab;
  readonly viewer: ViewerState;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const account = props.viewer.authenticated ? props.viewer.account : null;
  const authenticated = account !== null;
  const prefs: AccountPreferences =
    account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;

  const sessionsQuery = useQuery(
    trpc.auth.listSessions.queryOptions(undefined, { enabled: authenticated }),
  );

  const appearance = useSyncExternalStore(
    subscribeAppearance,
    getAppearance,
    getDefaultAppearance,
  );
  const updatePrefs = useMutation(
    trpc.library.updatePreferences.mutationOptions({
      // One at a time, so two quick changes cannot overwrite each other.
      scope: { id: "preferences" },
      onSuccess: () => {
        setStatusMessage("Preferences saved.");
        void queryClient.invalidateQueries({
          queryKey: trpc.auth.me.pathKey(),
        });
      },
      onError: (err) => {
        setStatusMessage(err.message);
      },
    }),
  );

  const syncHn = useMutation(
    trpc.auth.syncHnState.mutationOptions({
      onSuccess: (res) => {
        setStatusMessage(
          `Synced ${String(res.upvotedCount)} upvotes and ${String(res.favoritedCount)} favorites from HN.`,
        );
        void queryClient.invalidateQueries({
          queryKey: trpc.auth.me.pathKey(),
        });
        void queryClient.invalidateQueries({ queryKey: trpc.feeds.pathKey() });
      },
      onError: (err) => {
        setStatusMessage(err.message);
      },
    }),
  );

  const logoutMutation = useMutation(
    trpc.auth.logout.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries();
        void navigate({ to: "/" });
      },
    }),
  );

  const revokeSession = useMutation(
    trpc.auth.revokeSession.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.auth.listSessions.pathKey(),
        });
      },
    }),
  );

  const changeAppearance = (patch: Partial<Appearance>) => {
    applyAppearance({ ...appearance, ...patch });
    if (authenticated) updatePrefs.mutate(patch);
  };

  return (
    <div>
      <PageTitle name="Settings" />
      <h1 className="sr-only">Settings</h1>
      <TextTabs
        label="Settings sections"
        value={props.tab}
        options={SETTINGS_TABS}
        onSelect={(nextTab) => {
          void navigate({
            to: "/settings",
            search: { tab: nextTab === "general" ? undefined : nextTab },
          });
        }}
      />
      {props.tab === "filters" ? (
        <EmbeddedFilters viewer={props.viewer} embedded />
      ) : props.tab === "notes" ? (
        <EmbeddedNotes viewer={props.viewer} embedded />
      ) : (
        <>
          {statusMessage !== null && (
            <div className="hn-banner" role="status">
              <span>{statusMessage}</span>
              <button
                type="button"
                className="hn-btn"
                onClick={() => {
                  setStatusMessage(null);
                }}
              >
                Dismiss
              </button>
            </div>
          )}

          <AppearanceSection
            appearance={appearance}
            onChange={changeAppearance}
          />

          {account === null ? (
            <section className="hn-block">
              <h2>Account</h2>
              <p>
                <Link to="/login">Sign in with Hacker News</Link> to vote,
                reply, and keep notes, saved stories, and settings on every
                device.
              </p>
            </section>
          ) : (
            <>
              <ReadingPrefsSection
                prefs={prefs}
                onUpdatePrefs={(patch) => {
                  updatePrefs.mutate(patch);
                }}
              />

              <AccountSection
                account={account}
                syncPending={syncHn.isPending}
                logoutPending={logoutMutation.isPending}
                onSync={() => {
                  syncHn.mutate();
                }}
                onLogout={() => {
                  logoutMutation.mutate();
                }}
              />

              <section className="hn-block">
                <h2>Signed-in devices</h2>
                <LoadingBlock
                  values={{
                    sessions: Loaded.strict(Loaded.fromQuery(sessionsQuery)),
                  }}
                >
                  {({ sessions }) => (
                    <SessionsList
                      sessions={sessions}
                      onRevoke={(sessionId) => {
                        revokeSession.mutate({ sessionId });
                      }}
                    />
                  )}
                </LoadingBlock>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
