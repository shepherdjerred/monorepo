import { pageType } from "@shepherdjerred/console-ui/page-type.ts";
import { Banner } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import type { VersionSummary } from "@shepherdjerred/artifacts/procedures";
import type { pinsOf } from "#client/lib/pins.ts";
import type { usePanelState } from "#client/shell/panel-state.ts";
import type { useThreadFilter } from "#client/threads/thread-panel.tsx";
import type { AnchorAdapter, PresetId } from "#client/viewers/types.ts";
import { FocusedComments } from "./focused-comments.tsx";
import type { useFocusedData } from "./focused-data.ts";
import { defaultPreset, FocusedNav, FocusedTools } from "./focused-header.tsx";
import { FocusedStage } from "./focused-stage.tsx";
import type { useFocusedArtifactState } from "./focused-state.ts";
import type { Placement } from "./placement-composer.tsx";
import { ArtifactStateInline, FocusedStateModal } from "./state-bar.tsx";

const WEB_DEMO_KINDS = new Set(["html", "site"]);

function buildStateSlot(
  diffMode: boolean,
  artifactState: ReturnType<typeof useFocusedArtifactState>,
): React.JSX.Element | null {
  if (diffMode || !artifactState.showBar) return null;
  return (
    <ArtifactStateInline
      revision={artifactState.revision}
      submittedRev={artifactState.submittedRev}
      hasSavedData={artifactState.hasSavedData}
      trustedAutoSubmit={artifactState.trustedAutoSubmit}
      autoSubmitSecondsLeft={artifactState.autoSubmitSecondsLeft}
      saving={artifactState.saving}
      submitting={artifactState.submitting}
      error={artifactState.error}
      onSubmit={artifactState.directSubmit}
    />
  );
}

function computeFocusedDisplay(options: {
  readonly kind: string;
  readonly canDiff: boolean;
  readonly presetChoice: PresetId | null;
  readonly viewport: VersionSummary["viewport"];
  readonly onOpenDiff: (baseNumber: number) => void;
}) {
  return {
    preset: options.presetChoice ?? defaultPreset(options.viewport),
    showViewportPresets:
      WEB_DEMO_KINDS.has(options.kind) && options.viewport !== null,
    openDiffFrom: options.canDiff ? options.onOpenDiff : undefined,
  };
}

function FocusedLoadedBanner({
  errors,
}: {
  readonly errors: readonly { readonly error: unknown }[];
}): React.JSX.Element | null {
  if (errors.length === 0) return null;
  return (
    <Banner severity="warning" role="status">
      Showing the last loaded artifact. Refresh failed:{" "}
      {Loaded.messageOf(errors[0]?.error)}
    </Banner>
  );
}

export type FocusedViewProps = {
  readonly detail: NonNullable<
    ReturnType<typeof useFocusedData>["artifact"]["data"]
  >;
  readonly currentShown: VersionSummary;
  readonly errors: readonly { readonly error: unknown }[];
  readonly sorted: ReturnType<typeof useFocusedData>["sorted"];
  readonly version: ReturnType<typeof useFocusedData>["version"];
  readonly all: ReturnType<typeof useFocusedData>["all"];
  readonly siblings: ReturnType<typeof useFocusedData>["siblings"];
  readonly siblingIndex: number;
  readonly canDiff: boolean;
  readonly diffMode: boolean;
  readonly diffBaseNumber: number | undefined;
  readonly workbookRevision?: number | undefined;
  readonly presetChoice: PresetId | null;
  readonly active: boolean;
  readonly commentMode: boolean;
  readonly pane: HTMLElement | null;
  readonly setPane: (pane: HTMLElement | null) => void;
  readonly adapterRef: React.RefObject<AnchorAdapter | null>;
  readonly artifactState: ReturnType<typeof useFocusedArtifactState>;
  readonly panel: ReturnType<typeof usePanelState>;
  readonly pins: ReturnType<typeof pinsOf>;
  readonly numbered: ReadonlyMap<string, number>;
  readonly filter: ReturnType<typeof useThreadFilter>[0];
  readonly setFilter: ReturnType<typeof useThreadFilter>[1];
  readonly selectedId: string | null;
  readonly placement: Placement | null;
  readonly createPending: boolean;
  readonly onSelect: (threadId: string) => void;
  readonly onShowVersion: (number: number) => void;
  readonly onSelectSibling: (id: string) => void;
  readonly onActiveChange: (active: boolean) => void;
  readonly onCommentMode: (on: boolean) => void;
  readonly onPreset: (preset: PresetId) => void;
  readonly onSetDiffMode: React.Dispatch<React.SetStateAction<boolean>>;
  readonly onSetDiffBaseNumber: (baseNumber: number) => void;
  readonly onPlace: (anchor: Placement["anchor"], at: Placement["at"]) => void;
  readonly onSubmitPlacement: (body: string) => void;
  readonly onCancelPlacement: () => void;
  readonly onGeneralComment: (body: string) => void;
};

