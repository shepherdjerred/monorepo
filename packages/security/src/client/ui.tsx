/**
 * Shared presentation primitives for Hub's Security module.
 */
import {
  Banner,
  Button,
  Chip,
  State,
  StatusDot,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Loaded, type LoadedMeta } from "@shepherdjerred/loaded/index.ts";
import { useQuery } from "@tanstack/react-query";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  ActorInput,
  ExposureLevel,
  FindingSeverity,
  FindingStatus,
  PointStatus,
  ReproductionStatus,
  SecurityPointSummary,
  SubmoduleSummary,
  TileTone,
} from "#shared/contract.ts";
import {
  actingActor,
  pointsQuery,
  SecurityApiError,
  submodulesQuery,
  viewerQuery,
} from "#client/api.ts";
import {
  EXPOSURE_LABEL,
  exposureTone,
  FINDING_STATUS_LABEL,
  findingStatusTone,
  POINT_STATUS_LABEL,
  pointStatusTone,
  REPRO_STATUS_LABEL,
  reproStatusTone,
  SEVERITY_LABEL,
  SEVERITY_TONE,
  TILE_TONE_LABEL,
} from "#client/format.ts";
import {
  describeSecurityFrame,
  type SecurityStreamSnapshot,
} from "#client/live.ts";

export function SecurityLoadError({
  message,
  fetching,
  retry,
}: {
  readonly message: string;
  readonly fetching: boolean;
  readonly retry: () => void;
}): React.JSX.Element {
  return (
    <State
      kind="error"
      action={
        <Button type="button" disabled={fetching} onClick={retry}>
          Try again
        </Button>
      }
    >
      {message}
    </State>
  );
}

export function SecurityRefreshWarning({
  errors,
}: {
  readonly errors: LoadedMeta["errors"];
}): React.JSX.Element | null {
  const error = errors[0];
  if (error === undefined) return null;
  return (
    <Banner severity="warning" role="status">
      Showing the last available data. Refresh failed.{" "}
      {Loaded.messageOf(error.error)}
    </Banner>
  );
}

export function LiveStatus({
  snapshot,
}: {
  readonly snapshot: SecurityStreamSnapshot;
}): React.JSX.Element {
  return (
    <>
      <StatusDot state={snapshot.connected ? "live" : "reconnecting"} />
      <span role="status" className="ui-sr-only">
        {snapshot.lastFrame === null
          ? ""
          : `Updated ${describeSecurityFrame(snapshot.lastFrame)}`}
      </span>
    </>
  );
}

export function FindingSeverityGlyph({
  severity,
}: {
  readonly severity: FindingSeverity;
}): React.JSX.Element {
  return (
    <StatusGlyph
      severity={SEVERITY_TONE[severity]}
      label={SEVERITY_LABEL[severity]}
    />
  );
}

export function FindingStatusChip({
  status,
}: {
  readonly status: FindingStatus;
}): React.JSX.Element {
  return (
    <Chip severity={findingStatusTone(status)}>
      {FINDING_STATUS_LABEL[status]}
    </Chip>
  );
}

export function PointStatusChip({
  status,
}: {
  readonly status: PointStatus;
}): React.JSX.Element {
  return (
    <Chip severity={pointStatusTone(status)}>{POINT_STATUS_LABEL[status]}</Chip>
  );
}

export function ExposureChip({
  exposure,
}: {
  readonly exposure: ExposureLevel;
}): React.JSX.Element {
  return (
    <Chip severity={exposureTone(exposure)}>{EXPOSURE_LABEL[exposure]}</Chip>
  );
}

export function ReproStatusChip({
  status,
}: {
  readonly status: ReproductionStatus;
}): React.JSX.Element {
  return (
    <Chip severity={reproStatusTone(status)}>{REPRO_STATUS_LABEL[status]}</Chip>
  );
}

export function TileToneLegendItem({
  tone,
}: {
  readonly tone: TileTone;
}): React.JSX.Element {
  return (
    <span className="sec-legend-item">
      <span className="sec-swatch" data-tone={tone} aria-hidden="true" />
      <span>{TILE_TONE_LABEL[tone]}</span>
    </span>
  );
}

export function MarkdownContent({
  content,
  emptyText = "No details provided.",
}: {
  readonly content: string;
  readonly emptyText?: string;
}): React.JSX.Element {
  if (content.trim() === "") {
    return <p className="ui-muted">{emptyText}</p>;
  }
  return (
    <div className="sec-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children, ...props }) => (
            <pre tabIndex={0} {...props}>
              {children}
            </pre>
          ),
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}

export function errorMessage(error: unknown): string {
  if (error instanceof SecurityApiError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export function formText(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function parseCsvList(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .split(/[,\n]/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function parseOptionalInt(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

export function useActingActor(): ActorInput {
  const viewerResult = useQuery(viewerQuery());
  return actingActor(
    Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null),
  );
}

export function useProjectAuditContext(projectSlug: string): {
  readonly submodules: readonly SubmoduleSummary[];
  readonly points: readonly SecurityPointSummary[];
  readonly actor: ActorInput;
} {
  const submodulesResult = useQuery(submodulesQuery(projectSlug));
  const pointsResult = useQuery(pointsQuery({ projectSlug, limit: 500 }));
  const actor = useActingActor();
  return {
    submodules:
      Loaded.getOrElse(Loaded.fromQueryOutcome(submodulesResult), null) ?? [],
    points: Loaded.getOrElse(Loaded.fromQueryOutcome(pointsResult), null) ?? [],
    actor,
  };
}
