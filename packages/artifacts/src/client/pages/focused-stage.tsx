import { USER_CONTENT } from "@shepherdjerred/console-ui/user-content.ts";
import { State } from "@shepherdjerred/console-ui";
import {
  ArtifactViewer,
  type ArtifactViewerProps,
} from "#client/viewers/artifact-viewer.tsx";
import { MarkdownDiffViewer } from "#client/viewers/markdown-diff-viewer.tsx";
import type {
  AnchorAdapter,
  PresetId,
  ViewerStateBridge,
} from "#client/viewers/types.ts";
import { PlacementComposer, type Placement } from "./placement-composer.tsx";

/** The viewer stage of the focused page: live artifact or Markdown diff, plus pin composer. */
export function FocusedStage({
  pane,
  setPane,
  detail,
  sorted,
  shown,
  version,
  showDiff,
  diffBaseNumber,
  onCloseDiff,
  onOpenDiff,
  workbookRevision,
  active,
  onActiveChange,
  preset,
  adapterRef,
  review,
  state = null,
  footer = null,
  placement,
  pending,
  onSubmitPlacement,
  onCancelPlacement,
}: {
  readonly pane: HTMLElement | null;
  readonly setPane: (element: HTMLElement | null) => void;
  readonly detail: {
    readonly id: string;
    readonly title: string;
    readonly kind: ArtifactViewerProps["artifact"]["kind"];
  };
  readonly sorted: Parameters<typeof MarkdownDiffViewer>[0]["versions"];
  readonly shown: Parameters<typeof MarkdownDiffViewer>[0]["shown"];
  readonly version:
    | Parameters<typeof MarkdownDiffViewer>[0]["currentVersion"]
    | undefined;
  readonly showDiff: boolean;
  readonly diffBaseNumber: number | undefined;
  readonly onCloseDiff: () => void;
  readonly onOpenDiff: ((baseNumber: number) => void) | undefined;
  readonly workbookRevision?: number | undefined;
  readonly active: boolean;
  readonly onActiveChange: (active: boolean) => void;
  readonly preset: PresetId;
  readonly adapterRef: { current: AnchorAdapter | null };
  readonly review: NonNullable<ArtifactViewerProps["review"]>;
  readonly state?: ViewerStateBridge | null | undefined;
  readonly footer?: React.ReactNode;
  readonly placement: Placement | null;
  readonly pending: boolean;
  readonly onSubmitPlacement: (body: string) => void;
  readonly onCancelPlacement: () => void;
}): React.JSX.Element {
  const showHint = !showDiff && placement === null && review.commentMode;
  return (
    <section
      className="ar-viewer-pane"
      ref={setPane}
      aria-label="Artifact"
      {...USER_CONTENT}
    >
      <div className="ar-viewer-body">
        {version === undefined ? (
          <State kind="loading">Loading version…</State>
        ) : showDiff ? (
          <MarkdownDiffViewer
            title={detail.title}
            versions={sorted}
            shown={shown}
            currentVersion={version}
            initialBaseNumber={diffBaseNumber}
            onClose={onCloseDiff}
          />
        ) : (
          <ArtifactViewer
            artifact={detail}
            version={version}
            mode="focus"
            active={active}
            onActiveChange={onActiveChange}
            preset={preset}
            adapterRef={adapterRef}
            onOpenDiff={onOpenDiff}
            workbookRevision={workbookRevision}
            review={review}
            state={state}
          />
        )}
        {placement === null ? null : (
          <PlacementComposer
            placement={placement}
            pane={pane}
            pending={pending}
            onSubmit={onSubmitPlacement}
            onCancel={onCancelPlacement}
          />
        )}
        {showHint ? (
          <p className="ar-mode-hint" role="status">
            Comment mode: click to pin comments. Esc or C to exit.
          </p>
        ) : null}
      </div>
      {footer}
    </section>
  );
}
