import { vi } from "vitest";
import type { MediaAppDependencies } from "./app.ts";
import { MediaError, requireOwner } from "#application/errors.ts";
import type { MediaActor } from "#application/auth.ts";
import type { MediaApplication } from "#application/ports.ts";
import type { NotificationApplication } from "#application/notification-ports.ts";

export const actor: MediaActor = {
  id: "member",
  plexAccountId: "plex-member",
  displayName: "Member",
  role: "member",
  restricted: false,
  version: 0,
};
function emptyCatalogPage() {
  return Promise.resolve({
    page: 1,
    totalPages: 0,
    libraryAccess: "current" as const,
    results: [],
  });
}
const numberingFixture = {
  groups: unavailableFixture,
  group: unavailableFixture,
  previewGroup: unavailableFixture,
  commitGroup: unavailableFixture,
  series() {
    return Promise.resolve([]);
  },
  episodes() {
    return Promise.resolve([]);
  },
  save() {
    return Promise.resolve({ status: "completed" as const });
  },
};

function unavailableFixture(): Promise<never> {
  return Promise.reject(new MediaError("conflict", "No fixture handler", 409));
}
function subtitleReplaceFixture() {
  return {
    replaceSubtitle: unavailableFixture,
  };
}
function interactiveSearchFixture(): NonNullable<
  MediaAppDependencies["interactiveSearch"]
> {
  return {
    searchReleases(current, mediaId) {
      requireOwner(current);
      return Promise.resolve({
        mediaId,
        searchedAt: new Date(0).toISOString(),
        providersQueried: [],
        providerErrors: [],
        results: [],
      });
    },
    grabRelease(current, _mediaId, input) {
      requireOwner(current);
      return Promise.resolve({
        ok: true as const,
        operationId: "operation",
        upgradeLocked: input.lockUpgrade,
      });
    },
    activeDownloads(current) {
      requireOwner(current);
      return Promise.resolve({ asOf: new Date(0).toISOString(), items: [] });
    },
    testProvider(current, providerId) {
      requireOwner(current);
      return Promise.resolve({
        ok: true,
        latencyMs: 12,
        message: `Connected to ${providerId}.`,
        sampleCount: 3,
      });
    },
  };
}

function issuesFixture(): NonNullable<MediaAppDependencies["issues"]> {
  return {
    createIssue(current, mediaId, input) {
      return Promise.resolve({
        id: "issue-1",
        mediaId,
        mediaTitle: "Fixture Title",
        mediaKind: "movie",
        mediaYear: 2024,
        rootMediaId: mediaId,
        rootTitle: "Fixture Title",
        reporter: { id: current.id, displayName: current.displayName },
        category: input.category,
        state: "open",
        seasonNumber: input.seasonNumber ?? null,
        episodeNumber: input.episodeNumber ?? null,
        description: input.description,
        ownerNote: null,
        resolutionSummary: null,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        resolvedAt: null,
        eventCount: 1,
      });
    },
    listIssues(current, query) {
      if (query.scope === "all") requireOwner(current);
      return Promise.resolve({ items: [] });
    },
    getIssue() {
      return Promise.reject(
        new MediaError("issue_not_found", "Issue not found", 404),
      );
    },
    updateIssue() {
      return Promise.reject(
        new MediaError("issue_not_found", "Issue not found", 404),
      );
    },
  };
}

function mediaFixture() {
  const act = vi.fn<MediaApplication["act"]>(() =>
    Promise.resolve({
      status: "queued",
      operationId: "operation",
    }),
  );
  const createRequest = vi.fn<MediaApplication["createRequest"]>(() =>
    Promise.resolve({
      status: "queued",
      operationId: "operation",
    }),
  );
  const media: MediaApplication = {
    getDefaultCommandContext: unavailableFixture,
    getDefaultCommandContexts: unavailableFixture,
    executeDefaultCommand: unavailableFixture,
    identityPreview: unavailableFixture,
    createRequest,
    act,
    cancelRequest() {
      return Promise.resolve({ status: "completed" });
    },
    listRequests() {
      return Promise.resolve([]);
    },
    getMedia() {
      return Promise.reject(new MediaError("media_not_found", "Missing", 404));
    },
    importedActivity(current) {
      requireOwner(current);
      return Promise.resolve({ items: [], nextCursor: null });
    },
    activity() {
      return Promise.resolve([]);
    },
    removals() {
      return Promise.resolve([]);
    },
    notifications() {
      return Promise.resolve([]);
    },
    profiles() {
      return Promise.resolve([]);
    },
    profileDefaults() {
      return Promise.resolve([]);
    },
    setProfileDefault() {
      return Promise.resolve({ status: "completed" });
    },
    listUsers() {
      return Promise.resolve([]);
    },
    restrictUser() {
      return Promise.resolve({ status: "completed" });
    },
    releases() {
      return Promise.resolve([]);
    },
    saveProfile() {
      return Promise.resolve({ status: "completed" });
    },
    assignProfile() {
      return Promise.resolve({ status: "queued" });
    },
    retireProfile() {
      return Promise.resolve({ status: "completed" });
    },
    setUpgradeLock(current, mediaId, upgradeLocked) {
      requireOwner(current);
      return Promise.resolve({ mediaId, upgradeLocked, version: 1 });
    },
  };
  return { media, act, createRequest };
}

