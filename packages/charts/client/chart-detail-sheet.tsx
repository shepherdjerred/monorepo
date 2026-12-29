import { useCallback, useState } from "react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  GlobeIcon,
} from "lucide-react";
import {
  Button,
  Chip,
  CopyButton,
  DescriptionList,
  ExactTime,
  IconButton,
  RelativeTime,
  Section,
  Sheet,
  StatusGlyph,
  formatBytes,
  isEditableTarget,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import {
  buildChartCliCommands,
  shortDigest,
  shortFingerprint,
  type ChartReleaseView,
  type ChartSummaryItem,
} from "./model.ts";

function CliCommandRow({
  label,
  command,
}: {
  readonly label: string;
  readonly command: string;
}): React.JSX.Element {
  return (
    <div className="ch-cli-row">
      <div className="ch-cli-meta">
        <span className="ui-muted ch-cli-label">{label}</span>
        <code className="ui-mono ch-cli-cmd">{command}</code>
      </div>
      <CopyButton text={command} label={`Copy ${label}`} variant="icon" />
    </div>
  );
}

function DigestField({
  value,
  shortValue,
  copyLabel,
}: {
  readonly value: string;
  readonly shortValue: string;
  readonly copyLabel: string;
}): React.JSX.Element {
  return (
    <span className="ch-digest-row">
      <span className="ui-mono" title={value}>
        {shortValue}
      </span>
      <CopyButton text={value} label={copyLabel} variant="icon" />
    </span>
  );
}

function buildChartFacts(
  chart: ChartSummaryItem,
  release: ChartReleaseView,
): readonly DescriptionItem[] {
  const fpShort = shortFingerprint(release.contentFingerprint);
  return [
    {
      label: "Kind",
      value:
        chart.kind === "first-party" ? (
          <StatusGlyph severity="ok" label="First-party" />
        ) : (
          <StatusGlyph
            severity="info"
            label="Upstream mirror"
            icon={GlobeIcon}
          />
        ),
    },
    { label: "Version", value: release.version, mono: true },
    {
      label: "App version",
      value: release.appVersion === "" ? "—" : release.appVersion,
      mono: true,
    },
    { label: "API version", value: release.apiVersion, mono: true },
    {
      label: "Archive size",
      value: formatBytes(release.sizeBytes),
      mono: true,
    },
    {
      label: "Published",
      value: (
        <span>
          <RelativeTime value={release.created} /> (
          <ExactTime value={release.created} year />)
        </span>
      ),
    },
    {
      label: "Archive SHA-256",
      value: (
        <DigestField
          value={release.digest}
          shortValue={shortDigest(release.digest)}
          copyLabel="Copy archive SHA-256"
        />
      ),
    },
    {
      label: "Content fingerprint",
      value:
        fpShort === null || release.contentFingerprint === null ? (
          <span className="ui-muted">None</span>
        ) : (
          <DigestField
            value={release.contentFingerprint}
            shortValue={`fp:${fpShort}`}
            copyLabel="Copy content fingerprint"
          />
        ),
    },
  ];
}

function SheetFooterActions({
  archiveUrl,
  metaUrl,
  onStepPrev,
  onStepNext,
  positionLabel,
}: {
  readonly archiveUrl: string;
  readonly metaUrl: string;
  readonly onStepPrev?: (() => void) | undefined;
  readonly onStepNext?: (() => void) | undefined;
  readonly positionLabel?: string | undefined;
}): React.JSX.Element {
  const showStep = onStepPrev !== undefined || onStepNext !== undefined;
  return (
    <div className="ch-sheet-footer">
      <div className="ch-sheet-step">
        {showStep ? (
          <>
            <IconButton
              icon={ChevronLeftIcon}
              label="Previous chart ([)"
              disabled={onStepPrev === undefined}
              onClick={onStepPrev}
            />
            {positionLabel === undefined ? null : (
              <span className="ui-mono ui-muted ch-step-pos">
                {positionLabel}
              </span>
            )}
            <IconButton
              icon={ChevronRightIcon}
              label="Next chart (])"
              disabled={onStepNext === undefined}
              onClick={onStepNext}
            />
          </>
        ) : null}
      </div>
      <div className="ch-sheet-links">
        <Button nativeButton={false} render={<a href={metaUrl} />}>
          <ExternalLinkIcon aria-hidden="true" />
          JSON
        </Button>
        <Button
          variant="primary"
          nativeButton={false}
          render={<a href={`/${archiveUrl}`} download />}
        >
          <DownloadIcon aria-hidden="true" />
          Download .tgz
        </Button>
      </div>
    </div>
  );
}

function RetainedReleasesSection({
  chart,
  selectedVersion,
  onSelectVersion,
}: {
  readonly chart: ChartSummaryItem;
  readonly selectedVersion: string;
  readonly onSelectVersion: (version: string) => void;
}): React.JSX.Element {
  return (
    <Section
      title={`Retained releases (${String(chart.releases.length)} · ${formatBytes(chart.totalBytes)})`}
    >
      <ul className="ch-release-list" aria-label="Retained releases">
        {chart.releases.map((release, index) => {
          const active = release.version === selectedVersion;
          return (
            <li key={release.version}>
              <button
                type="button"
                className="ch-release-item"
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  onSelectVersion(release.version);
                }}
              >
                <span className="ch-release-main">
                  <span className="ui-mono ui-strong">{release.version}</span>
                  {index === 0 ? <Chip>Latest</Chip> : null}
                </span>
                <span className="ui-mono ui-muted ch-release-meta">
                  {formatBytes(release.sizeBytes)} ·{" "}
                  <RelativeTime value={release.created} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function selectRelease(
  chart: ChartSummaryItem | null,
  picked: { readonly chartName: string; readonly version: string } | null,
  initialVersion: string | undefined,
): ChartReleaseView | undefined {
  if (chart === null) return undefined;
  if (picked?.chartName === chart.name) {
    const match = chart.releases.find(
      (item) => item.version === picked.version,
    );
    if (match !== undefined) return match;
  }
  if (initialVersion !== undefined) {
    const match = chart.releases.find(
      (item) => item.version === initialVersion,
    );
    if (match !== undefined) return match;
  }
  return chart.releases[0];
}

function handleStepKey(
  event: KeyboardEvent,
  handlers: {
    readonly onStepPrev?: (() => void) | undefined;
    readonly onStepNext?: (() => void) | undefined;
  },
): void {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event.target)
  ) {
    return;
  }
  if (event.key === "[" && handlers.onStepPrev !== undefined) {
    event.preventDefault();
    handlers.onStepPrev();
  } else if (event.key === "]" && handlers.onStepNext !== undefined) {
    event.preventDefault();
    handlers.onStepNext();
  }
}

export function ChartDetailSheet({
  chart,
  initialVersion,
  onClose,
  onStepPrev,
  onStepNext,
  positionLabel,
}: {
  readonly chart: ChartSummaryItem | null;
  readonly initialVersion?: string | undefined;
  readonly onClose: () => void;
  readonly onStepPrev?: (() => void) | undefined;
  readonly onStepNext?: (() => void) | undefined;
  readonly positionLabel?: string | undefined;
}): React.JSX.Element {
  const [picked, setPicked] = useState<{
    readonly chartName: string;
    readonly version: string;
  } | null>(null);
  const selectedRelease = selectRelease(chart, picked, initialVersion);

  // React 19 ref cleanup callback binds `[` / `]` chart stepping without useEffect.
  const keyboardNavRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      const onKeyDown = (event: KeyboardEvent): void => {
        handleStepKey(event, { onStepPrev, onStepNext });
      };
      document.addEventListener("keydown", onKeyDown);
      return () => {
        document.removeEventListener("keydown", onKeyDown);
      };
    },
    [onStepNext, onStepPrev],
  );

  if (chart === null || selectedRelease === undefined) {
    return (
      <Sheet
        title="Chart details"
        open={false}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      />
    );
  }

  const archiveUrl =
    selectedRelease.urls[0] ??
    `charts/${selectedRelease.name}-${selectedRelease.version}.tgz`;
  const metaUrl = `/api/charts/${encodeURIComponent(selectedRelease.name)}/${encodeURIComponent(selectedRelease.version)}`;
  const description =
    chart.description === ""
      ? `${String(chart.releaseCount)} retained ${chart.releaseCount === 1 ? "release" : "releases"} · ${formatBytes(chart.totalBytes)}`
      : chart.description;

  return (
    <Sheet
      title={<span className="ui-mono">{chart.name}</span>}
      description={description}
      side="right"
      size="lg"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      actions={
        <SheetFooterActions
          archiveUrl={archiveUrl}
          metaUrl={metaUrl}
          onStepPrev={onStepPrev}
          onStepNext={onStepNext}
          positionLabel={positionLabel}
        />
      }
    >
      <div ref={keyboardNavRef} className="ch-sheet-content">
        <Section title="Release metadata">
          <DescriptionList
            layout="rail"
            items={buildChartFacts(chart, selectedRelease)}
            label={`${chart.name} ${selectedRelease.version} metadata`}
          />
        </Section>

        <Section title="CLI commands">
          <div className="ch-cli-list">
            {buildChartCliCommands(chart.name, selectedRelease.version).map(
              ({ label, command }) => (
                <CliCommandRow key={label} label={label} command={command} />
              ),
            )}
          </div>
        </Section>

        <RetainedReleasesSection
          chart={chart}
          selectedVersion={selectedRelease.version}
          onSelectVersion={(version) => {
            setPicked({ chartName: chart.name, version });
          }}
        />
      </div>
    </Sheet>
  );
}
