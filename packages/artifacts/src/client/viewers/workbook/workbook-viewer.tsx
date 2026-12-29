import { State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { ThreadView } from "#shared/procedures.ts";
import { useArtifactThreads } from "#client/data/queries.ts";
import type { ViewerProps } from "#client/viewers/types.ts";
import type { WorkbookReference } from "#client/viewers/markdown/remark-workbook.ts";
import { useWorkbook } from "./api.ts";
import { WorkbookPanel } from "./workbook-panel.tsx";

type LoaderProps = {
  readonly artifactId: string;
  readonly revision?: number | undefined;
  readonly path: string;
  readonly isPreview: boolean;
  readonly onViewChange: () => void;
  readonly reference?: WorkbookReference | undefined;
  readonly label?: React.ReactNode;
  readonly review?: ViewerProps["review"];
  readonly adapterRef?: ViewerProps["adapterRef"];
  readonly threads?: readonly ThreadView[];
};

function WorkbookLoader(props: LoaderProps): React.JSX.Element {
  const { artifactId, revision, reference, isPreview, threads = [] } = props;
  const query = useWorkbook(
    artifactId,
    revision,
    reference !== undefined && !isPreview,
  );
  const workbook = Loaded.fromQueryOutcome(query);
  return (
    <LoadingBlock
      values={{ workbook }}
      fallback={<State kind="loading">Opening workbook…</State>}
      renderError={(errors) => (
        <State kind="error">{Loaded.messageOf(errors[0].error)}</State>
      )}
    >
      {({ workbook: view }, meta) => (
        <WorkbookPanel
          key={`${artifactId}:${String(revision ?? "latest")}`}
          {...props}
          view={view}
          stale={meta.errors.length > 0}
          readOnly={revision !== undefined || isPreview}
          reload={() => {
            void query.refetch();
          }}
          threads={threads}
        />
      )}
    </LoadingBlock>
  );
}

export function WorkbookViewer(
  props: ViewerProps & { readonly revision?: number | undefined },
): React.JSX.Element {
  return (
    <WorkbookLoader
      artifactId={props.artifact.id}
      path={props.version.entryPath}
      revision={props.revision}
      isPreview={props.mode !== "focus"}
      review={props.review}
      adapterRef={props.adapterRef}
      onViewChange={props.onViewChange}
    />
  );
}

type EmbedProps = {
  readonly reference: WorkbookReference;
  readonly label: React.ReactNode;
  readonly interactive: boolean;
  readonly onViewChange: () => void;
};

function EmbedWithThreads(props: LoaderProps): React.JSX.Element {
  const threads = useArtifactThreads(props.artifactId);
  return <WorkbookLoader {...props} threads={threads.data ?? []} />;
}

export function WorkbookEmbed({
  reference,
  label,
  interactive,
  onViewChange,
}: EmbedProps): React.JSX.Element {
  const props = {
    artifactId: reference.artifactId,
    path: "workbook.json",
    revision: reference.revision,
    reference,
    label,
    isPreview: !interactive,
    onViewChange,
  };
  return interactive ? (
    <EmbedWithThreads {...props} />
  ) : (
    <WorkbookLoader {...props} />
  );
}
