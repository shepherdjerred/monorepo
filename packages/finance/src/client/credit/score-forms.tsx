import { plural } from "@shepherdjerred/finance/client/format.ts";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  CreditScores,
  ScoreEntry,
} from "@shepherdjerred/finance/server/credit/scores.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type SyntheticEvent, useState } from "react";
import { draftOf, filledIn, newDrafts, toScore } from "./score-draft.ts";
import { DateField, ScoreFields } from "./score-fields.tsx";

function Problem({ error }: { readonly error: unknown }) {
  return error === null ? null : (
    <p role="alert" className="bad">
      That did not work. {problemOf(error)}
    </p>
  );
}

function useRefreshScores() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: trpc.credit.pathKey() });
}

/** All three bureaus at once. One left empty is skipped. */
export function AddScores({
  scores,
  onSaved,
}: {
  readonly scores: CreditScores;
  readonly onSaved?: () => void;
}) {
  const trpc = useTRPC();
  const { today } = scores;
  const refresh = useRefreshScores();
  const [drafts, setDrafts] = useState(() => newDrafts(scores));
  const [date, setDate] = useState(today);
  const [isEmpty, setIsEmpty] = useState(false);
  const add = useMutation(
    trpc.credit.add.mutationOptions({
      onSuccess: async () => {
        await refresh();
        onSaved?.();
      },
    }),
  );
  const filled = filledIn(drafts);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setIsEmpty(filled.length === 0);
    if (filled.length === 0) return;
    add.mutate({ scores: filled.map((draft) => toScore(draft, date)) });
  };
  return (
    <form className="score-form" onSubmit={submit}>
      <DateField today={today} value={date} onChange={setDate} />
      {drafts.map((draft) => (
        <ScoreFields
          key={draft.bureau}
          draft={draft}
          onChange={(next) => {
            setDrafts(
              drafts.map((other) =>
                other.bureau === next.bureau ? next : other,
              ),
            );
          }}
        />
      ))}
      <button type="submit" className="button primary" disabled={add.isPending}>
        {add.isPending
          ? "Saving…"
          : filled.length === 0
            ? "Save scores"
            : `Save ${plural(filled.length, "score")}`}
      </button>
      {isEmpty && filled.length === 0 ? (
        <p role="alert" className="bad">
          Write in at least one score.
        </p>
      ) : null}
      <Problem error={add.error} />
    </form>
  );
}

function Remove({
  isBusy,
  onRemove,
}: {
  readonly isBusy: boolean;
  readonly onRemove: () => void;
}) {
  const [isAsking, setIsAsking] = useState(false);
  return isAsking ? (
    <div className="actions" role="group" aria-label="Delete this score?">
      <button
        type="button"
        className="button primary"
        disabled={isBusy}
        onClick={onRemove}
      >
        Yes, delete it
      </button>
      <button
        type="button"
        className="button"
        disabled={isBusy}
        onClick={() => {
          setIsAsking(false);
        }}
      >
        Keep it
      </button>
    </div>
  ) : (
    <button
      type="button"
      className="button plain"
      onClick={() => {
        setIsAsking(true);
      }}
    >
      Delete this score
    </button>
  );
}

/** Puts right a score that was typed wrong, or takes it away. */
export function CorrectScore({
  entry,
  today,
  onSaved,
}: {
  readonly entry: ScoreEntry;
  readonly today: string;
  readonly onSaved: () => void;
}) {
  const trpc = useTRPC();
  const refresh = useRefreshScores();
  const [draft, setDraft] = useState(() =>
    draftOf(entry.bureau, entry, String(entry.score)),
  );
  const [date, setDate] = useState(entry.asOf);
  const onSuccess = async () => {
    await refresh();
    onSaved();
  };
  const correct = useMutation(
    trpc.credit.correct.mutationOptions({ onSuccess }),
  );
  const remove = useMutation(trpc.credit.remove.mutationOptions({ onSuccess }));
  const isBusy = correct.isPending || remove.isPending;
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    correct.mutate({ id: entry.id, ...toScore(draft, date) });
  };
  return (
    <form className="score-form" onSubmit={submit}>
      <DateField today={today} value={date} onChange={setDate} />
      <ScoreFields draft={draft} isRequired onChange={setDraft} />
      <button type="submit" className="button primary" disabled={isBusy}>
        {correct.isPending ? "Saving…" : "Save"}
      </button>
      <Remove
        isBusy={isBusy}
        onRemove={() => {
          remove.mutate({ id: entry.id });
        }}
      />
      <Problem error={correct.error ?? remove.error} />
    </form>
  );
}
