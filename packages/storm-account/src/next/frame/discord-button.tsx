import { useMutation } from "@tanstack/react-query";
import { useTRPC } from "#account/web/trpc.ts";
import { browser } from "./browser.ts";

function onSuccess({ url }: { readonly url: string }): void {
  browser.goTo(url);
}

/** Sends the browser to Discord, to sign in or to prove a user is theirs. */
export function DiscordButton({
  purpose,
  children,
}: {
  readonly purpose: "sign-in" | "prove";
  readonly children: string;
}) {
  const trpc = useTRPC();
  const signIn = useMutation(
    trpc.startDiscordSignIn.mutationOptions({ onSuccess }),
  );
  const prove = useMutation(
    trpc.connections.proveWithDiscord.mutationOptions({ onSuccess }),
  );
  const { mutate, isPending, error } = purpose === "sign-in" ? signIn : prove;
  return (
    <>
      <button
        type="button"
        className="accountButton accountPrimary"
        aria-disabled={isPending}
        onClick={() => {
          if (!isPending) mutate();
        }}
      >
        {children}
      </button>
      {error === null ? null : (
        <p role="alert">Couldn&apos;t reach Discord. {error.message}</p>
      )}
    </>
  );
}
