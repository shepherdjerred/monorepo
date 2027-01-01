import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import {
  dayOf,
  localToday,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";

export function Corrections() {
  const trpc = useTRPC();
  const client = useQueryClient();
  const { data } = useQuery(trpc.review.corrections.queryOptions());
  const undo = useMutation(
    trpc.review.undoCorrections.mutationOptions({
      onSuccess: () => client.invalidateQueries(),
    }),
  );
  if (undo.isSuccess)
    return (
      <p role="status">
        Restored {plural(undo.data, "transaction")}. Newer edits were kept.
      </p>
    );
  if (data === undefined || data === null) return null;
  return (
    <details className="more">
      <summary>
        Automatic corrections · {shortDay(dayOf(data.at), localToday())}
      </summary>
      <p>
        Finance recategorized {plural(data.count, "transaction")}. Undo keeps
        any newer edits.
      </p>
      <button
        type="button"
        className="button"
        disabled={undo.isPending}
        onClick={() => {
          undo.mutate({ id: data.id });
        }}
      >
        Undo corrections
      </button>
      {undo.isError ? <p role="alert">{problemOf(undo.error)}</p> : null}
    </details>
  );
}
