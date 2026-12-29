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
import { RouterLink } from "@shepherdjerred/console-client";
import { Loaded, type LoadedMeta } from "@shepherdjerred/loaded/index.ts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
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
  projectQuery,
  submodulesQuery,
  viewerQuery,
} from "#client/api.ts";
import { SecurityApiError } from "#client/api-wire.ts";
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
  shortCommit,
  TILE_TONE_LABEL,
} from "#client/format.ts";
import {
  describeSecurityFrame,
  type SecurityStreamSnapshot,
} from "#client/live.ts";
import { notesDrafts, securityLinks } from "#client/paths.ts";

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

function FocusablePre({
  children,
  ...props
}: React.ComponentPropsWithoutRef<"pre">): React.JSX.Element {
  return (
    <pre tabIndex={0} {...props}>
      {children}
    </pre>
  );
}

const MARKDOWN_COMPONENTS = {
  pre: FocusablePre,
};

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
      <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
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
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function useActingActor(): ActorInput {
  const viewerResult = useQuery(viewerQuery());
  return actingActor(
    Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null),
  );
}

export function LoadMoreBar({
  hasNextPage,
  fetching,
  onLoadMore,
  label,
}: {
  readonly hasNextPage: boolean;
  readonly fetching: boolean;
  readonly onLoadMore: () => void;
  readonly label: string;
}): React.JSX.Element | null {
  if (!hasNextPage) return null;
  return (
    <div className="sec-row-center">
      <Button type="button" disabled={fetching} onClick={onLoadMore}>
        {fetching ? "Loading more…" : label}
      </Button>
    </div>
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

export function useProjectRepoUrl(projectSlug: string): string | null {
  const result = useQuery(projectQuery(projectSlug));
  return (
    Loaded.getOrElse(Loaded.fromQueryOutcome(result), null)?.repoUrl ?? null
  );
}

export function useNotesDraft(
  scope: "point" | "finding",
  id: string,
  saved: string,
) {
  const key =
    scope === "point" ? notesDrafts.pointKey(id) : notesDrafts.findingKey(id);
  const [draft, setDraft] = useState<string | null>(() => {
    const stored = notesDrafts.read(key);
    return stored !== null && stored !== saved ? stored : null;
  });
  const value = draft ?? saved;
  return {
    value,
    dirty: value !== saved,
    onChange: (next: string): void => {
      setDraft(next);
      if (next === saved) notesDrafts.clear(key);
      else notesDrafts.write(key, next);
    },
    reset: (): void => {
      notesDrafts.clear(key);
      setDraft(null);
    },
  };
}

export function CommitLink({
  commit,
  repoUrl,
}: {
  readonly commit: string | null | undefined;
  readonly repoUrl?: string | null | undefined;
}): React.JSX.Element {
  const label = shortCommit(commit ?? null);
  if (label === null) return <span className="ui-muted">—</span>;
  const href = securityLinks.githubCommit(commit, repoUrl);
  if (href === null) return <span className="ui-mono">{label}</span>;
  return (
    <a
      className="sec-link ui-mono"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {label}
    </a>
  );
}

export function PullRequestLink({
  prNumber,
  repoUrl,
}: {
  readonly prNumber: number;
  readonly repoUrl?: string | null | undefined;
}): React.JSX.Element {
  const label = `PR #${String(prNumber)}`;
  const href = securityLinks.githubPullRequest(prNumber, repoUrl);
  if (href === null) return <Chip>{label}</Chip>;
  return (
    <a
      className="sec-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      <Chip>{label}</Chip>
    </a>
  );
}

export function TrackerIssueLink({
  issueKey,
}: {
  readonly issueKey: string | null | undefined;
}): React.JSX.Element {
  const trimmed = issueKey?.trim() ?? "";
  if (trimmed === "") return <span className="ui-muted">—</span>;
  return (
    <RouterLink
      className="sec-link ui-mono"
      href={securityLinks.trackerIssue(trimmed)}
    >
      {trimmed}
    </RouterLink>
  );
}
