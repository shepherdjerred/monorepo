import { shortDay } from "@shepherdjerred/finance/client/format.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  Evidence,
  Overview,
  PerkSummary,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { money, target } from "./summary.ts";

/** A posting may reimburse several purchases. A linked row may also be in another year. */
function Related({
  row,
  perk,
}: {
  readonly row: Evidence;
  readonly perk: PerkSummary;
}) {
  const related = new Set(
    perk.evidence
      .filter((entry) => entry.linkedId === row.id)
      .map((entry) => entry.id),
  );
  if (row.linkedId !== undefined) related.add(row.linkedId);
  return [...related].map((id) => {
    const other = perk.evidence.find((entry) => entry.id === id);
    return (
      <DetailLink key={id} detail={{ tx: id }}>
        {other === undefined
          ? "Open related transaction"
          : `Open ${other.role} · ${other.label} · ${shortDay(other.date, "")} · ${money(other.amount)}`}
      </DetailLink>
    );
  });
}

function Matches({
  data,
  id,
}: {
  readonly data: Overview;
  readonly id: string;
}) {
  const links = data.accounts.flatMap((item) => {
    const fee = item.charges.find((row) => row.id === id);
    if (fee !== undefined) {
      return [
        <div key={item.account.id}>
          <DetailLink detail={{ account: item.account.id }}>
            Fee for {item.name}
          </DetailLink>
          <p className="soft">{fee.reason}</p>
        </div>,
      ];
    }
    return item.perks.flatMap((perk) => {
      const row = perk.evidence.find(
        (entry) => entry.id === id && entry.role !== "use",
      );
      if (row === undefined) return [];
      return [
        <div className="benefit-stack" key={`${item.account.id}:${perk.id}`}>
          <Link
            to="/benefits"
            search={{ ...target(item, perk, row.date), year: data.year }}
            state={{ openedDetail: true }}
          >
            {perk.name} · {row.role}
            {row.status === undefined ? null : ` · ${row.status}`}
          </Link>
          <p className="soft">{row.reason}</p>
          <Related row={row} perk={perk} />
        </div>,
      ];
    });
  });
  if (links.length === 0) return null;
  return (
    <section>
      <h3>Account benefits</h3>
      {links}
    </section>
  );
}

export function TransactionBenefits({
  id,
  date,
}: {
  readonly id: string;
  readonly date: string;
}) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.benefits.overview.queryOptions(
      { year: Number(date.slice(0, 4)) },
      { retry: false },
    ),
  );
  return (
    <LoadingBlock
      values={{ data: Loaded.fromQuery(query) }}
      fallback={null}
      renderError={() => (
        <p role="status">
          Could not check account benefits.{" "}
          <button
            className="button plain"
            type="button"
            onClick={() => {
              void query.refetch();
            }}
          >
            Retry benefits
          </button>
        </p>
      )}
    >
      {({ data }, meta) => (
        <>
          <StaleNotice errors={meta.errors} />
          <Matches data={data} id={id} />
        </>
      )}
    </LoadingBlock>
  );
}
