import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { TransactionDetail } from "@shepherdjerred/finance/server/transactions/reads.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { type SyntheticEvent, useId, useState } from "react";
import { checkDraft, type DraftItem } from "./split-draft.ts";

function newItem(category: string, amount = ""): DraftItem {
  return { id: crypto.randomUUID(), item: "", sku: "", category, amount };
}

function startingItems(item: TransactionDetail): readonly DraftItem[] {
  if (item.splits.length > 0) {
    return item.splits.map((split) => ({
      ...split,
      amount: split.amount.toFixed(2),
    }));
  }
  const category = item.category ?? "";
  return [
    newItem(category, Math.abs(item.amount).toFixed(2)),
    newItem(category),
  ];
}

function ItemFields({
  draft,
  position,
  categories,
  onChange,
  onRemove,
}: {
  readonly draft: DraftItem;
  readonly position: number;
  readonly categories: readonly string[];
  readonly onChange: (next: DraftItem) => void;
  /** Absent for the only item. */
  readonly onRemove: (() => void) | undefined;
}) {
  return (
    <fieldset className="split-item">
      <legend>Item {position}</legend>
      <label className="field split-name">
        <span>What it was</span>
        <input
          value={draft.item}
          maxLength={200}
          onChange={(event) => {
            onChange({ ...draft, item: event.target.value });
          }}
        />
      </label>
      <label className="field">
        <span>Category</span>
        <select
          value={draft.category}
          onChange={(event) => {
            onChange({ ...draft, category: event.target.value });
          }}
        >
          <option value="">Choose one</option>
          {categories.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Amount</span>
        <input
          inputMode="decimal"
          value={draft.amount}
          onChange={(event) => {
            onChange({ ...draft, amount: event.target.value });
          }}
        />
      </label>
      {onRemove === undefined ? null : (
        <button
          type="button"
          className="icon-button"
          aria-label={`Remove item ${String(position)}`}
          onClick={onRemove}
        >
          <Trash2 size={18} aria-hidden />
        </button>
      )}
    </fieldset>
  );
}

/** Splits one purchase over several categories. The items must add up to it. */
export function SplitEditor({
  item,
  onDone,
}: {
  readonly item: TransactionDetail;
  readonly onDone: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const messageId = useId();
  const [drafts, setDrafts] = useState(() => startingItems(item));
  const categories = useQuery(trpc.categories.list.queryOptions());
  const save = useMutation(
    trpc.transactions.saveSplits.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onDone();
      },
    }),
  );
  const check = checkDraft(drafts, item.amount);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (check.isReady) save.mutate({ id: item.id, splits: check.splits });
  };
  return (
    <form className="split-form" onSubmit={submit}>
      <h3>Items</h3>
      <LoadingBlock values={{ all: Loaded.fromQuery(categories) }}>
        {({ all }) =>
          drafts.map((draft, index) => (
            <ItemFields
              key={draft.id}
              draft={draft}
              position={index + 1}
              categories={all}
              onChange={(next) => {
                setDrafts(drafts.with(index, next));
              }}
              onRemove={
                drafts.length === 1
                  ? undefined
                  : () => {
                      setDrafts(drafts.toSpliced(index, 1));
                    }
              }
            />
          ))
        }
      </LoadingBlock>
      <button
        type="button"
        className="button plain"
        onClick={() => {
          setDrafts([...drafts, newItem(item.category ?? "")]);
        }}
      >
        Add another item
      </button>
      <p id={messageId} role="status" className="soft">
        {check.isReady ? "The items add up." : check.problem}
      </p>
      {save.error === null ? null : (
        <p role="alert" className="bad">
          That did not work. {problemOf(save.error)}
        </p>
      )}
      <div className="actions">
        <button
          type="submit"
          className="button primary"
          disabled={!check.isReady || save.isPending}
          aria-describedby={messageId}
        >
          {save.isPending ? "Saving…" : "Save items"}
        </button>
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
