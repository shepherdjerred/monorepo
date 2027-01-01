import { useTRPC, problemOf } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  AccountBenefits,
  Decision,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import { money } from "./summary.ts";

export function useBenefitEdits(accountId: string, perkId: string) {
  const client = useQueryClient();
  const trpc = useTRPC();
  const onSuccess = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: trpc.benefits.pathKey() }),
      client.invalidateQueries({ queryKey: trpc.bills.pathKey() }),
    ]);
  };
  const decide = useMutation(
    trpc.benefits.decide.mutationOptions({ onSuccess }),
  );
  const undo = useMutation(trpc.benefits.undo.mutationOptions({ onSuccess }));
  const save = useMutation(trpc.benefits.save.mutationOptions({ onSuccess }));
  const pending = decide.isPending || undo.isPending || save.isPending;
  const last = [decide, undo, save].toSorted(
    (a, b) => b.submittedAt - a.submittedAt,
  )[0];
  return {
    pending,
    decide: (data: Omit<Decision, "id" | "perkId">, done?: () => void) => {
      decide.mutate(
        { accountId, decision: { perkId, ...data } },
        { onSuccess: () => done?.() },
      );
    },
    undo: (id: string) => {
      undo.mutate({ id, accountId });
    },
    save: (settings: AccountBenefits["settings"], done?: () => void) => {
      save.mutate({ accountId, settings }, { onSuccess: () => done?.() });
    },
    message:
      last?.isError === true ? (
        <p role="alert" className="bad">
          {problemOf(last.error)}
        </p>
      ) : (
        <p role="status" className="soft">
          {pending
            ? "Saving…"
            : last?.isSuccess === true
              ? "Saved in Finance."
              : null}
        </p>
      ),
  };
}
export type BenefitEdits = ReturnType<typeof useBenefitEdits>;
const actionNames = {
  confirm: "Confirmed",
  link: "Linked",
  use: "Used",
  reject: "Rejected",
};

export function Decisions({
  item,
  perkId,
  edits,
}: {
  readonly item: AccountBenefits;
  readonly perkId: string;
  readonly edits: BenefitEdits;
}) {
  const rows = item.decisions.filter((d) => d.perkId === perkId);
  if (rows.length === 0) return null;
  return (
    <section>
      <h3>Saved changes</h3>
      <ul className="rows">
        {rows.map((d) => (
          <li className="row" key={d.id}>
            <span>
              {actionNames[d.action]} {d.date}{" "}
              {d.amount === undefined ? null : money(d.amount)}
              {d.transactionId === undefined ? null : (
                <DetailLink detail={{ tx: d.transactionId }}>
                  transaction
                </DetailLink>
              )}
              {d.creditId === undefined ? null : (
                <>
                  {" "}
                  and{" "}
                  <DetailLink detail={{ tx: d.creditId }}>credit</DetailLink>
                </>
              )}
            </span>
            <button
              className="button"
              type="button"
              disabled={edits.pending}
              onClick={() => {
                edits.undo(d.id);
              }}
            >
              Undo
              <span className="visually-hidden">
                {" "}
                {d.action} {d.date}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
