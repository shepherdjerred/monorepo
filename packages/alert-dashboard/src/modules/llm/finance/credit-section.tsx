import { useQuery } from "@tanstack/react-query";

import { formatInt } from "#modules/llm/presentation.ts";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";

import { llmOpenAiComplimentaryQuery } from "./api.ts";

export function OpenAiComplimentaryUsage(): React.JSX.Element {
  const query = useQuery(llmOpenAiComplimentaryQuery());
  return (
    <ReportBlock query={query} label="OpenAI complimentary usage">
      {({ tokens }) => (
        <p className="ui-section-body">
          <strong>OpenAI complimentary tokens today (UTC)</strong>{" "}
          {tokens === null ? "Unavailable" : formatInt(tokens)}
          <span className="llm-muted">
            {" · OpenAI usage for the gateway project"}
          </span>
        </p>
      )}
    </ReportBlock>
  );
}
