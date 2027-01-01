import { TransactionBenefits } from "@shepherdjerred/finance/client/benefits/transaction-benefits.tsx";
import {
  categoryLabel,
  dayOf,
  localToday,
  longDay,
  shortDay,
  signedCents,
  cents,
} from "@shepherdjerred/finance/client/format.ts";
import { useCloseDetail } from "@shepherdjerred/finance/client/shell/detail.tsx";
import {
  RepeatLink,
  Surprises,
} from "@shepherdjerred/finance/client/review/surprise-text.tsx";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { Sheet } from "@shepherdjerred/finance/client/shell/sheet.tsx";
import { useEdits } from "@shepherdjerred/finance/client/shell/use-edits.ts";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { FlowType } from "@shepherdjerred/finance/engine/flows.ts";
import type { TransactionDetail } from "@shepherdjerred/finance/server/transactions/reads.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CategoryPicker } from "./category-picker.tsx";
import { SplitEditor } from "./split-editor.tsx";

const COUNTS_AS: Readonly<Record<FlowType, string>> = {
  income: "Income",
  equity_sale: "Selling shares",
  spending: "Spending",
  debt_payment: "Paying off debt, not spending",
  investment: "Investing, not spending",
  transfer: "Moving your own money",
};

function Facts({ item }: { readonly item: TransactionDetail }) {
  return (
    <div className="rows">
      <Row
        title="Account"
        value={item.account}
        opens={{ account: item.accountId }}
      />
      <Row
        title="Category"
        value={
          item.splits.length > 0
            ? "Split into items"
            : categoryLabel(item.category)
        }
      />
      <Row
        title="Counts as"
        value={item.hidden ? "Nothing, it is hidden" : COUNTS_AS[item.countsAs]}
      />
      {item.statement === null ? null : (
        <Row
          title="On your statement"
          value={<span className="statement">{item.statement}</span>}
        />
      )}
      {item.pending ? (
        <Row title="Pending" value="The bank has not settled it yet" />
      ) : null}
      {item.note === null ? null : <Row title="Note" value={item.note} />}
    </div>
  );
}

function FiledBy({ item }: { readonly item: TransactionDetail }) {
  if (item.filedBy === null) return null;
  const when =
    item.filedOn === null ? "" : ` on ${shortDay(item.filedOn, localToday())}`;
  return (
    <p className="soft">
      {item.filedBy === "person" ? "You sorted this" : "Finance sorted this"}
      {when}.{item.reason === null ? null : ` ${item.reason}`}
    </p>
  );
}

function Receipts({ item }: { readonly item: TransactionDetail }) {
  if (item.receipts.length === 0) return null;
  return (
    <section>
      <h3>{item.receipts.length === 1 ? "Receipt" : "Receipts"}</h3>
      <div className="rows">
        {item.receipts.map((receipt) => (
          <Row
            key={receipt.id}
            title={receipt.subject}
            note={`From ${receipt.from}, ${shortDay(dayOf(receipt.receivedAt), localToday())}`}
          />
        ))}
      </div>
    </section>
  );
}

function Items({ item }: { readonly item: TransactionDetail }) {
  const [isEditing, setIsEditing] = useState(false);
  if (isEditing) {
    return (
      <SplitEditor
        item={item}
        onDone={() => {
          setIsEditing(false);
        }}
      />
    );
  }
  return (
    <section>
      {item.splits.length === 0 ? null : (
        <>
          <h3>Items</h3>
          <div className="rows">
            {item.splits.map((split) => (
              <Row
                key={split.id}
                title={split.item}
                note={categoryLabel(split.category)}
                value={cents(split.amount)}
              />
            ))}
          </div>
        </>
      )}
      <button
        type="button"
        className="button"
        onClick={() => {
          setIsEditing(true);
        }}
      >
        {item.splits.length === 0 ? "Split into items" : "Change the items"}
      </button>
    </section>
  );
}

function Category({ item }: { readonly item: TransactionDetail }) {
  const edits = useEdits();
  const close = useCloseDetail();
  const isWaiting = item.status === "review";
  const [isOpen, setIsOpen] = useState(isWaiting);
  if (item.splits.length > 0) {
    return isWaiting ? (
      <button
        type="button"
        className="button primary"
        onClick={() => {
          edits.approve(item);
          close();
        }}
      >
        The items are right
      </button>
    ) : null;
  }
  return (
    <section>
      {isWaiting && item.reason !== null ? <p>{item.reason}</p> : null}
      {isWaiting && item.category !== null ? (
        <button
          type="button"
          className="button primary"
          onClick={() => {
            edits.approve(item);
            close();
          }}
        >
          Keep it in {categoryLabel(item.category)}
        </button>
      ) : null}
      {isOpen ? (
        <>
          <h3>{isWaiting ? "Choose a category" : "Change category"}</h3>
          <CategoryPicker
            current={item.category}
            onPick={(category) => {
              edits.setCategory(item, category);
              close();
            }}
          />
        </>
      ) : (
        <button
          type="button"
          className="button"
          onClick={() => {
            setIsOpen(true);
          }}
        >
          Change category
        </button>
      )}
    </section>
  );
}

function Hiding({ item }: { readonly item: TransactionDetail }) {
  const edits = useEdits();
  const close = useCloseDetail();
  return (
    <section className="quiet">
      {item.hidden ? null : (
        <button
          type="button"
          className="button plain"
          onClick={() => {
            edits.setFlagged(item, !item.flagged);
            close();
          }}
        >
          {item.flagged
            ? "It does not look wrong after all"
            : "This looks wrong"}
        </button>
      )}
      <button
        type="button"
        className={item.hidden ? "button primary" : "button plain"}
        onClick={() => {
          edits.setHidden(item, !item.hidden);
          close();
        }}
      >
        {item.hidden ? "Count it again" : "Hide it, this is not real"}
      </button>
      <p className="soft">
        {item.hidden
          ? "It is left out of every total while it is hidden."
          : "For a duplicate or a mistake by the bank. It leaves every total, and you can bring it back."}
      </p>
    </section>
  );
}

function Body({ item }: { readonly item: TransactionDetail }) {
  return (
    <>
      <p className="lead">{signedCents(item.amount)}</p>
      <p className="soft">{longDay(item.date)}</p>
      {item.hidden ? null : (
        <>
          <p>
            <Surprises surprises={item.surprises} today={localToday()} />
          </p>
          {item.flagged ? (
            <p>You said this looks wrong. It stays in Review for now.</p>
          ) : null}
          <RepeatLink surprises={item.surprises} />
        </>
      )}
      <Facts item={item} />
      {item.hidden || item.pending ? null : (
        <TransactionBenefits id={item.id} date={item.date} />
      )}
      {item.status === "review" ? null : <FiledBy item={item} />}
      {item.hidden ? null : <Category item={item} />}
      {item.hidden ? null : <Items item={item} />}
      <Receipts item={item} />
      <Hiding item={item} />
    </>
  );
}

export function TransactionSheet({ id }: { readonly id: string }) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.transactions.get.queryOptions({ id }, { retry: false }),
  );
  return (
    <Sheet title={query.data?.merchant ?? "Transaction"}>
      <LoadingBlock values={{ item: Loaded.fromQuery(query) }}>
        {({ item }, meta) => (
          <>
            <StaleNotice errors={meta.errors} />
            <Body item={item} />
          </>
        )}
      </LoadingBlock>
    </Sheet>
  );
}
