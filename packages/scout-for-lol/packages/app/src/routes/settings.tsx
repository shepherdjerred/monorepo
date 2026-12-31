import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ErrorState } from "@scout-for-lol/design-system/domain/states";
import { RiotAccountsSettings } from "#src/components/settings/riot-accounts.tsx";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  linkCompletion,
  riotLinkMessage,
  riotLinkStartMessage,
  startRiotLink,
  type RiotLinkResult,
} from "#src/lib/riot-link.ts";
import {
  forgetSetupReturn,
  setupReturnPath,
  peekSetupReturn,
} from "#src/lib/onboarding/link-return.ts";

export function AccountSettings() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const callback = params.get("riot");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const arrived = useRef(false);
  // Set when setup started this link: the result belongs there.
  const [setupBack] = useState(() =>
    peekSetupReturn(globalThis.window.sessionStorage, Date.now()),
  );
  const returnToSetup = (result: RiotLinkResult) => {
    if (setupBack === null) return;
    void navigate(setupReturnPath(setupBack.guild, result), { replace: true });
  };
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
        // Compiles only while every kind the server returns is one we know.
        const known: RiotLinkResult = kind;
        const { result, error: problem } = linkCompletion(known);
        if (problem === null) {
          setNotice("Account linked.");
          await refresh();
        } else setError(problem);
        returnToSetup(result);
      },
      onError: async () => {
        setError("Couldn’t link your account. Try linking it again.");
        await refresh();
        returnToSetup("failed");
      },
      onSettled: () => {
        if (setupBack === null) setParams({}, { replace: true });
      },
    }),
  );
  const finishLink = complete.mutate;
  useEffect(() => {
    if (callback === null || arrived.current) return;
    arrived.current = true;
    // Used now, so a later visit doesn't go back to setup.
    forgetSetupReturn(globalThis.window.sessionStorage);
    if (callback === "complete") {
      finishLink();
      return;
    }
    // Riot said no before there was anything to finish.
    if (setupBack !== null) {
      void navigate(
        setupReturnPath(
          setupBack.guild,
          callback === "cancelled" ||
            callback === "expired" ||
            callback === "project-mismatch"
            ? callback
            : "failed",
        ),
        { replace: true },
      );
    }
  }, [callback, finishLink, navigate, setupBack]);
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
      forgetSetupReturn(globalThis.window.sessionStorage);
      setError(null);
      setNotice(null);
    },
    onError: (err) => {
      setError(riotLinkStartMessage(err));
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
            error={error ?? riotLinkMessage(callback)}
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
