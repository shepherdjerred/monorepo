import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  DEFAULT_ACCOUNT_PREFERENCES,
  type AccountPreferences,
  type ThemePreference,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { applyThemePreference } from "@shepherdjerred/orange/client/lib/theme.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import {
  AccountSection,
  AppearanceSection,
  ReadingPrefsSection,
  SessionsList,
} from "./settings-sections.tsx";

export function SettingsPage(props: {
  readonly viewer: ViewerState | undefined;
  readonly theme: ThemePreference;
  readonly onThemeChange: (next: ThemePreference) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const account =
    props.viewer?.authenticated === true ? props.viewer.account : null;
  const authenticated = account !== null;
  const prefs: AccountPreferences =
    account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;

  const sessionsQuery = useQuery(
    trpc.auth.listSessions.queryOptions(undefined, { enabled: authenticated }),
  );

  const updatePrefs = useMutation(
    trpc.library.updatePreferences.mutationOptions({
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

  const handleThemeSelect = (next: ThemePreference) => {
    applyThemePreference(next);
    props.onThemeChange(next);
    if (authenticated) {
      updatePrefs.mutate({ theme: next });
    }
  };

  return (
    <div>
      <h1 className="sr-only">Settings</h1>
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
        theme={props.theme}
        onSelectTheme={handleThemeSelect}
      />

      {account === null ? (
        <section className="hn-section-card">
          <h2>Account</h2>
          <p style={{ fontSize: "12.5px", margin: "0 0 8px" }}>
            <Link to="/login">Sign in with Hacker News</Link> to sync user
            notes, read history, bookmarks, mute filters, and HN upvotes across
            devices.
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

          <section className="hn-section-card">
            <h2>Active Sessions</h2>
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
    </div>
  );
}
