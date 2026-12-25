import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { UserSchema } from "#shared/contract.ts";
import {
  DEFAULT_STALE_LIBRARY_RULES,
  SystemOverviewSchema,
} from "#shared/system/contract.ts";
import { dateLabel } from "#client/components.tsx";
import { ShellUserContext } from "#client/shell/user.ts";
import { CollectorCard } from "./collector-card.tsx";
import { LibraryScanCard, ScanResult } from "./library-scan-card.tsx";
import { RetentionRulesCard } from "./retention-card.tsx";
import { RuntimeCard } from "./runtime-card.tsx";
import { StorageCard, formatStorageBytes } from "./storage-card.tsx";

const owner = UserSchema.parse({
  id: "00000000-0000-4000-8000-000000000002",
  plexAccountId: "owner-1",
  displayName: "Owner",
  role: "owner",
  restricted: false,
  version: 1,
});

function renderWithProviders(node: React.ReactNode) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ShellUserContext value={owner}>{node}</ShellUserContext>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("/manage/system control panel cards", () => {
  const overview = SystemOverviewSchema.parse({
    runtime: {
      mode: "active",
      reason: null,
      recoveryEpoch: 1,
      version: 12,
      updatedAt: "2026-10-17T15:00:00.000Z",
    },
    capacity: {
      schemaVersion: 1,
      samplingEnabled: true,
      asOf: "2026-10-17T15:00:00.000Z",
      roles: [
        {
          role: "movies",
          state: "current",
          reason: null,
          sampledAt: "2026-10-17T14:56:00.000Z",
          totalBytes: "87961930563584",
          availableBytes: "19240532279296",
        },
        {
          role: "tv",
          state: "stale",
          reason: "sample_stale",
          sampledAt: "2026-10-14T15:00:00.000Z",
          totalBytes: null,
          availableBytes: null,
        },
      ],
    },
    activeDownloadCount: 3,
    openIssueCount: 2,
    playbackCollector: {
      active: false,
      collectionStartedAt: null,
      observedAt: null,
      gap: "stale",
      heldUntil: null,
      rejectedAt: null,
      rejectedSessions: 0,
      version: 0,
    },
    retentionPolicy: {
      ...DEFAULT_STALE_LIBRARY_RULES,
      updatedAt: null,
    },
  });

  it("renders RuntimeCard with Active badge, reason field, and Pause toggle", () => {
    const activeHtml = renderWithProviders(
      <RuntimeCard runtime={overview.runtime} />,
    );
    expect(activeHtml).toContain("Automation runtime");
    expect(activeHtml).toContain("Active");
    expect(activeHtml).toContain("Pause automation");
    expect(activeHtml).toContain("Reason (optional)");

    const pausedHtml = renderWithProviders(
      <RuntimeCard
        runtime={{
          ...overview.runtime,
          mode: "paused",
          reason: "Disk maintenance",
        }}
      />,
    );
    expect(pausedHtml).toContain("Paused");
    expect(pausedHtml).toContain("Activate automation");
    expect(pausedHtml).toContain("Disk maintenance");
  });

  it("renders StorageCard with /data/movies and /data/tv usage bars and human byte sizes", () => {
    expect(formatStorageBytes(87_961_930_563_584n)).toContain("TiB");
    expect(formatStorageBytes(536_870_912_000n)).toContain("GiB");

    const html = renderWithProviders(
      <StorageCard capacity={overview.capacity} />,
    );
    expect(html).toContain("/data/movies");
    expect(html).toContain("/data/tv");
    expect(html).toContain("<progress");
    expect(html).toContain("Used / total");
    expect(html).toContain("Free space");
  });

  it("renders LibraryScanCard with one-click scan trigger", () => {
    const html = renderWithProviders(<LibraryScanCard />);
    expect(html).toContain("Library scan");
    expect(html).toContain("Scan library files");
  });

  it("lists the files a finished scan skipped or failed on", () => {
    const html = renderWithProviders(
      <ScanResult
        summary={{
          scannedFiles: 2262,
          adoptedMovies: 1,
          adoptedEpisodes: 0,
          updatedAssets: 0,
          removedFiles: 0,
          skippedFiles: [
            { relativePath: "Unknown/Unknown.mkv", reason: "missing_tmdb_id" },
          ],
          errors: [{ relativePath: "Broken/Broken.mkv", message: "Timed out" }],
        }}
      />,
    );
    expect(html).toContain("Library scan finished: 2262 files scanned.");
    expect(html).toContain("Unknown/Unknown.mkv: No single TMDB match.");
    expect(html).toContain("Broken/Broken.mkv: Timed out");
  });

  it("renders CollectorCard with playback collector status, activation trigger, and quick links", () => {
    const html = renderWithProviders(
      <CollectorCard
        collector={overview.playbackCollector}
        activeDownloadCount={overview.activeDownloadCount}
        openIssueCount={overview.openIssueCount}
      />,
    );
    expect(html).toContain("Watch history collector");
    expect(html).toContain("Not activated");
    expect(html).toContain("Activate playback collector");
    expect(html).toContain('href="/manage/downloads"');
    expect(html).toContain('href="/manage/issues"');
    expect(html).not.toContain("Removals for lost interest");
  });

  it.each([
    [
      "stale" as const,
      null,
      "No playback check has finished recently. Removals for lost interest wait until seven days after checks resume.",
    ],
    [
      "rejected" as const,
      "2026-10-21T15:00:00.000Z",
      `(2 in total). Removals for lost interest wait until ${dateLabel("2026-10-21T15:00:00.000Z")}`,
    ],
    [
      "resumed" as const,
      "2026-10-21T15:00:00.000Z",
      `was not recorded. Removals for lost interest wait until ${dateLabel("2026-10-21T15:00:00.000Z")}`,
    ],
  ])(
    "says why lost-interest removals wait when collection is %s",
    (gap, heldUntil, reason) => {
      const html = renderWithProviders(
        <CollectorCard
          collector={{
            active: true,
            collectionStartedAt: "2026-10-01T00:00:00.000Z",
            observedAt: "2026-10-14T15:00:00.000Z",
            gap,
            heldUntil,
            rejectedAt: "2026-10-14T15:00:00.000Z",
            rejectedSessions: 2,
            version: 3,
          }}
          activeDownloadCount={0}
          openIssueCount={0}
        />,
      );
      expect(html).toContain(reason);
    },
  );

  it("renders RetentionRulesCard with Maintainerr-style Unwatched and Watched stale thresholds", () => {
    const html = renderWithProviders(
      <RetentionRulesCard policy={overview.retentionPolicy} />,
    );
    expect(html).toContain("Stale-library age rules");
    expect(html).toContain("Unwatched stale threshold");
    expect(html).toContain("Watched stale threshold");
    expect(html).toContain('value="30"');
    expect(html).toContain('value="60"');
    expect(html).toContain("Save age rules");
  });
});
