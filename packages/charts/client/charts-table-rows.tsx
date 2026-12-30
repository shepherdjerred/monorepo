import { Fragment } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  GlobeIcon,
} from "lucide-react";
import {
  Button,
  CopyButton,
  RelativeTime,
  StatusGlyph,
  formatBytes,
} from "@shepherdjerred/console-ui";
import {
  buildHelmPullCommand,
  shortDigest,
  shortFingerprint,
  type ChartKind,
  type ChartReleaseView,
  type ChartSummaryItem,
} from "./model.ts";

function KindGlyph({ kind }: { readonly kind: ChartKind }): React.JSX.Element {
  return kind === "first-party" ? (
    <StatusGlyph severity="ok" label="First-party" />
  ) : (
    <StatusGlyph severity="info" label="Upstream mirror" icon={GlobeIcon} />
  );
}

function DigestCell({
  digest,
  contentFingerprint,
}: {
  readonly digest: string;
  readonly contentFingerprint: string | null;
}): React.JSX.Element {
  const fpShort = shortFingerprint(contentFingerprint);
  return (
    <div className="ch-identity">
      <span className="ui-mono" title={`Archive SHA-256: ${digest}`}>
        {shortDigest(digest)}
      </span>
      {fpShort === null ? (
        <span className="ui-muted ch-sub">no fingerprint</span>
      ) : (
        <span
          className="ui-mono ui-muted ch-sub"
          title={`Content fingerprint: ${contentFingerprint ?? ""}`}
        >
          fp:{fpShort}
        </span>
      )}
    </div>
  );
}

function ChartReleaseRow({
  chartName,
  release,
  isLatest,
}: {
  readonly chartName: string;
  readonly release: ChartReleaseView;
  readonly isLatest: boolean;
}): React.JSX.Element {
  const archiveUrl =
    release.urls[0] ?? `charts/${release.name}-${release.version}.tgz`;
  const metaUrl = `/api/charts/${encodeURIComponent(release.name)}/${encodeURIComponent(release.version)}`;
  const pullCmd = buildHelmPullCommand(release.name, release.version);

  return (
    <tr key={`${chartName}@${release.version}`} className="ui-table-child">
      <td className="ch-child-lead">
        <span className="ui-muted">
          {isLatest ? "Latest release" : "Retained"}
        </span>
      </td>
      <td data-label="Version" className="ui-mono">
        <a className="ch-meta-link" href={metaUrl}>
          {release.version}
        </a>
      </td>
      <td data-label="Version info" className="ui-muted ui-mono">
        {release.appVersion === ""
          ? `api ${release.apiVersion}`
          : `app ${release.appVersion}`}
      </td>
      <td data-label="Releases" className="ui-num ui-muted">
        1
      </td>
      <td data-label="Total size" className="ui-num ui-mono">
        {formatBytes(release.sizeBytes)}
      </td>
      <td data-label="Digest / fingerprint">
        <DigestCell
          digest={release.digest}
          contentFingerprint={release.contentFingerprint}
        />
      </td>
      <td data-label="Published" className="ui-mono ui-muted">
        <RelativeTime value={release.created} />
      </td>
      <td data-label="Actions" className="ui-num">
        <div className="ch-row-actions">
          <CopyButton
            text={pullCmd}
            label={`Copy helm pull for ${release.name} ${release.version}`}
            variant="icon"
          />
          <Button
            nativeButton={false}
            render={<a href={`/${archiveUrl}`} download />}
          >
            <DownloadIcon aria-hidden="true" />
            .tgz
          </Button>
        </div>
      </td>
    </tr>
  );
}

export function ChartRowGroup({
  chart,
  expanded,
  isCurrent,
  onToggleExpand,
  onInspectChart,
}: {
  readonly chart: ChartSummaryItem;
  readonly expanded: boolean;
  readonly isCurrent: boolean;
  readonly onToggleExpand: (name: string) => void;
  readonly onInspectChart: (name: string, version?: string) => void;
}): React.JSX.Element {
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const pullCmd = buildHelmPullCommand(chart.name, chart.latestVersion);

  return (
    <Fragment>
      <tr
        data-chart-row={chart.name}
        data-expanded={expanded ? "" : undefined}
        data-current={isCurrent ? "" : undefined}
        aria-current={isCurrent ? "true" : undefined}
      >
        <th scope="row" className="ch-chart-cell">
          <div className="ch-chart-head">
            <button
              type="button"
              className="ui-twist ch-twist"
              aria-expanded={expanded}
              aria-label={`${expanded ? "Collapse" : "Expand"} ${chart.name} versions`}
              onClick={() => {
                onToggleExpand(chart.name);
              }}
            >
              <Chevron aria-hidden="true" />
            </button>
            <div className="ch-chart-meta">
              <button
                type="button"
                className="ch-chart-btn ui-mono ui-strong"
                onClick={() => {
                  onInspectChart(chart.name);
                }}
              >
                {chart.name}
              </button>
              {chart.description === "" ? null : (
                <span className="ui-muted ch-desc" title={chart.description}>
                  {chart.description}
                </span>
              )}
            </div>
          </div>
        </th>
        <td data-label="Latest version" className="ui-mono">
          <div className="ch-identity">
            <span>{chart.latestVersion}</span>
            {chart.latestAppVersion === "" ||
            chart.latestAppVersion === chart.latestVersion ? null : (
              <span className="ui-muted ch-sub">
                app {chart.latestAppVersion}
              </span>
            )}
          </div>
        </td>
        <td data-label="Kind">
          <KindGlyph kind={chart.kind} />
        </td>
        <td data-label="Releases" className="ui-num ui-mono">
          {String(chart.releaseCount)}
        </td>
        <td data-label="Total size" className="ui-num ui-mono">
          {formatBytes(chart.totalBytes)}
        </td>
        <td data-label="Digest / fingerprint">
          <DigestCell
            digest={chart.latestDigest}
            contentFingerprint={chart.latestContentFingerprint}
          />
        </td>
        <td data-label="Published" className="ui-mono ui-muted">
          <RelativeTime value={chart.latestCreated} />
        </td>
        <td data-label="Actions" className="ui-num">
          <div className="ch-row-actions">
            <CopyButton
              text={pullCmd}
              label={`Copy helm pull for ${chart.name} ${chart.latestVersion}`}
              variant="icon"
            />
            <Button
              nativeButton={false}
              render={<a href={`/${chart.latestUrl}`} download />}
            >
              <DownloadIcon aria-hidden="true" />
              .tgz
            </Button>
          </div>
        </td>
      </tr>
      {expanded
        ? chart.releases.map((release, index) => (
            <ChartReleaseRow
              key={`${chart.name}@${release.version}`}
              chartName={chart.name}
              release={release}
              isLatest={index === 0}
            />
          ))
        : null}
    </Fragment>
  );
}
