import type {
  ReportAiPreviewSummary,
  VisualizationSnapshot,
} from "@scout-for-lol/data";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@scout-for-lol/design-system/components/overlays/dialog";
import { ExploreVisualResult } from "#src/components/explore/explore-visual-result.tsx";

/**
 * A turn's table or chart at more than chat width.
 *
 * The transcript is chat width — right for prose, wrong for a twenty-column
 * result — and everything an Explore answer produces was boxed into it. This
 * is the escape hatch, opened from the reply's menu.
 *
 * A `Dialog` rather than the design system's `Sheet`: the sheet is hardcoded
 * left-anchored at `min(22rem, 88vw)` with no side prop, so a wide right-hand
 * panel would mean a new design-system variant and the story coverage that
 * comes with it — for a container. Radix also gives the dialog Escape and focus
 * handling that the composer's own window-level Escape already defers to via
 * `defaultPrevented`.
 *
 * Open state is derived from the nullable artifact rather than held
 * separately, following `rename-conversation-dialog.tsx`, so there is no way
 * to be open with nothing to show.
 */
export type ExploreArtifact = {
  title: string;
  preview: ReportAiPreviewSummary | null;
  visualization: VisualizationSnapshot | null;
};

export function ExploreArtifactDialog(props: {
  readonly artifact: ExploreArtifact | null;
  readonly onClose: () => void;
}) {
  const artifact = props.artifact;
  return (
    <Dialog
      open={artifact !== null}
      onOpenChange={(open) => {
        if (!open) {
          props.onClose();
        }
      }}
    >
      {/* `width`, not just `max-width`: `.scout-dialog` sets an explicit
          `width: min(100vw - 2rem, 34rem)`, so raising only the maximum left
          this dialog *narrower* than the transcript it exists to
          escape. */}
      <DialogContent className="!w-[min(96vw,80rem)] !max-w-[min(96vw,80rem)]">
        <DialogHeader>
          <DialogTitle>{artifact?.title ?? "Result"}</DialogTitle>
        </DialogHeader>
        {artifact !== null && (
          // `.scout-dialog` already caps its own height and scrolls, and the
          // table scrolls sideways inside its own `overflow-x-auto`, so this
          // adds no scroll container of its own.
          <div>
            <ExploreVisualResult
              preview={artifact.preview}
              visualization={artifact.visualization}
              expanded
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
