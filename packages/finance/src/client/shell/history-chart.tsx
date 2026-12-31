import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useCode } from "./code.tsx";
import type { ChartProps } from "./line-chart.tsx";

/** Amounts month by month. The drawing code loads only when one is shown. */
export function HistoryChart(props: ChartProps) {
  const code = useCode("line-chart", () => import("./line-chart.tsx"));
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
        <LoadingBlock values={{ code }}>
          {(loaded) => <loaded.code.LineChart {...props} />}
        </LoadingBlock>
      </div>
    </>
  );
}
