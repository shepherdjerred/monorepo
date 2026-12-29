import { Button } from "@shepherdjerred/console-ui";
import { MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import type { SheetCellAnchor } from "@shepherdjerred/artifacts/contract";
import type { ThreadView } from "#shared/procedures.ts";
import type { WorkbookView } from "#shared/workbook-procedures.ts";
import { useCreateThread } from "#client/data/mutations.ts";
import { Composer } from "#client/threads/composer.tsx";
import { cellName, type Coordinate } from "./grid-model.ts";

export function sheetThreads(
  threads: readonly ThreadView[],
  sheetId: string,
  sheet: string,
): readonly ThreadView[] {
  return threads.filter(
    ({ anchor }) =>
      anchor.type === "cell" &&
      (anchor.sheetId === undefined
        ? anchor.sheet === sheet
        : anchor.sheetId === sheetId),
  );
}

export function WorkbookCellComments({
  view,
  sheet,
  sheetId,
  selected,
  threads,
  editable,
}: {
  readonly view: WorkbookView;
  readonly sheet: string;
  readonly sheetId: string;
  readonly selected: Coordinate | null;
  readonly threads: readonly ThreadView[];
  readonly editable: boolean;
}): React.JSX.Element {
  const create = useCreateThread();
  const [composing, setComposing] = useState<SheetCellAnchor | null>(null);
  const visible =
    selected === null
      ? []
      : threads.filter(
          ({ anchor }) =>
            anchor.type === "cell" &&
            anchor.row === selected.row &&
            anchor.column === selected.column,
        );

  function start(): void {
    if (selected === null) return;
    setComposing({
      type: "cell",
      path: "workbook.json",
      sheet,
      sheetId,
      ...selected,
    });
  }

  function submit(body: string): void {
    if (composing === null) return;
    create.mutate(
      {
        board: view.boardSlug,
        artifactId: view.artifactId,
        versionId: view.versionId,
        anchor: composing,
        body,
      },
      {
        onSuccess: () => {
          setComposing(null);
        },
      },
    );
  }

  return (
    <div className="ar-workbook-comments">
      {visible.length > 0 && (
        <ul aria-label="Selected cell comments">
          {visible.map((thread) => (
            <li key={thread.id}>
              {thread.comments.map((comment) => (
                <p key={comment.id}>
                  <strong>{comment.author.name}</strong> {comment.body}
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
      {editable && composing === null && selected !== null && (
        <Button onClick={start}>
          <MessageSquareIcon aria-hidden="true" /> Comment on{" "}
          {cellName(selected)}
        </Button>
      )}
      {composing !== null && (
        <Composer
          label={`Comment on ${cellName(composing)}`}
          pending={create.isPending}
          onSubmit={submit}
          onCancel={() => {
            setComposing(null);
          }}
        />
      )}
      {create.isError && <p role="status">{create.error.message}</p>}
    </div>
  );
}
