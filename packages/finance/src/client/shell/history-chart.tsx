import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { HistoryPoint } from "./line-chart.tsx";

/** One amount a month. The drawing code loads only when a chart is shown. */
export function HistoryChart(props: {
  readonly points: readonly HistoryPoint[];
  readonly label: string;
  readonly today: string;
}) {
  const chart = useQuery({
    queryKey: ["code", "line-chart"],
    queryFn: () => import("./line-chart.tsx"),
    staleTime: Infinity,
  });
  return (
    <div className="chart-space">
      <LoadingBlock values={{ code: Loaded.fromQuery(chart) }}>
        {({ code }) => <code.LineChart {...props} />}
      </LoadingBlock>
    </div>
  );
}
