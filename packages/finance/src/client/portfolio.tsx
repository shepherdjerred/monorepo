import { InvestmentsPage } from "./investments/investments-page.tsx";
import { EquityPanel } from "./equity/panel.tsx";

export function Portfolio() {
  return (
    <InvestmentsPage>
      <EquityPanel />
    </InvestmentsPage>
  );
}
