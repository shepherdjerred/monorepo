import { Button, State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { llmTracePayloadQuery } from "#modules/llm/api.ts";
import { LlmApiError } from "#modules/llm/reports/api-error.ts";
import type { TraceArchiveRow } from "#modules/llm/schema.ts";
import { ContextInspector } from "#modules/llm/workbench/context-inspector.tsx";
import {
  sessionSelection,
  useWorkbench,
} from "#modules/llm/workbench/search.ts";

import { RequestDetail, RequestFactsRow } from "./request-detail.tsx";
import { factsFromTrace } from "./request-facts.ts";

/** One archived request, from the table or from a link that names its trace. */
export function TraceInspector({
  traceId,
  row,
  onClose,
}: {
  readonly traceId: string;
  readonly row: TraceArchiveRow | undefined;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { update } = useWorkbench();
  const payload = useQuery(llmTracePayloadQuery(traceId, row?.archive_key));
  const summary = row ?? payload.data?.summary ?? undefined;
  const facts =
    summary === undefined ? null : factsFromTrace(summary, payload.data);
  const session = summary?.session_id ?? summary?.launch_id ?? null;
  const missing =
    payload.error instanceof LlmApiError && payload.error.status === 404;
  return (
    <ContextInspector
      kind="Trace"
      title={traceId}
      onClose={onClose}
      actions={
        session === null ? undefined : (
          <Button
            onClick={() => {
              update({
                selected: sessionSelection(session),
                traceId: undefined,
                turn: undefined,
              });
            }}
          >
            Open session
          </Button>
        )
      }
    >
      {facts === null ? null : <RequestFactsRow facts={facts} />}
      {missing ? (
        <State kind="empty">
          Neither the archive nor Tempo has this trace. It may have expired.
        </State>
      ) : (
        <RequestDetail facts={facts} payload={payload} />
      )}
    </ContextInspector>
  );
}
