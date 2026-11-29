import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ErrorState } from "@scout-for-lol/design-system/domain/states";
import { z } from "zod";
import { RiotAccountsSettings } from "#src/components/settings/riot-accounts.tsx";
import { readCsrfCookie, useTRPC } from "#src/lib/query/trpc.ts";

const StartSchema = z.object({ authorizeUrl: z.url() });
const ErrorSchema = z.object({ message: z.string() });
const CALLBACK_MESSAGES: Readonly<Record<string, string>> = {
  cancelled: "Riot sign-in was cancelled.",
  expired: "Sign-in expired. Try linking your account again.",
  failed: "Couldn’t link your Riot account. Try again.",
  "project-mismatch": "We couldn’t link this account.",
};

class RiotLinkRejection extends Error {}

async function startRiotLink(): Promise<void> {
  const response = await fetch("/api/auth/riot/start", {
    method: "POST",
    credentials: "include",
    headers: { "X-CSRF-Token": readCsrfCookie() ?? "" },
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const parsed = ErrorSchema.safeParse(body);
    throw new RiotLinkRejection(
      parsed.success
        ? parsed.data.message
        : "Couldn’t start Riot sign-in. Try again.",
    );
  }
  const { authorizeUrl } = StartSchema.parse(body);
  if (new URL(authorizeUrl).origin !== "https://auth.riotgames.com") {
    throw new Error("Couldn’t start Riot sign-in. Try again.");
  }
  globalThis.location.assign(authorizeUrl);
}

export function AccountSettings() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const callback = params.get("riot");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const finishing = useRef(false);
  const accounts = useQuery(trpc.riotAccount.list.queryOptions());
  const refresh = () => {
    return queryClient.invalidateQueries({
      queryKey: trpc.riotAccount.list.queryKey(),
    });
  };
  const complete = useMutation(
    trpc.riotAccount.completeLink.mutationOptions({
      retry: false,
      onSuccess: async ({ kind }) => {
        if (kind === "linked") {
          setNotice("Account linked.");
          await refresh();
        } else
          setError(
            kind === "account-conflict"
              ? "This Riot account is linked to another Discord account."
              : (CALLBACK_MESSAGES["expired"] ?? null),
          );
      },
      onError: async () => {
        setError("Couldn’t link your account. Try linking it again.");
        await refresh();
      },
      onSettled: () => {
        setParams({}, { replace: true });
      },
    }),
  );
  const finishLink = complete.mutate;
  useEffect(() => {
    if (callback === "complete" && !finishing.current) {
      finishing.current = true;
      finishLink();
    }
  }, [callback, finishLink]);
  const toggle = useMutation(
    trpc.riotAccount.setMatchNotifications.mutationOptions({
      retry: false,
      onSuccess: async ({ enabled }) => {
        setError(null);
        setNotice(
          enabled ? "Match notifications on." : "Match notifications off.",
        );
        await refresh();
      },
      onError: () => {
        setError("Couldn’t save your preference. Try again.");
      },
    }),
  );

  const beginLink = useMutation({
    // Starting OAuth may allocate a one-time flow, so every attempt is user initiated.
    mutationFn: startRiotLink,
    retry: false,
    networkMode: "always",
    onMutate: () => {
      setError(null);
      setNotice(null);
    },
    onError: (err) => {
      setError(
        err instanceof RiotLinkRejection
          ? err.message
          : "Couldn’t start Riot sign-in. Try again.",
      );
    },
  });

  return (
    <div className="mx-auto max-w-2xl space-y-8 px-6 py-10">
      <h1 className="text-2xl font-semibold">Privacy settings</h1>
      <LoadingBlock
        values={{ accounts: Loaded.strict(Loaded.fromQuery(accounts)) }}
        renderError={() => (
          <ErrorState
            title="Couldn’t load your accounts"
            message="Try again to access your privacy settings."
            onRetry={() => {
              void accounts.refetch();
            }}
          />
        )}
      >
        {({ accounts: data }) => (
          <RiotAccountsSettings
            data={data}
            linking={beginLink.isPending || complete.isPending}
            savingPuuid={toggle.isPending ? toggle.variables.puuid : null}
            notice={notice}
            error={
              error ??
              (callback === null ? null : (CALLBACK_MESSAGES[callback] ?? null))
            }
            onLink={() => {
              beginLink.mutate();
            }}
            onSetEnabled={(account, enabled) => {
              toggle.mutate({ puuid: account.puuid, enabled });
            }}
          />
        )}
      </LoadingBlock>
    </div>
  );
}
