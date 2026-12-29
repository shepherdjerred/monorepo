import { Banner, Button } from "@shepherdjerred/console-ui";
import type {
  WorkbookInputRequest,
  WorkbookView,
} from "#shared/workbook-procedures.ts";
import { useSubmitWorkbook } from "./api.ts";
import { cellName } from "./grid-model.ts";
import type { SaveQueue } from "./save-queue.ts";

function rangeLabel(range: WorkbookInputRequest["range"]): string {
  const start = cellName({ row: range.startRow, column: range.startColumn });
  const end = cellName({ row: range.endRow, column: range.endColumn });
  return start === end ? start : `${start}:${end}`;
}

export function WorkbookInputs({
  view,
  requests,
  queue,
  reload,
}: {
  readonly view: WorkbookView;
  readonly requests: readonly WorkbookInputRequest[];
  readonly queue: SaveQueue;
  readonly reload: () => void;
}): React.JSX.Element {
  const submit = useSubmitWorkbook();
  return (
    <div className="ar-workbook-inputs">
      {queue.problem !== null && (
        <Banner severity="warning" role="status">
          {queue.problem.message}{" "}
          {queue.problem.conflict ? (
            <Button
              onClick={() => {
                reload();
                queue.discard();
              }}
            >
              Discard unsaved edits and reload
            </Button>
          ) : (
            <>
              <Button onClick={queue.retry}>Retry save</Button>
              <Button onClick={queue.discard}>Discard unsaved edits</Button>
            </>
          )}
        </Banner>
      )}
      {submit.isError && (
        <Banner severity="error" role="status">
          {submit.error.message}
        </Banner>
      )}
      {requests.length > 0 && (
        <span className="ar-workbook-save-status" role="status">
          {queue.saving
            ? "Saving…"
            : queue.problem === null
              ? `Saved revision ${String(view.revision)}`
              : "Changes unsaved"}
        </span>
      )}
      {requests.map((request) => (
        <div className="ar-workbook-request" key={request.id}>
          <div>
            <strong>{rangeLabel(request.range)}</strong>
            <p>{request.prompt}</p>
          </div>
          {request.submittedRevision === null ? (
            <Button
              variant="primary"
              disabled={
                queue.saving || queue.dirty.size > 0 || submit.isPending
              }
              onClick={() => {
                submit.mutate({
                  artifactId: view.artifactId,
                  inputRequestId: request.id,
                  revision: request.savedRevision,
                });
              }}
            >
              {submit.isPending &&
              submit.variables.inputRequestId === request.id
                ? "Submitting…"
                : "Submit inputs"}
            </Button>
          ) : (
            <p>Submitted revision {request.submittedRevision}</p>
          )}
        </div>
      ))}
    </div>
  );
}
