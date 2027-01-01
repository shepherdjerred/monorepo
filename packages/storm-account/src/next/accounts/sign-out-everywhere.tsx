import { useId, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Panel } from "@shepherdjerred/storm-theme/react";
import type { Message } from "#account/next/frame/notice.tsx";
import { useTRPC } from "#account/web/trpc.ts";
import type { Account } from "./change-panel.tsx";
import { SIGNED_OUT, SIGN_OUT } from "./words.ts";

export function SignOutEverywhere({
  account: { methods, signedInWith },
  onDone,
}: {
  readonly account: Account;
  /** Gets null if the page already says why this browser was signed out. */
  readonly onDone: (message: Message | null) => void;
}) {
  const words =
    SIGN_OUT[
      signedInWith === "forum" && methods.length > 1
        ? "only-forum"
        : signedInWith === "minecraft" ||
            methods.every(({ kind }) => kind !== "minecraft")
          ? "everywhere"
          : "all-but-minecraft"
    ];
  const trpc = useTRPC();
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const signOut = useMutation(
    trpc.connections.signOutEverywhere.mutationOptions({
      onSuccess: ({ status, ended }) => {
        onDone(ended === null ? SIGNED_OUT[status] : null);
      },
      onSettled: () => client.invalidateQueries(),
    }),
  );
  return (
    <Panel title={words.name}>
      <div className="accountStack">
        <p>{words.text}</p>
        {signOut.isError ? (
          <p role="alert">That didn&apos;t work. Try again.</p>
        ) : null}
        <button
          type="button"
          className="accountButton"
          onClick={() => {
            dialog.current?.showModal();
          }}
        >
          {words.name}
        </button>
      </div>
      <dialog ref={dialog} className="accountDialog" aria-labelledby={title}>
        <h2 id={title}>{words.name}?</h2>
        <p>{words.ask}</p>
        {/* The first button gets the focus, so the safe one is first. */}
        <form method="dialog" className="accountActions">
          <button type="submit" className="accountButton">
            Cancel
          </button>
          <button
            type="submit"
            className="accountButton accountPrimary"
            onClick={() => {
              signOut.mutate();
            }}
          >
            {words.name}
          </button>
        </form>
      </dialog>
    </Panel>
  );
}
