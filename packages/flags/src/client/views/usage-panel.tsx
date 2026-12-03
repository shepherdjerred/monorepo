import { Fragment } from "react";
import {
  Chip,
  ExactTime,
  RelativeTime,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import type { FlagsUsageResponse as FlagsUsage } from "@shepherdjerred/feature-flags/flags-wire.ts";
import {
  useUsage,
  type ReadSite,
} from "@shepherdjerred/flags/client/management-api.ts";
import { formatInstant } from "./history-model.ts";

const REPOSITORY_BLOB = "https://github.com/shepherdjerred/monorepo/blob/main/";

/** A read site's file on GitHub's `main`. */
export function sourceUrl(file: string): string {
  const path = file
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${REPOSITORY_BLOB}${path}`;
}

type FileSites = {
  readonly file: string;
  readonly sites: readonly ReadSite[];
};

type PackageSites = {
  readonly name: string;
  readonly files: readonly FileSites[];
};

/** Read sites grouped by package, then file, each sorted by name. */
export function groupReadSites(
  sites: readonly ReadSite[],
): readonly PackageSites[] {
  const packages = new Map<string, Map<string, ReadSite[]>>();
  for (const site of sites) {
    const files = packages.get(site.package) ?? new Map<string, ReadSite[]>();
    packages.set(site.package, files);
    files.set(site.file, [...(files.get(site.file) ?? []), site]);
  }
  return [...packages.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([name, files]) => ({
      name,
      files: [...files.entries()]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([file, fileSites]) => ({ file, sites: fileSites })),
    }));
}

/**
 * A deployment's consumer liveness: when a consumer last fetched its snapshot
 * on the evaluation port, or null when none has since the server started (its
 * counters reset on every restart). Undefined for a deployment not stored.
 */
export function livenessOf(
  usage: FlagsUsage,
  deployment: string,
):
  | { readonly lastFetchedAt: string | null; readonly counts: string }
  | undefined {
  const entry = usage.deployments.find(
    (candidate) => candidate.id === deployment,
  );
  if (entry === undefined) return undefined;
  return {
    lastFetchedAt: entry.lastFetchedAt,
    counts: `${String(entry.fetches200)} full, ${String(entry.fetches304)} not modified since ${formatInstant(usage.since)}`,
  };
}

/** The liveness line for one deployment; nothing while usage loads or fails. */
export function FetchLiveness({
  deployment,
  compact = false,
}: {
  readonly deployment: string;
  /** Under a "Last fetched" column heading: just the time, without the words. */
  readonly compact?: boolean;
}): React.JSX.Element | null {
  const usage = useUsage();
  if (usage.data === undefined) return null;
  const liveness = livenessOf(usage.data, deployment);
  if (liveness === undefined) return null;
  return liveness.lastFetchedAt === null ? (
    <span
      className="fl-liveness"
      title="Counters reset when the Flags server restarts"
    >
      {compact ? "None since" : "No consumer fetch since"}{" "}
      <ExactTime value={usage.data.since} year />
    </span>
  ) : (
    <span className="fl-liveness" title={liveness.counts}>
      {compact ? null : "Last fetched "}
      <RelativeTime value={liveness.lastFetchedAt} />
    </span>
  );
}

function JavaEvaluation({
  usage,
  deployment,
  flagKey,
}: {
  readonly usage: FlagsUsage;
  readonly deployment: string;
  readonly flagKey: string;
}): React.JSX.Element {
  const entry = usage.evaluations.find(
    (candidate) =>
      candidate.deployment === deployment && candidate.key === flagKey,
  );
  return (
    <p className="ui-section-body ui-muted" data-java-evaluation="">
      {entry === undefined ? (
        <>
          No Java client evaluation since <ExactTime value={usage.since} year />
        </>
      ) : (
        <>
          Last evaluated by the Java client{" "}
          <RelativeTime value={entry.lastEvaluatedAt} />
        </>
      )}
    </p>
  );
}

/**
 * "Read by": the committed static index's read sites for a key, grouped by
 * package, each file linked to `main`. A key without one reads "No static
 * reference found": the index is syntactic, so absence is not proof a key is
 * unused. A Java-read key also shows when the Java client last evaluated it.
 */
export function UsagePanel({
  catalog,
  stage,
  flagKey,
}: {
  readonly catalog: string;
  readonly stage: string;
  readonly flagKey: string;
}): React.JSX.Element {
  const usage = useUsage();
  const sites = usage.data?.static.flags[flagKey] ?? [];
  return (
    <Section title="Read by" headingLevel={3}>
      {usage.isPending ? (
        <State kind="loading">Loading read sites…</State>
      ) : usage.isError ? (
        <State kind="error">
          Read sites failed to load: {usage.error.message}
        </State>
      ) : sites.length === 0 ? (
        <State kind="empty">No static reference found</State>
      ) : (
        <div
          className="ui-table-scroll"
          role="region"
          tabIndex={0}
          aria-label="Read sites"
        >
          <table className="ui-table">
            <thead>
              <tr>
                <th scope="col">File</th>
                <th scope="col">Reads</th>
              </tr>
            </thead>
            <tbody>
              {groupReadSites(sites).map((group) => (
                <Fragment key={group.name}>
                  <tr className="ui-table-group">
                    <th scope="colgroup" colSpan={2} className="ui-mono">
                      {group.name}
                    </th>
                  </tr>
                  {group.files.map((entry) => (
                    <tr key={entry.file}>
                      <td data-wrap="">
                        <a
                          className="ui-mono"
                          href={sourceUrl(entry.file)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {entry.file}
                        </a>
                      </td>
                      <td>
                        <span className="ui-chips">
                          {entry.sites.map((site) => (
                            <Chip key={site.kind}>
                              {site.count > 1
                                ? `${site.kind} ×${String(site.count)}`
                                : site.kind}
                            </Chip>
                          ))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {usage.data !== undefined &&
      sites.some((site) => site.kind === "java") ? (
        <JavaEvaluation
          usage={usage.data}
          deployment={`${catalog}/${stage}`}
          flagKey={flagKey}
        />
      ) : null}
    </Section>
  );
}