export function FocusedView(props: FocusedViewProps): React.JSX.Element {
  const { detail, currentShown, sorted } = props;
  const latest = sorted[0]?.number ?? currentShown.number;
  const { preset, showViewportPresets, openDiffFrom } = computeFocusedDisplay({
    kind: detail.kind,
    canDiff: props.canDiff,
    presetChoice: props.presetChoice,
    viewport: currentShown.viewport,
    onOpenDiff: (baseNumber) => {
      props.onSetDiffBaseNumber(baseNumber);
      props.onSetDiffMode(true);
    },
  });
  const stateSlot = buildStateSlot(props.diffMode, props.artifactState);

  return (
    <main
      className="ar-focus"
      id="content"
      tabIndex={-1}
      {...pageType("workspace")}
    >
      <title>{`${detail.title} · Artifacts`}</title>
      <FocusedLoadedBanner errors={props.errors} />
      <FocusedStage
        pane={props.pane}
        setPane={props.setPane}
        detail={{ id: detail.id, title: detail.title, kind: detail.kind }}
        sorted={sorted}
        shown={currentShown}
        version={props.version}
        showDiff={props.canDiff && props.diffMode}
        diffBaseNumber={props.diffBaseNumber}
        onCloseDiff={() => {
          props.onSetDiffMode(false);
        }}
        onOpenDiff={openDiffFrom}
        workbookRevision={props.workbookRevision}
        active={props.active}
        onActiveChange={props.onActiveChange}
        preset={preset}
        adapterRef={props.adapterRef}
        state={props.artifactState.bridge}
        footer={
          <FocusedTools
            showViewportPresets={showViewportPresets}
            preset={preset}
            onPreset={props.onPreset}
            commentMode={props.commentMode}
            onCommentMode={props.onCommentMode}
            siblings={props.siblings}
            currentArtifactId={detail.id}
            onSelectSibling={props.onSelectSibling}
            stateSlot={stateSlot}
          />
        }
        review={{
          commentMode: props.commentMode,
          pins: props.pins,
          selectedId: props.selectedId,
          onSelect: props.onSelect,
          onPlace: props.onPlace,
        }}
        placement={props.placement}
        pending={props.createPending}
        onSubmitPlacement={props.onSubmitPlacement}
        onCancelPlacement={props.onCancelPlacement}
      />
      <FocusedNav
        title={detail.title}
        boardSlug={detail.boardSlug}
        boardTitle={detail.boardTitle}
        versions={sorted}
        shown={currentShown}
        version={props.version}
        onVersion={props.onShowVersion}
        canDiff={props.canDiff}
        diffMode={props.diffMode}
        onToggleDiff={() => {
          props.onSetDiffMode((on) => !on);
        }}
        siblings={props.siblings}
        siblingIndex={props.siblingIndex}
        onSelectSibling={props.onSelectSibling}
      />
      <FocusedComments
        panel={props.panel}
        artifactId={detail.id}
        shown={currentShown}
        latest={latest}
        all={props.all}
        numbered={props.numbered}
        filter={props.filter}
        onFilter={props.setFilter}
        selectedId={props.selectedId}
        onSelect={props.onSelect}
        onViewVersion={props.onShowVersion}
        pending={props.createPending}
        onGeneralComment={props.onGeneralComment}
      />
      <FocusedStateModal state={props.artifactState} />
    </main>
  );
}
