import type { CreateRequest, MediaAction } from "#shared/contract.ts";
import type { MediaActor } from "./auth.ts";
import type {
  LegacyActivityPage,
  LegacyActivityQuery,
} from "#shared/legacy-activity/contract.ts";
import type {
  DefaultCommandV2,
  DefaultCommandResultV2,
} from "#shared/editions/commands.ts";
import type { DefaultTargetView } from "#shared/editions/target-view.ts";
import type { DefaultTargetBatch } from "#shared/editions/target-batch.ts";
import type {
  CommandResult,
  RequestList,
  MediaDetail,
  OperationList,
  RemovalList,
  NotificationList,
  ProfileList,
  UserList,
  CatalogSearch,
  CatalogDetail,
  ReleaseList,
  SaveQualityProfile,
  ProfileDefaults,
} from "#shared/api.ts";

export type MediaApplication = {
  getDefaultCommandContext: (
    actor: MediaActor,
    mediaId: string,
  ) => Promise<DefaultTargetView>;
  /** Every view from one snapshot; one item per distinct id, in request order. */
  getDefaultCommandContexts: (
    actor: MediaActor,
    mediaIds: readonly string[],
  ) => Promise<DefaultTargetBatch>;
  executeDefaultCommand: (
    actor: MediaActor,
    key: string,
    input: DefaultCommandV2,
    beforeNewCommand?: () => Promise<void>,
  ) => Promise<DefaultCommandResultV2>;
  identityPreview: (
    actor: MediaActor,
    mediaId: string,
    releaseId: string,
    input: IdentityPreviewInput,
  ) => Promise<IdentityPreview>;
  createRequest: (
    actor: MediaActor,
    key: string,
    input: CreateRequest,
  ) => Promise<CommandResult>;
  cancelRequest: (
    actor: MediaActor,
    key: string,
    id: string,
    expectedVersion: number,
  ) => Promise<CommandResult>;
  act: (
    actor: MediaActor,
    key: string,
    mediaId: string,
    input: MediaAction,
  ) => Promise<CommandResult>;
  listRequests: (actor: MediaActor) => Promise<RequestList>;
  getMedia: (actor: MediaActor, mediaId: string) => Promise<MediaDetail>;
  activity: (actor: MediaActor) => Promise<OperationList>;
  importedActivity: (
    actor: MediaActor,
    query: LegacyActivityQuery,
  ) => Promise<LegacyActivityPage>;
  removals: (actor: MediaActor) => Promise<RemovalList>;
  notifications: (actor: MediaActor) => Promise<NotificationList>;
  profiles: (actor: MediaActor) => Promise<ProfileList>;
  profileDefaults: (actor: MediaActor) => Promise<ProfileDefaults>;
  setProfileDefault: (
    actor: MediaActor,
    key: string,
    kind: "movie" | "series",
    input: { expectedVersion: number; profileId: string },
  ) => Promise<CommandResult>;
  listUsers: (actor: MediaActor) => Promise<UserList>;
  restrictUser: (
    actor: MediaActor,
    key: string,
    userId: string,
    input: {
      expectedVersion: number;
      restricted?: boolean | undefined;
      canKeepPermanent?: boolean | undefined;
    },
  ) => Promise<CommandResult>;
  releases: (actor: MediaActor, mediaId: string) => Promise<ReleaseList>;
  saveProfile: (
    actor: MediaActor,
    key: string,
    input: SaveQualityProfile,
  ) => Promise<CommandResult>;
  assignProfile: (
    actor: MediaActor,
    key: string,
    mediaId: string,
    input: { expectedVersion: number; profileId: string },
  ) => Promise<CommandResult>;
  retireProfile: (
    actor: MediaActor,
    key: string,
    profileId: string,
    input: {
      expectedVersion: number;
      replacementId: string;
      kind: "movie" | "series";
    },
  ) => Promise<CommandResult>;
  setUpgradeLock: (
    actor: MediaActor,
    mediaId: string,
    upgradeLocked: boolean,
  ) => Promise<UpgradeLockResponse>;
};
import type {
  IdentityPreview,
  IdentityPreviewInput,
} from "#shared/acquisition/preview.ts";
import type { CatalogFeed } from "#shared/catalog/contract.ts";

export type CatalogVariantSuggestionsPort = {
  suggest: (input: {
    actor: MediaActor;
    kind: "movie" | "series";
    tmdbId: number;
    title?: string | undefined;
    year?: number | null | undefined;
    forceRefresh?: boolean | undefined;
  }) => Promise<CatalogVariantSuggestionsResponse>;
};
import type {
  CatalogVariantSuggestionsResponse,
  UpgradeLockResponse,
} from "#shared/variants/contract.ts";

/** Reads take the actor because each title carries what that actor may know of the household's copy. */
export type CatalogApplication = {
  search: (
    actor: MediaActor,
    query: string,
    page: number,
  ) => Promise<CatalogSearch>;
  discover: (
    actor: MediaActor,
    feed: CatalogFeed,
    page: number,
  ) => Promise<CatalogSearch>;
  details: (
    actor: MediaActor,
    kind: "movie" | "series",
    externalId: number,
  ) => Promise<CatalogDetail>;
  adopt: (
    kind: "movie" | "series",
    externalId: number,
  ) => Promise<{ mediaId: string }>;
};
