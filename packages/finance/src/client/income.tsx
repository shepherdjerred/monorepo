import { Switch } from "@base-ui/react/switch";
import { useId, useState } from "react";

const key = "finance-include-rsu";
export function useIncomeChoice() {
  const [withSales, setWithSales] = useState(
    () => globalThis.localStorage.getItem(key) !== "false",
  );
  const id = useId();
  return {
    withSales,
    control: (
      <span className="switch-line">
        <Switch.Root
          className="switch"
          aria-labelledby={id}
          checked={withSales}
          onCheckedChange={(checked) => {
            setWithSales(checked);
            globalThis.localStorage.setItem(key, String(checked));
          }}
        >
          <Switch.Thumb className="switch-thumb" />
        </Switch.Root>
        <span id={id}>Count RSU sales as income</span>
      </span>
    ),
  };
}
