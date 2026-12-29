import type { ReactNode } from "react";

/** One headline figure; goes in a `dl.llm-kpis`. */
export function Kpi({
  label,
  value,
  hint,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly hint: ReactNode;
}): React.JSX.Element {
  return (
    <div className="llm-kpi">
      <dt>{label}</dt>
      <dd className="llm-kpi-value">{value}</dd>
      <dd className="llm-kpi-hint">{hint}</dd>
    </div>
  );
}
