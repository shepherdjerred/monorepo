import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { ChartProps } from "./line-chart.tsx";

/** Amounts month by month. The drawing code loads only when one is shown. */
export function HistoryChart(props: ChartProps) {
  const chart = useQuery({
    queryKey: ["code", "line-chart"],
    queryFn: () => import("./line-chart.tsx"),
    staleTime: Infinity,
  });
  const named = props.lines.filter((line) => line.shortName !== undefined);
  return (
    <>
      {named.length === 0 ? null : (
        <ul className="chart-key">
          {named.map((line) => (
            <li key={line.name}>
              <i
                style={{
                  borderTop: `2px ${line.isDashed === true ? "dashed" : "solid"} var(${line.color})`,
                }}
              />
              {line.name}
            </li>
          ))}
        </ul>
      )}
      <div className="chart-space">
        <LoadingBlock values={{ code: Loaded.fromQuery(chart) }}>
          {({ code }) => <code.LineChart {...props} />}
        </LoadingBlock>
      </div>
    </>
  );
}
