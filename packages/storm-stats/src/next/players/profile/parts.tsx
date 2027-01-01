import type { ReactNode } from "react";
import { DataTable, Panel } from "@shepherdjerred/storm-theme/react";
import type { z } from "zod";
import {
  playerPagePath,
  type PlayerPageSection,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";

/** One tab's own read, with its own loading and failure. */
export function ProfileRead<T>({
  uuid,
  section,
  schema,
  label,
  children,
}: {
  readonly uuid: string;
  readonly section: PlayerPageSection;
  readonly schema: z.ZodType<T>;
  readonly label: string;
  readonly children: (data: T) => ReactNode;
}): ReactNode {
  const query = useApiQuery(playerPagePath(uuid, section), schema);
  return (
    <QueryRegion query={query} label={label}>
      {children}
    </QueryRegion>
  );
}

export type Fact = readonly [term: string, value: ReactNode];

/** Named values. */
export function Facts({ items }: { readonly items: readonly Fact[] }) {
  return (
    <dl className="profileFacts">
      {items.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function FactsPanel({
  title,
  note,
  items,
}: {
  readonly title: string;
  readonly note?: string;
  readonly items: readonly Fact[];
}) {
  return (
    <Panel variant="minor" title={title} note={note}>
      <Facts items={items} />
    </Panel>
  );
}

export type TableRow = {
  readonly key: string;
  /** The first names the row. */
  readonly cells: readonly ReactNode[];
};

/** A table already in order. Columns named in `numbers` align to the end. */
export function ProfileTable({
  title,
  note,
  columns,
  rows,
  empty,
}: {
  readonly title: string;
  readonly note?: string;
  readonly columns: {
    readonly headers: readonly string[];
    /** The headers whose columns align to the end. */
    readonly numbers?: readonly string[];
  };
  readonly rows: readonly TableRow[];
  readonly empty: string;
}) {
  return (
    <Panel flush variant="minor" title={title} note={note}>
      <DataTable
        caption={title}
        empty={empty}
        rows={rows}
        rowKey={(row) => row.key}
        columns={columns.headers.map((header, index) => ({
          key: header,
          header,
          rowHeader: index === 0,
          align: columns.numbers?.includes(header) === true ? "end" : "start",
          cell: (row: TableRow) => row.cells[index],
        }))}
      />
    </Panel>
  );
}
