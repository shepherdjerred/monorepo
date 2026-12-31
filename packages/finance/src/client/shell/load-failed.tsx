import { problemOf } from "@shepherdjerred/finance/client/trpc.ts";
import type { LoadedErrors } from "@shepherdjerred/loaded";
import { useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";

/** Nothing could be shown. Says why, and offers another try. */
export function LoadFailed({ errors }: { readonly errors: LoadedErrors }) {
  const queryClient = useQueryClient();
  return (
    <div className="failed" role="alert">
      <h2>Finance could not load this</h2>
      <p className="soft">{problemOf(errors[0].error)}</p>
      <button
        type="button"
        className="button"
        onClick={() => {
          void queryClient.refetchQueries({ type: "active" });
        }}
      >
        Try again
      </button>
    </div>
  );
}

/** Shown above data that is still here but could not be brought up to date. */
export function StaleNotice({
  errors,
}: {
  readonly errors: readonly unknown[];
}) {
  if (errors.length === 0) return null;
  return (
    <p className="stale-notice" role="status">
      <TriangleAlert size={16} aria-hidden />
      Finance could not check for changes, so this may be out of date.
    </p>
  );
}
