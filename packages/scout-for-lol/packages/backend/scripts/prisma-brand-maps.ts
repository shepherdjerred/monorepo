/** Which branded type each generated Prisma ID field gets. */

export const MODEL_ID_MAP: Record<string, string> = {
  User: "ScoutUserId",
  Player: "PlayerId",
  Account: "AccountId",
  Competition: "CompetitionId",
  CompetitionParticipant: "ParticipantId",
  CompetitionSnapshot: "SnapshotId",
  Report: "ReportId",
  ReportRun: "ReportRunId",
  Subscription: "SubscriptionId",
  ServerPermission: "PermissionId",
  GuildPermissionError: "PermissionErrorId",
};

export const FIELD_TYPE_MAP: Record<string, string> = {
  playerId: "PlayerId",
  competitionId: "CompetitionId",
  accountId: "AccountId",
  serverId: "DiscordGuildId",
  guildId: "DiscordGuildId",
  messageId: "DiscordMessageId",
  channelId: "DiscordChannelId",
  discordId: "DiscordAccountId",
  ownerId: "DiscordAccountId",
  creatorDiscordId: "DiscordAccountId",
  invitedBy: "DiscordAccountId",
  discordUserId: "DiscordAccountId",
  grantedBy: "DiscordAccountId",
  puuid: "LeaguePuuid",
  region: "Region",
  lastProcessedMatchId: "RiotMatchId",
  matchId: "RiotMatchId",
  riotMatchId: "RiotMatchId",
  visibility: "CompetitionVisibility",
  status: "ParticipantStatus",
  snapshotType: "SnapshotType",
  // ServerPermission.permission stores canonical RBAC "resource:action" keys
  // (@scout-for-lol/data), validated at the boundary — kept as a plain string.
  seasonId: "SeasonId",
  userId: "DiscordAccountId",
};

// `discordId`, `ownerId` and `userId` name a Discord person on server-owned
// rows (`FIELD_TYPE_MAP`). On the rows below the same names hold `User.id`, the
// account key, whether or not the column has a foreign key. A new table a person
// owns belongs here.
export const MODEL_FIELD_TYPE_MAP: Record<
  string,
  Record<string, string | null>
> = {
  DiscordIdentity: { userId: "ScoutUserId" },
  RiotAccountPreference: { ownerId: "ScoutUserId" },
  RiotOAuthLinkAttempt: { userId: "ScoutUserId" },
  ScoutClientPairing: { approvedById: "ScoutUserId" },
  ScoutClientDevice: { ownerId: "ScoutUserId" },
  ScoutCoachTurn: { ownerId: "ScoutUserId" },
  ScoutCoachTriggerReceipt: { ownerId: "ScoutUserId" },
  ExploreConversation: { userId: "ScoutUserId" },
  ExploreAttachment: { ownerId: "ScoutUserId" },
  ExploreAttachmentUpload: { ownerId: "ScoutUserId" },
  ExploreSpend: { ownerId: "ScoutUserId" },
  ScoutInteractiveRun: { ownerId: "ScoutUserId" },
  InstallAttributionToken: { userId: "ScoutUserId" },
  FeedbackPromptState: { discordId: "ScoutUserId" },
  ChallengeDraft: { ownerId: "ScoutUserId" },
  ChallengeRun: { ownerId: "ScoutUserId" },
  ChallengeActiveRun: { ownerId: "ScoutUserId" },
  Report: {
    lastRunStatus: "ReportRunStatus",
    sourceCompetitionId: "CompetitionId",
    systemSource: "ReportSystemSource",
  },
  ReportRun: {
    reportId: "ReportId",
    trigger: "ReportRunTrigger",
    status: "ReportRunStatus",
  },
  // Archived migration records are not participant lifecycles.
  PuuidKeyMap: {
    status: null,
  },
  // The coach artifact's status is its own closed vocabulary.
  ScoutCoachArtifact: {
    ownerId: "ScoutUserId",
    status: null,
  },
};
