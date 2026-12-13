import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { inferRouterOutputs } from "@trpc/server";
import type { AccountRouter } from "#account/server/rpc.ts";
import mark from "@shepherdjerred/storm-theme/brand.svg";
import { SettingRow, statusText } from "./setting-row.tsx";
import { useTRPC } from "./trpc.ts";

type Outputs = inferRouterOutputs<AccountRouter>;
type Session = NonNullable<Outputs["session"]>;
export type Settings = Outputs["settings"];

function RequestError({ retry }: { retry: () => void }) {
  return (
    <div className="notice" role="alert">
      <p>Could not load Storm Account.</p>
      <button type="button" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

function SignIn() {
  return (
    <div className="notice">
      <h2>Sign in from Minecraft</h2>
      <p>
        Run <code>/settings web</code> in Minecraft and open the link it gives
        you.
      </p>
    </div>
  );
}

function AccountSettings({ session }: { session: Session }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const [edited, setEdited] = useState<string>();
  const input = { playerId: session.playerId };
  const options = trpc.settings.queryOptions(input, { refetchInterval: 5000 });
  const query = useQuery(options);
  const change = useMutation(
    trpc.change.mutationOptions({
      onMutate: async () =>
        client.cancelQueries({ queryKey: options.queryKey }),
      onSuccess: ({ id }, { key, value }) => {
        client.setQueryData(options.queryKey, (prior) =>
          prior === undefined
            ? prior
            : {
                ...prior,
                changes: {
                  ...prior.changes,
                  [key]: { id, value, result: null },
                },
              },
        );
        setEdited(key);
      },
      onSettled: async () =>
        client.invalidateQueries({ queryKey: options.queryKey }),
    }),
  );

  if (
    query.error?.data?.code === "UNAUTHORIZED" ||
    change.error?.data?.code === "UNAUTHORIZED"
  ) {
    return <SignIn />;
  }

  return (
    <>
      <div className="identity">
        <span>{session.playerName ?? "Minecraft account connected"}</span>
        <form method="post" action="/logout">
          <button type="submit" className="quiet">
            Sign out
          </button>
        </form>
      </div>
      <LoadingBlock
        values={{ settings: Loaded.fromQuery(query) }}
        fallback={<p className="notice">Loading your settings…</p>}
        renderError={() => <RequestError retry={() => void query.refetch()} />}
      >
        {({ settings }, meta) => (
          <>
            {meta.errors.length > 0 && (
              <p className="notice" role="status">
                Could not refresh. Showing your last settings.
              </p>
            )}
            {!settings.synced && (
              <p className="notice">
                Join The Storm to sync your Minecraft settings here.
              </p>
            )}
            <div className="visually-hidden" role="status">
              {edited === undefined
                ? ""
                : settings.categories
                    .flatMap((category) => category.settings)
                    .filter((setting) => setting.key === edited)
                    .map(
                      (setting) =>
                        `${setting.label}. ${statusText(settings.changes[edited])}`,
                    )
                    .join("")}
            </div>
            {settings.synced &&
              settings.categories.map((category) => (
                <section
                  key={category.id}
                  aria-labelledby={`group-${category.id}`}
                  className="settings-group"
                >
                  <h2 id={`group-${category.id}`}>{category.label}</h2>
                  {category.settings.map((setting) => (
                    <SettingRow
                      key={setting.key}
                      setting={setting}
                      current={settings.settings[setting.key]}
                      latest={settings.changes[setting.key]}
                      saving={
                        change.isPending && change.variables.key === setting.key
                      }
                      error={
                        change.isError && change.variables.key === setting.key
                          ? change.error.message
                          : null
                      }
                      save={async (value) => {
                        try {
                          await change.mutateAsync({
                            ...input,
                            key: setting.key,
                            value,
                          });
                          return true;
                        } catch {
                          return false;
                        }
                      }}
                    />
                  ))}
                </section>
              ))}
          </>
        )}
      </LoadingBlock>
    </>
  );
}

export function SettingsPage() {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.session.queryOptions(undefined, { refetchInterval: 15_000 }),
  );
  const expired =
    new URLSearchParams(location.search).get("login") === "expired";
  return (
    <>
      <header className="masthead">
        <a href="https://ts-mc.net/">
          <img src={mark} width="36" height="36" alt="" />
          The Storm
        </a>
      </header>
      <main>
        <h1>Player settings</h1>
        {expired && (
          <p className="notice" role="alert">
            This sign-in link has expired or was already used.
          </p>
        )}
        <LoadingBlock
          values={{ session: Loaded.fromQuery(query) }}
          fallback={<p className="notice">Checking your session…</p>}
          renderError={() => (
            <RequestError retry={() => void query.refetch()} />
          )}
        >
          {({ session }, meta) =>
            session === null ? (
              <SignIn />
            ) : (
              <>
                {meta.errors.length > 0 && (
                  <p className="notice" role="status">
                    Could not refresh your session.
                  </p>
                )}
                <AccountSettings key={session.playerId} session={session} />
              </>
            )
          }
        </LoadingBlock>
      </main>
    </>
  );
}
