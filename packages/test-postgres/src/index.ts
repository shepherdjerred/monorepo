export type { CommandRunner, RunResult, SyncStdio } from "./stdio.ts";
export type { DiscoveredPostgresBinaries } from "./binaries.ts";
export type {
  DatabaseOwner,
  OwnerProcessState,
  OwnerRecord,
  ProcessProbe,
  StaleTemplateDecision,
  SweepDecision,
  TemplateRebuildDecision,
} from "./owner.ts";
export type {
  PostmasterPidInfo,
  PostgresClusterDurability,
} from "./postmaster.ts";
export type { EnsurePostgresClusterOptions } from "./server.ts";
export type {
  ListedDatabaseRow,
  SweepOptions,
  SweepSummary,
  TestDatabasePrefix,
} from "./sweep.ts";
export type { EnsureTemplateOptions } from "./templates.ts";
export type {
  DropOwnedDatabaseOptions,
  ExplicitDropDecision,
  OwnedTestDatabaseHandle,
} from "./databases.ts";

export {
  POSTGRES_MAJOR,
  binariesHint,
  candidatePostgresBinDirs,
  discoverPostgresBinDir,
  envWithPostgresBin,
  executableFileName,
  joinForPlatform,
  parsePostgresMajor,
  postgresBinaryPath,
  runCommandAsync,
  runCommandSync,
  sanitizedEnv,
} from "./binaries.ts";

export {
  OWNER_MARKER,
  SWEEP_GRACE_MS,
  STALE_TEMPLATE_MAX_AGE_MS,
  currentDatabaseOwner,
  currentProcessStart,
  decideStaleTemplatePrune,
  decideSweep,
  decideTemplateRebuild,
  formatOwnerComment,
  hostProcessProbe,
  ownerCommentSql,
  ownerProcessState,
  parseOwnerComment,
  processIsAlive,
  processStartForPid,
  sqlLiteral,
} from "./owner.ts";

export {
  DISPOSABLE_TEST_PG_DIR_NAME,
  assertDisposableTestPgDataDir,
  hasStartupWalPanic,
  isDisposableTestPgDataDir,
  parsePostmasterPid,
  pgCtlOptionsForDurability,
  readPostmasterPid,
} from "./postmaster.ts";

export {
  DEFAULT_SHARED_PG_PORT,
  SHARED_PG_ROLES,
  assertDevPostgresIdentity,
  databaseUrlFromAdmin,
  ensurePostgresCluster,
  ensureSharedPostgres,
  explicitPostgresPort,
  managedPostgresDataRoots,
  parsePortEnv,
  sharedDatabaseUrl,
  sharedPostgresDataRoot,
  sharedPostgresPort,
} from "./server.ts";

export {
  TEST_DATABASE_PREFIXES,
  ensureDatabase,
  listManagedDatabases,
  pruneStaleTemplateDatabases,
  psqlMaintenance,
  psqlMaintenanceCommands,
  psqlMaintenanceCommandsAsync,
  sweepStaleTestDatabases,
  sweepStaleTestDatabasesOnce,
} from "./sweep.ts";

export {
  computeMigrationHash,
  ensureTemplateDatabase,
  formatTemplateDatabaseName,
  isTemplateDatabaseReadySync,
  withPostgresAdvisoryLock,
} from "./templates.ts";

export {
  assertOwnedEphemeralDatabaseName,
  cloneTemplateDatabaseSync,
  createEmptyTestDatabase,
  createTemplateTestDatabase,
  decideExplicitDrop,
  dropOwnedTestDatabase,
  dropOwnedTestDatabaseSync,
} from "./databases.ts";

export { createMigratedTestDatabase } from "./migrated.ts";
