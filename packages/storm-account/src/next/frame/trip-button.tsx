import { useMutation } from "@tanstack/react-query";
import { useTRPC } from "#account/web/trpc.ts";
import { browser } from "./browser.ts";

function onSuccess({ url }: { readonly url: string }): void {
  browser.goTo(url);
}

/** Sends the browser to another site, which then sends it back here. */
function TripButton({
  trip: { mutate, isPending, error },
  to,
  primary = true,
  children,
}: {
  readonly trip: {
    readonly mutate: () => void;
    readonly isPending: boolean;
    readonly error: { readonly message: string } | null;
  };
  readonly to: string;
  readonly primary?: boolean;
  readonly children: string;
}) {
  return (
    <>
      <button
        type="button"
        className={primary ? "accountButton accountPrimary" : "accountButton"}
        aria-disabled={isPending}
        onClick={() => {
          if (!isPending) mutate();
        }}
      >
        {children}
      </button>
      {error === null ? null : (
        <p role="alert">
          Couldn&apos;t reach {to}. {error.message}
        </p>
      )}
    </>
  );
}

/** To Discord, to sign in or to prove a user is theirs. */
export function DiscordButton({
  purpose,
  children,
}: {
  readonly purpose: "sign-in" | "prove";
  readonly children: string;
}) {
  const trpc = useTRPC();
  const trips = {
    "sign-in": useMutation(
      trpc.startDiscordSignIn.mutationOptions({ onSuccess }),
    ),
    prove: useMutation(
      trpc.connections.proveWithDiscord.mutationOptions({ onSuccess }),
    ),
  };
  return (
    <TripButton trip={trips[purpose]} to="Discord">
      {children}
    </TripButton>
  );
}

/** To the forum. A pass for a removal can do nothing else. */
export function ForumButton({
  purpose,
  children,
}: {
  readonly purpose: "sign-in" | "prove" | "remove";
  readonly children: string;
}) {
  const trpc = useTRPC();
  const trips = {
    "sign-in": useMutation(
      trpc.forum.startSignIn.mutationOptions({ onSuccess }),
    ),
    prove: useMutation(trpc.forum.prove.mutationOptions({ onSuccess })),
    remove: useMutation(trpc.forum.startRemoval.mutationOptions({ onSuccess })),
  };
  return (
    <TripButton
      trip={trips[purpose]}
      to="the forum"
      primary={purpose !== "remove"}
    >
      {children}
    </TripButton>
  );
}
