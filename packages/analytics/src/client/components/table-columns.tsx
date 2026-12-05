import type { DataTableColumn } from "@shepherdjerred/console-ui";
import { VitalBadge } from "#client/components/visuals.tsx";
import { formatInteger } from "#client/format.ts";

export type CoreVitalsFields = {
  readonly p75LcpMs: number | null;
  readonly p75InpMs: number | null;
};

export type ClsVitalField = {
  readonly p75Cls: number | null;
};

export type TrafficMetricFields = {
  readonly pageviews: number;
  readonly uniqueVisitors: number;
};

export function createIntegerColumn<T>(
  key: string,
  header: string,
  select: (row: T) => number,
): DataTableColumn<T> {
  return {
    key,
    header,
    align: "right",
    render: (row) => (
      <span className="ui-mono">{formatInteger(select(row))}</span>
    ),
    sortValue: select,
  };
}

export function createCoreVitalColumns<
  T extends CoreVitalsFields,
>(): readonly DataTableColumn<T>[] {
  return [
    {
      key: "p75LcpMs",
      header: "p75 LCP",
      render: (row) => <VitalBadge kind="lcp" value={row.p75LcpMs} />,
      sortValue: (row) => row.p75LcpMs,
    },
    {
      key: "p75InpMs",
      header: "p75 INP",
      render: (row) => <VitalBadge kind="inp" value={row.p75InpMs} />,
      sortValue: (row) => row.p75InpMs,
    },
  ];
}

export function createClsVitalColumn<
  T extends ClsVitalField,
>(): DataTableColumn<T> {
  return {
    key: "p75Cls",
    header: "p75 CLS",
    render: (row) => <VitalBadge kind="cls" value={row.p75Cls} />,
    sortValue: (row) => row.p75Cls,
  };
}

export function createTrafficMetricColumns<
  T extends TrafficMetricFields,
>(): readonly DataTableColumn<T>[] {
  return [
    createIntegerColumn("pageviews", "Pageviews", (row) => row.pageviews),
    createIntegerColumn(
      "uniqueVisitors",
      "Visitors",
      (row) => row.uniqueVisitors,
    ),
  ];
}
