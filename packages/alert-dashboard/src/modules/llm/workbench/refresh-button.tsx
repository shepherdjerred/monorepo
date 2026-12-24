import { Button } from "@shepherdjerred/console-ui";
import { useIsFetching } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";

import { llmQueryKeys, useRefreshLlm } from "#modules/llm/api.ts";

/** Reads the open page again; reports do not repeat on a timer. */
export function RefreshButton(): React.JSX.Element {
  const refresh = useRefreshLlm();
  const loading = useIsFetching({ queryKey: llmQueryKeys.all }) > 0;
  return (
    <Button
      aria-disabled={loading}
      onClick={() => {
        if (!loading) void refresh();
      }}
    >
      <RefreshCwIcon aria-hidden="true" />
      {loading ? "Loading…" : "Refresh"}
    </Button>
  );
}