export function fixture() {
  const { media, act, createRequest } = mediaFixture();
  const notifications: NotificationApplication = {
    acknowledgeRead() {
      return Promise.resolve({ status: "completed" });
    },
    acknowledgeAllRead() {
      return Promise.resolve({ status: "completed" });
    },
    retryDelivery() {
      return Promise.resolve({ status: "queued" });
    },
    reconcileDelivery() {
      return Promise.resolve({ status: "queued" });
    },
    preferences() {
      return Promise.resolve({
        email: null,
        emailVerified: false,
        discordLinked: false,
        discordAvailable: false,
        inAppEnabled: true,
        emailEnabled: false,
        discordEnabled: false,
        upgrades: false,
        removalCompleted: false,
        subtitlesReady: true,
        issues: true,
        requestStalled: true,
        newRequests: false,
        version: 0,
      });
    },
    updatePreferences() {
      return Promise.resolve({ status: "completed" });
    },
    requestEmailVerification() {
      return Promise.resolve({ status: "queued" });
    },
    verifyEmail() {
      return Promise.resolve({ status: "completed" });
    },
    startDiscordLink() {
      return Promise.resolve({
        authorizationUrl: "https://discord.com/oauth2/authorize",
      });
    },
    completeDiscordLink() {
      return Promise.resolve({ status: "completed" });
    },
    unlinkDiscord() {
      return Promise.resolve({ status: "completed" });
    },
  };
  const dependencies: MediaAppDependencies = {
    plexEvents: {
      secret: undefined,
      enabled: () => Promise.resolve(false),
      ingress: {
        accept: () => Promise.reject(new Error("Unexpected Plex event")),
      },
    },
    capacityAdmin: {
      capacity: () =>
        Promise.resolve({
          schemaVersion: 1,
          samplingEnabled: false,
          asOf: new Date().toISOString(),
          roles: [
            {
              role: "movies",
              state: "missing",
              reason: "sample_missing",
              sampledAt: null,
              totalBytes: null,
              availableBytes: null,
            },
            {
              role: "tv",
              state: "missing",
              reason: "sample_missing",
              sampledAt: null,
              totalBytes: null,
              availableBytes: null,
            },
          ],
        }),
    },
    auth: {
      start() {
        return Promise.resolve({
          id: crypto.randomUUID(),
          authorizationUrl: "https://app.plex.tv/auth",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          browserToken: "browser-token",
        });
      },
      poll() {
        return Promise.resolve({
          actor,
          sessionToken: "session-token",
          csrfToken: "csrf-token",
          expiresAt: new Date(Date.now() + 60_000),
        });
      },
      authenticate(token) {
        return token === "session-token"
          ? Promise.resolve({ actor, csrfHash: "csrf-hash" })
          : Promise.reject(new MediaError("unauthenticated", "Sign in", 401));
      },
      verifyCsrf(token) {
        if (token !== "csrf-token")
          throw new MediaError("csrf_required", "CSRF required", 403);
      },
      logout() {
        return Promise.resolve();
      },
    },
    media,
    notifications,
    admin: {
      runtime() {
        return Promise.resolve({
          mode: "paused",
          reason: null,
          recoveryEpoch: 0,
          version: 0,
          updatedAt: new Date(0).toISOString(),
        });
      },
      setRuntime(_actor, _key, input) {
        return Promise.resolve({
          mode: input.mode,
          reason: input.reason ?? null,
          recoveryEpoch: 0,
          version: input.expectedVersion + 1,
          updatedAt: new Date(0).toISOString(),
        });
      },
      providers() {
        return Promise.resolve([]);
      },
      saveProvider() {
        return Promise.resolve({ status: "completed" });
      },
      subtitleTargets() {
        return Promise.resolve([]);
      },
      uploadSubtitle() {
        return Promise.resolve({ status: "queued" });
      },
    },
    plexAdmin: {
      profiles() {
        return Promise.resolve({
          homeUsers: [],
          serverAccounts: [],
          mappings: [],
        });
      },
      saveProfile() {
        return Promise.resolve({ status: "completed" });
      },
      refreshProfileAccess() {
        /* Fixture explicitly authorizes the profile. */
        return Promise.resolve();
      },
    },
    numberingAdmin: numberingFixture,
    subtitleReplace: subtitleReplaceFixture(),
    interactiveSearch: interactiveSearchFixture(),
    issues: issuesFixture(),
    catalog: {
      search: emptyCatalogPage,
      discover: emptyCatalogPage,
      details() {
        return Promise.reject(new MediaError("not_found", "Missing", 404));
      },
      adopt() {
        return Promise.resolve({ mediaId: "media" });
      },
    },
    publicOrigin: "https://media.example.test",
    requestsEnabled: () => Promise.resolve(true),
    onError: vi.fn<MediaAppDependencies["onError"]>(),
  };
  return { dependencies, act, createRequest };
}

export const headers = {
  Origin: "https://media.example.test",
  Cookie: "__Host-media-session=session-token",
  "X-CSRF-Token": "csrf-token",
  "Content-Type": "application/json",
  "Idempotency-Key": "request-key",
};
